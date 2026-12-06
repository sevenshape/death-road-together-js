'use strict';
// The lobby on the title screen, ported from src/online/party_game.h: the seat cards' callback (a card
// draws its character's head; a click opens the picker for a seat you may edit, or adds / takes away a bot),
// toggle_bot / REMOVE BOT, and party_frame (each frame: a seat's edit in the game's character editor, a
// picked game mode's start, the second step of RESTART RUN, the end of a run back at the title, the
// picker's opening, the cards' labels and the invite / lobby buttons' texts).
//
// The core forwards card / toggle_bot / party_frame here once claimed (drt_frame_claim); the buttons keep
// pointing at the native card function, so the title layout still finds them. The QA title checks: qa-title.js.
// A seat's card also draws its vote tag (lobby_tag) and, on the first, the version and the ready countdown.

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');
const { occupied, isBot, editable } = require('./party-words');
const { applyCharacter, engineValid, IMAGE_BYTES } = require('./characters');
const draw = require('../draw');

const Type = { Activity: 8 }; // protocol.h
const Road = { Unavailable: 0, Driving: 1, Paused: 2 }; // online.cpp RoadState
const EDITOR_SCREEN = 0x4d1270, TURTLE = 0x4d10c0, TURTLE_BYTES = 96, PORTRAIT_RECORD = 255;
const BUTTON_DEFAULT = 0x47acf0;

// party_game.h portable_text, on bytes: up to n-1 of them, anything not plain becomes ?
function portable(bytes, n) {
    let out = '';
    for (let i = 0; i + 1 < n && i < bytes.length && bytes[i]; i++) { const c = bytes[i]; out += (c >= 32 && c <= 126 && c !== 34 && c !== 92 && c !== 36) ? String.fromCharCode(c) : '?'; }
    return out;
}
const upper = s => s.replace(/[a-z]/g, c => c.toUpperCase()); // (uppercase_title_label: a-z only)
// the two labels of a seat's card, as party_frame writes them
function seatLabels(i, nickBytes, name) {
    const nick = portable(nickBytes, 20);
    return { name: upper(`${i ? 'BUDDY' : 'LEADER'} ${i + 1}  ${nick.slice(0, 15)}`).slice(0, 47), character: upper((name || '?').slice(0, 17)) };
}

class LobbyFrame {
    constructor(core) {
        this.core = core;
        const fn = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = {
            button: fn(BUTTON_DEFAULT, 'int', ['pointer', 'int']), record: fn(0x428ae0, 'pointer', ['int']),
            moveTo: fn(0x409ca0, 'void', ['double', 'double']), scale: fn(0x409ce0, 'void', ['double']), drawHead: fn(0x4b6880, 'void', ['pointer']),
            height: fn(0x404e20, 'float', []), openEditor: fn(0x4756e0, 'void', []), editorDraft: fn(0x42c910, 'pointer', []),
            findPick: fn(0x489410, 'pointer', ['int', 'pointer']),
        };
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.sampleAt = 0; this.refreshAt = 0; this.libraryLoaded = false;
        this.text = {}; // the buttons' label strings (the game keeps the pointers)
        for (const t of ['RESUME ROAD', 'PAUSE ROAD', 'INVITE FRIENDS', 'ROAD ROSTER', 'GUEST', 'OPEN LOBBY: ON', 'OPEN LOBBY: OFF']) this.text[t] = Memory.allocAnsiString(t);
        this.turtle = Memory.alloc(TURTLE_BYTES); this.saved = Memory.alloc(IMAGE_BYTES);
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('card', (b, event) => this.card(b, event), 'int', ['pointer', 'int'], 0),
            cb('frame', () => this.frame(), 'void', [], undefined),
            cb('toggle_bot', i => this.toggleBot(i), 'void', ['int'], undefined),
        ];
        core.frameClaim(...this.callbacks); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`lobby ${what} failed`, e);
    }
    bind() {}
    begin() { this.checks = 0; this.checkEvery = Number(win.getEnv('DRT_CHECK_PARTY')) || 0; this.noModeApply = !!win.getEnv('DRTC_TEST_NO_MODE_APPLY'); }
    tick() {}

    get words() { return this.core.modules.PartyWords; }
    get picker() { return this.core.modules.Picker; }
    get chars() { return this.core.modules.Characters; }
    get layout() { return this.core.modules.TitleLayout; }
    get refs() { return this._refs || (this._refs = this.core.frameRefs()); }
    get titleRefs() { return this._titleRefs || (this._titleRefs = this.core.titleRefs()); }
    get run() { return this._run || (this._run = this.core.runState()); }
    seatCharacter(i) { return this.picker.seatCharacter(i); }

    // --- bots ---------------------------------------------------------------------------------------------
    clearSeat(i) { this.words.seatPtr(i).writeByteArray(new Array(this.words.refs.seatBytes).fill(0)); }
    toggleBot(i) {
        const p = this.words.picture();
        if (i < 1 || i > 3 || occupied(p, i) || (p.lobby !== 0n && !p.hosting) || p.partyActive) return;
        const bot = isBot(p, i);
        this.clearSeat(i);
        if (!bot) this.seatCharacter(i).writeByteArray(Array.from(this.picker.roll()));
        if (p.hosting) this.core.pushRoster();
    }
    removeBot(i) {
        const p = this.words.picture();
        if (isBot(p, i) && (p.lobby === 0n || p.hosting) && !p.partyActive) { this.clearSeat(i); if (p.hosting) this.core.pushRoster(); }
    }

    // --- a seat's card (the game's button callback) ---------------------------------------------------------
    card(b, event) {
        const tag = b.add(4).readS32();
        if (tag < 0 || tag >= 8) return 0;
        const i = tag % 4;
        if (event === 3) {
            this.g.button(b, event);
            if (editable(this.words.picture(), i)) this.refs.pickerPending.writeS32(i);
            else this.toggleBot(i);
            return 1;
        }
        if (event === 7 && tag < 4) {
            const p = this.words.picture();
            if (occupied(p, i)) {
                const c = this.picker.read(this.seatCharacter(i));
                if (c[0] && engineValid(c, this.chars.env())) this.drawCard(b, c, i);
                this.lobbyTag(b, i, p); // your vote tag, on the right of your card
            }
        }
        return this.g.button(b, event);
    }
    // a seat's vote tag on its card: right end, vertically centred, the same shape every time; faded until that
    // player is ready (in a lobby). The first card also draws the version (at the title) and the countdown.
    lobbyTag(card, seat, p) {
        if (seat < 0 || seat > 3) return;
        if (seat === 0 && this.words.atTitle()) this.versionLabel();
        const art = this.core.modules.VoteArt, ready = this.core.modules.ReadyUp;
        if (!art.particles()) return;
        const x = card.add(0x10).readFloat(), y = card.add(0x14).readFloat(), w = card.add(0x20).readFloat(), h = card.add(0x24).readFloat();
        const pixel = Math.max(1, Math.floor(Math.fround(h / 26)));
        const fade = p.lobby !== 0n && !ready.logic.isReady(seat) ? Math.fround(0.35) : 1;
        draw.keepTurtle(() => {
            art.tag(art.solid(), seat, Math.fround(Math.fround(x + Math.fround(w * 0.5)) - Math.fround(11 * pixel)), Math.fround(y - Math.fround(2 * pixel)), pixel,
                uint64((BigInt(seat + 1) * 1000003n + 4242n).toString()), fade);
            if (seat === 0) ready.draw(ready.logic.seconds);
        });
    }
    // "v<installed>  p<protocol>", small, top left
    versionLabel() {
        const text = this.versionText || (this.versionText = Memory.allocAnsiString(`v${(this.core.modules.Update && this.core.modules.Update.installed) || '?'}  p${this.core.progress().version.readCString()}`));
        const native = draw.NATIVE_SCALE.readFloat(), scale = Math.fround(native * Math.fround(0.6));
        draw.keepTurtle(() => {
            draw.setPosition(0, 0, scale);
            const width = draw.g.textWidth(draw.FONT, text); // (drawn centred; this is its width)
            draw.setPosition(Math.fround(Math.fround(width * 0.5) + Math.fround(3 * native)), Math.fround(5 * native), scale);
            draw.g.color(Math.fround(0.8), Math.fround(0.8), Math.fround(0.8), Math.fround(0.7));
            draw.g.text(text, 0);
        });
    }
    drawCard(b, c, seat) {
        const x = b.add(0x10).readFloat(), y = b.add(0x14).readFloat(), height = this.g.height() * 0.1;
        this.drawHead(c, seat, x, y - height * 0.17, height / 35);
        this.g.moveTo(x, y + height * 0.25); // (the button draws its name after this, below the portrait)
    }
    // the head renderer takes a roster character: borrow entry 255 for the draw and put it back after
    drawHead(c, seat, x, y, scale) {
        const portrait = this.g.record(PORTRAIT_RECORD), turtle = ptr(TURTLE);
        Memory.copy(this.saved, portrait, IMAGE_BYTES);
        const image = new Uint8Array(IMAGE_BYTES);
        applyCharacter(image, c, false, this.chars.env());
        const dv = new DataView(image.buffer);
        for (let o = 268; o <= 280; o += 4) dv.setFloat32(o, 1, true);
        portrait.writeByteArray(image.buffer);
        Memory.copy(this.turtle, turtle, TURTLE_BYTES);
        this.g.moveTo(x, y); this.g.scale(scale);
        const checking = !!this.refs.checkPortraitDraws.readU8(), before = checking ? this.spriteCount() : 0;
        this.g.drawHead(portrait);
        if (checking && this.spriteCount() >= before + 2) this.refs.drawnPortraits.writeU32((this.refs.drawnPortraits.readU32() | (1 << seat)) >>> 0);
        Memory.copy(portrait, this.saved, IMAGE_BYTES);
        Memory.copy(turtle, this.turtle, TURTLE_BYTES);
    }
    spriteCount() { // each atlas has 16 draw batches
        let n = 0;
        for (let atlas = 0; atlas < 16; atlas++) for (let group = 0; group < 16; group++) n += ptr(0x50c020 + atlas * 0x1e4 + group * 0x1c + 0x24).readS32();
        return n;
    }

    // --- the title's frame ----------------------------------------------------------------------------------
    loadLobbyDraft() {
        const pick = this.picker.refs, draft = this.g.editorDraft();
        this.picker.apply(draft, this.picker.read(pick.editSource), true);
        ptr(0x71e248).writeS32(1);
        ptr(0x71e0f4).writePointer(this.g.findPick(0, draft.add(68)));
        ptr(0x71e0f0).writePointer(this.g.findPick(1, draft.add(108)));
        this.words.refs.draftSeat.writeS32(pick.editPending.readS32());
        pick.editPending.writeS32(-1);
    }
    frame() {
        const w = this.words, pick = this.picker.refs, r = this.refs, run = this.run, now = this.now();
        this.core.modules.QaTitle.townCheck();
        const l = this.core.lobby(), lobby = !l.lobby.equals(0), hosting = l.hosting;
        if (this.picker.rs('prepared').readU8() && !this.picker.rs('lobby').readU64().equals(l.lobby)) this.picker.restore();
        const editing = pick.editPending.readS32();
        if (editing >= 0 && w.atTitle()) {
            if (!editable(w.picture(), editing)) { pick.editPending.writeS32(-1); return; }
            w.cleanTitleHistory();
            this.g.openEditor();
            if (w.g.screen() === EDITOR_SCREEN) this.loadLobbyDraft();
            return;
        }
        if (editing >= 0 && w.g.screen() === EDITOR_SCREEN) this.loadLobbyDraft();
        const modeAt = w.refs.modeStartAt.readU64().toNumber();
        if (modeAt && now >= modeAt) {
            w.refs.modeStartAt.writeU64(0);
            if ((!lobby || hosting) && w.atTitle()) { vm.evaluate('dr-close'); w.enterRunNative(); }
        }
        // RESTART RUN, second step: past the game's start screen (New Game > slot > start), in the same save slot
        const restartAt = r.restartStartAt.readU64().toNumber();
        if (restartAt && now >= restartAt) {
            r.restartStartAt.writeU64(0);
            // (the mode's own settings first: the game's setup screen would do this, and it's skipped here)
            if ((hosting || !lobby) && !w.atTitle()) { if (!this.noModeApply) vm.evaluate('gamemode_applyword execute'); vm.evaluate('cyoa{ start-the-actual-game-here }'); }
        }
        const active = () => !!run.partyActive.readU8();
        if (!w.atTitle()) {
            if (active()) r.leftTitle.writeU8(1);
            if (hosting && active() && now - this.sampleAt > 1000) { this.sampleAt = now; vm.evaluate('dr-sample-unlocks'); }
            return;
        }
        this.picker.restore();
        pick.inLobbyPicker.writeU8(0);
        if (active() && r.leftTitle.readU8() && (!lobby || hosting)) { // the run is over: back in the lobby
            if (hosting) vm.evaluate('dr-sample-unlocks');
            run.partyActive.writeU8(0); run.townSession.writeU8(0); run.inSharedRun.writeU8(0); r.leftTitle.writeU8(0);
            this.core.resetRunNavigation();
            if (hosting) { this.core.broadcast(Type.Activity, [0]); this.core.joinable(1); }
        }
        if (!active()) w.refs.progressBaseline.writeByteArray(new Array(128 * 4).fill(0xff));
        if (!this.libraryLoaded) { this.libraryLoaded = true; vm.evaluate('gstats{ load } filesave{ load-custchars }'); }
        this.core.titleLayout();
        if (r.restartRequested.readU8()) {
            if (!hosting || !lobby) { r.restartRequested.writeU8(0); r.restartAt.writeU64(0); }
            else if (!active()) {
                const at = r.restartAt.readU64().toNumber();
                if (!at) r.restartAt.writeU64(uint64(now + 1500));
                else if (now >= at) {
                    r.restartAt.writeU64(0); r.restartRequested.writeU8(0);
                    this.core.log('Restarting the run.');
                    w.enterRunNative();
                    r.restartStartAt.writeU64(uint64(now + 800)); // (second step above: past New Game / slot)
                }
            }
        }
        const seat = r.pickerPending.readS32();
        if (seat >= 0) {
            r.pickerPending.writeS32(-1);
            if (editable(w.picture(), seat)) {
                w.cleanTitleHistory();
                pick.inLobbyPicker.writeU8(1); w.refs.selectedSeat.writeS32(seat); vm.evaluate('dr-party-picker');
                return;
            }
        }
        this.core.modules.QaTitle.titleCheck();
        if (now - this.refreshAt < 100) return;
        this.refreshAt = now;
        this.refreshLabels();
        this.buttonLabels(l);
    }

    nickBytes(p, i) {
        if (occupied(p, i)) {
            const s = this.core.persona(this.words.seatPtr(i).readU64()), out = [];
            for (let k = 0; k < 19; k++) { const c = s.add(k).readU8(); if (!c) break; out.push(c); }
            return out;
        }
        return Array.from(isBot(p, i) ? 'BOT' : 'EMPTY', ch => ch.charCodeAt(0));
    }
    refreshLabels() {
        const t = this.titleRefs, p = this.words.picture();
        for (let i = 0; i < 4; i++) {
            const labels = seatLabels(i, this.nickBytes(p, i), this.seatCharacter(i).readCString());
            t.nameLabels.add(48 * i).writeAnsiString(labels.name);
            t.characterLabels.add(32 * i).writeAnsiString(labels.character);
        }
        if (this.checkEvery && ++this.checks % 10 === 0) this.checkLabels();
    }
    // DRT_CHECK_PARTY: the native label refresh writes the same bytes
    checkLabels() {
        const t = this.titleRefs, js = t.nameLabels.readByteArray(4 * 48), jc = t.characterLabels.readByteArray(4 * 32);
        this.core.titleLabelsNative();
        const same = (a, b) => { const x = new Uint8Array(a), y = new Uint8Array(b); for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return k; return -1; };
        const dn = same(js, t.nameLabels.readByteArray(4 * 48)), dc = same(jc, t.characterLabels.readByteArray(4 * 32));
        log.info(`lobby label check: ${dn < 0 && dc < 0 ? '0 differ' : `differ (names at ${dn}, characters at ${dc}): ${t.nameLabels.readCString()}`}`);
    }
    buttonLabels(l) {
        const lay = this.layout, t = this.titleRefs, run = this.run, guestOnRoad = !!run.guestOnRoad.readU8();
        if (!lay) return;
        const invite = lay.titleControl(t.invite);
        if (invite) {
            if (guestOnRoad && !l.hosting) {
                const road = run.roadState.readU8();
                invite.add(0xc8).writePointer(this.text[road === Road.Paused ? 'RESUME ROAD' : 'PAUSE ROAD']);
                invite.add(0xbe).writeU8(road === Road.Unavailable ? 1 : 0);
            } else { invite.add(0xc8).writePointer(this.text['INVITE FRIENDS']); invite.add(0xbe).writeU8(0); }
        }
        const toggle = lay.titleControl(t.toggle);
        if (toggle) toggle.add(0xc8).writePointer(this.text[guestOnRoad ? 'ROAD ROSTER' : !l.lobby.equals(0) && !l.hosting ? 'GUEST' : l.openLobby ? 'OPEN LOBBY: ON' : 'OPEN LOBBY: OFF']);
    }
}

module.exports = { LobbyFrame, seatLabels, portable, Type, Road };
