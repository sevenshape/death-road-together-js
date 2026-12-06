'use strict';
// The mission's packets and the seat tick, ported from src/online/mission_game.h (mission_receive, seat_tick,
// living_seats):
//   - host: a guest's controls (MissionInput) checked and kept for the game's input poll (a switch request
//     moves that guest to the next free survivor, a wheel step changes its weapon); the seats that still have
//     a living survivor (LivingSeats) sent to each guest when they change; the roster read each frame and sent
//     between locations (crew.js);
//   - guest: the living seats, the NPC looks (Resident), the players' looks (Appearance), a roster slot
//     (crew.js), the mission's end, and the host's frames: header, tile rows, actors. The replica keeps them
//     (mission_wire.h Receiver, native: the drawing reads it every frame); its checks stay there.
// Panel packets (MenuCommand / MenuState) go on to the panel (mission-panel.js through the core). The core
// forwards mission_receive and seat_tick here once claimed (drt_mission_receive_claim).

const log = require('../log');
const { O, CHAR_BYTES, engineValid, validCharacter } = require('./characters');

const Type = { MissionFrame: 11, MissionTiles: 12, MissionActors: 13, MissionInput: 14, MissionEnd: 15, Appearance: 16, Resident: 17,
    MenuCommand: 18, MenuState: 19, CrewEntry: 20, LivingSeats: 28 }; // protocol.h (checked by the Node test)
const CAPACITY = 599, BATCH = 10, ACTOR = 21, INPUT = 10;
const Replica = { begin: 0, tile: 1, actors: 2 };

// mission_wire.h Input and valid_input
function readInput(b) {
    const dv = new DataView(b.buffer, b.byteOffset, INPUT);
    return { epoch: dv.getUint32(0, true), x: dv.getInt8(4), y: dv.getInt8(5), buttons: b[6], aim: dv.getUint16(7, true), weaponSteps: dv.getInt8(9) };
}
function writeInput(v) {
    const b = new Uint8Array(INPUT), dv = new DataView(b.buffer);
    dv.setUint32(0, v.epoch, true); dv.setInt8(4, v.x); dv.setInt8(5, v.y); b[6] = v.buttons; dv.setUint16(7, v.aim, true); dv.setInt8(9, v.weaponSteps);
    return b;
}
const validInput = v => !!v.epoch && v.x !== -128 && v.y !== -128 && (v.buttons & ~15) === 0 && v.aim <= 3600 && v.weaponSteps >= -5 && v.weaponSteps <= 5;
const rd32 = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

class MissionReceive {
    constructor(core) {
        this.core = core;
        this.g = { stopVoices: new NativeFunction(ptr(0x409160), 'int', ['pointer'], 'mscdecl'), petBodies: new NativeFunction(ptr(0x489bb0), 'int', ['int'], 'mscdecl') };
        this.input = Memory.alloc(16); this.header = Memory.alloc(32); this.body = Memory.alloc(704);
        this.counts = { living: 0, inputs: 0, residents: 0, looks: 0, frames: 0, rows: 0, actors: 0, ends: 0, refused: 0 };
        this.callbacks = [
            new NativeCallback((i, type, body, size) => {
                try { const ok = this.receive(i, type, new Uint8Array(body.readByteArray(size)), body); if (!ok) this.counts.refused++; return ok ? 1 : 0; } catch (e) { this.fail('receive', e); return 0; }
            }, 'int', ['int', 'int', 'pointer', 'int'], 'mscdecl'),
            new NativeCallback(() => { try { this.seatTick(); } catch (e) { this.fail('seat tick', e); } }, 'void', [], 'mscdecl'),
        ];
        core.missionReceiveClaim(...this.callbacks); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`mission ${what} failed`, e);
    }
    bind() {}
    begin() {
        this.M = this.core.mission(); this.more = this.core.missionMore(); this.installed = this.core.panelMore().installed;
        if (this.more.inputBytes !== INPUT) throw new Error(`mission input is ${this.more.inputBytes} bytes`);
        this.peers = [0, 1, 2].map(i => this.core.missionPeer(i));
        this.lastLiving = [0, 1, 2].map(i => this.core.peerLastLiving(i));
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber(); this.loggedAt = this.now();
    }
    tick() {
        if (this.now() - this.loggedAt < 10000) return;
        this.loggedAt = this.now();
        const c = this.counts, any = Object.values(c).some(x => x);
        if (any) log.info(`mission receive: ${Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ')}`);
        Object.keys(c).forEach(k => { c[k] = 0; });
    }

    get run() { return this._run || (this._run = this.core.runState()); }
    get chars() { return this.core.modules.Characters; }
    flag(p) { return p.readU8() !== 0; }
    seatId(i) { return this.core.modules.PartyWords.seatPtr(i).readU64(); }
    character(i) { return this.M.character.add(4 * i).readS32(); }
    survivor(i) { return this.M.survivor.add(4 * i).readPointer(); }
    alive(id) { return this.core.aliveOnTeam(id) !== 0; }
    petValid(bank, body) { return bank >= 1 && bank <= 2 && body < (this.g.petBodies(bank) >>> 0); }
    shown() { this.core.replicaHeader(this.header); return { epoch: this.header.readU32(), number: this.header.add(4).readU32() }; }
    replica(op, bytes) { this.body.writeByteArray(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)); return this.core.replica(op, this.body) !== 0; }

    // mission_receive: i is the peer (0..2), b the body's bytes, raw where they are
    receive(i, type, b, raw) {
        const env = this.chars.env(), hosting = this.core.lobby().hosting, partyActive = this.flag(this.run.partyActive);
        if (!env.gameMode || !this.installed.readU8()) return false;
        const p = this.peers[i];
        if (type === Type.LivingSeats) {
            if (hosting || b[0] > 15 || !partyActive) return false;
            this.more.remoteLiving.writeS32(b[0]); this.counts.living++;
            return true;
        }
        if (type === Type.MenuCommand || type === Type.MenuState) return this.core.panelReceive(i, type, raw, b.length) !== 0;
        if (type === Type.MissionInput) return this.controls(i, readInput(b), hosting);
        if (hosting || !partyActive || (!this.flag(this.run.guestOnRoad) && !this.flag(this.run.townSession))) return false;
        const epoch = p.missionEpoch.readU32();
        switch (type) {
        case Type.Resident: {
            const e = rd32(b, 0), generation = rd32(b, 4), id = b[8] | (b[9] << 8), look = b.slice(10, 10 + CHAR_BYTES);
            if (!id || id > CAPACITY || !e || e < epoch || !generation || !look[O.name] || !engineValid(look, env)) return false;
            const r = this.M.residents.add(this.M.residentBytes * id);
            r.writeU32(e); r.add(4).writeU32(generation); r.add(this.M.lookOffset).writeByteArray(look.buffer);
            this.counts.residents++;
            return true;
        }
        case Type.CrewEntry: {
            const crew = this.core.modules.Crew;
            if (crew) return crew.receive(b.slice(0, crew.L.entryBytes));
            return this.core.receiveCrewNative(raw) !== 0;
        }
        case Type.Appearance: {
            const seat = b[0], look = b.slice(1, 1 + CHAR_BYTES);
            if (seat >= 4 || this.seatId(seat).equals(0) || !look[O.name] || !validCharacter(look) || !engineValid(look, env)) return false;
            this.M.appearance.add(CHAR_BYTES * seat).writeByteArray(look.buffer); this.counts.looks++;
            return true;
        }
        case Type.MissionEnd:
            if (rd32(b, 0) !== epoch) return false;
            this.core.missionClearView(); this.counts.ends++;
            return true;
        case Type.MissionFrame: {
            const e = rd32(b, 0);
            if (!this.shown().number) this.core.refreshRoadRoster(1);
            if (!e || (epoch && e < epoch)) return false;
            if (!this.replica(Replica.begin, b)) return false;
            p.missionEpoch.writeU32(e); this.counts.frames++;
            return true;
        }
        case Type.MissionTiles:
            this.counts.rows++;
            return this.replica(Replica.tile, b);
        case Type.MissionActors: {
            const count = b[4];
            if (count > BATCH) return false;
            for (let k = 0; k < count; k++) {
                const v = 5 + k * ACTOR, kind = b[v + 13], upper = b[v + 18], visual = b[v + 16] | (b[v + 17] << 8);
                if ((kind === 1 || kind === 4) && upper && !this.petValid(upper, visual)) return false;
            }
            const previous = this.shown().epoch;
            if (!this.replica(Replica.actors, b)) return false;
            // the first complete scene: stop the title / road voices once (local music and volume stay)
            if (this.shown().epoch !== previous) this.g.stopVoices(NULL);
            this.counts.actors++;
            return true;
        }
        default:
            return false;
        }
    }
    // host: a guest's controls
    controls(i, v, hosting) {
        const p = this.peers[i], features = this.core.inputFeatures(), seen = p.missionEpoch.readU32();
        if (!hosting || !validInput(v) || (v.aim && !(features & 1)) || (v.weaponSteps && !(features & 2)) || !seen || v.epoch > seen) return false;
        const seat = i + 1, epoch = this.M.epoch.readU32(), panel = this.core.panelState();
        if (this.flag(this.more.active) && this.alive(this.character(seat)) && this.flag(p.hasView) && v.epoch === epoch && !this.core.voteShowing() &&
            (panel & 1) && !(this.more.panelViewOpened.readU8() & (1 << seat))) {
            if (v.buttons & 8) this.core.cycleSurvivor(seat);
            else if (v.weaponSteps && !(panel & 2)) {
                const s = this.survivor(seat);
                if (!s.isNull() && s.add(0x148).readS32() === this.character(seat)) this.core.cycleWeapon(seat, v.weaponSteps);
            }
            v.weaponSteps = 0; // (each reliable input applied once, never during held-input polling)
            v.buttons &= 7;
            this.input.writeByteArray(writeInput(v).buffer); this.core.peerSetInput(i, this.input);
            this.counts.inputs++;
        }
        return true;
    }

    // living_seats: the seats with a living survivor (all of them until the roster has started)
    livingSeats() {
        if (!this.flag(this.more.rosterStarted)) return 15;
        let mask = 0;
        for (let i = 0; i < 4; i++) if (!this.seatId(i).equals(0) && this.alive(this.character(i))) mask |= 1 << i;
        return mask;
    }
    // seat_tick, every frame
    seatTick() {
        const run = this.run, more = this.more, hosting = this.core.lobby().hosting;
        if (!this.flag(run.partyActive)) {
            more.rosterStarted.writeU8(0); more.remoteLiving.writeS32(-1);
            this.lastLiving.forEach(p => p.writeS32(-1));
            return;
        }
        const crew = this.core.modules.Crew, dirty = this.core.crew().roadNamesDirty;
        if (!hosting && dirty.readU8()) { this.core.refreshRoadRoster(0); dirty.writeU8(0); }
        const shared = this.flag(run.inSharedRun);
        if (hosting) {
            this.core.readTeam();
            if (!this.flag(more.active) && (shared || this.flag(run.townSession))) { if (crew) crew.publish(); else this.core.publishCrew(); }
        }
        // road events can come before the first location: seats are checked once the starting party is recruited
        if (hosting && shared && !this.flag(more.rosterStarted)) {
            for (let i = 0; i < 4; i++) if (this.alive(this.character(i))) { more.rosterStarted.writeU8(1); break; }
        }
        if (hosting && this.flag(more.rosterStarted)) {
            this.core.assignLiving();
            const mask = this.livingSeats();
            for (let i = 0; i < 3; i++) {
                if (!this.core.peerReady(i) || mask === this.lastLiving[i].readS32()) continue;
                if (this.core.sendPeer(i, Type.LivingSeats, Uint8Array.of(mask))) { this.lastLiving[i].writeS32(mask); this.counts.living++; }
            }
        }
    }
}

module.exports = { MissionReceive, readInput, writeInput, validInput, Type };
