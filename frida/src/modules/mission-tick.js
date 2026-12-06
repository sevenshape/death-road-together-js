'use strict';
// The mission's per-frame work, ported from src/online/mission_game.h mission_tick:
//   - both: the feature pack's weapon wheel / mouse buttons (local raids, or a guest's replica);
//   - host: entering a location (a new epoch, the team reconciled with the seats), the panel, the world
//     mirror, who is in the vehicle (logged), the test switches, and every 100 ms the send (mission-send.js);
//     leaving it (each guest told, the panel reset);
//   - guest: the replica's game state, and every 16 ms its controls to the host (stick, buttons, mouse aim,
//     weapon steps, a survivor switch), with its own car menu (LET'S BOOGIE / START / FLOOR IT / HONK / GET
//     OUT, picked here, run by the host as that guest; world-view.js draws it from the shared car_menu).
// The world mirror, the replica and the drawing are world-view.js (core.worldHost / replica... answer from it). The core runs this instead of mission_tick once claimed (drt_mission_tick_claim).

const log = require('../log');
const win = require('../win32');
const { writeInput } = require('./mission-receive');

const Type = { MissionInput: 14, MenuCommand: 18 }; // protocol.js (checked by tests/protocol.test.js)
const CAR_MENU = 4; // mission_wire.h MenuAction CarMenu
const Mouse = { wheel: 0, migrate: 1, localRaid: 2, pollKeys: 3, takeSteps: 4, clearButtons: 5, replicaButtons: 6 };
const Panel = { refreshMenu: 0, reset: 1, refresh: 2, nativeMenu: 3 };
const LABELS = ["LET'S BOOGIE", 'START THE CAR', 'FLOOR IT!', 'HONK', 'GET OUT'];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const s8 = x => (x << 24) >> 24;
// car_menu_items: the menu as the game builds it (car-logic.df car-menu-setup); words index car_words
// (0 get out, 1 start, 2 go, 3 honk), labels index LABELS
function carMenuItems(state, arriving) {
    const words = [], labels = [];
    if (state === -2 || arriving) { words.push(0); labels.push(0); }
    if (state === 0) { words.push(1); labels.push(1); } else { words.push(2); labels.push(2); }
    words.push(3); labels.push(3); words.push(0); labels.push(4);
    return { words, labels };
}
const carMenuReady = vx => Number.isFinite(vx) && Math.abs(vx) <= 1;
// the stick as the guest sends it (a float in -1..1 to -127..127)
const axis = a => Math.trunc(clamp(a, -1, 1) * 127);

class MissionTick {
    constructor(core) {
        this.core = core;
        const fn = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = { state: fn(0x4069e0, 'int', []), setState: fn(0x474780, 'void', ['pointer']), nativeOptions: fn(0x457500, 'void', []),
            firstActor: fn(0x45bdf0, 'pointer', ['int']), poll: fn(0x44c9e0, 'int', ['int', 'int', 'pointer']),
            characterOf: fn(0x45c500, 'pointer', ['pointer']), say: fn(0x44f9a0, 'void', ['pointer', 'pointer', 'int']) };
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.axes = Memory.alloc(8); this.header = Memory.alloc(32);
        this.labels = LABELS.map(l => Memory.allocAnsiString(l)); // (the native drawing keeps these pointers)
        this.sentAt = 0; this.inputAt = 0; this.wasIn = [0, 0, 0, 0]; this.wasEpoch = 0; this.tests = {};
        this.callback = new NativeCallback(() => { try { this.missionTick(); } catch (e) { this.fail(e); } }, 'void', [], 'mscdecl');
        core.missionTickClaim(this.callback); // before drt_start
    }

    fail(e) {
        if (this.failed) return;
        this.failed = true;
        log.error('mission tick failed', e);
    }
    bind() {}
    begin() {
        this.M = this.core.mission(); this.more = this.core.missionMore(); this.T = this.core.missionTickState();
        this.panelMore = this.core.panelMore();
        const env = n => win.getEnv(n);
        this.test = { killGuest: env('DRTC_TEST_KILL_GUEST'), killHost: env('DRTC_TEST_KILL_HOST'), say: env('DRTC_TEST_SAY'),
            carPick: env('DRTC_TEST_CAR_PICK'), walk: env('DRTC_TEST_GUEST_WALK'), melee: env('DRTC_TEST_GUEST_MELEE') !== null };
        if (this.test.say) this.sayText = Memory.allocAnsiString(this.test.say);
    }
    tick() {}

    get run() { return this._run || (this._run = this.core.runState()); }
    flag(p) { return p.readU8() !== 0; }
    survivor(i) { return this.M.survivor.add(4 * i).readPointer(); }
    shown() {
        this.core.replicaHeader(this.header);
        const h = this.header;
        return { epoch: h.readU32(), number: h.add(4).readU32(), count: h.add(12).readU16(), seat: h.add(15).readU8(), spectator: h.add(16).readU8() };
    }
    endView(i) { const send = this.core.modules.MissionSend; return send ? send.endView(i) : this.core.missionEndView(i) !== 0; }

    missionTick() {
        const core = this.core, mouse = op => core.mouse(op), words = core.modules.PartyWords;
        const wheel = mouse(Mouse.wheel) !== 0;
        if (wheel && words.atTitle()) mouse(Mouse.migrate);
        const control = core.missionControl();
        const localRaid = wheel && (control & 2) && mouse(Mouse.localRaid) !== 0;
        if (localRaid || (control & 1)) {
            mouse(Mouse.pollKeys);
            if (localRaid) {
                const lobby = core.lobby().lobby;
                core.modules.MissionHooks.cycleWeapon(!lobby.equals(0) ? this.survivor(0) : this.g.firstActor(0), mouse(Mouse.takeSteps));
            }
        } else mouse(Mouse.clearButtons);
        const l = core.lobby(), run = this.run;
        if (!this.flag(this.panelMore.installed) || l.lobby.equals(0) || run.runEnding.readU32() || core.voteShowing()) return;
        const now = this.now(), partyActive = this.flag(run.partyActive), onRoad = this.flag(run.inSharedRun) || this.flag(run.townSession);
        if (l.hosting) this.host(now, partyActive, onRoad);
        else {
            const s = this.shown();
            if (s.number && partyActive && (this.flag(run.guestOnRoad) || this.flag(run.townSession))) this.guest(now, s);
            else if (!partyActive && s.number) core.missionClearView();
        }
    }

    host(now, partyActive, onRoad) {
        const core = this.core, M = this.M, active = this.more.active;
        if (this.flag(active)) core.panelOp(Panel.refreshMenu);
        const running = partyActive && onRoad && (core.panelState() & 1);
        if (!running) {
            if (this.flag(active) && (!partyActive || core.modules.PartyWords.atTitle() || ptr(0x9e20e4).readU8() !== 1)) {
                for (let i = 0; i < 3; i++) if (core.peerConnected(i) && !this.endView(i)) core.closePeer(i, 'Mission end send failed');
                active.writeU8(0); core.panelOp(Panel.reset);
            }
            return;
        }
        const entering = !this.flag(active);
        if (entering) {
            active.writeU8(1);
            let e = (M.epoch.readU32() + 1) >>> 0; if (!e) e = 1; M.epoch.writeU32(e);
            this.sentAt = 0; M.appearance.writeByteArray(new Uint8Array(4 * 211).buffer); this.T.missionCar.writeU16(0);
        }
        core.reconcileTeam(entering ? 1 : 0);
        core.panelOp(Panel.refresh);
        if (core.panelState() & 2) return; // (the panel freezes the location)
        if (core.panelOp(Panel.nativeMenu)) {
            this.panelMore.background.writeU8(1); this.g.nativeOptions(); this.panelMore.background.writeU8(0);
            if (!core.panelOp(Panel.nativeMenu)) return;
        }
        const epoch = M.epoch.readU32();
        core.worldHost(epoch);
        const sv = [0, 1, 2, 3].map(i => this.survivor(i));
        for (let i = 0; i < 4; i++) if (!sv[i].isNull()) { const car = sv[i].add(0x54).readU16(); if (car) this.T.missionCar.writeU16(car); }
        // (the log: who gets out or in, and when)
        if (this.wasEpoch !== epoch) { this.wasEpoch = epoch; this.wasIn = [0, 0, 0, 0]; }
        for (let i = 0; i < 4; i++) {
            const inside = sv[i].isNull() ? 0 : sv[i].add(0x54).readU16();
            if (inside !== this.wasIn[i]) {
                core.log(`P${i + 1} ${inside ? 'is in' : 'left'} the vehicle (frame ${ptr(0x530320).readU32()}, follower logic skipped ${this.T.followSkips.readU32()} times)`);
                this.wasIn[i] = inside;
            }
        }
        // tests: DRTC_TEST_KILL_GUEST / _KILL_HOST=ms: that survivor loses all its health that long into the location
        this.killTest('guest', this.test.killGuest, sv[1], epoch, now, "test: the guest's survivor's health set to 0");
        this.killTest('host', this.test.killHost, sv[0], epoch, now, "test: the host's survivor's health set to 0");
        // DRTC_TEST_SAY=text: the host's survivor says it every 4 s
        if (this.test.say && !sv[0].isNull() && now - (this.saidAt || 0) > 4000) { this.saidAt = now; this.g.say(sv[0], this.sayText, 240); }
        if (now - this.sentAt < 100) return;
        this.sentAt = now;
        core.missionSendNow(); // (mission-send.js, or native)
    }
    killTest(who, ms, survivor, epoch, now, line) {
        if (!ms || survivor.isNull()) return;
        const t = this.tests[who] || (this.tests[who] = { done: 0, since: 0, sinceEpoch: 0 });
        if (t.sinceEpoch !== epoch) { t.sinceEpoch = epoch; t.since = now; }
        if (t.done !== epoch && now - t.since > (parseInt(ms, 10) || 0)) {
            t.done = epoch;
            const ch = this.g.characterOf(survivor);
            if (!ch.isNull()) ch.add(0x140).writeS32(0);
            this.core.log(line);
        }
    }

    guest(now, s) {
        const core = this.core, T = this.T, more = this.more;
        core.panelOp(Panel.refreshMenu);
        if (!core.panelOp(Panel.nativeMenu) && this.g.state() !== T.guestState.toInt32()) this.g.setState(T.guestState);
        if (s.spectator) { more.switchRequested.writeU8(0); return; }
        if (now - this.inputAt < 16) return; // (every frame: controls feel immediate)
        this.inputAt = now;
        this.axes.writeByteArray(new Uint8Array(8).buffer);
        const buttons = this.g.poll(0, 2, this.axes);
        const v = { epoch: s.epoch, x: axis(this.axes.readFloat()), y: axis(this.axes.add(4).readFloat()), buttons: buttons & 7, aim: 0, weaponSteps: 0 };
        if (core.missionControl() & 1) {
            v.aim = core.pointerAngle() & 0xffff; v.buttons = (v.buttons | core.mouse(Mouse.replicaButtons)) & 0xff; v.weaponSteps = s8(core.mouse(Mouse.takeSteps));
        }
        const panelOpened = this.flag(more.panelOpened), voting = core.voteShowing();
        if (panelOpened || voting) { v.x = v.y = 0; v.buttons = 0; v.aim = 0; v.weaponSteps = 0; }
        if (this.flag(more.switchRequested)) { v.buttons |= 8; more.switchRequested.writeU8(0); }
        this.carMenu(now, v, s, panelOpened || voting);
        // tests (DRTC_TEST_GUEST_WALK=ms): walks right, down, left, up, each for that long (DRTC_TEST_GUEST_MELEE: swinging)
        if (this.test.walk && !panelOpened && !voting) {
            const ms = Math.max(500, parseInt(this.test.walk, 10) || 0), leg = Math.floor(now / ms) % 4;
            v.x = [127, 0, -127, 0][leg]; v.y = [0, 127, 0, -127][leg];
            if (this.test.melee && now % 400 < 120) v.buttons |= 1;
        }
        if (!core.sendHost(Type.MissionInput, writeInput(v))) core.leave(); // (to the host: sendPeer is the host's)
    }
    // our own car menu: up / down to choose, any action to pick (sent to the host, run as us)
    carMenu(now, v, s, blocked) {
        const T = this.T, m = T.carMenu;
        m.writeS32(0); // shown
        if (!blocked) {
            const hid = this.core.replicaHero(), things = this.core.worldGuestThings(), size = 4 * T.thingWords;
            if (hid && hid < 600 && !things.isNull()) {
                const me = things.add(hid * size), cv = me.add(0x54).readU16();
                if (cv && cv < 600) {
                    const car = things.add(cv * size);
                    if (car.readU16() === cv && carMenuReady(car.add(0x38).readFloat())) {
                        if (m.add(T.epoch).readU32() !== s.epoch) { m.add(T.epoch).writeU32(s.epoch); m.add(T.arriving).writeU8(1); }
                        const items = carMenuItems(car.add(0x23a).readS8(), m.add(T.arriving).readU8() !== 0), n = items.words.length;
                        for (let k = 0; k < n; k++) { m.add(T.word + 4 * k).writeS32(items.words[k]); m.add(T.label + 4 * k).writePointer(this.labels[items.labels[k]]); }
                        m.writeS32(n);
                        let sel = m.add(4).readS32();
                        if (sel >= n) sel = n - 1;
                        const lastY = m.add(T.y).readS8(), nav = (v.y < -64 && lastY >= -64) ? -1 : (v.y > 64 && lastY <= 64) ? 1 : 0;
                        if (nav) sel = (sel + nav + n) % n;
                        const b = v.buttons & 7;
                        let pressed = b & ~m.add(T.buttons).readU8() & 0xff;
                        // tests (DRTC_TEST_CAR_PICK=ms): pick the last item (GET OUT) once the menu has shown that long
                        if (this.test.carPick) {
                            if (!this.carSince) this.carSince = now;
                            if (!this.carPicked && now - this.carSince > (parseInt(this.test.carPick, 10) || 0)) {
                                this.carPicked = true; sel = n - 1; pressed = 1;
                                this.core.log(`test: car state ${car.add(0x23a).readS8()}, ${n} items, picking ${LABELS[items.labels[n - 1]]}`);
                            }
                        }
                        if (pressed) {
                            const c = new Uint8Array(13); new DataView(c.buffer).setUint32(0, s.epoch, true);
                            c[8] = CAR_MENU; c[9] = m.add(T.word + 4 * sel).readS32();
                            if (!this.core.sendHost(Type.MenuCommand, c)) this.core.leave();
                            sel = 0;
                        }
                        m.add(4).writeS32(sel);
                        m.add(T.y).writeS8(v.y); m.add(T.buttons).writeU8(b); v.x = v.y = 0; v.buttons = 0; // (the menu has the controls)
                    }
                } else if (me.readU32()) m.add(T.arriving).writeU8(0); // (out of the car: no LET'S BOOGIE next time)
            }
        }
        if (!m.readS32()) { m.add(T.y).writeS8(0); m.add(T.buttons).writeU8(0xff); } // (a button held while getting in doesn't pick)
    }
}

module.exports = { MissionTick, carMenuItems, carMenuReady, axis };
