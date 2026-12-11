'use strict';
// The lobby's shared rules and the vote settings, ported from src/online/vote_game.h (step 7c):
//  - the host's vote settings (mode: timed / host choice / first choice; seconds 5-60), kept in
//    "Online Mod\config\multiplayer.ini" (the only values ever written there), changed from MULTIPLAYER
//    SETTINGS (party actions 28 / 29);
//  - the rules every player must share (LobbyRules: vote mode and timer, the cheat flags, the car, the
//    season and the feature pack's settings), sampled from the host's scripts every 200 ms and sent to
//    each guest when they change;
//  - the guest's side: checking them, keeping them, refreshing the settings page that shows them, and
//    answering the scripts' questions about them (dr-rule, party actions 34 / 51).
//
// The rules (valid / matches / guestRule / settingText) are plain functions, tested in Node against the
// C++ pieces extracted from vote_game.h and vote.h.

const log = require('../log');
const vm = require('../vm');
const { t } = require('./i18n');

const Type = { LobbyRules: 26 }; // protocol.js (checked by tests/protocol.test.js)
const MAX_FEATURES = 16, RULES_BYTES = 6 + 2 * MAX_FEATURES;
const DEFAULT_SECONDS = 15;
const clamp = (v, lo, hi) => (v < lo ? lo : hi < v ? hi : v);
const MODE_NAMES = ['Timed vote', 'Host choice', 'First choice'];

const emptyRules = () => ({ mode: 0, seconds: 0, flags: 0, car: 0, season: 0, count: 0, values: Array(MAX_FEATURES).fill(0) });

function encode(r) {
    const b = new Uint8Array(RULES_BYTES), dv = new DataView(b.buffer);
    b[0] = r.mode & 0xff; b[1] = r.seconds & 0xff; b[2] = r.flags & 0xff; b[3] = r.car & 0xff; b[4] = r.season & 0xff; b[5] = r.count & 0xff;
    r.values.forEach((v, i) => dv.setInt16(6 + 2 * i, v, true));
    return b;
}
function decode(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { mode: b[0], seconds: b[1], flags: b[2], car: b[3], season: b[4], count: b[5],
        values: Array.from({ length: MAX_FEATURES }, (_, i) => dv.getInt16(6 + 2 * i, true)) };
}
const same = (a, b) => encode(a).every((v, i) => v === encode(b)[i]);

// vote.h Rules::valid / matches
function valid(r) {
    return r.count <= MAX_FEATURES && r.mode <= 2 && r.seconds >= 5 && r.seconds <= 60 && r.flags < 64 && r.car >= 1 && r.car <= 30 && r.season <= 6;
}
function matches(r, expected, low, high) {
    if (r.count !== expected || r.count > MAX_FEATURES) return false;
    for (let i = 0; i < r.count; i++) if (r.values[i] < low[i] || r.values[i] > high[i]) return false;
    for (let i = r.count; i < MAX_FEATURES; i++) if (r.values[i]) return false;
    return true;
}
// guest_rule: what the host's rules say about one setting (0 when there are none yet)
function guestRule(remote, inLobby, hosting, field) {
    if (!inLobby || hosting || !remote.seconds) return 0;
    if (field >= 0 && field <= 5) return (remote.flags >> field) & 1;
    if (field === 6) return remote.car;
    if (field === 7) return remote.season;
    if (field >= 9 && field < 9 + remote.count) return remote.values[field - 9];
    return field === 8 ? 1 : 0;
}
// vote_setting_text: the line on MULTIPLAYER SETTINGS (a guest sees the host's)
function settingText(remote, guest, mode, seconds) {
    if (guest && !remote.seconds) return t('Waiting for host settings.');
    return `${t(MODE_NAMES[guest ? remote.mode : mode])} | ${t('Timer {0} seconds', guest ? remote.seconds : seconds)}`.slice(0, 39);
}

class LobbyRules {
    constructor(core) {
        this.core = core;
        const k = Process.getModuleByName('kernel32.dll');
        this.getInt = new NativeFunction(k.getExportByName('GetPrivateProfileIntA'), 'uint32', ['pointer', 'pointer', 'int', 'pointer'], 'stdcall');
        this.writeString = new NativeFunction(k.getExportByName('WritePrivateProfileStringA'), 'int', ['pointer', 'pointer', 'pointer', 'pointer'], 'stdcall');
        const ticks = new NativeFunction(k.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        const vmPop = new NativeFunction(ptr(0x425560), 'int', ['pointer'], 'mscdecl');
        this.pop = () => vmPop(ptr(0xa3fb20));
        this.config = '';
        this.mode = 0; this.seconds = DEFAULT_SECONDS;
        this.remote = emptyRules();
        this.sampleAfter = 0;
        this.featureCount = -1; this.low = []; this.high = [];
        this.textMem = Memory.alloc(160); // (UTF-8)
        this.packet = Memory.alloc(64);
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('publish', () => this.publish(), 'void', [], undefined),
            cb('receive', (body, size) => (this.receive(body, size) ? 1 : 0), 'int', ['pointer', 'int'], 0),
            cb('reset', () => this.resetRules(), 'void', [], undefined),
            cb('setting', (op, arg) => this.setting(op, arg), 'int', ['int', 'int'], 0),
            cb('setting_text', () => { this.textMem.writeUtf8String(this.settingText()); return this.textMem; }, 'pointer', [], this.textMem),
            cb('guest_rule', field => { const l = core.lobby(); return guestRule(this.remote, !l.lobby.equals(0), l.hosting, field); }, 'int', ['int'], 0),
        ];
        core.rulesClaim(...this.callbacks); // before drt_start
        core.rulesSettings = () => { this.settings(); return { mode: this.mode, seconds: this.seconds }; }; // for the vote
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`lobby rules ${what} failed`, e);
    }
    bind() {}
    begin() {}
    tick() {}

    resetRules() { this.remote = emptyRules(); this.sampleAfter = 0; }

    // multiplayer.ini, read once
    settings() {
        if (this.config) return;
        this.config = `${this.core.configDir()}\\multiplayer.ini`;
        const path = Memory.allocAnsiString(this.config), events = Memory.allocAnsiString('Events');
        this.mode = clamp(this.getInt(events, Memory.allocAnsiString('Mode'), 0, path) | 0, 0, 2);
        this.seconds = clamp(this.getInt(events, Memory.allocAnsiString('Seconds'), DEFAULT_SECONDS, path) | 0, 5, 60);
    }

    // the feature pack's settings: how many, and each one's range (dr-fs-bounds), asked once
    featureSchema() {
        if (this.featureCount >= 0) return this.featureCount <= MAX_FEATURES;
        vm.evaluate('dr-fs-bounds');
        this.featureCount = this.pop();
        if (this.featureCount < 0 || this.featureCount > MAX_FEATURES) { this.featureCount = MAX_FEATURES + 1; return false; }
        let ok = true;
        for (let i = this.featureCount - 1; i >= 0; i--) {
            this.high[i] = this.pop(); this.low[i] = this.pop();
            ok = ok && this.low[i] >= -32768 && this.high[i] <= 32767 && this.low[i] < this.high[i];
        }
        if (!ok) this.featureCount = MAX_FEATURES + 1;
        return ok;
    }

    // host, every tick: sample the rules (at most every 200 ms) and send them to whoever doesn't have them
    publish() {
        const l = this.core.lobby();
        if (!l.hosting || this.now() < this.sampleAfter) return;
        this.sampleAfter = this.now() + 200;
        if (this.core.voteMembers() === 1) return;
        this.settings();
        vm.evaluate('dr-online-read-rules');
        const season = this.pop(), car = this.pop(), flags = this.pop();
        const current = { mode: this.mode, seconds: this.seconds, flags: flags & 0xff, car: clamp(car, 1, 30), season: clamp(season, 0, 6), count: 0, values: Array(MAX_FEATURES).fill(0) };
        if (!this.featureSchema()) return;
        current.count = this.featureCount;
        if (this.featureCount) {
            vm.evaluate('dr-fs-snapshot');
            for (let i = this.featureCount - 1; i >= 0; i--) current.values[i] = clamp(this.pop(), this.low[i], this.high[i]);
        }
        const bytes = encode(current);
        for (let i = 0; i < 3; i++) {
            if (!this.core.peerReady(i)) continue;
            const last = this.core.peerRules(i);
            if (bytes.every((v, j) => v === last.add(j).readU8())) continue;
            if (this.core.sendPeer(i, Type.LobbyRules, bytes)) last.writeByteArray(Array.from(bytes));
            else this.core.closePeer(i, 'Lobby settings send failed');
        }
    }

    // guest: the host's rules
    receive(bodyPtr, size) {
        const rule = decode(new Uint8Array(bodyPtr.readByteArray(Math.min(size, RULES_BYTES))));
        const l = this.core.lobby();
        if (l.hosting || l.lobby.equals(0) || !valid(rule)) return false;
        if (!this.featureSchema() || !matches(rule, this.featureCount, this.low, this.high)) return false;
        if (same(rule, this.remote)) return true;
        this.remote = rule;
        const page = this.core.voteSettingsPage();
        if (page === 'MULTIPLAYER SETTINGS') vm.evaluate('dr-multiplayer-settings');
        else if (page === 'DEATH ROAD CHEATS') vm.evaluate('dr-menu');
        else if (page === 'FEATURE SETTINGS') vm.evaluate('dr-feature-screen');
        else if (page === 'ROAD CHOICES') vm.evaluate('dr-guest-road-rules');
        return true;
    }

    // party actions 28 (next vote mode), 29 (timer +/-5), 30 (a local menu is open), 33 (administrative)
    setting(op, arg) {
        if (op === 30) { this.core.voteLocalMenu().writeU8(1); return 0; }
        if (op === 33) { this.core.voteGuest().administrative.writeU8(1); return 0; }
        this.settings();
        const l = this.core.lobby();
        if ((!l.lobby.equals(0) && !l.hosting) || this.core.seats().partyActive) return 0;
        this.sampleAfter = 0;
        if (op === 28) this.mode = (this.mode + 1) % 3;
        else if (op === 29 && (arg === 5 || arg === -5)) this.seconds = clamp(this.seconds + arg, 5, 60);
        const value = String(op === 28 ? this.mode : this.seconds);
        return this.writeString(Memory.allocAnsiString('Events'), Memory.allocAnsiString(op === 28 ? 'Mode' : 'Seconds'),
            Memory.allocAnsiString(value), Memory.allocAnsiString(this.config)) !== 0 ? 1 : 0;
    }

    settingText() {
        this.settings();
        const l = this.core.lobby();
        return settingText(this.remote, !l.lobby.equals(0) && !l.hosting, this.mode, this.seconds);
    }
}

module.exports = { LobbyRules, valid, matches, guestRule, settingText, encode, decode, Type };
