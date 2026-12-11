'use strict';
// The vote's remaining UI and its every-tick driver, ported from src/online/vote_game.h:
//  - vote_tick: on the host, open a ballot for the game's event menu, keep its members to who is here and
//    alive, take clicks, mark the choices, send the marks, decide; on a guest, mark the choices and run the
//    test vote; on both, the lobby rules, the settings pages' locks and the marks' impact sound;
//    DRTC_TEST_DICE=1 shows a fake roll-off on any open menu every 4 s;
//  - choice_button: each choice button draws the marks flying in and landing as tags, and the dice;
//    a player who can't vote can't click;
//  - decorate_choices / lock_controls: choice buttons get that handler (greyed for a spectator); the
//    settings pages a guest (or anyone during a run) may not change get their buttons locked;
//  - clear_prompt / close_host / vote_reset.
// The other vote steps live in vote-flow.js and lobby-rules.js; this module calls them in vote_tick's order.

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');
const { labelText } = require('./i18n');
const { INKS, EXTENTS } = require('./vote-art');
const { drawSprite } = require('../draw');

const f = Math.fround;
const roundf = x => (x < 0 ? -Math.floor(-x + 0.5) : Math.floor(x + 0.5));
const Mode = { Timed: 0, Host: 1, First: 2 };
const CHOICE_DEFAULT = 0x4329e0;
const FLIGHT_MS = 110, IMPACT_MS = 85;
const PAINT_WIDTH = 16, PAINT_HEIGHT = 22;
const LOCKED_PAGES = ['ROAD ROSTER', 'FEATURE SETTINGS', 'MULTIPLAYER SETTINGS', 'DEATH ROAD CHEATS', 'ROAD CHOICES'];
const IMPACT_SOUND = 'sfx{ crunch 450 filt! 0.5 q! 0.4 scale! 0.7 pitch! }';

class VoteUi {
    constructor(core) {
        this.core = core;
        const fn = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
        this.g = {
            screen: fn(0x4069e0, 'int', []), closeMenu: fn(0x4749f0, 'void', []), choiceDefault: fn(CHOICE_DEFAULT, 'int', ['pointer', 'int']),
            moveTo: fn(0x409ca0, 'void', ['double', 'double']), scaleTo: fn(0x409ce0, 'void', ['double']), turnTo: fn(0x409c60, 'void', ['double']),
            color: fn(0x409d20, 'void', ['float', 'float', 'float', 'float']),
        };
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.diceTest = !!win.getEnv('DRTC_TEST_DICE'); this.testOpenAt = 0;
        this.rollMem = Memory.alloc(16);
        const cb = (name, f2, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f2(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.choiceButton = cb('choice_button', (b, e) => this.onChoice(b, e), 'int', ['pointer', 'int'], 0);
        this.lockedControl = cb('locked_control', (b, e) => ((e === 6 || e === 7) ? this.g.choiceDefault(b, e) : 0), 'int', ['pointer', 'int'], 0);
        this.callbacks = [
            cb('tick', () => this.voteTick(), 'void', [], undefined),
            cb('clear_prompt', () => this.clearPrompt(), 'void', [], undefined),
            cb('close_host', () => this.closeHost(), 'void', [], undefined),
            cb('reset', () => this.reset(), 'void', [], undefined),
        ];
        core.voteClaimUi(...this.callbacks); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`vote ui ${what} failed`, e);
    }
    bind() {}
    begin() {}
    tick() {}

    get h() { return this._h || (this._h = this.core.voteHost()); }
    get gs() { return this._gs || (this._gs = this.core.voteGuest()); }
    get dice() { return this._d || (this._d = this.core.diceState()); }
    get flow() { return this.core.modules.VoteFlow; }
    get rules() { return this.core.modules.LobbyRules; }
    modal() { const s = this.g.screen(); return s === 0x4d1354 || s === 0x4d1344; }
    num(offset) { return ptr(0x433c82).readPointer().add(offset); }
    hosting() { return this.core.lobby().hosting; }
    localVoter(mask) { const seat = this.core.localSlot(); return seat >= 0 && seat < 4 && (mask & (1 << seat)) !== 0; }
    count() { return ptr(0x6ca2e0).readS32(); }
    btn(i) { return ptr(0x6ca300).add(0x150 * i); }
    labelOf(b) { try { return labelText(b.add(0xc8).readPointer()); } catch (e) { return null; } } // (English in any language)
    ballotId() { return this.h.ballot.readU32(); }
    ballotMembers() { return this.h.ballot.add(17).readU8(); }
    promptId() { return this.gs.prompt.readU32(); }
    promptMembers() { return this.gs.prompt.add(8).readU8(); }
    promptMode() { return this.gs.prompt.add(5).readU8(); }
    marks() { const m = this.gs.marks; return { id: m.readU32(), picks: [0, 1, 2, 3].map(i => m.add(4 + i).readS8()) }; }
    launched(i) { return this.gs.launched.add(8 * i).readU64().toNumber(); }

    // the marks landing: one crunch however many land together (closing: all of them now)
    soundImpacts(closing = false) {
        const m = this.marks(), now = this.now();
        let play = false;
        for (let i = 0; i < 4; i++) {
            const at = this.launched(i);
            if (m.id && at && !this.gs.sounded.add(i).readU8() && (closing || now - at >= FLIGHT_MS)) { this.gs.sounded.add(i).writeU8(1); play = true; }
        }
        if (play) vm.evaluate(IMPACT_SOUND);
    }
    clearDice() { this.dice.roll.writeByteArray(new Uint8Array(13)); }
    clearPrompt() {
        const g = this.gs;
        this.soundImpacts(true);
        if (g.displayed.readU8() && this.modal()) this.g.closeMenu();
        g.displayed.writeU8(0);
        g.prompt.writeByteArray(new Uint8Array(49)); g.marks.writeByteArray(new Uint8Array(8)); this.clearDice();
        g.receivedParts.writeU32(0); g.body.writeU8(0); g.labels.writeByteArray(new Uint8Array(8 * 80));
    }
    writeEmptyBallot() { // Ballot{}: no id, deadline 0, no members, timed, no picks
        const b = this.h.ballot;
        b.writeU32(0); b.add(8).writeU64(0); b.add(16).writeU8(0); b.add(17).writeU8(0); b.add(18).writeU8(0);
        for (let i = 0; i < 4; i++) b.add(19 + i).writeS8(-1);
        b.add(24).writeS32(-1); b.add(28).writeS32(-1);
    }
    closeHost() {
        const id = this.ballotId();
        if (id) { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, id, true); this.core.broadcast(25, Array.from(bytes)); }
        this.writeEmptyBallot(); this.gs.marks.writeByteArray(new Uint8Array(8)); this.clearDice();
        this.h.resolving.writeU8(0); this.h.pending.writeS32(-1);
    }
    reset() {
        if (LOCKED_PAGES.includes(this.core.voteSettingsPage())) this.g.closeMenu();
        this.rules.resetRules();
        this.writeEmptyBallot(); this.clearPrompt();
        this.h.pending.writeS32(-1); this.h.resolving.writeU8(0);
        this.core.voteLocalMenu().writeU8(0); this.gs.administrative.writeU8(0); this.gs.lastRemote.writeU32(0);
    }

    // settings pages a guest (or anyone during a run) may not change
    lockControls() {
        const page = this.core.voteSettingsPage(), lobby = this.core.lobby(), guest = !lobby.lobby.equals(0) && !lobby.hosting;
        const partyActive = !!this.core.runState().partyActive.readU8();
        const voting = page === 'MULTIPLAYER SETTINGS' && (guest || partyActive);
        const cheats = guest && page === 'DEATH ROAD CHEATS', road = guest && page === 'ROAD CHOICES';
        const features = page === 'FEATURE SETTINGS' && (guest || partyActive);
        if (!voting && !cheats && !road && !features) return;
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i);
            if (!b.add(0xe4).readPointer().equals(ptr(CHOICE_DEFAULT))) continue;
            const label = this.labelOf(b);
            if ((voting && label === 'FEATURE SETTINGS') || (features && (label === 'PREVIOUS' || label === 'NEXT'))) continue;
            if (!label || label === 'BACK' || label === 'BACK TO GAME' || label.startsWith('Upgrade warning:') || label.startsWith('Steam Cloud:') ||
                label === 'Road Choices' || label === 'REFRESH LOBBY ACCESS') continue;
            this.grey(b);
            b.add(0xe4).writePointer(this.lockedControl);
        }
    }
    grey(b) {
        b.add(0xbe).writeU8(1); // native hit testing and controller navigation skip it
        for (let c = 0; c < 3; c++) { b.add(0x30 + 4 * c).writeFloat(f(0.65)); b.add(0x40 + 4 * c).writeFloat(f(0.34)); }
    }
    decorateChoices() {
        const hosting = this.hosting(), members = hosting ? this.ballotMembers() : this.promptMembers();
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i);
            if (!b.add(0xe4).readPointer().equals(ptr(CHOICE_DEFAULT))) continue;
            if (!this.localVoter(members) || (!hosting && this.promptMode() === Mode.Host)) this.grey(b);
            b.add(0xe4).writePointer(this.choiceButton);
        }
    }

    // a choice button: its clicks (only for a voter) and, when drawn, the dice and the marks on it
    onChoice(b, event) {
        const hosting = this.hosting();
        const canPick = this.localVoter(hosting ? this.ballotMembers() : this.promptMembers()) && (hosting || this.promptMode() !== Mode.Host);
        if (event === 3 && (!canPick || this.h.pending.readS32() >= 0)) return 0;
        const result = this.g.choiceDefault(b, event);
        const current = hosting ? this.ballotId() : this.promptId();
        const roll = this.dice.roll, rollId = roll.readU32();
        if (event === 7 && rollId && (this.dice.test || rollId === current)) {
            const dc = b.add(4).readS32();
            if (dc >= 0 && dc < 8 && roll.add(4 + dc).readU8()) {
                const keep = ptr(0x4d10c0).readByteArray(96);
                this.art.dice(dc, b.add(16).readFloat(), b.add(20).readFloat(), ptr(0x4d14ac).readFloat(),
                    (this.now() - this.dice.started.readU64().toNumber()) >>> 0, roll, this.art.solid());
                ptr(0x4d10c0).writeByteArray(keep);
            }
        }
        const marks = this.marks();
        if (event !== 7 || !marks.id || marks.id !== current) return result;
        const choice = b.add(4).readS32();
        const height = b.add(0x24).readFloat(), width = b.add(0x20).readFloat(), x = b.add(16).readFloat();
        // the native bevel takes four UI pixels on each edge; two paint pixels of clear face stay at it
        const border = f(4 * ptr(0x4d14ac).readFloat());
        const pixel = Math.min(f(f(height * f(0.44)) / 14), f(f(width * f(0.075)) / 14), f(f(height - f(2 * border)) / (PAINT_HEIGHT + 4)));
        if (pixel <= 0) return result;
        const gap = Math.max(1, roundf(f(2 * pixel))), size = f(14 * pixel);
        const left = f(f(f(x - f(width * f(0.5))) + border) + gap);
        let right = f(f(roundf(f(f(x + f(width * f(0.5))) - border)) + 1) - gap); // (the face ends on an inclusive pixel)
        const now = this.now(), y = b.add(20).readFloat();
        const particles = this.art.particles();
        const saved = ptr(0x4d10c0).readByteArray(96);
        for (let i = 3; i >= 0; i--) {
            if (marks.picks[i] !== choice) continue;
            const ink = EXTENTS[i];
            const dest = f(right - f(f(ink.right - f(PAINT_WIDTH * f(0.5))) * pixel));
            right = f(right - f(f((ink.right - ink.left) * pixel) + gap));
            const t = Math.min(1, f(f(now - this.launched(i)) / FLIGHT_MS));
            if (t < 1) {
                const radius = f(f(8 * size) / 23);
                const start = Math.max(f(left + radius), f(dest - f(size * 2)));
                const rise = Math.min(Math.max(f(f(f(f(height * f(0.5)) - border) - gap) - radius), 0), f(size * f(0.65)));
                this.paintSprite(particles + 148, i, f(start + f(f(dest - start) * t)), f(y - f(f(f(4 * t) * f(1 - t)) * rise)), f(size / 23));
            } else {
                const seed = BigInt.asUintN(64, BigInt(i + 1) * 1000003n + BigInt(marks.id) * 7919n + BigInt.asUintN(64, BigInt(choice)) * 31n);
                this.art.tag(particles + 63, i, dest, y, pixel, uint64(seed.toString()), 1);
            }
        }
        ptr(0x4d10c0).writeByteArray(saved);
        return result;
    }
    paintSprite(id, seat, x, y, scale) {
        const c = INKS[seat];
        this.g.moveTo(x, y); this.g.scaleTo(scale); this.g.turnTo(0); this.g.color(c[0], c[1], c[2], 1);
        drawSprite(id, 0);
    }

    get art() { return this.core.modules.VoteArt; }
    // every tick (vote_tick)
    voteTick() {
        const now = this.now();
        if (this.diceTest) { // (tests) a fake roll-off on any open menu, every 4 s
            if (!this.modal() && !this.testOpenAt) this.testOpenAt = now + 8000;
            if (!this.modal() && this.testOpenAt && now > this.testOpenAt) { this.testOpenAt = Infinity; vm.evaluate('dr-extra'); }
            if (this.modal()) {
                this.art.particles(); this.decorateChoices();
                if (!this.dice.roll.readU32() || now - this.dice.started.readU64().toNumber() > 4000) {
                    const r = new Uint8Array(13); r[0] = 1; r[4] = 17; r[5] = 9; r[12] = 0;
                    this.rollMem.writeByteArray(r); this.core.diceStart(this.rollMem);
                }
            }
        }
        const lobby = this.core.lobby(), run = this.core.runState();
        if (lobby.lobby.equals(0) || run.runEnding.readU32()) return;
        this.rules.publish();
        this.lockControls();
        if (!this.core.panelMore().installed.readU8()) return;
        this.soundImpacts();
        if (!lobby.hosting) {
            if (this.gs.displayed.readU8() && this.modal()) this.decorateChoices();
            this.flow.guestTick();
            return;
        }
        if (!this.modal()) {
            this.core.dialogueSeat().writeS32(-1); this.core.voteLocalMenu().writeU8(0); this.gs.administrative.writeU8(0);
            this.closeHost(); return;
        }
        if ((!run.inSharedRun.readU8() && !run.townSession.readU8()) || !run.partyActive.readU8() || this.core.voteLocalMenu().readU8()) { this.closeHost(); return; }
        if (this.h.resolving.readU8()) {
            if (this.num(0x17a0).readS32()) return;
            this.closeHost(); // the previous local handler opened a following text event
        }
        if (!this.ballotId()) this.flow.openHost();
        if (!this.ballotId()) return;
        const b = this.h.ballot.add(17);
        b.writeU8(b.readU8() & this.core.voteMembers() & this.core.livingSeats());
        this.flow.capture();
        this.decorateChoices();
        this.flow.publishMarks();
        this.flow.decide();
    }
}

module.exports = { VoteUi };
