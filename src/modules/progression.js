'use strict';
// Unlocks and shared progress, ported from src/online/progression.h.
//
// Upgrades before joining: a host publishes its shop levels (58 two-digit numbers, lobby data
// "drtc-online-shop"; never currency, stats or a save). A guest about to join reads them first (with the
// host's protocol version and mod pack), compares them with its own, and warns before joining when they
// differ (UPGRADE WARNING, the player may switch it off); after joining, any level the host has higher is
// merged in (dr-merge-shop).
// During a shared run the host samples the game's counters every 0.5 s and sends what grew (StatGain), the
// run's achievements as they're earned and the best endless score; a guest adds them to its own. The ops
// for the run's end (victory / defeat / return to the lobby) and the rare reward for a survivor that
// leaves with a rare (Collect to that player, or into our own collection).
//
// The core forwards progression.h's functions here once claimed (drt_progress_claim).

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');
const { O, engineValid, CHAR_BYTES } = require('./characters');

const Type = { Collect: 10, StatGain: 27, ReturnLobby: 29 }; // protocol.js (checked by tests/protocol.test.js)
const SHOP = 58, METADATA = 'drtc-online-shop', RUN_ACHIEVEMENTS = 50;
const Stage = { Idle: 0, Reading: 1, Confirming: 2, Joining: 3 };

// progression.h encode_shop / decode_shop ("%02u" into 3 bytes: two digits at most)
function encodeShop(levels) { return Array.from(levels, v => String(v).padStart(2, '0').slice(0, 2)).join(''); }
function decodeShop(s) {
    if (typeof s !== 'string' || s.length !== 2 * SHOP) return null;
    const out = new Uint8Array(SHOP);
    for (let i = 0; i < SHOP; i++) {
        const a = s.charCodeAt(2 * i) - 48, b = s.charCodeAt(2 * i + 1) - 48;
        if (a < 0 || a > 9 || b < 0 || b > 9) return null;
        out[i] = 10 * a + b;
    }
    return out;
}
const sameShop = (a, b) => a.every((v, i) => v === b[i]);

class Progression {
    constructor(core) {
        this.core = core;
        const steam = Process.getModuleByName('steam_api.dll');
        const sf = (name, ret, args) => new NativeFunction(steam.getExportByName(name), ret, args, 'mscdecl');
        this.steam = {
            getData: sf('SteamAPI_ISteamMatchmaking_GetLobbyData', 'pointer', ['pointer', 'uint64', 'pointer']),
            setData: sf('SteamAPI_ISteamMatchmaking_SetLobbyData', 'bool', ['pointer', 'uint64', 'pointer', 'pointer']),
            requestData: sf('SteamAPI_ISteamMatchmaking_RequestLobbyData', 'bool', ['pointer', 'uint64']),
        };
        const k32 = Process.getModuleByName('kernel32.dll');
        this.getInt = new NativeFunction(k32.getExportByName('GetPrivateProfileIntA'), 'uint32', ['pointer', 'pointer', 'int', 'pointer'], 'stdcall');
        this.putString = new NativeFunction(k32.getExportByName('WritePrivateProfileStringA'), 'int', ['pointer', 'pointer', 'pointer', 'pointer'], 'stdcall');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.record = new NativeFunction(ptr(0x428ae0), 'pointer', ['int'], 'mscdecl');
        this.keys = { meta: Memory.allocAnsiString(METADATA), version: Memory.allocAnsiString('drtc-online-protocol'), pack: Memory.allocAnsiString('drtc-online-pack'),
            section: Memory.allocAnsiString('Progress'), warn: Memory.allocAnsiString('WarnBeforeUpgradeMerge') };
        this.labels = { on: Memory.allocAnsiString('Upgrade warning: ON'), off: Memory.allocAnsiString('Upgrade warning: OFF') };
        this.out = Memory.alloc(CHAR_BYTES);
        this.sampled = new Uint8Array(SHOP); this.offer = new Uint8Array(SHOP);
        this.target = 0n; this.deadline = 0; this.stage = Stage.Idle; this.rememberOff = false;
        this.previous = new Array(34).fill(0); this.tracking = false; this.sampleAt = 0; this.reportDeltas = false;
        this.rewardedEpoch = [0, 0, 0, 0]; this.markedStart = 0;
        this.counts = { sent: 0, received: 0, samples: 0, counters: 0 };
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('busy', () => (this.stage !== Stage.Idle ? 1 : 0), 'int', [], 0),
            cb('clear', () => this.clear(), 'void', [], undefined),
            cb('preview_join', id => this.previewJoin(BigInt(id.toString())), 'void', ['uint64'], undefined),
            cb('preview_tick', () => this.previewTick(), 'void', [], undefined),
            cb('matches', id => (this.matches(BigInt(id.toString())) ? 1 : 0), 'int', ['uint64'], 0),
            cb('finish_join', () => this.finishJoin(), 'void', [], undefined),
            cb('publish', () => (this.publish() ? 1 : 0), 'int', [], 0),
            cb('tick', () => this.progressionTick(), 'void', [], undefined),
            cb('shared', (body, size) => (this.shared(new Uint8Array(body.readByteArray(size))) ? 1 : 0), 'int', ['pointer', 'int'], 0),
            cb('action', (op, arg) => this.action(op, arg), 'int', ['int', 'int'], 0),
            cb('warning_label', () => this.warningLabel(), 'pointer', [], NULL),
        ];
        this.table = Memory.alloc(4 * this.callbacks.length);
        this.callbacks.forEach((c, i) => this.table.add(4 * i).writePointer(c));
        core.progressClaim(this.table); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`progression ${what} failed`, e);
    }
    bind() {}
    begin() { this.loggedAt = this.now(); }
    tick() { // (the module's own: how much went across, every 10 s when something did)
        if (this.now() - this.loggedAt < 10000) return;
        this.loggedAt = this.now();
        const c = this.counts;
        if (c.sent || c.received || c.samples) log.info(`progress: sent ${c.sent}, received ${c.received} (counter reads ${c.samples}, values ${c.counters})`);
    }

    get refs() { return this._refs || (this._refs = this.core.progress()); }
    get run() { return this._run || (this._run = this.core.runState()); }
    get chars() { return this.core.modules.Characters; }
    lobby() { return this.core.lobby(); }
    partyActive() { return !!this.run.partyActive.readU8(); }
    gameMode() { return !!this.core.characters().gameMode.readU8(); }
    data(id, key) { const l = this.lobby(), p = this.steam.getData(l.matchmaking, uint64(id.toString()), key); return p.isNull() ? null : p.readCString(); }

    // the upgrade warning setting (multiplayer.ini [Progress])
    config() { const rules = this.core.modules.LobbyRules; rules.settings(); return Memory.allocAnsiString(rules.config); }
    warnings() { return this.getInt(this.keys.section, this.keys.warn, 1, this.config()) !== 0; }
    warning(on) { return this.putString(this.keys.section, this.keys.warn, Memory.allocAnsiString(on ? '1' : '0'), this.config()) !== 0; }
    warningLabel() { return this.warnings() ? this.labels.on : this.labels.off; }
    localShop() { this.sampled = new Uint8Array(SHOP); vm.evaluate('dr-read-shop'); return this.sampled; }

    // --- before joining -----------------------------------------------------------------------------------
    clear() { this.stage = Stage.Idle; this.target = 0n; this.deadline = 0; this.offer = new Uint8Array(SHOP); this.rememberOff = false; }
    publish() {
        const l = this.lobby(), digits = encodeShop(this.localShop());
        const old = this.data(BigInt(l.lobby.toString()), this.keys.meta);
        return old === digits || this.steam.setData(l.matchmaking, l.lobby, this.keys.meta, Memory.allocAnsiString(digits));
    }
    previewJoin(id) {
        this.clear();
        if (!this.steam.requestData(this.lobby().matchmaking, uint64(id.toString()))) { this.core.showInviteStatus("Cannot read this lobby's upgrades."); return; }
        this.target = id; this.deadline = this.now() + 12000; this.stage = Stage.Reading;
        this.core.setStatus('Checking lobby upgrades before joining...');
    }
    previewTick() {
        if (this.stage !== Stage.Reading) return;
        if (this.now() > this.deadline) { this.clear(); this.core.showInviteStatus("Cannot verify lobby upgrades. Check the host's online version."); return; }
        const version = this.data(this.target, this.keys.version), pack = this.data(this.target, this.keys.pack);
        if (!version || !pack) return;
        if (version !== this.refs.version.readCString() || pack !== this.refs.pack.readCString()) {
            this.clear(); this.core.showInviteStatus('Different online version or installed mod pack.'); return;
        }
        const remote = decodeShop(this.data(this.target, this.keys.meta));
        if (remote) this.compare(remote);
    }
    compare(remote) {
        const own = this.localShop();
        this.offer = remote;
        if (this.warnings() && !sameShop(own, remote)) {
            this.stage = Stage.Confirming;
            new NativeFunction(this.core.dismissLocalPanelPtr(), 'void', [], 'mscdecl')();
            vm.evaluate('dr-upgrade-warning');
        } else this.join();
    }
    join() {
        const l = this.lobby();
        if (!this.target || !l.lobby.equals(0) || l.busy) return;
        this.stage = Stage.Joining;
        if (!this.core.startJoin(uint64(this.target.toString()))) { this.clear(); this.core.setStatus('Steam could not start the join.'); }
    }
    matches(id) {
        if (this.stage !== Stage.Joining || id !== this.target) return false;
        const remote = decodeShop(this.data(id, this.keys.meta));
        return !!remote && sameShop(this.offer, remote);
    }
    finishJoin() {
        const l = this.lobby();
        if (this.stage !== Stage.Joining || this.target !== BigInt(l.lobby.toString()) || l.hosting) return;
        const own = this.localShop();
        const higher = [];
        this.offer.forEach((v, i) => { if (v > own[i]) higher.push(`${i}:${own[i]}->${v}`); });
        if (higher.length) { this.core.log(`Upgrades: merging the host's higher levels (${higher.join(' ')}).`); vm.evaluate('dr-merge-shop'); }
        if (this.rememberOff) this.warning(false);
        this.clear();
    }

    // --- a guest: what the host's run earned ----------------------------------------------------------------
    shared(b) {
        if (b.length < 5) return false;
        const key = b[0], delta = new DataView(b.buffer, b.byteOffset).getUint32(1, true), l = this.lobby();
        if (l.hosting || !delta || delta > 1000000) return false;
        const onRoad = this.partyActive() && !!this.run.guestOnRoad.readU8();
        if (key >= 64 && key < 64 + RUN_ACHIEVEMENTS && delta === 1) { this.counts.received++; if (onRoad) vm.evaluate(`${key - 64} dr-earned-achievement`); return true; }
        if (key === 34) { this.counts.received++; if (onRoad) vm.evaluate(`gstats{ ${delta} best-endless max to best-endless save }`); return true; }
        if (key >= 34) return false;
        this.counts.received++;
        if (this.gameMode() && this.partyActive()) vm.evaluate(`${key} ${delta} dr-add-counter`);
        return true;
    }
    statGain(key, value) {
        const m = [key, value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
        this.core.broadcast(Type.StatGain, m); this.counts.sent++;
    }

    // --- dr-party-action ops 35 and up ------------------------------------------------------------------------
    action(op, arg) {
        const l = this.lobby(), hosting = l.hosting, run = this.run, active = this.partyActive(), shared = !!run.inSharedRun.readU8();
        if (op === 35 && arg >= 0 && Math.trunc(arg / 128) < SHOP && arg % 128 <= 99) this.sampled[Math.trunc(arg / 128)] = arg % 128;
        if (op === 36 && this.stage === Stage.Joining && arg >= 0 && arg < SHOP) return this.offer[arg];
        if (op === 37 && this.stage === Stage.Confirming) {
            if (!arg) { this.clear(); this.core.setStatus('Join cancelled.'); }
            else if (arg === 1 || arg === 2) { this.rememberOff = arg === 2; this.join(); }
        }
        if (op === 38) return this.warning(!this.warnings()) ? 1 : 0;
        const ending = run.runEnding;
        if (op === 47) { if (hosting && active && shared) ending.writeU32(3); return ending.readU32() === 3 ? 1 : 0; }
        if (op === 48) {
            if (ending.readU32()) { if (hosting) run.returnRequested.writeU8(1); else this.core.sendHost(Type.ReturnLobby, [1]); }
            else if (!hosting && active) this.core.sendHost(Type.ReturnLobby, [2]);
            return 0;
        }
        if (op === 49) return ending.readU32() !== 0 ? 1 : 0;
        if (op === 50) { if (hosting && active && shared) ending.writeU32(4); return ending.readU32() === 4 ? 1 : 0; }
        if (op === 46) return arg >= 0 && arg < 4 && this.core.modules.Picker.mayCopy(arg) ? 1 : 0;
        if (op === 39) this.extractSurvivor(arg);
        if (op === 43) return hosting && shared && active ? 1 : 0;
        if (op === 44) return win.getEnv('DRTC_RARE_QA_FILE') ? 1 : 0;
        if (op === 42 && hosting && active && shared && arg >= 0 && arg < RUN_ACHIEVEMENTS) this.statGain(64 + arg, 1);
        // the feature pack's automatic recruitment award held back only while the starting party is made (its
        // cosmetic marker put back at once)
        if ((op === 40 || op === 41) && hosting && shared && arg > 0 && arg < 256) {
            const c = this.record(arg);
            if (!c.isNull()) {
                const flags = c.add(0x1fc), v = flags.readU32();
                if (op === 40 && !(v & 0x80000000)) { flags.writeU32((v | 0x80000000) >>> 0); this.markedStart = arg; }
                if (op === 41 && this.markedStart === arg) { flags.writeU32((v & 0x7fffffff) >>> 0); this.markedStart = 0; }
            }
        }
        if (op === 45 && hosting && active && shared && arg > 0 && arg <= 1000000) this.statGain(34, arg);
        if (op >= 64 && op < 98 && hosting && active) {
            const k = op - 64, delta = arg - this.previous[k];
            this.counts.counters++;
            this.previous[k] = arg;
            if (this.reportDeltas && delta > 0 && delta <= 1000000) this.statGain(k, delta);
        }
        return 0;
    }
    // host: the counters, every 0.5 s in a shared run (the first read only sets the baseline)
    progressionTick() {
        const l = this.lobby();
        if (!l.hosting || !this.partyActive()) { this.tracking = false; return; }
        const now = this.now();
        if (!this.tracking || now >= this.sampleAt || this.core.modules.PartyWords.atTitle()) {
            this.reportDeltas = this.tracking; vm.evaluate('dr-read-counters'); this.reportDeltas = false; this.counts.samples++;
            this.tracking = true; this.sampleAt = now + 500;
        }
    }
    // host: a player's survivor leaving with a rare: the rare goes to that player's collection (once a location)
    extractSurvivor(id) {
        const l = this.lobby(), run = this.run, r = this.refs;
        if (!l.hosting || !run.inSharedRun.readU8() || run.townSession.readU8() || !r.missionActive.readU8() || id <= 0 || id > 255) return;
        const epoch = r.missionEpoch.readU32();
        for (let i = 0; i < 4; i++) {
            if (r.missionCharacter.add(4 * i).readS32() !== id || (i && !this.core.peerReady(i - 1)) || this.rewardedEpoch[i] === epoch) continue;
            const c = this.record(id);
            if (c.isNull() || c.add(320).readS32() <= 0 || !c.add(0xd2).readU16()) return;
            this.chars.describeInto(c, true, this.out);
            const look = new Uint8Array(this.out.readByteArray(CHAR_BYTES));
            if (look[O.rare] && engineValid(look, this.chars.env()) && (i ? this.core.sendPeer(i - 1, Type.Collect, look) : this.core.receiveRare(this.out) !== 0)) this.rewardedEpoch[i] = epoch;
        }
    }
}

module.exports = { Progression, encodeShop, decodeShop, Type, SHOP };
