'use strict';
// The mission panel's rules, ported from src/online/mission_panel.h (step 10a):
//  - MenuCommand from a guest (host): checked (drmission::valid_menu_command and the location it's for),
//    then the guest's own car menu pick, or opening / closing its panel, or a gear swap;
//  - the host's gear swap decision (apply): both players in the panel and the same room, within 32 px,
//    the same inventory revision, slots that exist, nothing locked; then the game's own swap; the answer
//    goes back in the panel state (notice: swapped / too far / changed / locked);
//  - MenuState from the host (guest): checked field by field, kept, and the guest's panel closed when the
//    host's no longer includes it;
//  - sending a command (or applying it at once on the host), and the crew pages (page_layout).
// Still native: reading the panel state from the game (sample), showing the guest the host's roster
// (projection), the screens' hooks, the follow / crew page buttons.
// Test: DRTC_TEST_PANEL=ms (guest): that long into a location, open the panel, ask to swap gear slot 0
// with the host, log the host's answer, close it.

const log = require('../log');
const win = require('../win32');

const f = Math.fround;
const Type = { MenuCommand: 18, MenuState: 19 }; // protocol.js (checked by tests/protocol.test.js)
const Action = { OpenMenu: 1, CloseMenu: 2, SwapGear: 3, CarMenu: 4 };
const Notice = { None: 0, Swapped: 1, TooFar: 2, Changed: 3, Locked: 4 };
const NOTICE_NAMES = ['none', 'swapped', 'too far', 'changed', 'locked'];
const STATE_BYTES = 208, COMMAND_BYTES = 13;
const TRADE_DISTANCE = 32;

// --- the records (mission_wire.h, packed) ---
function decodeCommand(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { epoch: dv.getUint32(0, true), revision: dv.getUint32(4, true), action: b[8], target: b[9], from: b[10], to: b[11], targetId: b[12] };
}
function encodeCommand(c) {
    const b = new Uint8Array(COMMAND_BYTES), dv = new DataView(b.buffer);
    dv.setUint32(0, c.epoch >>> 0, true); dv.setUint32(4, c.revision >>> 0, true);
    b[8] = c.action; b[9] = c.target; b[10] = c.from; b[11] = c.to; b[12] = c.targetId;
    return b;
}
function decodeState(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const u16 = (o, n) => Array.from({ length: n }, (_, i) => dv.getUint16(o + 2 * i, true));
    return {
        epoch: dv.getUint32(0, true), revision: dv.getUint32(4, true), deployed: b[8], opened: b[9],
        nearby: Array.from(b.subarray(10, 14)), slots: Array.from(b.subarray(14, 18)), notice: Array.from(b.subarray(18, 22)),
        weapons: [0, 1, 2, 3].map(i => u16(26 + 6 * i, 3)), stacks: [0, 1, 2, 3].map(i => u16(128 + 6 * i, 3)),
        bound: Array.from(b.subarray(152, 156)), stats: [0, 1, 2, 3].map(i => Array.from(b.subarray(156 + 13 * i, 169 + 13 * i), x => (x << 24) >> 24)),
    };
}
// drmission::valid_menu_command
function validCommand(v) {
    if (!v.epoch) return false;
    if (v.action === Action.CarMenu) return !v.revision && v.target < 4 && !v.from && !v.to && !v.targetId;
    if (v.action === Action.SwapGear) return !!v.revision && v.target < 12 && (!!v.targetId) === (v.target >= 4) && v.from < 3 && v.to < 3;
    return (v.action === Action.OpenMenu || v.action === Action.CloseMenu) && !v.revision && !v.target && !v.targetId && !v.from && !v.to;
}
// the checks on a host's MenuState (receive), apart from the link and party state
function validState(v, current, weaponLimit) {
    if (!v.epoch || !v.revision || (v.epoch === current.epoch && v.revision < current.revision) || v.deployed > 15 || (v.opened & ~v.deployed)) return false;
    for (let i = 0; i < 4; i++) {
        if (v.slots[i] > 3 || (v.nearby[i] & ~v.deployed) || v.notice[i] > Notice.Locked) return false;
        if (v.bound[i] > 7) return false;
        for (const amount of v.stacks[i]) if (amount > 999) return false;
        for (const stat of v.stats[i]) if (stat < -32 || stat > 63) return false;
        for (const w of v.weapons[i]) if (w && (w >= weaponLimit || w > 1025)) return false;
    }
    return true;
}
// the crew pages: which crew slots the panel shows (four, or the player's own pinned first on Gear)
function pageLayout(tab, crew, ownSeat, page) {
    const slots = [-1, -1, -1, -1];
    let order = [], own = -1;
    for (let i = 0; i < 8; i++) if (crew[i].fielded) { if (crew[i].owner === 1 + ownSeat) own = i; order.push(i); }
    const pin = tab === 2 && order.length > 4 && own >= 0;
    if (pin) { order = order.filter(i => i !== own); slots[0] = own; }
    const per = pin ? 3 : 4;
    const pageCount = Math.max(1, Math.floor((order.length + per - 1) / per));
    page = Math.min(Math.max(page, 0), pageCount - 1);
    for (let i = 0; i < per && page * per + i < order.length; i++) slots[i + (pin ? 1 : 0)] = order[page * per + i];
    return { slots, page, pageCount };
}

class MissionPanel {
    constructor(core) {
        this.core = core;
        const fn = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
        this.characterOf = fn(0x45c500, 'pointer', ['pointer']);
        this.slotLocked = fn(0x429c90, 'int', ['pointer', 'int']);
        this.swapSlots = fn(0x4b0350, 'void', ['pointer', 'pointer']);
        this.buttonA = Memory.alloc(0x150); this.buttonB = Memory.alloc(0x150);
        this.packet = Memory.alloc(16);
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        const testPanel = parseInt(win.getEnv('DRTC_TEST_PANEL') || '', 10);
        this.test = testPanel > 0 ? { after: testPanel, epoch: 0, since: 0, stage: 0 } : null;
        const cb = (name, f2, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f2(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('receive', (peer, type, body, size) => (this.receive(peer, type, body, size) ? 1 : 0), 'int', ['int', 'int', 'pointer', 'int'], 0),
            cb('command', (action, dest, from, to) => this.command(action, dest, from, to), 'void', ['int', 'int', 'int', 'int'], undefined),
            cb('page_layout', (tab, slots) => this.pageLayoutInto(tab, slots), 'void', ['int', 'pointer'], undefined),
        ];
        core.panelClaim(...this.callbacks); // before drt_start
        this.claimRest(cb);
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`mission panel ${what} failed`, e);
    }
    bind() {}
    begin() {}
    get p() { return this._p || (this._p = this.core.panel()); }

    view() { return decodeState(new Uint8Array(this.p.view.readByteArray(STATE_BYTES))); }
    crew() {
        const p = this.p;
        return [...Array(8)].map((_, i) => { const c = p.crew.add(p.crewBytes * i); return { revision: c.readU32(), id: c.add(5).readU8(), owner: c.add(6).readU8(), fielded: c.add(7).readU8() }; });
    }
    ownSeat() { return this.core.lobby().hosting ? 0 : this.core.localSlot(); }

    pageLayoutInto(tab, slotsPtr) {
        const r = pageLayout(tab, this.crew(), this.ownSeat(), this.p.page.readS32());
        this.p.page.writeS32(r.page); this.p.pageCount.writeS32(r.pageCount);
        r.slots.forEach((v, i) => slotsPtr.add(4 * i).writeS32(v));
    }

    receive(peer, type, bodyPtr, size) {
        const b = new Uint8Array(bodyPtr.readByteArray(size));
        const lobby = this.core.lobby();
        if (type === Type.MenuCommand) {
            const cmd = decodeCommand(b);
            const linkEpoch = this.core.peerMissionEpoch(peer);
            if (!lobby.hosting || !validCommand(cmd) || !linkEpoch || cmd.epoch > linkEpoch) return false;
            const epoch = this.p.epoch.readU32(), active = !!this.p.active.readU8(), hasView = this.core.peerHasView(peer);
            if (cmd.action === Action.CarMenu) {
                if (active && hasView && cmd.epoch === epoch) this.core.modules.MissionHooks.carMenuPick(1 + peer, cmd.target);
                return true;
            }
            if (active && hasView && cmd.epoch === epoch && (cmd.action !== Action.SwapGear || (this.core.inMission() && !this.core.voteShowing())))
                this.apply(1 + peer, cmd);
            return true;
        }
        if (type !== Type.MenuState) return false;
        const v = decodeState(b);
        const run = this.core.runState();
        const partyActive = !!run.partyActive.readU8(), guestOnRoad = !!run.guestOnRoad.readU8(), town = !!run.townSession.readU8();
        if (lobby.hosting || !partyActive || (!guestOnRoad && !town) || v.epoch !== this.core.peerMissionEpoch(peer)) return false;
        if (!validState(v, this.view(), this.p.weaponLimit.readS32())) return false;
        const seat = this.core.localSlot();
        if (seat < 1 || seat > 3) return false;
        this.p.view.writeByteArray(Array.from(b.subarray(0, STATE_BYTES)));
        if (!(v.deployed & (1 << seat))) this.guestOut();
        else if (this.p.projected.readU8()) this.project();
        return true;
    }

    // the host: one player's command (seat 0 = the host's own)
    apply(seat, cmd) {
        const p = this.p, viewPtr = p.view;
        this.sample();
        let v = this.view();
        if (cmd.epoch !== p.epoch.readU32() || !(v.deployed & (1 << seat))) return;
        const setNotice = n => viewPtr.add(18 + seat).writeU8(n);
        if (cmd.action !== Action.SwapGear) {
            const opened = cmd.action === Action.OpenMenu ? (v.opened | (1 << seat)) : (v.opened & ~(1 << seat));
            viewPtr.add(9).writeU8(opened & 0xff);
            setNotice(Notice.None);
            if (seat) this.core.peerClearInput(seat - 1);
            return;
        }
        const dest = cmd.target;
        if (dest === seat && cmd.from === cmd.to) return;
        const survivor = i => p.survivor.add(4 * i).readPointer();
        const hero = survivor(seat);
        let other = dest < 4 ? survivor(dest) : NULL;
        if (dest >= 4) {
            const id = p.roadTeam.add(4 * (dest - 4)).readS32();
            if (id !== cmd.targetId || !this.core.fieldNpc(id)) { setNotice(Notice.Changed); return; }
            other = this.core.crewBody(id);
        }
        if (!(v.opened & (1 << seat)) || other.isNull() || hero.isNull() || other.add(4).readU8() !== hero.add(4).readU8()) { setNotice(Notice.TooFar); return; }
        const dx = f(hero.add(0x2c).readFloat() - other.add(0x2c).readFloat()), dy = f(hero.add(0x30).readFloat() - other.add(0x30).readFloat());
        if (f(f(dx * dx) + f(dy * dy)) > TRADE_DISTANCE * TRADE_DISTANCE) { setNotice(Notice.TooFar); return; }
        const slotsOf = i => p.previous.add(p.inventoryBytes * i + 4).readU8();
        if (cmd.revision !== v.revision || cmd.from >= slotsOf(seat) || cmd.to >= slotsOf(dest)) { setNotice(Notice.Changed); return; }
        const source = this.characterOf(hero), target = this.characterOf(other);
        if (this.slotLocked(source, cmd.from) || this.slotLocked(target, cmd.to)) { setNotice(Notice.Locked); return; }
        // the game's own swap: whole slot, ammo and wielded state (its two menu arguments carry only the
        // character and the slot index)
        const a = this.buttonA, bb = this.buttonB;
        a.writeByteArray(new Uint8Array(0x150)); bb.writeByteArray(new Uint8Array(0x150));
        a.add(0x110).writePointer(source); a.add(4).writeS32(cmd.from);
        bb.add(0x110).writePointer(target); bb.add(4).writeS32(cmd.to);
        this.swapSlots(a, bb);
        this.advance(); this.sample();
        setNotice(Notice.Swapped);
    }

    // send a command to the host, or apply it here on the host
    command(action, dest = 0, from = 0, to = 0) {
        const v = this.view(), hosting = this.core.lobby().hosting;
        const cmd = { epoch: v.epoch, revision: action === Action.SwapGear ? v.revision : 0, action, target: dest & 0xff, from: from & 0xff, to: to & 0xff, targetId: 0 };
        if (action === Action.SwapGear && !hosting) {
            for (const member of this.crew()) if (member.fielded && member.revision !== v.revision) return; // (the roster isn't current yet)
        }
        if (action === Action.SwapGear && dest >= 4 && dest < 12) cmd.targetId = this.crew()[dest - 4].id;
        if (hosting) this.apply(0, cmd);
        else if (!this.core.sendHost(Type.MenuCommand, Array.from(encodeCommand(cmd)))) this.core.leave();
    }

    // DRTC_TEST_PANEL (guest)
    tick() {
        const t = this.test;
        if (!t || this.core.lobby().hosting) return;
        const v = this.view(), seat = this.core.localSlot(), now = this.now();
        if (!v.epoch || seat < 1 || !(v.deployed & (1 << seat))) return;
        if (t.epoch !== v.epoch) { t.epoch = v.epoch; t.since = now; t.stage = 0; }
        const at = now - t.since;
        if (t.stage === 0 && at > t.after) { t.stage = 1; log.info('test: opening the panel'); this.command(Action.OpenMenu); }
        else if (t.stage === 1 && at > t.after + 1500) {
            t.stage = 2; t.sentRevision = v.revision;
            log.info(`test: asking to swap gear slot 0 with the host (revision ${v.revision}, near the host: ${!!(v.nearby[seat] & 1)})`);
            this.command(Action.SwapGear, 0, 0, 0);
        } else if (t.stage === 2 && at > t.after + 3000) {
            t.stage = 3;
            log.info(`test: the host's answer: ${NOTICE_NAMES[v.notice[seat]] || v.notice[seat]} (revision now ${v.revision})`);
            this.command(Action.CloseMenu);
        }
    }
}

require('./mission-panel-rest')(MissionPanel);

module.exports = { MissionPanel, validCommand, validState, pageLayout, decodeState, decodeCommand, encodeCommand, Type, Action, Notice };
