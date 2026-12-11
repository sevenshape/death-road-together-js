'use strict';
// The lobby's two script words, ported from src/online/party_game.h party_number / party_label.
//
// party.df's buttons and labels ask `op arg dr-party-action` (a number back) and `op i dr-party-label` (a
// text back). The core still pops and pushes the VM's values (and makes a label's text plain); JS answers.
// Ported here: the seat questions (our seat, who may edit which seat, bots, the selected seat), the lobby
// flags, the game modes (list, names, pick, the game's own start screens), the cloud setting, the guest's
// copy of the host's rules, leaving as a guest, the invite screen's guard, and the run's award counters.
// Picking and saving characters and the run's setup ops answer from picker.js, the rare library from
// rare-library.js, the vote settings from lobby-rules.js, the progression's ops (>= 35) from progression.js.
// Only the Steam ops go to C++ (drt_party_steam_number / label: friends page, inviting, joining a friend, the
// invite screen's overlay / friend code).

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');
const { guestRule } = require('./lobby-rules');
const { describe, engineValid } = require('./characters');
const { charAt, decode, fit } = require('../utf8');
const { t: i18nText } = require('./i18n');

const Type = { Award: 9 }; // protocol.js (checked by tests/protocol.test.js)
const MODE_COUNT = 0x7d1980, MODE_TABLE = 0x7ceda0, MODE_BYTES = 0x138, MODE_LOCKED = 0x130, MODE_SELECTED = 0xa3f6b8;
const TITLE_SCREENS = [0x4d147c, 0x4d145c];
const NAME = 0; // Character.name: the first field

// party_game.h game_mode_name, from the entry's bytes (the colour codes left out), and UTF-8: a translated
// name's whole characters are kept (i18n.js). The text is its bytes, one char each (labelBytes writes them).
function modeName(entry, locked, cap = 64) {
    let out = '', end = 0;
    while (end < 40 && end < entry.length && entry[end]) end++;
    for (let k = 0; k < end && out.length + 1 < cap;) {
        const c = entry[k];
        if (c < 0x80) { if (c >= 32 && c < 127) out += String.fromCharCode(c); k++; continue; }
        const ch = charAt(entry, k, end);
        if (ch.kind === 1) {
            if (out.length + ch.n + 1 > cap) break;
            out += String.fromCharCode(...entry.slice(k, k + ch.n));
        }
        k += ch.n;
    }
    if (locked && out.length + 10 < cap) out += ' (LOCKED)';
    return out;
}
// such a byte string as text (for the log and the status line)
const textOf = s => decode(Uint8Array.from(s, c => c.charCodeAt(0)));

// party_game.h's seat rules, on a plain picture of the party: seats [{id (BigInt), named}], lobby (BigInt),
// hosting, partyActive, local (local_slot)
const occupied = (p, i) => i >= 0 && i < 4 && (p.seats[i].id !== 0n || (p.lobby === 0n && i === 0));
const isBot = (p, i) => i >= 1 && i < 4 && p.seats[i].id === 0n && p.seats[i].named;
const editable = (p, i) => !p.partyActive && ((occupied(p, i) && (p.hosting || i === p.local)) || (isBot(p, i) && (p.lobby === 0n || p.hosting)));

class PartyWords {
    constructor(core) {
        this.core = core;
        const fn = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = {
            screen: fn(0x4069e0, 'int', []), cleanHistory: fn(0x474760, 'void', []), backTo: fn(0x474780, 'void', ['int']),
            startMenu: fn(0x471fe0, 'void', []), custom: fn(0x428bd0, 'pointer', ['int']),
        };
        const k32 = Process.getModuleByName('kernel32.dll');
        this.getInt = new NativeFunction(k32.getExportByName('GetPrivateProfileIntA'), 'uint', ['pointer', 'pointer', 'int', 'pointer'], 'stdcall');
        this.putString = new NativeFunction(k32.getExportByName('WritePrivateProfileStringA'), 'int', ['pointer', 'pointer', 'pointer', 'pointer'], 'stdcall');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.text = Memory.alloc(128); // a label's text (the core copies it at once)
        this.ignoredAt = 0;
        this.callbacks = [
            new NativeCallback((op, arg) => {
                try { return this.number(op, arg); } catch (e) { this.fail('action', e); return 0; }
            }, 'int', ['int', 'int'], 'mscdecl'),
            new NativeCallback((op, i) => {
                try { return this.label(op, i); } catch (e) { this.fail('label', e); return this.put(''); }
            }, 'pointer', ['int', 'int'], 'mscdecl'),
        ];
        core.partyClaim(...this.callbacks); // before drt_start (the core binds the words when it starts)
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`party ${what} failed (it answers 0 / "" now)`, e);
    }
    bind() {}
    begin() {}
    tick() {}

    get refs() { return this._refs || (this._refs = this.core.party()); }
    seatPtr(i) { return this.refs.seats.add(i * this.refs.seatBytes); }
    picture() {
        const l = this.core.lobby(), r = this.refs, seats = [];
        for (let i = 0; i < 4; i++) {
            const s = this.seatPtr(i);
            seats.push({ id: BigInt(s.readU64().toString()), named: s.add(r.characterOffset + NAME).readU8() !== 0 });
        }
        return { seats, lobby: BigInt(l.lobby.toString()), hosting: l.hosting, busy: l.busy, openLobby: l.openLobby,
            partyActive: this.partyActive(), local: this.core.localSlot() };
    }
    partyActive() { return !!(this._run || (this._run = this.core.runState())).partyActive.readU8(); }
    atTitle() { return TITLE_SCREENS.includes(this.g.screen()); }

    // --- dr-party-action ---------------------------------------------------------------------------------
    number(op, arg) {
        const r = this.refs;
        if (op === 52) return this.cloud(arg);
        const rares = this.core.modules.RareLibrary, rarePick = this.core.modules.Picker;
        if (op === 6 && rares) return rares.size(); // the rare library's entries
        if (op === 5 && rares && rarePick) return arg >= 0 && arg < rares.size() && rarePick.select(rares.character(arg)) ? 1 : 0;
        if (op === 51) return arg >= 0 && arg < 16 ? this.guestRule(9 + arg) : 0;
        if (op === 74) { const p = this.picture(); if (p.lobby !== 0n && !p.busy && !p.hosting) this.core.leave(); return 0; } // a guest leaves the party
        // the invite screen's buttons only from the title (where the screen is): during a run something kept
        // firing them every half second, which opened Steam's invite window over and over
        if (op >= 70 && op <= 73) {
            if (!this.atTitle()) {
                if (this.now() - this.ignoredAt > 10000) {
                    this.ignoredAt = this.now();
                    this.core.log(`Ignored an invite-screen action outside the title (op ${op}, screen ${(this.g.screen() >>> 0).toString(16)}).`);
                }
                return 0;
            }
            return this.core.partySteamNumber(op, arg); // (Steam's overlay, the friend code, joining with one)
        }
        // the language page (not 64-97: party.df calls those on its own, reading the global stats)
        if (op === 98) { const i18n = this.core.modules.I18n; return i18n && i18n.chooseLanguage(arg) ? 1 : 0; }
        if (op === 53) return isBot(this.picture(), arg) ? 1 : 0;
        if (op === 54) return this.pickMode(arg);
        if (op === 55) return this.modeCount();
        if (op === 56) { vm.evaluate('dr-close'); this.enterRunNative(); return 0; } // the game's own start menu (continue, slots)
        if (op === 57) { const frame = this.core.modules.LobbyFrame; if (frame) { frame.removeBot(arg); return 0; } } // REMOVE BOT
        if (op >= 35) { const p = this.core.modules.Progression; return p ? p.action(op, arg) : 0; } // (the progression's)
        const picker = this.core.modules.Picker, picked = picker ? picker.number(op, arg) : undefined; // (picking, the run's setup)
        if (picked !== undefined) return picked;
        switch (op) {
        case 0: return this.core.localSlot();
        case 1: { const ok = editable(this.picture(), arg); if (ok) r.selectedSeat.writeS32(arg); return ok ? 1 : 0; }
        case 7: return r.selectedSeat.readS32();
        case 10: { const l = this.core.lobby(); return l.lobby.equals(0) ? 0 : l.hosting ? 1 : 2; }
        case 11: return this.core.lobby().openLobby ? 1 : 0;
        case 15: return this.partyActive() ? 1 : 0;
        case 22: return arg >= 0 && arg < 4 && this.seatPtr(arg).add(r.characterOffset + NAME).readU8() !== 0 ? 1 : 0;
        case 25: return r.draftSeat.readS32() === r.selectedSeat.readS32() ? 1 : 0;
        case 23: this.core.characters().weaponLimit.writeS32(arg); return 0;
        case 34: return this.guestRule(arg);
        case 18: this.earned(0, arg); return 0;
        case 19: return arg >= 0 && arg < 128 ? r.progressBaseline.add(4 * arg).readS32() : 0;
        case 20: {
            const l = this.core.lobby();
            if (l.hosting && arg >= 0 && arg < 128 * 128) {
                const key = Math.trunc(arg / 128), val = arg % 128, at = r.progressBaseline.add(4 * key), base = at.readS32();
                if (base >= 0 && val > base) this.earned(key, val);
                at.writeS32(val);
            }
            return 0;
        }
        case 16: case 17: case 24: return this.core.partySteamNumber(op, arg); // (the friends page: Steam)
        case 28: case 29: case 30: case 33: { const rules = this.core.modules.LobbyRules; return rules ? rules.setting(op, arg) : 0; }
        case 31: return this.missionOwned(arg) ? 1 : 0;
        case 32: { const l = this.core.lobby(), run = this.core.runState(); return !l.lobby.equals(0) && l.hosting && run.townSession.readU8() && this.partyActive() ? 1 : 0; }
        default: return 0;
        }
    }
    // host: is this character a guest's survivor in the location? (party_game.h mission_owned)
    missionOwned(id) {
        const pr = this.core.progress();
        if (!this.core.lobby().hosting || !pr.missionActive.readU8() || !id) return false;
        for (let i = 1; i < 4; i++) if (this.core.peerConnected(i - 1) && pr.missionCharacter.add(4 * i).readS32() === id) return true;
        return false;
    }

    guestRule(field) {
        const rules = this.core.modules.LobbyRules;
        if (!rules) return 0;
        const l = this.core.lobby();
        return guestRule(rules.remote, !l.lobby.equals(0), l.hosting, field);
    }
    // the cloud setting, one per Steam account (cloud-<id>.ini); arg 1 toggles it
    cloud(arg) {
        const self = this.refs.selfId.readU64();
        if (self.equals(0)) return 0;
        const path = Memory.allocAnsiString(`${this.core.configDir()}\\cloud-${self.toString()}.ini`);
        const section = Memory.allocAnsiString('Cloud'), key = Memory.allocAnsiString('Enabled');
        let enabled = this.getInt(section, key, 0, path) !== 0;
        if (arg === 1 && this.putString(section, key, Memory.allocAnsiString(enabled ? '0' : '1'), path)) enabled = !enabled;
        return enabled ? 1 : 0;
    }
    // host: an award the run just earned goes to every guest
    earned(key, amount) {
        const l = this.core.lobby();
        if (!l.hosting || !this.partyActive() || key < 0 || key >= 128 || amount < 1 || amount > 99) return;
        this.core.broadcast(Type.Award, [key, amount]);
    }

    // --- game modes ---------------------------------------------------------------------------------------
    modeCount() { const n = ptr(MODE_COUNT).readS32(); return n < 0 ? 0 : n > 36 ? 36 : n; }
    modeEntry(i) { return i >= 0 && i < this.modeCount() ? ptr(MODE_TABLE + i * MODE_BYTES) : null; }
    modeName(i) {
        const e = this.modeEntry(i);
        return e ? modeName(new Uint8Array(e.readByteArray(40)), e.add(MODE_LOCKED).readS32() !== 0) : '';
    }
    pickMode(i) {
        const e = this.modeEntry(i), l = this.core.lobby();
        if (!e || (!l.lobby.equals(0) && !l.hosting)) return 0;
        if (e.add(MODE_LOCKED).readS32()) { this.core.setStatus('That mode is locked: win the modes it needs first.'); return 0; }
        ptr(MODE_SELECTED).writeS32(i);
        const name = textOf(this.modeName(i));
        if (!l.lobby.equals(0)) {
            const t = `Game mode: ${name}. Ready up to start.`;
            this.core.setStatus(t, i18nText('Game mode: {0}. Ready up to start.', name)); this.core.log(t); vm.evaluate('dr-online-status topmsg');
        } else {
            this.refs.modeStartAt.writeU64(uint64(this.now() + 300)); // (the core starts it after the panel closes)
            this.core.log(`Starting: ${name}`);
        }
        return 1;
    }
    enterRunNative() {
        const l = this.core.lobby();
        if (!l.lobby.equals(0) && !l.hosting) return;
        this.cleanTitleHistory();
        this.g.startMenu();
    }
    // party_game.h clean_title_history: the title's screen history emptied, the title itself kept
    cleanTitleHistory() {
        if (!this.atTitle()) return;
        this.g.cleanHistory();
        if (!this.atTitle()) this.g.backTo(TITLE_SCREENS[0]);
    }

    // --- dr-party-label -----------------------------------------------------------------------------------
    label(op, i) {
        const r = this.refs;
        if (op === 0 && i >= 0 && i < 4) {
            const p = this.picture();
            if (occupied(p, i)) return this.core.persona(this.seatPtr(i).readU64());
            return this.putText(i18nText(isBot(p, i) ? 'Bot' : 'Empty seat'));
        }
        if (op === 1 && i >= 0 && i < 4) {
            const name = this.seatPtr(i).add(r.characterOffset + NAME);
            return name.readU8() ? name : this.put('?');
        }
        if (op === 2 && this.core.modules.Characters) {
            if (i >= 0 && i < 96) { const c = this.g.custom(i + 2); if (this.customValid(c)) return c.add(28); }
            return this.put('');
        }
        if (op === 8) return this.putBytes(this.modeName(i));
        if (op === 9) return this.putBytes(this.modeName(ptr(MODE_SELECTED).readS32()));
        if (op === 6 && this.core.modules.Progression) return this.core.modules.Progression.warningLabel();
        const lib = this.core.modules.RareLibrary;
        if (op === 3 && lib && this.core.modules.Characters) { // a library entry's name
            const c = i >= 0 && i < lib.size() ? lib.character(i) : null;
            if (!c || !engineValid(c, this.core.modules.Characters.env())) return this.put('');
            const end = c.indexOf(0);
            return this.put(String.fromCharCode(...c.subarray(0, end < 0 ? 40 : end)));
        }
        if (op === 10 || op === 11) { // the language page's: a language's name, its line
            const i18n = this.core.modules.I18n, text = !i18n ? '' : op === 10 ? i18n.languageName(i) : i18n.languageStatus();
            return this.putText(text);
        }
        if (op === 4) return this.core.partySteamLabel(op, i); // (a friend's name on the friends page: Steam)
        if (op === 5) { const rules = this.core.modules.LobbyRules; return this.putText(rules ? rules.settingText() : ''); }
        if (op === 7) { // a road crew member's name (mission_game.h road_crew_name)
            const panel = this.core.modules.MissionPanel;
            if (!panel || i < 0 || i >= 8) return this.put('');
            const e = panel.crewEntry(i), look = this.lookAt === undefined ? (this.lookAt = this.core.crew().look) : this.lookAt;
            return this.put(e.add(5).readU8() ? e.add(look).readCString() || '' : '');
        }
        return this.put('');
    }
    // engine_valid(describe(custom slot)), through characters.js when it is loaded
    customValid(c) {
        const chars = this.core.modules.Characters;
        const src = new Uint8Array(c.readByteArray(0x2e0));
        let image = src;
        const resolve = chars.refs.resolveAppearance;
        if (src[28] && resolve) { chars.scratch.writeByteArray(src); resolve(chars.scratch); image = new Uint8Array(chars.scratch.readByteArray(0x2e0)); }
        return engineValid(describe(src, image, false, chars.env()), chars.env());
    }
    put(text) { this.text.writeAnsiString(String(text).slice(0, 127)); return this.text; }
    putText(s) { this.text.writeByteArray([...fit(s, 127), 0]); return this.text; } // (UTF-8)
    putBytes(s) { this.text.writeByteArray([...Uint8Array.from(s.slice(0, 127), c => c.charCodeAt(0)), 0]); return this.text; }
}

module.exports = { PartyWords, modeName, occupied, isBot, editable, Type };
