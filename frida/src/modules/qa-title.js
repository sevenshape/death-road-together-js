'use strict';
// The developer's QA title test, ported from src/online/title_check.h and party_game.h's QA words. Only
// with DRTC_RARE_QA_FILE (Launch Online.ps1 -TitleTest / -SmokeTest): the script words dr-qa-title (arm the
// title test), dr-qa-seats (three fake guests), dr-qa-foreign (a guest's rare made into a game character)
// and dr-qa-content (the cosmetics checks). Armed, the title test checks the lobby's cards, labels and hit
// testing, then walks the game: the Character Maker with the picked survivor, town and back (Escape, the
// pause menu's QUIT), a card's picker, a new run whose setup tabs show the lobby's survivors (and a rare
// one's ability), EXTRA > MODS (> CHEATS). The result goes to online-title-passed.txt or
// online-smoke-failed.txt in the save folder. LobbyFrame calls townCheck() / titleCheck() each title frame.

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');
const { engineValid, CHAR_BYTES, IMAGE_BYTES } = require('./characters');

const O = { name: 0, perk: 40, trait: 80, female: 120, parts: 122, special: 129, specialHead: 130, headLarge: 132 };
const PARTS0 = 0xbe; // a game character's first body part (characters.js PARTS[0])
const COUNT = ptr(0x6ca2e0), BUTTONS = ptr(0x6ca300), BUTTON_BYTES = 0x150;
const TEAM = ptr(0x9e2250), SOLO_START = ptr(0xa3f6b4);
const S = { Mission: 0x4d1400, Picker1: 0x4d1354, Picker2: 0x4d1344, Editor: 0x4d1270, Pause: 0x4d14ec, PauseMenu: 0x4d14bc };
const cstr = p => (p.isNull() ? null : p.readCString());
const bytesEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const text = (c, at, n) => { let s = ''; for (let i = 0; i < n && c[at + i]; i++) s += String.fromCharCode(c[at + i]); return s; };
// party_game.h portable_text into n bytes
function portableInto(c, at, n, s) {
    for (let i = 0; i < n; i++) c[at + i] = 0;
    for (let i = 0; i + 1 < n && i < s.length; i++) { const k = s.charCodeAt(i); c[at + i] = (k >= 32 && k <= 126 && k !== 34 && k !== 92 && k !== 36) ? k : 63; }
}

class QaTitle {
    constructor(core) {
        this.core = core;
        this.on = !!win.getEnv('DRTC_RARE_QA_FILE');
        const fn = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = {
            screen: fn(0x4069e0, 'int', []), inMission: fn(0x45bdf0, 'pointer', ['int']), record: fn(0x428ae0, 'pointer', ['int']),
            custom: fn(0x428bd0, 'pointer', ['int']), initSlot: fn(0x42c6b0, 'void', ['int']), newCharacter: fn(0x429a10, 'int', []),
            hit: fn(0x431460, 'pointer', ['float', 'float']), leaveEditor: fn(0x4749f0, 'void', []), setupTab: fn(0x478f10, 'int', ['int']),
            popInt: fn(0x425560, 'int', ['pointer']), pushInt: fn(0x424b00, 'void', ['pointer', 'int']),
        };
        this.pending = false; this.phase = 0; this.phaseAt = 0; this.frames = 0; this.labelsAt = 0;
    }
    get words() { return this.core.modules.PartyWords; }
    get picker() { return this.core.modules.Picker; }
    get chars() { return this.core.modules.Characters; }
    get layout() { return this.core.modules.TitleLayout; }
    get lobbyFrame() { return this.core.modules.LobbyFrame; }
    now() { return this.core.modules.LobbyFrame.now(); }

    bind() {
        if (!this.on) return;
        const safely = (what, f) => (...a) => { try { f(...a); } catch (e) { log.error(`QA ${what} failed`, e); } };
        vm.define('dr-qa-title', safely('title', () => { this.pending = true; }));
        vm.define('dr-qa-seats', safely('seats', () => this.qaSeats()));
        vm.define('dr-qa-foreign', safely('foreign', p => this.foreign(p)));
        vm.define('dr-qa-content', safely('content', p => this.content(p)));
    }
    // The feature pack runs the QA file while the game starts. When the core started only at the first frame
    // (the Gadget's script came after the VM's first boot), that run found none of our words: run it again
    // once, now that they are there.
    begin() { this.rerun = this.on && this.core.startedAt === 'first frame'; }
    tick() {
        if (!this.rerun) return;
        this.rerun = false;
        const path = win.getEnv('DRTC_RARE_QA_FILE');
        try { log.info(`QA: running ${path} again (the core started after it ran)`); vm.evaluate(File.readAllText(path)); } catch (e) { log.error('QA file rerun failed', e); }
    }

    // --- the seats --------------------------------------------------------------------------------------
    seat(i) { return this.words.seatPtr(i); }
    character(i) { return new Uint8Array(this.seat(i).add(this.words.refs.characterOffset).readByteArray(CHAR_BYTES)); }
    setCharacter(i, c) { this.seat(i).add(this.words.refs.characterOffset).writeByteArray(Array.from(c)); }
    clearSeat(i) { this.seat(i).writeByteArray(new Array(this.words.refs.seatBytes).fill(0)); }
    rename(i, name) { const c = this.character(i); portableInto(c, O.name, 40, name); this.setCharacter(i, c); }
    describe(p, rare) { const out = Memory.alloc(CHAR_BYTES); this.chars.describeInto(p, rare, out); return new Uint8Array(out.readByteArray(CHAR_BYTES)); }
    valid(c) { return engineValid(c, this.chars.env()); }
    rares() {
        if (this._rares !== undefined) return this._rares;
        const m = Process.findModuleByName('dr_rare_unlocks.dll');
        const at = n => (m ? m.findExportByName(n) : null);
        const count = at('dr_party_rare_count'), entry = at('dr_party_rare');
        return (this._rares = count && entry ? { count: new NativeFunction(count, 'int', [], 'mscdecl'), at: new NativeFunction(entry, 'pointer', ['int'], 'mscdecl') } : null);
    }
    wrestler() {
        const r = this.rares();
        if (!r) return null;
        for (let i = 0, n = r.count(); i < n; i++) { const e = r.at(i); if (!e.isNull() && e.add(28).readCString() === 'Wrestler') return e; }
        return null;
    }
    qaSeats() {
        const p = this.words.picture();
        if (p.lobby !== 0n || p.busy) return;
        for (let i = 1; i < 4; i++) {
            this.clearSeat(i);
            this.seat(i).writeU64(uint64('76561198000000010').add(i));
            if (i !== 3) this.setCharacter(i, this.picker.roll());
        }
    }
    foreign(vmPtr) {
        const c = this.character(0); portableInto(c, O.name, 40, 'Guest Wrestler');
        const id = this.g.newCharacter();
        if (id > 0) this.chars.applyTo(this.g.record(id), c, true);
        this.g.pushInt(vmPtr, id);
    }
    content(vmPtr) {
        const cat = this.chars.catalog;
        let ok = cat.ready;
        const sample = this.picker.roll();
        ok = ok && sample[O.name] !== 0 && this.valid(sample);
        let bad = sample.slice(); bad[O.parts] = cat.parts[sample[O.female]][0] & 0xff; ok = ok && !this.valid(bad);
        bad = sample.slice(); bad[O.parts] = (cat.parts[sample[O.female]][0] - 1) & 0xff; ok = ok && this.valid(bad);
        bad = sample.slice(); bad[O.specialHead] = 255; ok = ok && !this.valid(bad);
        const slot = this.g.custom(253), image = slot.readByteArray(IMAGE_BYTES);
        this.g.initSlot(253);
        slot.add(PARTS0).writeU16(0x7fff); ok = ok && !this.valid(this.describe(this.g.custom(253), false));
        slot.add(PARTS0).writeU16(256 + sample[O.parts]); ok = ok && !this.valid(this.describe(this.g.custom(253), false));
        slot.writeByteArray(image);
        // a large head on a normal body keeps its mode through serialization
        const big = sample.slice(); big[O.specialHead] = 1; big[O.headLarge] = 1;
        if (this.valid(big)) {
            const tmp = Memory.alloc(IMAGE_BYTES);
            this.chars.applyTo(tmp, big, false);
            const copy = this.describe(tmp, false);
            ok = ok && this.valid(copy) && copy[O.headLarge] === 1 && copy[O.specialHead] === 1;
        } else ok = false;
        this.g.pushInt(vmPtr, ok ? 1 : 0);
    }

    // --- the game's buttons -----------------------------------------------------------------------------
    btn(i) { return BUTTONS.add(BUTTON_BYTES * i); }
    button(label) {
        for (let i = 0, n = COUNT.readS32(); i < n; i++) { const b = this.btn(i); if (cstr(b.add(0xc8).readPointer()) === label) return b; }
        return null;
    }
    click(b) { if (!b) return; const h = b.add(0xe4).readPointer(); if (!h.isNull()) new NativeFunction(h, 'int', ['pointer', 'int'], 'mscdecl')(b, 3); }
    control(handler, tag = -1) { return this.layout.titleControl(handler, tag); }
    voteNum(offset) { return ptr(0x433c82).readPointer().add(offset).readS32(); }
    choiceReady(b) { return b && !b.add(0xbe).readU8() && this.voteNum(0x13e8) >= this.voteNum(0x13ec); }
    pressEscape() {
        const push = new NativeFunction(Process.getModuleByName('SDL2.dll').getExportByName('SDL_PushEvent'), 'int', ['pointer'], 'mscdecl');
        const e = Memory.alloc(56);
        e.writeU32(0x300); e.add(12).writeU8(1); e.add(16).writeU32(41); e.add(20).writeU32(27);
        if (push(e) !== 1) return false;
        e.writeU32(0x301); e.add(12).writeU8(0);
        return push(e) === 1;
    }
    result(valid, message) {
        const dir = this.core.saveDir;
        try { File.writeAllText(`${dir}\\${valid ? 'online-title-passed.txt' : 'online-smoke-failed.txt'}`, message); } catch (e) { log.error('QA result not written', e); }
        log.info(`QA title test: ${message}`);
        this.phase = 0;
    }
    setPhase(n) { this.phase = n; this.phaseAt = this.now(); }
    atTitle() { return this.words.atTitle(); }
    enterTown() { new NativeFunction(this.layout.refs.enterTown, 'void', [], 'mscdecl')(); }

    // --- qa_town_check: the walk, one step a frame once its screen is there --------------------------------
    townCheck() {
        if (!this.phase) return;
        const current = this.g.screen(), age = this.now() - this.phaseAt;
        if (age > 14000) {
            const team = [0, 1, 2, 3].map(i => TEAM.add(4 * i).readS32());
            let msg = `Title/restart test timed out at phase ${this.phase}, native state ${(current >>> 0).toString(16)}, setup ${this.picker.rs('prepared').readU8()}, team ${team.join('/')}`;
            for (let i = 0, n = COUNT.readS32(); i < n && i < 24 && msg.length < 580; i++) { const l = cstr(this.btn(i).add(0xc8).readPointer()); if (l !== null) msg += ` [${l.slice(0, 48)}]`; }
            this.result(false, msg); return;
        }
        if (age < 220) return;
        const mission = current === S.Mission && !this.g.inMission(0).isNull();
        const r = this.layout.refs, run = this.picker;
        let b;
        switch (this.phase) {
        case 1:
            if (current === S.Picker1 || current === S.Picker2) {
                if ((b = this.button('EDIT IN CHARACTER MAKER'))) this.click(b);
                if (run.refs.editPending.readS32() >= 0 || this.words.refs.draftSeat.readS32() === 0) this.setPhase(2);
            } else if (current === S.Editor) this.setPhase(2);
            break;
        case 2:
            if (current === S.Editor && this.words.refs.draftSeat.readS32() === 0) {
                const draft = this.describe(this.g.custom(1), false), pick = this.character(0);
                if (text(draft, O.name, 40) !== text(pick, O.name, 40) || text(draft, O.perk, 40) !== text(pick, O.perk, 40) ||
                    text(draft, O.trait, 40) !== text(pick, O.trait, 40) || !bytesEqual(draft.slice(O.parts, O.parts + 7), pick.slice(O.parts, O.parts + 7))) {
                    this.result(false, 'Character Maker did not load the picked survivor'); break;
                }
                this.setPhase(3); this.g.leaveEditor();
            }
            break;
        case 3: if (this.atTitle()) { this.setPhase(4); this.enterTown(); } break;
        case 4: if (mission) { this.setPhase(5); if (!this.pressEscape()) this.result(false, 'Failed to queue Escape through SDL'); } break;
        case 5:
            if (current === S.Pause && ptr(0x87b164).readS32() === 0x4b4640) {
                const resume = ptr(0x86c824).readPointer();
                for (let i = 0, n = COUNT.readS32(); !resume.isNull() && i < n; i++) {
                    b = this.btn(i);
                    if (b.add(0xfc).readS32() === ptr(0x86c884).readS32() && b.add(16).readFloat() > resume.add(16).readFloat() &&
                        b.add(20).readFloat() === resume.add(20).readFloat()) { this.setPhase(6); this.click(b); break; }
                }
            }
            break;
        case 6: if (current === S.PauseMenu && this.button('QUIT')) { this.setPhase(7); vm.evaluate('quit-to-title'); } break;
        case 7: if (this.atTitle()) { this.setPhase(8); this.enterTown(); } break;
        case 8: if (mission) { this.setPhase(9); vm.evaluate('quit-to-title'); } break;
        case 9: if (this.atTitle() && (b = this.control(r.card, 0))) { this.setPhase(10); this.click(b); } break;
        case 10: if ((current === S.Picker1 || current === S.Picker2) && this.button('ROLL RANDOM')) { this.setPhase(11); vm.evaluate('quit-to-title'); } break;
        case 11:
            if (this.atTitle() && this.button('START GAME')) {
                this.qaSeats();
                this.clearSeat(3);
                this.rename(2, 'Lobby QA Third');
                const w = this.wrestler();
                if (w) this.setCharacter(1, this.describe(w, true));
                vm.evaluate('gstats{ 1 to tutorial-done save } 1 saveslot! filesave{ delete-game } 0 to dr-car-enabled');
                this.setPhase(12); this.click(this.button('START GAME'));
            }
            break;
        case 12: if (this.button('empty')) this.setPhase(13); else this.click(this.button('New Game')); break;
        case 13: if (this.button('Start')) this.setPhase(14); else this.click(this.button('empty')); break;
        case 14:
            if (this.button('Start')) {
                if (!run.rs('prepared').readU8() || !this.button('Lobby QA Survivor')) { this.result(false, 'Leader tab did not display the lobby survivor'); break; }
                this.g.setupTab(1);
                this.setPhase(15);
            }
            break;
        case 15:
            if ((b = this.button('Start'))) {
                if (!this.button('Wrestler') || SOLO_START.readS32()) { this.result(false, 'Buddy tab did not display the selected rare survivor'); break; }
                this.setPhase(16); this.click(b);
            }
            break;
        case 16: {
            const team = [0, 1, 2].map(i => TEAM.add(4 * i).readS32());
            if (run.rs('prepared').readU8() || !team[0] || !team[1] || !team[2] || !this.button('HIT THE ROAD')) break;
            const [leader, buddy, third] = team.map(id => this.g.record(id));
            if (leader.add(28).readCString() !== 'Lobby QA Survivor' || buddy.add(28).readCString() !== 'Wrestler' ||
                third.add(28).readCString() !== 'Lobby QA Third' || buddy.add(0xd2).readU16() !== this.character(1)[O.special] ||
                buddy.add(732).readPointer().isNull()) {
                this.result(false, 'The new run did not keep the setup survivors and the rare ability'); break;
            }
            if (this.button('BRING PURRMZ (ADDON)')) { this.result(false, 'The current main mod still offers Purrmz at the start'); break; }
            this.setPhase(17); vm.evaluate('quit-to-title');
            break;
        }
        case 17:
            if (this.atTitle() && (b = this.control(r.openExtra))) {
                if (b.add(0xbd).readU8() || !this.g.hit(b.add(16).readFloat(), b.add(20).readFloat()).equals(b)) { this.result(false, 'EXTRA was hidden or covered'); break; }
                this.setPhase(18); this.click(b);
            }
            break;
        case 18:
            if (!this.atTitle() && this.choiceReady(this.button('MODS')) && this.button('JOIN DISCORD') && this.button('INFO / CREDITS') && this.button('BACK')) {
                const maker = win.getEnv('DRTC_QA_EXTRA_BUILDER');
                if (maker) {
                    const enabled = maker === '1';
                    if (enabled !== !!this.button('MAP MAKER') || enabled !== !!this.button('TILESET MAKER')) { this.result(false, 'Map Maker or Tileset Maker differs from the installed feature selection'); break; }
                }
                this.setPhase(19); this.click(this.button('MODS'));
            }
            break;
        case 19:
            if (this.button('BACK TO GAME')) {
                const expected = win.getEnv('DRTC_QA_EXTRA_CHEATS'), cheats = !expected || expected !== '0';
                if (cheats !== !!this.button('CHEATS')) { this.result(false, 'Cheats entry differs from installed selection'); break; }
                if (this.button('STEAM LOBBY')) { this.result(false, 'Retired Steam Lobby menu visible'); break; }
                if (!cheats) { this.result(true, 'PASS: EXTRA > MODS > no optional menus'); break; }
                const next = this.button('CHEATS');
                if (this.choiceReady(next)) { this.setPhase(20); this.click(next); }
            }
            break;
        case 20:
            if (this.button('Spawn Resources / Weapons') && this.button('Road Choices')) {
                this.result(true, win.getEnv('DRTC_QA_EXTRA_CHEATS') ? 'PASS: EXTRA > MODS > CHEATS' :
                    'PASS: EXTRA > MODS > CHEATS, Character Maker, native Settings, two Unlocks visits, lobby previews and three matching starting survivors with rare ability');
            }
            break;
        }
    }

    // --- title_check: the lobby's cards on the title, then the walk above ----------------------------------
    titleCheck() {
        if (!this.pending) return;
        if (win.getEnv('DRTC_QA_EXTRA_CHEATS')) { this.pending = false; this.setPhase(17); return; }
        const f = this.lobbyFrame.refs, r = this.layout.refs, t = this.lobbyFrame.titleRefs;
        if (!this.frames) {
            this.setCharacter(0, this.picker.roll());
            this.qaSeats();
            this.clearSeat(3);
            const w = this.wrestler();
            if (!w) { this.pending = false; this.result(false, 'Title QA did not seed the rare portrait'); return; }
            this.setCharacter(2, this.describe(w, true));
            f.checkPortraitDraws.writeU8(1);
            f.drawnPortraits.writeU32(0);
            this.labelsAt = this.now();
        }
        if (++this.frames < 20 || this.now() - this.labelsAt < 250) return;
        f.checkPortraitDraws.writeU8(0);
        this.pending = false;
        const invite = this.control(r.invite);
        let valid = !!this.control(r.openExtra) && !this.button('STEAM LOBBY') && !!this.button('OPTIONS') && !!invite;
        const characterLabel = i => t.characterLabels.add(32 * i).readCString(), nameLabel = i => t.nameLabels.add(48 * i).readCString();
        for (let i = 0; valid && i < 4; i++) {
            const b = this.control(r.card, i), name = this.control(r.card, 4 + i);
            valid = !!b && !!name && b.add(0xe4).readPointer().equals(r.card) && b.add(4).readS32() === i &&
                b.add(20).readFloat() > name.add(20).readFloat() && characterLabel(i).length > 0 &&
                this.g.hit(b.add(16).readFloat(), b.add(20).readFloat()).equals(b);
            if (!valid) break;
            const topGap = (b.add(20).readFloat() - b.add(0x24).readFloat() * 0.5) - (name.add(20).readFloat() + name.add(0x24).readFloat() * 0.5);
            const bottomGap = (invite.add(20).readFloat() - invite.add(0x24).readFloat() * 0.5) - (b.add(20).readFloat() + b.add(0x24).readFloat() * 0.5);
            const gapError = Math.fround(Math.fround(topGap) - Math.fround(bottomGap));
            valid = topGap > 0 && bottomGap > 0 && gapError > -0.25 && gapError < 0.25;
        }
        const leave = this.control(r.leaveLobby), lobby = this.words.picture().lobby !== 0n;
        valid = valid && !!leave && !!leave.add(0xbd).readU8() === !lobby;
        if (!valid) { this.result(false, 'Native title spacing or hit testing failed'); return; }
        if (f.drawnPortraits.readU32() !== 7 || characterLabel(3) !== '?') {
            this.result(false, 'Selected character did not draw a portrait, or empty card lost its placeholder'); return;
        }
        if (cstr(this.btn(1).add(0xc8).readPointer()) !== 'MADGARDEN & ROCKETCAT GAMES' || nameLabel(3) !== 'BUDDY 4  EMPTY' ||
            /[a-z]/.test(nameLabel(0)) || characterLabel(2) !== 'WRESTLER' || text(this.character(2), O.name, 40) !== 'Wrestler') {
            this.result(false, 'Title labels must display uppercase while retaining the original character name'); return;
        }
        for (let i = 1; i < 4; i++) this.clearSeat(i);
        this.rename(0, 'Lobby QA Survivor');
        this.words.refs.selectedSeat.writeS32(0);
        this.setPhase(1); this.click(this.control(r.card, 0));
    }
}

module.exports = { QaTitle };
