'use strict';
// The wire format and the session handshake (was src/online/protocol.h, drnet::). Plain JavaScript, no Frida:
// tests/protocol.test.js runs it under Node. A packet is a 32-byte header (magic, version, type, body size,
// sequence number, the session's 16-byte nonce) and a fixed-size body per type. Nothing in a packet names a
// player, a file, a path or a script: who sent it is the Steam connection's (authenticated) identity.

const Magic = 0x4f325244, Version = 23, VersionText = '23';
const HeaderBytes = 32, FingerprintBytes = 32, MaxPacketBytes = 704;
const Type = { Challenge: 1, Hello: 2, Ready: 3, Ping: 4, Pong: 5, Pick: 6, SeatUpdate: 7, Activity: 8, Award: 9, Collect: 10,
    MissionFrame: 11, MissionTiles: 12, MissionActors: 13, MissionInput: 14, MissionEnd: 15, Appearance: 16, Resident: 17,
    MenuCommand: 18, MenuState: 19, CrewEntry: 20, VoteOpen: 21, VoteText: 22, VotePick: 23, VoteMarks: 24, VoteClose: 25,
    LobbyRules: 26, StatGain: 27, LivingSeats: 28, ReturnLobby: 29, RoadPause: 30, VoteRoll: 31, Sound: 32, Light: 33,
    ReadyUp: 34, ReadyState: 35, Particles: 36, World: 37 };
// body bytes by type (index = type), as drnet::body_bytes computed them from the C++ records
const BODY = [0, 32, 32, 32, 8, 8, 211, 220, 1, 2, 211, 29, 635, 215, 10, 4, 212, 221, 13, 208, 202, 49, 205, 5, 8, 4, 38, 5, 1, 1, 1,
    13, 160, 176, 1, 2, 656, 668];
const Phase = { AwaitChallenge: 0, AwaitHello: 1, AwaitReady: 2, Ready: 3, Closed: 4 };
const U32_MAX = 0xffffffff;

const typeValid = t => Number.isInteger(t) && t >= Type.Challenge && t <= Type.World;
const bodyBytes = t => (typeValid(t) ? BODY[t] : 0);
const rd32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const wr32 = (b, o, v) => { for (let i = 0; i < 4; i++) b[o + i] = (v >>> (8 * i)) & 0xff; };

// a received packet (bytes: Uint8Array of the whole message) -> {type, seq, nonce, body, size} or null
function decode(b) {
    if (!b || b.length < HeaderBytes || b.length > MaxPacketBytes) return null;
    if (rd32(b, 0) !== Magic || b[4] !== Version || b[5] !== 0 || b[7] !== 0) return null;
    const type = b[6];
    if (!typeValid(type)) return null;
    const n = rd32(b, 8);
    if (n !== b.length - HeaderBytes || n !== bodyBytes(type)) return null;
    const seq = rd32(b, 12);
    if (seq === 0) return null;
    return { type, seq, nonce: b.subarray(16, 32), body: b.subarray(HeaderBytes), size: n };
}
// the header for (type, seq, nonce) into dst (32 bytes); false when the type or size is wrong
function encodeHeader(dst, type, seq, nonce, size) {
    if (!dst || !nonce || !seq || !typeValid(type) || size > MaxPacketBytes - HeaderBytes || size !== bodyBytes(type)) return false;
    dst.fill(0, 0, HeaderBytes); wr32(dst, 0, Magic); dst[4] = Version; dst[6] = type;
    wr32(dst, 8, size); wr32(dst, 12, seq); dst.set(nonce.subarray(0, 16), 16);
    return true;
}
function encode(type, seq, nonce, body) {
    const out = new Uint8Array(HeaderBytes + (body ? body.length : 0));
    if (!body || !encodeHeader(out, type, seq, nonce, body.length)) return null;
    out.set(body, HeaderBytes);
    return out;
}

const equalBytes = (a, b, n) => { for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false; return true; };
// what each side may send once the session is ready (the rest closes the connection)
const FROM_GUEST = new Set([Type.Pick, Type.MissionInput, Type.VotePick, Type.MenuCommand, Type.ReturnLobby, Type.ReadyUp]);
const FROM_HOST = new Set([Type.SeatUpdate, Type.Activity, Type.Award, Type.Collect, Type.MissionFrame, Type.MissionTiles,
    Type.MissionActors, Type.MissionEnd, Type.Appearance, Type.Resident, Type.CrewEntry, Type.VoteOpen, Type.VoteText, Type.MenuState,
    Type.VoteMarks, Type.VoteClose, Type.LobbyRules, Type.StatGain, Type.LivingSeats, Type.VoteRoll, Type.Sound, Type.Light,
    Type.ReadyState, Type.Particles, Type.World]);

// drnet::Session: the host sends Challenge (the pack's fingerprint, a random nonce), the guest answers Hello,
// the host Ready; every packet after carries the nonce and the next sequence number.
class Session {
    constructor() { this.host = false; this.phase = Phase.Closed; this.tx = 0; this.rx = 0; this.nonce = new Uint8Array(16); this.fingerprint = new Uint8Array(32); }
    begin(isHost, fingerprint, seed) {
        this.host = isHost; this.phase = isHost ? Phase.AwaitHello : Phase.AwaitChallenge; this.tx = this.rx = 0;
        this.fingerprint.set(fingerprint.subarray(0, 32)); this.nonce.fill(0); if (isHost) this.nonce.set(seed.subarray(0, 16));
    }
    // called only after Steam authenticated and authorized the peer
    accept(p) {
        if (this.phase === Phase.Closed || this.rx === U32_MAX || p.seq !== this.rx + 1) return false;
        if (this.phase === Phase.AwaitChallenge) {
            if (p.type !== Type.Challenge || !equalBytes(p.body, this.fingerprint, 32)) return false;
            if (p.nonce.every(v => v === 0)) return false;
            this.nonce.set(p.nonce); this.phase = Phase.AwaitReady;
        } else {
            if (!equalBytes(p.nonce, this.nonce, 16)) return false;
            if (this.phase === Phase.AwaitHello) {
                if (p.type !== Type.Hello || !equalBytes(p.body, this.fingerprint, 32)) return false;
                this.phase = Phase.Ready;
            } else if (this.phase === Phase.AwaitReady) {
                if (p.type !== Type.Ready || !equalBytes(p.body, this.fingerprint, 32)) return false;
                this.phase = Phase.Ready;
            } else if (p.type !== Type.Ping && p.type !== Type.Pong && p.type !== Type.RoadPause) {
                if (!(this.host ? FROM_GUEST : FROM_HOST).has(p.type)) return false;
            }
        }
        this.rx = p.seq;
        return true;
    }
}

// an individual (person) Steam ID in the public universe (id: BigInt)
function individualSteamId(id) {
    const lo = Number(id & 0xffffffffn), hi = Number((id >> 32n) & 0xffffffffn);
    return lo !== 0 && hi >>> 24 === 1 && ((hi >>> 20) & 15) === 1 && (hi & 0xfffff) === 1;
}
// CSteamID::IsValid and IsLobby (id: BigInt)
function steamIdValid(id) {
    const account = Number(id & 0xffffffffn), instance = Number((id >> 32n) & 0xfffffn), type = Number((id >> 52n) & 15n), universe = Number(id >> 56n);
    if (type <= 0 || type >= 11 || universe <= 0 || universe >= 5) return false;
    if (type === 1 && (account === 0 || instance !== 1)) return false;
    if (type === 7 && (account === 0 || instance !== 0)) return false;
    if (type === 3 && account === 0) return false;
    return true;
}
const steamIdLobby = id => Number((id >> 52n) & 15n) === 8 && (Number((id >> 32n) & 0xfffffn) & 0x40000) !== 0;

// drnet::Access::parse (access.ini's allowlist): up to 16 individual Steam IDs, comma separated, spaces and
// tabs around them; "" is an empty list. Returns the IDs (BigInt) or null when anything is wrong.
function parseAccessIds(text) {
    const ids = [];
    if (typeof text !== 'string') return null;
    const n = text.length, blank = c => c === ' ' || c === '\t', digit = c => c >= '0' && c <= '9';
    let i = 0;
    while (i < n) {
        while (i < n && blank(text[i])) i++;
        if (i >= n) break;
        let v = 0n, digits = 0;
        while (i < n && digit(text[i])) { v = v * 10n + BigInt(text.charCodeAt(i++) - 48); digits++; if (v >= 1n << 64n) return null; }
        if (!digits || !individualSteamId(v) || ids.includes(v) || ids.length === 16) return null;
        ids.push(v);
        while (i < n && blank(text[i])) i++;
        if (i < n && text[i] !== ',') return null;
        if (i < n) { i++; while (i < n && blank(text[i])) i++; if (i >= n) return null; }
    }
    return ids;
}

// drnet::Rate: 60 packets in hand, one more every 34 ms (now: milliseconds)
class Rate {
    constructor() { this.at = 0; this.tokens = 60; }
    take(now) {
        if (now < this.at) return false;
        if (!this.at) this.at = now;
        const add = Math.floor((now - this.at) / 34);
        if (add) { this.tokens = Math.min(60, this.tokens + add); this.at += add * 34; }
        if (!this.tokens) return false;
        this.tokens--; return true;
    }
}

module.exports = { Magic, Version, VersionText, HeaderBytes, FingerprintBytes, MaxPacketBytes, Type, Phase, typeValid, bodyBytes,
    decode, encode, encodeHeader, Session, Rate, individualSteamId, steamIdValid, steamIdLobby, parseAccessIds };
