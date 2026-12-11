'use strict';
// The title screen's layout, ported from src/online/party_game.h (title_layout, place_extra_in_menu) and
// src/online/lobby_ui.h (the lobby columns, KICK). Every frame on the title it:
//  - makes the lobby's controls once: four character cards, four name strips, INVITE FRIENDS,
//    OPEN LOBBY, LEAVE LOBBY and EXTRA (in the feature pack's left column when that column is intact);
//  - turns START GAME into GAME MODE (it picks the mode; ready-up starts the run);
//  - on a guest's road between stops hides the main menu;
//  - READY UP in a lobby; the cards and action row in the first free band (or anywhere free);
//  - the host's KICK beside a guest's name strip while the mouse is on it.
// The buttons' actions stay native until step 36 (invite, toggle, leave, enter town / run, ready); the
// cards draw through lobby-frame.js; KICK is a JS callback that asks the core to do the kick.
//
// All float maths is rounded to single precision in the C++ order, so the buttons land on the same
// pixels (DRT_CHECK_TITLE compared them with the native layout, every button, before step 32 deleted it).

const log = require('../log');
const win = require('../win32');
const { labelText, label: labelOf, t: i18nText } = require('./i18n');

const f = Math.fround;
const fabs = Math.abs;
const COLUMN_WIDTH = f(0.21), COLUMN_PITCH = f(0.23);
const columnCenter = (index, count) => f(f(0.5) + f(f(index - f(f(count - 1) * f(0.5))) * COLUMN_PITCH));
const BUTTONS = ptr(0x6ca300), COUNT = ptr(0x6ca2e0), BUTTON_BYTES = 0x150, MAX_BUTTONS = 300;
const NATIVE_BUTTON = 0x47b960; // the stock handler of a plain action button (it calls +0xe8)
const START_GAME = 0x471fe0, START_TOWN = 0x472010;
// the alternate title menu's CUSTOM CHARACTERS (.drmod: `cyoa{ do-char-maker }`, whose BACK goes to the game's
// "- SELECT -" page), and the game's own word to-new-char-maker
const DRMOD_CHARACTERS = 0xab30f0, CHARACTER_MAKER = 0x4756e0;
// the maker's BACK: the last screen (0x4749f0), then the main event MAIN_EVENT_DO_SELECT (0x478190): the "- SELECT -"
// page, or the tutorial while it isn't done
const MAKER_BACK = 0x42b360, MAKER_BACK_BYTES = [0x83, 0xec, 0x1c, 0xe8, 0x88, 0x96, 0x04, 0x00], DO_SELECT = 4;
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
        this.label = labelOf; // (in the game's language; kept for good)
        this.extraInMenu = false;
        this.kickSeat = -1; this.kickId = 0;
        this.kick = new NativeCallback(() => {
            try { this.pressKick(); } catch (e) { this.fail('kick', e); }
        }, 'void', [], 'mscdecl');
        const openMaker = fn(CHARACTER_MAKER, 'void', []);
        this.customCharacters = new NativeCallback(() => {
            try {
                const words = this.core.modules.PartyWords;
                if (!words.atTitle()) return;
                words.cleanTitleHistory(); // (so BACK comes to the title)
                openMaker();
            } catch (e) { this.fail('custom characters', e); }
        }, 'void', [], 'mscdecl');
        const lastScreen = fn(0x4749f0, 'void', []), postEvent = fn(0x478190, 'int', ['int']);
        this.makerBack = new NativeCallback(() => {
            try {
                lastScreen();
                if (!this.core.modules.PartyWords.atTitle()) postEvent(DO_SELECT);
            } catch (e) { this.fail('character maker BACK', e); }
        }, 'void', [], 'mscdecl');
        this.layoutCallback = new NativeCallback(() => {
            try {
                this.layout();
            } catch (e) { this.fail('layout', e); }
        }, 'void', [], 'mscdecl');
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
        if (!this.makerBackIn) {
            this.makerBackIn = true;
            const at = ptr(MAKER_BACK), now = new Uint8Array(at.readByteArray(MAKER_BACK_BYTES.length));
            if (MAKER_BACK_BYTES.every((v, i) => v === now[i])) Interceptor.replace(at, this.makerBack);
            else log.warn('title: unexpected code at the character maker BACK; left as it is');
        }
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
    labelOf(b) { try { return labelText(b.add(0xc8).readPointer()); } catch (e) { return null; } } // (English in any language)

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
            if (action.readPointer().equals(ptr(DRMOD_CHARACTERS))) action.writePointer(this.customCharacters);
            // the title's own labels in the game's language (.drmod sets some past the hooks' button function)
            const text = this.labelOf(b);
            if (GAME_MENU.includes(text) && i18nText(text) !== text) b.add(0xc8).writePointer(this.label(text));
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
}

module.exports = { TitleLayout, columnCenter };
