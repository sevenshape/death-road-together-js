'use strict';
// Friend codes and Steam's invite overlay, ported from src/online/invite_code.h.
//
// INVITE opens Steam's overlay invite dialog for the lobby. A friend code ("DRT-<lobby base36>-<secret>")
// lets anyone you give it to join: copying it makes the lobby joinable by its ID but hidden from lists
// (friends-only, unless OPEN LOBBY is on); the joiner's game puts the secret in its lobby member data
// ("drt-code") before connecting, and the host lets in members whose secret matches. REFRESH makes a new
// secret, so codes given out before stop working.
//
// Here: the secret, the code's text, the clipboard and those Steam calls. In the core (invite_code.h):
// joining with a checked code (drt_invite_join), when to connect, and who is admitted (it asks holds()).
// Test switch: DRTC_TEST_CLIPBOARD=<file> makes that file the clipboard (bench copies share it, and the
// PC owner's real clipboard is never touched).

const log = require('../log');
const win = require('../win32');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DIGITS36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const k_ELobbyTypeFriendsOnly = 1;
const k_EAccountTypeChat = 8n;
const k_EChatInstanceFlagLobby = 0x40000n;

// CSteamID(id).IsValid() && .IsLobby() (steamclientpublic.h) for a lobby: a chat ID in a real universe
// with the lobby flag in its instance.
function isLobbyId(id) {
    const instance = (id >> 32n) & 0xfffffn;
    const type = (id >> 52n) & 0xfn;
    const universe = (id >> 56n) & 0xffn;
    return type === k_EAccountTypeChat && universe >= 1n && universe <= 4n && (instance & k_EChatInstanceFlagLobby) !== 0n;
}

function base36(id) {
    let v = BigInt(id), out = '';
    do { out = DIGITS36[Number(v % 36n)] + out; v /= 36n; } while (v > 0n);
    return out;
}

function formatCode(lobby, secret) {
    return `DRT-${base36(lobby)}-${secret}`;
}

// "drt-1abc-XYZ234" (any case, spaces and other characters ignored) -> {lobby (BigInt), secret}, or null
function parseCode(text) {
    const clean = String(text).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 63);
    const m = /^DRT-([0-9A-Z]+)-([0-9A-Z-]{4,8})$/.exec(clean);
    if (!m) return null; // (a secret with a dash parses, as in C++, but can never match one we make)
    let lobby = 0n;
    for (const c of m[1]) lobby = lobby * 36n + BigInt(DIGITS36.indexOf(c));
    // (C++ wraps a number past 64 bits; refusing it is safer and no real code is that long)
    if (lobby >= 1n << 64n || !isLobbyId(lobby)) return null;
    return { lobby, secret: m[2] };
}

function newSecret(randomBytes) {
    const bytes = randomBytes(6);
    return Array.from(bytes, b => ALPHABET[b % 32]).join('');
}

// A C string, at most max characters. (readCString(n) reads n bytes and does not stop at the NUL.)
function cString(p, max) {
    const s = p.readCString() || '';
    return s.length > max ? s.slice(0, max) : s;
}

// --- the clipboard (CF_TEXT), or the test file ---------------------------------------------------
let clipboardApi = null;
function clipboard() {
    if (clipboardApi) return clipboardApi;
    const u = Process.findModuleByName('user32.dll') || Module.load('user32.dll');
    const k = Process.getModuleByName('kernel32.dll');
    const f = (m, n, r, a) => new NativeFunction(m.getExportByName(n), r, a, 'stdcall');
    clipboardApi = {
        open: f(u, 'OpenClipboard', 'int', ['pointer']), close: f(u, 'CloseClipboard', 'int', []),
        empty: f(u, 'EmptyClipboard', 'int', []), set: f(u, 'SetClipboardData', 'pointer', ['uint32', 'pointer']),
        get: f(u, 'GetClipboardData', 'pointer', ['uint32']),
        alloc: f(k, 'GlobalAlloc', 'pointer', ['uint32', 'size_t']), lock: f(k, 'GlobalLock', 'pointer', ['pointer']),
        unlock: f(k, 'GlobalUnlock', 'int', ['pointer']), free: f(k, 'GlobalFree', 'pointer', ['pointer']),
    };
    return clipboardApi;
}
const CF_TEXT = 1, GMEM_MOVEABLE = 2;

function clipboardSet(text) {
    const testFile = win.getEnv('DRTC_TEST_CLIPBOARD');
    if (testFile) { File.writeAllText(testFile, text); return true; }
    const c = clipboard();
    if (!c.open(NULL)) return false;
    try {
        c.empty();
        const h = c.alloc(GMEM_MOVEABLE, text.length + 1);
        if (h.isNull()) return false;
        c.lock(h).writeAnsiString(text);
        c.unlock(h);
        if (c.set(CF_TEXT, h).isNull()) { c.free(h); return false; }
        return true;
    } finally { c.close(); }
}

function clipboardGet() {
    const testFile = win.getEnv('DRTC_TEST_CLIPBOARD');
    if (testFile) { try { return File.readAllText(testFile).slice(0, 127); } catch (e) { return ''; } }
    const c = clipboard();
    if (!c.open(NULL)) return '';
    try {
        const h = c.get(CF_TEXT);
        if (h.isNull()) return '';
        const p = c.lock(h);
        if (p.isNull()) return '';
        const text = cString(p, 127);
        c.unlock(h);
        return text;
    } finally { c.close(); }
}

// --- the module ---------------------------------------------------------------------------------
class InviteCode {
    constructor(core) {
        this.core = core;
        this.secret = '';
        const steam = Process.getModuleByName('steam_api.dll');
        const sf = (name, ret, args) => {
            const at = steam.findExportByName(name);
            return at ? new NativeFunction(at, ret, args, 'mscdecl') : null;
        };
        this.steam = {
            setLobbyType: sf('SteamAPI_ISteamMatchmaking_SetLobbyType', 'bool', ['pointer', 'uint64', 'int']),
            overlayEnabled: sf('SteamAPI_ISteamUtils_IsOverlayEnabled', 'bool', ['pointer']),
            openInvite: sf('SteamAPI_ISteamFriends_ActivateGameOverlayInviteDialog', 'void', ['pointer', 'uint64']),
            getMemberData: sf('SteamAPI_ISteamMatchmaking_GetLobbyMemberData', 'pointer', ['pointer', 'uint64', 'uint64', 'pointer']),
            setMemberData: sf('SteamAPI_ISteamMatchmaking_SetLobbyMemberData', 'void', ['pointer', 'uint64', 'pointer', 'pointer']),
        };
        const bcrypt = Process.findModuleByName('bcrypt.dll') || Module.load('bcrypt.dll');
        const genRandom = new NativeFunction(bcrypt.getExportByName('BCryptGenRandom'), 'int32', ['pointer', 'pointer', 'uint32', 'uint32'], 'stdcall');
        this.randomBytes = n => {
            const buf = Memory.alloc(n);
            if (genRandom(NULL, buf, n, 2 /* BCRYPT_USE_SYSTEM_PREFERRED_RNG */) !== 0) throw new Error('BCryptGenRandom failed');
            return new Uint8Array(buf.readByteArray(n));
        };
        this.drtCodeKey = Memory.allocAnsiString('drt-code');
        const cb = (name, f, ret, args) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { log.error(`invite ${name} failed`, e); return ret === 'void' ? undefined : 0; }
        }, ret, args, 'mscdecl');
        // the core calls these; kept as fields so they live as long as the module
        this.callbacks = [
            cb('overlay', () => (this.overlay() ? 1 : 0), 'int', []),
            cb('copy', refresh => (this.copy(refresh !== 0) ? 1 : 0), 'int', ['int']),
            cb('join', () => (this.join() ? 1 : 0), 'int', []),
            cb('holds', member => (this.holds(member) ? 1 : 0), 'int', ['uint64']),
            cb('announce', (lobby, secret) => this.announce(lobby, secret), 'void', ['uint64', 'pointer']),
            cb('reset', () => { this.secret = ''; }, 'void', []),
        ];
        core.inviteClaim(...this.callbacks); // before drt_start
    }

    bind() {}
    begin() {}
    tick() {}

    // host: Steam's overlay invite dialog
    overlay() {
        const l = this.core.lobby();
        if (!l.hosting || l.lobby.equals(0)) return false;
        const s = this.steam;
        if (!s.openInvite || (s.overlayEnabled && !s.overlayEnabled(l.utils))) {
            this.core.setStatus('The Steam overlay is off. Turn it on in Steam (Settings > In Game), or share a friend code.');
            return false;
        }
        s.openInvite(l.friends, l.lobby);
        this.core.setStatus('Pick friends in the Steam overlay. They join when they accept.');
        return true; // (the core then admits whoever joins the private lobby)
    }

    // host: copy the code, making one first if needed
    copy(refresh) {
        const l = this.core.lobby();
        if (!l.hosting || l.lobby.equals(0)) return false;
        if (refresh || !this.secret) this.secret = newSecret(this.randomBytes);
        // friends-only, so Steam lets a friend in by the lobby's ID (an invisible lobby refused them: "an
        // invite may be required"); who may connect is still checked by the code's secret
        if (!l.openLobby && this.steam.setLobbyType) this.steam.setLobbyType(l.matchmaking, l.lobby, k_ELobbyTypeFriendsOnly);
        const code = formatCode(BigInt(l.lobby.toString()), this.secret);
        let ok;
        if (win.getEnv('DRTC_FAKE_STEAM') && !win.getEnv('DRTC_TEST_CLIPBOARD')) {
            this.core.log(`test: (not copied to the clipboard) ${code}`); // the bench never touches the owner's clipboard
            ok = true;
        } else {
            ok = clipboardSet(code);
        }
        const text = ok ? `${refresh ? 'New' : 'Friend'} code copied: {0}  Friends paste it with JOIN WITH FRIEND CODE.` : "Code: {0} (couldn't copy it)";
        this.core.setStatus(text.replace('{0}', code), require('./i18n').t(text, code));
        return ok;
    }

    // guest: join with the code on the clipboard
    join() {
        const parsed = parseCode(clipboardGet());
        if (!parsed) {
            this.core.setStatus("Copy your friend's code (DRT-...) first, then choose JOIN WITH FRIEND CODE.");
            return false;
        }
        return this.core.inviteJoin(uint64(parsed.lobby.toString()), parsed.secret);
    }

    // host: does this lobby member hold the current code?
    holds(member) {
        if (!this.secret || !this.steam.getMemberData) return false;
        const l = this.core.lobby();
        const v = this.steam.getMemberData(l.matchmaking, l.lobby, member, this.drtCodeKey);
        const held = v.isNull() ? '' : cString(v, 16);
        const ok = held === this.secret;
        const key = `${member}:${ok}`;
        if (this.lastHolds !== key) { // (once per member and answer: this runs every poll)
            this.lastHolds = key;
            this.core.log(`invite: member ${member} ${ok ? 'holds the code' : `does not hold the code (has "${held}")`}`);
        }
        return ok;
    }

    // guest, in the lobby after joining with a code: our secret into our member data
    announce(lobby, secret) {
        if (!this.steam.setMemberData) return;
        const l = this.core.lobby();
        this.steam.setMemberData(l.matchmaking, lobby, this.drtCodeKey, secret);
        this.core.log(`invite: sent our code to lobby ${lobby}`);
    }
}

module.exports = { InviteCode, parseCode, formatCode, base36, isLobbyId, newSecret };
