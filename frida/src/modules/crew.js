'use strict';
// The road crew roster, ported from src/online/crew_game.h: the host reads each of the 8 road slots (the
// survivor's look, owner, health, stats, carried items, gear) and sends a slot to each guest when it
// changed (at most every 100 ms); a guest checks a slot it receives before keeping it (and marks the road
// names to refresh when someone else is in it). crew_body (is that survivor on the field) stays a native
// call. The core forwards read / publish / receive here once claimed (drt_crew_claim).

const log = require('../log');
const win = require('../win32');
const { O, engineValid, CHAR_BYTES, IMAGE_BYTES } = require('./characters');

const Type = { CrewEntry: 20 }; // protocol.h (checked by the Node test)
const SLOTS = 8, MAX_WEAPON = 1025;
// CrewEntry's fixed fields (mission_wire.h): revision u32, then these bytes
const E = { revision: 0, slot: 4, id: 5, owner: 6, fielded: 7, pet: 8, petBody: 9, health: 10, slots: 11, bound: 12 };

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
// party_game.h portable_text on the record's name (40 bytes)
function portableName(src) {
    const out = new Uint8Array(40);
    for (let i = 0; i + 1 < 40 && src[i]; i++) { const c = src[i]; out[i] = (c >= 32 && c <= 126 && c !== 34 && c !== 92 && c !== 36) ? c : 63; }
    return out;
}

// crew_game.h receive_crew's check, on the entry's bytes (L: the layout from drt_crew)
function crewValid(v, L, env, petValid) {
    const dv = new DataView(v.buffer, v.byteOffset, L.entryBytes);
    if (v[E.slot] >= SLOTS || v[E.owner] > 4 || v[E.fielded] > 1 || v[E.slots] > 3 || v[E.bound] > 7) return false;
    if (!v[E.id]) {
        for (let k = 0; k < L.entryBytes; k++) if (k !== E.slot && v[k]) return false; // (the empty slot: all zero)
        return true;
    }
    const look = new Uint8Array(CHAR_BYTES); look.set(v.subarray(L.look, L.look + O.rare));
    if (!look[0] || !engineValid(look, env) || !v[E.health] || (v[E.pet] ? !petValid(v[E.pet], v[E.petBody]) : v[E.petBody] !== 0)) return false;
    for (let i = 0; i < 3; i++) { const w = dv.getUint16(L.weapons + 2 * i, true); if (w && (w >= env.weaponLimit || w > MAX_WEAPON)) return false; }
    for (let i = 0; i < 13; i++) { const s = dv.getInt8(L.stats + i); if (s < -32 || s > 63) return false; }
    for (let i = 0; i < 3; i++) if (dv.getUint16(L.stacks + 2 * i, true) > 999) return false;
    return true;
}

class Crew {
    constructor(core) {
        this.core = core;
        const fn = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = { record: fn(0x428ae0, 'pointer', ['int']), slotCount: fn(0x429b50, 'int', ['pointer']), weapon: fn(0x429b80, 'int', ['pointer', 'int']),
            petBodies: fn(0x489bb0, 'int', ['int']) };
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.out = Memory.alloc(CHAR_BYTES);
        this.counts = { sent: 0, received: 0 };
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('read', (slot, out) => out.writeByteArray(this.read(slot).buffer), 'void', ['int', 'pointer'], undefined),
            cb('publish', () => this.publish(), 'void', [], undefined),
            cb('receive', v => (this.receive(new Uint8Array(v.readByteArray(this.L.entryBytes))) ? 1 : 0), 'int', ['pointer'], 0),
        ];
        core.crewClaim(...this.callbacks); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`crew ${what} failed`, e);
    }
    bind() {}
    begin() { this.checkEvery = Number(win.getEnv('DRT_CHECK_CREW')) || 0; this.frame = 0; this.loggedAt = this.now(); }
    tick() {
        if (this.checkEvery && ++this.frame % this.checkEvery === 0) this.check();
        if (this.now() - this.loggedAt >= 10000) {
            this.loggedAt = this.now();
            if (this.counts.sent || this.counts.received) log.info(`crew: sent ${this.counts.sent} slots, received ${this.counts.received}`);
        }
    }

    get L() { return this._L || (this._L = this.core.crew()); }
    get panel() { return this._panel || (this._panel = this.core.panel()); }
    get more() { return this._more || (this._more = this.core.panelMore()); }
    get progress() { return this.core.modules.Progression.refs; }
    get chars() { return this.core.modules.Characters; }
    get words() { return this.core.modules.PartyWords; }
    petValid(bank, body) { return bank >= 1 && bank <= 2 && body < (this.g.petBodies(bank) >>> 0); }
    entryAt(base, slot) { return base.add(this.L.entryBytes * slot); }

    // host: one road slot as a crew entry
    read(slot) {
        const L = this.L, e = new Uint8Array(L.entryBytes), dv = new DataView(e.buffer);
        e[E.slot] = slot & 0xff;
        const id = this.panel.roadTeam.add(4 * slot).readS32();
        if (id <= 0 || id > 255) return e;
        const c = this.g.record(id);
        if (c.add(15).readU8() !== 2 || c.add(320).readS32() <= 0) return e;
        const env = this.chars.env();
        let look;
        const pet = c.add(0x96).readU16(), petBody = c.add(0xbc).readU16();
        if (pet) {
            if (!this.petValid(pet, petBody) || petBody > 255) return e;
            e[E.pet] = pet & 0xff; e[E.petBody] = petBody & 0xff;
            look = new Uint8Array(CHAR_BYTES); look.set(portableName(new Uint8Array(c.add(28).readByteArray(40))));
        } else {
            this.chars.describeInto(c, false, this.out);
            look = new Uint8Array(this.out.readByteArray(CHAR_BYTES));
        }
        if (!look[0] || !engineValid(look, env)) return e;
        e.set(look.subarray(0, O.rare), L.look);
        const active = !!this.progress.missionActive.readU8();
        dv.setUint32(E.revision, active ? this.panel.view.add(4).readU32() : 0, true);
        e[E.id] = id;
        e[E.fielded] = active && !this.core.crewBody(id).isNull() && c.add(16).readU8() === 1 ? 1 : 0;
        const character = this.progress.missionCharacter;
        for (let i = 0; i < 4; i++) if (!this.words.seatPtr(i).readU64().equals(0) && character.add(4 * i).readS32() === id) e[E.owner] = i + 1;
        e[E.health] = clamp(c.add(320).readS32(), 0, 255);
        const slots = clamp(this.g.slotCount(c), 0, 3);
        e[E.slots] = slots;
        const rec = new DataView(c.readByteArray(IMAGE_BYTES));
        for (let i = 0; i < 13; i++) dv.setInt8(L.stats + i, clamp(rec.getInt8(457 + i), -32, 63));
        for (let i = 0; i < 8; i++) dv.setUint16(L.carried + 2 * i, clamp(rec.getInt32(0x288 + 4 * i, true), 0, 65535), true);
        for (let i = 0; i < slots; i++) {
            const weapon = this.g.weapon(c, i);
            if (weapon > 0 && weapon < env.weaponLimit && weapon <= MAX_WEAPON) dv.setUint16(L.weapons + 2 * i, weapon, true);
            dv.setUint16(L.stacks + 2 * i, clamp(rec.getInt32(688 + 12 * i, true), 0, 999), true);
            if (rec.getInt32(696 + 12 * i, true)) e[E.bound] |= 1 << i;
        }
        return e;
    }
    // host: every slot read again (at most every 100 ms) and sent to each guest whose copy differs
    publish() {
        const L = this.L, now = this.now(), next = this.L.nextCrew;
        if (now < next.readU64().toNumber()) return;
        next.writeU64(uint64(now + 100));
        for (let i = 0; i < SLOTS; i++) {
            const e = this.read(i);
            this.entryAt(this.panel.crew, i).writeByteArray(e.buffer);
            for (let p = 0; p < 3; p++) {
                if (!this.core.peerReady(p)) continue;
                const last = this.entryAt(this.core.peerLastCrew(p), i), had = new Uint8Array(last.readByteArray(L.entryBytes));
                if (had.every((x, k) => x === e[k])) continue;
                if (this.core.sendPeer(p, Type.CrewEntry, e)) { last.writeByteArray(e.buffer); this.counts.sent++; }
                else this.core._closePeer(p, Memory.allocAnsiString('Roster send failed'));
            }
        }
    }
    // guest: a slot from the host, checked
    receive(v) {
        const L = this.L;
        if (!crewValid(v, L, this.chars.env(), (b, body) => this.petValid(b, body))) return false;
        const at = this.entryAt(this.panel.crew, v[E.slot]), old = new Uint8Array(at.readByteArray(L.entryBytes));
        let changed = old[E.id] !== v[E.id];
        for (let k = 0; k < 40 && !changed; k++) if (old[L.look + k] !== v[L.look + k]) changed = true;
        if (changed) L.roadNamesDirty.writeU8(1);
        at.writeByteArray(v.buffer);
        this.more.crewDirty.writeU8(1);
        this.counts.received++;
        return true;
    }

    // DRT_CHECK_CREW=<frames> (host): each slot read by JS and by the native read_crew, field bytes compared
    check() {
        if (!this.core.lobby().hosting) return;
        const L = this.L, mem = this.checkMem || (this.checkMem = Memory.alloc(L.entryBytes)), diffs = [];
        const end = L.carried + 16; // (the struct's tail padding left out)
        let filled = 0;
        for (let i = 0; i < SLOTS; i++) {
            const js = this.read(i);
            this.core.readCrewNative(i, mem);
            const native = new Uint8Array(mem.readByteArray(L.entryBytes));
            if (js[E.id]) filled++;
            for (let k = 0; k < end; k++) if (js[k] !== native[k]) { diffs.push(`slot ${i} byte ${k}: js ${js[k]} native ${native[k]}`); break; }
        }
        log.info(`crew check: 8 slots (${filled} filled), ${diffs.length ? diffs.length + ' differ: ' + diffs.slice(0, 4).join('; ') : '0 differ'}`);
    }
}

module.exports = { Crew, crewValid, portableName, Type, E };
