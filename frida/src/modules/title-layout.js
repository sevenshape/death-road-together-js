'use strict';
// The title screen's layout, ported from src/online/party_game.h (title_layout, place_extra_in_menu) and
// src/online/lobby_ui.h (the lobby columns, KICK). Every frame on the title it:
//  - makes the lobby's controls once: four character cards, four name strips, INVITE FRIENDS,
//    OPEN LOBBY, LEAVE LOBBY and EXTRA (in the feature pack's left column when that column is intact);
//  - turns START GAME into GAME MODE (it picks the mode; ready-up starts the run);
//  - on a guest's road between stops hides the main menu and NEW UPDATE;
//  - NEW UPDATE in the bottom-right corner, pulsing gold, while an update waits;
//  - READY UP in a lobby; the cards and action row in the first free band (or anywhere free);
//  - the host's KICK beside a guest's name strip while the mouse is on it.
// The buttons' actions stay native (invite, toggle, leave, the cards' drawing...); KICK is a JS callback
// that asks the core to do the kick (its checks are native).
//
// All float maths is rounded to single precision in the C++ order, so the buttons land on the same
// pixels. DRT_CHECK_TITLE=1 runs the native layout too and compares every button each frame (test).

const log = require('../log');
const win = require('../win32');

const f = Math.fround;
const fabs = Math.abs;
const COLUMN_WIDTH = f(0.21), COLUMN_PITCH = f(0.23);
const columnCenter = (index, count) => f(f(0.5) + f(f(index - f(f(count - 1) * f(0.5))) * COLUMN_PITCH));
const BUTTONS = ptr(0x6ca300), COUNT = ptr(0x6ca2e0), BUTTON_BYTES = 0x150, MAX_BUTTONS = 300;
const NATIVE_BUTTON = 0x47b960; // the stock handler of a plain action button (it calls +0xe8)
const START_GAME = 0x471fe0, START_TOWN = 0x472010;
const GAME_MENU = ['START GAME', 'CONTINUE', 'CUSTOM CHARACTERS', 'UNLOCKS', 'EXTRA', 'OPTIONS', 'EXIT', 'QUIT', 'CREDITS'];

class TitleLayout {
    constructor(core) {
        this.core = core;
        const fn = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
        this.width = fn(0x404e00, 'float', []); this.height = fn(0x404e20, 'float', []);
        this.setW = fn(0x41ca70, 'void', ['pointer', 'float']); this.setH = fn(0x41caf0, 'void', ['pointer', 'float']);
        this.addButton = fn(0x41cb70, 'pointer', ['float', 'float', 'int', 'pointer', 'pointer']);
        this.hovered = fn(0x431460, 'pointer', ['float', 'float']);
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.labels = {};
        this.label = s => this.labels[s] || (this.labels[s] = Memory.allocAnsiString(s)); // kept for good
        this.extraInMenu = false;
        this.base = null; // NEW UPDATE's colours before the pulse
        this.kickSeat = -1; this.kickId = 0;
        this.kick = new NativeCallback(() => {
            try { this.pressKick(); } catch (e) { this.fail('kick', e); }
        }, 'void', [], 'mscdecl');
        this.layoutCallback = new NativeCallback(() => {
            try {
                if (this.check) this.checkAgainstNative(); else this.layout();
            } catch (e) { this.fail('layout', e); }
        }, 'void', [], 'mscdecl');
        this.check = !!win.getEnv('DRT_CHECK_TITLE');
        this.checked = 0; this.differences = 0;
    }

    // KICK pressed: the core checks and does the kick (lobby_ui.h kick_selected)
    pressKick() {
        const seat = this.kickSeat, id = this.kickId;
        this.kickSeat = -1; this.kickId = 0;
        this.core.kick(seat, id);
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`title ${what} failed; the native layout takes over`, e);
        this.core.titleClaim(NULL);
    }
    bind() {}
    // test: DRTC_TEST_KICK=ms (host): from then on the mouse is "on" seat 1's name strip (KICK shows beside
    // it), and 2 s later KICK is pressed
    tick() {
        if (!this.testKickAt || this.failed) return;
        const now = this.now();
        if (now < this.testKickAt || !this.core.lobby().hosting) return;
        const strip = this.titleControl(this.refs.card, 5);
        if (strip && this.testKickStage === 0) {
            this.refs.mouseX.writeS32(Math.round(strip.add(16).readFloat()) - 20);
            this.refs.mouseY.writeS32(Math.round(strip.add(20).readFloat()));
            this.testKickStage = 1; this.testKickPress = now + 2000;
            log.info('test: mouse on seat 1\'s name strip');
        } else if (this.testKickStage === 1 && now >= this.testKickPress) {
            this.testKickStage = 2;
            log.info(`test: pressing KICK (seat ${this.kickSeat})`);
            if (this.kickSeat > 0) this.pressKick();
        }
    }
    begin() {
        const testKick = parseInt(win.getEnv('DRTC_TEST_KICK') || '', 10);
        this.testKickAt = testKick > 0 ? this.now() + testKick : 0; this.testKickStage = 0;
        this.refs = this.core.titleRefs();
        this.core.titleClaim(this.layoutCallback);
        if (this.check) log.info('title layout: checking against the native layout every frame (DRT_CHECK_TITLE)');
    }

    // --- the game's buttons (party_game.h btn / position / title_control / free_area) ---
    count() { return COUNT.readS32(); }
    btn(i) { return BUTTONS.add(BUTTON_BYTES * i); }
    position(b, x, y, w, h) {
        const sw = this.width(), sh = this.height();
        b.add(16).writeFloat(f(sw * x)); b.add(20).writeFloat(f(sh * y));
        this.setW(b, f(sw * w)); this.setH(b, f(sh * h));
    }
    hide(b) { b.add(0xbd).writeU8(1); b.add(24).writeFloat(f(-4 * this.width())); }
    show(b, x, y, w, h) { this.position(b, x, y, w, h); b.add(24).writeFloat(0); b.add(0xbd).writeU8(0); }
    titleControl(callback, tag = -1) {
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i), handler = b.add(0xe4).readPointer();
            if (handler.equals(callback) && (tag < 0 || b.add(4).readS32() === tag)) return b;
            if (handler.equals(ptr(NATIVE_BUTTON)) && b.add(0xe8).readPointer().equals(callback)) return b;
        }
        return null;
    }
    onlineControl(b) {
        const r = this.refs, handler = b.add(0xe4).readPointer(), action = b.add(0xe8).readPointer();
        if (handler.equals(r.card)) return true;
        return handler.equals(ptr(NATIVE_BUTTON)) &&
            (action.equals(r.invite) || action.equals(r.toggle) || action.equals(r.leaveLobby) || action.equals(this.kick) || action.equals(r.kickNative));
    }
    freeArea(x, y, w, h, first = null, second = null, includeOnline = false) {
        const sw = this.width(), sh = this.height();
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i);
            if ((first && b.equals(first)) || (second && b.equals(second)) || (!includeOnline && this.onlineControl(b)) || b.add(0xbd).readU8()) continue;
            if (fabs(f(b.add(16).readFloat() - f(sw * x))) < f(f(b.add(0x20).readFloat() + f(sw * w)) * f(0.5)) &&
                fabs(f(b.add(20).readFloat() - f(sh * y))) < f(f(b.add(0x24).readFloat() + f(sh * h)) * f(0.5))) return false;
        }
        return true;
    }
    actionButton(label, action) {
        if (this.count() >= 299) return null;
        const b = this.addButton(0, 0, 0, this.label(label), ptr(NATIVE_BUTTON));
        b.add(0xe8).writePointer(action); b.add(8).writeS32(128);
        return b;
    }
    labelOf(b) { try { const p = b.add(0xc8).readPointer(); return p.isNull() ? null : p.readCString(); } catch (e) { return null; } }

    // EXTRA in the feature pack's left column, when its three original rows and the destination are intact
    placeExtraInMenu(button) {
        const labels = ['START GAME', 'CUSTOM CHARACTERS', 'UNLOCKS'];
        const rows = [null, null, null];
        const x = f(0.201), y = f(0.541), step = f(0.05225), w = f(0.267), h = f(0.042);
        const sw = this.width(), sh = this.height();
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i), label = this.labelOf(b);
            if (label === null || b.add(0xbd).readU8()) continue;
            for (let j = 0; j < 3; j++) if ((label === labels[j] || (j === 0 && label === 'GAME MODE')) &&
                fabs(f(b.add(16).readFloat() - f(x * sw))) < 1 && fabs(f(b.add(20).readFloat() - f(f(y + f(j * step)) * sh))) < 1 &&
                fabs(f(b.add(32).readFloat() - f(w * sw))) < 1 && fabs(f(b.add(36).readFloat() - f(h * sh))) < 1) rows[j] = b;
        }
        if (!rows[0] || !rows[1] || !rows[2]) return false;
        if (this.freeArea(x, f(y + f(3 * step)), w, h, button)) { this.position(button, x, f(y + f(3 * step)), w, h); return true; }
        for (let j = 0; j < 3; j++) if (!this.freeArea(x, f(y + f(j * step)), w, h, button, rows[j])) return false;
        if (!this.freeArea(x, f(y - step), w, h, button)) return false;
        for (let j = 0; j < 3; j++) this.position(rows[j], x, f(y + f((j - 1) * step)), w, h);
        this.position(button, x, f(y + f(2 * step)), w, h);
        return true;
    }

    layout() {
        const r = this.refs;
        const n = this.count();
        if (n < 2) return;
        for (let j = 0; j < n; j++) {
            const b = this.btn(j), action = b.add(0xe8);
            if (action.readPointer().equals(ptr(START_GAME))) action.writePointer(r.enterRun);
            if (action.readPointer().equals(r.enterRun)) b.add(0xc8).writePointer(this.label('GAME MODE'));
            if (action.readPointer().equals(ptr(START_TOWN))) action.writePointer(r.enterTown);
        }
        if (!this.titleControl(r.leaveLobby)) {
            if (n > 287) return;
            for (let i = 0; i < 8; i++) {
                const label = i < 4 ? r.characterLabels.add(32 * i) : r.nameLabels.add(48 * (i - 4));
                const b = this.addButton(0, 0, i, label, r.card);
                b.add(4).writeS32(i); b.add(8).writeS32(128);
            }
            const actions = [['INVITE FRIENDS', r.invite], ['OPEN LOBBY: OFF', r.toggle], ['LEAVE LOBBY', r.leaveLobby]];
            for (const [label, action] of actions) {
                const b = this.addButton(0, 0, 0, this.label(label), ptr(NATIVE_BUTTON));
                b.add(0xe8).writePointer(action); b.add(8).writeS32(128);
            }
            this.extraInMenu = this.placeExtraInMenu(this.actionButton('EXTRA', r.openExtra));
        }
        const extra = this.titleControl(r.openExtra);
        if (!extra) return;
        const placeFree = b => {
            for (let row = 0; row < 18; row++) for (let c = 0; c < 4; c++) {
                const x = f(f(0.14) + f(c * f(0.24))), y = f(f(0.04) + f(row * f(0.054)));
                if (this.freeArea(x, y, f(0.21), f(0.045), b, null, true)) { this.show(b, x, y, f(0.21), f(0.045)); return; }
            }
        };
        if (!this.extraInMenu) this.hide(extra);
        const lobby = this.core.lobby(), seats = this.core.seats();
        const inLobby = !lobby.lobby.equals(0);
        const guestRoad = inLobby && !lobby.hosting && seats.partyActive;
        if (guestRoad) {
            for (let j = 0; j < n; j++) { const b = this.btn(j), label = this.labelOf(b); if (label !== null && GAME_MENU.includes(label)) this.hide(b); }
            this.hide(extra);
        }
        // NEW UPDATE, pulsing gold, while an update waits
        let update = this.titleControl(r.updateClicked);
        const updateAvailable = this.core.updateAvailable();
        if (updateAvailable && !update && n < 287) update = this.actionButton('NEW UPDATE', r.updateClicked);
        if (update) {
            if (updateAvailable && !guestRoad) {
                this.show(update, f(0.912), f(0.963), f(0.15), f(0.045));
                const t = f(f(this.now() % 1400) / 1400), k = f(f(0.5) - f(f(0.5) * f(Math.cos(f(t * f(6.2831853))))));
                const face = update.add(0x30), shade = update.add(0x40);
                if (!this.base) this.base = { face: [0, 1, 2].map(c => face.add(4 * c).readFloat()), shade: [0, 1, 2].map(c => shade.add(4 * c).readFloat()) };
                const gold = [1, f(0.72), f(0.16)];
                for (let c = 0; c < 3; c++) {
                    const bf = this.base.face[c], bs = this.base.shade[c];
                    face.add(4 * c).writeFloat(f(bf + f(f(f(gold[c] - bf) * k) * f(0.75))));
                    shade.add(4 * c).writeFloat(f(bs + f(f(f(f(gold[c] * f(0.55)) - bs) * k) * f(0.75))));
                }
            } else this.hide(update);
        }
        // READY UP: the fourth action in a lobby (before the run)
        let ready = this.titleControl(r.readyToggle);
        if (inLobby && !ready && n < 287) ready = this.actionButton('READY UP', r.readyToggle);
        if (ready) ready.add(0xc8).writePointer(this.core.readyLabel());
        const actions = [this.titleControl(r.invite), this.titleControl(r.toggle), this.titleControl(r.leaveLobby), ready];
        for (const b of actions) if (b) this.hide(b);
        let offset = 0;
        const band = f(f(3 * COLUMN_PITCH) + COLUMN_WIDTH);
        while (offset < f(0.72) && !this.freeArea(f(0.5), f(f(0.18475) + offset), band, f(0.21))) offset = f(offset + f(0.035));
        const full = offset < f(0.72);
        for (let j = 0; j < 8; j++) {
            const b = this.titleControl(r.card, j);
            if (!b) continue;
            if (full) this.show(b, columnCenter(j % 4, 4), f((j < 4 ? f(0.18425) : f(0.102)) + offset), COLUMN_WIDTH, j < 4 ? f(0.10) : f(0.044));
            else this.hide(b);
        }
        const count = inLobby ? (ready && !seats.partyActive ? 4 : 3) : 2;
        const actionHeight = f(0.045);
        let actionY = f(f(0.267) + offset);
        let rowFits = full;
        if (!rowFits) {
            const rowWidth = f(f((count - 1) * COLUMN_PITCH) + COLUMN_WIDTH);
            for (let row = 0; row < 18; row++) {
                actionY = f(f(0.04) + f(row * f(0.054)));
                if (this.freeArea(f(0.5), actionY, rowWidth, actionHeight, null, null, true)) { rowFits = true; break; }
            }
        }
        for (let i = 0; i < count; i++) {
            if (rowFits) this.show(actions[i], columnCenter(i, count), actionY, COLUMN_WIDTH, actionHeight);
            else placeFree(actions[i]);
        }
        if (!this.extraInMenu && !guestRoad) placeFree(extra);
        this.layoutKick(full, offset, lobby, seats);
    }

    // KICK beside the hovered guest's name strip (the host, before the run)
    layoutKick(full, offset, lobby, seats) {
        const r = this.refs;
        let button = this.titleControl(this.kick);
        const hover = this.hovered(r.mouseX.readS32(), r.mouseY.readS32());
        let slot = -1;
        if (lobby.hosting && full && !seats.partyActive) {
            for (let i = 1; i < 4; i++) { const card = this.titleControl(r.card, 4 + i); if (!hover.isNull() && card && hover.equals(card)) slot = i; }
            if (button && hover.equals(button) && !button.add(0xbd).readU8() && this.kickSeat > 0 &&
                this.core.seatId(this.kickSeat).equals(this.kickId)) slot = this.kickSeat;
        }
        this.kickSeat = slot;
        this.kickId = slot > 0 ? this.core.seatId(slot) : 0;
        if (!this.kickId || (this.kickId.equals && this.kickId.equals(0))) {
            if (button) { button.add(0xbd).writeU8(1); button.add(24).writeFloat(f(-4 * this.width())); }
            return;
        }
        if (!button) button = this.actionButton('KICK', this.kick);
        if (!button) return;
        const kickWidth = f(0.06), nameWidth = f(COLUMN_WIDTH - kickWidth);
        const x = columnCenter(slot, 4), y = f(f(0.102) + offset);
        this.position(this.titleControl(r.card, 4 + slot), f(x - f(kickWidth * f(0.5))), y, nameWidth, f(0.044));
        this.position(button, f(x + f(nameWidth * f(0.5))), y, kickWidth, f(0.044));
        button.add(24).writeFloat(0); button.add(0xbd).writeU8(0);
    }

    // --- DRT_CHECK_TITLE: lay out natively and in JS from the same state; compare every button ---
    snapshot() {
        const n = this.count();
        return { n, bytes: BUTTONS.readByteArray(BUTTON_BYTES * Math.max(n, 1)) };
    }
    restore(s) { BUTTONS.writeByteArray(s.bytes); COUNT.writeS32(s.n); }
    describe(n) {
        const out = [];
        for (let i = 0; i < n; i++) {
            const b = this.btn(i);
            let action = b.add(0xe8).readPointer();
            if (action.equals(this.kick) || action.equals(this.refs.kickNative)) action = 'kick';
            out.push({ i, label: this.labelOf(b), tag: b.add(4).readS32(), x: b.add(16).readFloat(), y: b.add(20).readFloat(),
                off: b.add(24).readFloat(), w: b.add(0x20).readFloat(), h: b.add(0x24).readFloat(), hidden: b.add(0xbd).readU8(),
                disabled: b.add(0xbe).readU8(), handler: String(b.add(0xe4).readPointer()), action: String(action),
                colours: [0x30, 0x34, 0x38, 0x40, 0x44, 0x48].map(o => b.add(o).readFloat()) });
        }
        return out;
    }
    checkAgainstNative() {
        const before = this.snapshot();
        const nativeKick = [this.kickSeat, this.kickId];
        // the native layout knows its own KICK, not this one: show it ours as its own
        for (let i = 0; i < before.n; i++) { const a = this.btn(i).add(0xe8); if (a.readPointer().equals(this.kick)) a.writePointer(this.refs.kickNative); }
        this.core.titleLayoutNative();
        const nativeCount = this.count(), expected = this.describe(nativeCount);
        this.restore(before);
        [this.kickSeat, this.kickId] = nativeKick;
        this.layout();
        const actual = this.describe(this.count());
        this.checked++;
        const problems = [];
        if (this.count() !== nativeCount) problems.push(`button count js ${this.count()} native ${nativeCount}`);
        for (let i = 0; i < Math.min(expected.length, actual.length); i++) {
            const e = expected[i], a = actual[i];
            for (const k of ['label', 'tag', 'x', 'y', 'off', 'w', 'h', 'hidden', 'disabled', 'handler', 'action'])
                if (e[k] !== a[k]) problems.push(`button ${i} (${e.label}) ${k}: js ${a[k]} native ${e[k]}`);
            // (NEW UPDATE's pulse colours depend on the clock, which can tick between the two layouts)
            if (e.label !== 'NEW UPDATE') e.colours.forEach((c, j) => { if (fabs(c - a.colours[j]) > 0.01) problems.push(`button ${i} (${e.label}) colour ${j}: js ${a.colours[j]} native ${c}`); });
        }
        if (problems.length) {
            this.differences++;
            if (this.differences <= 5) log.warn(`title check frame ${this.checked}: ${problems.slice(0, 6).join('; ')}`);
        }
        if (this.checked % 600 === 0) log.info(`title check: ${this.checked} frames compared, ${this.differences} with differences`);
    }
}

module.exports = { TitleLayout, columnCenter };
