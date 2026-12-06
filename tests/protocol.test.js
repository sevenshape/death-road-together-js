'use strict';
// The wire format, the session handshake, the rate limit, Steam IDs and the allowlist (frida/src/protocol.js),
// under plain Node: `node tests/protocol.test.js`. Ported from tests/protocol_test.cpp (step 38: no C++ left);
// the C++ test's character / seat / mission / vote / catalog checks went with the C++ copies they tested.
const assert = require('assert');
const P = require('../frida/src/protocol');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const T = P.Type;
const u8 = (...a) => Uint8Array.from(a);
const pad = (head, n) => { const b = new Uint8Array(n); b.set(head); return b; };

// ---- the allowlist ----
const A = '76561198000000001', B = '76561198000000002';
check(P.parseAccessIds('').length === 0, 'empty list');
let ids = P.parseAccessIds(`${A}, ${B}`);
check(ids && ids.length === 2 && ids[0] === BigInt(A) && ids[1] === BigInt(B), 'two ids');
check(P.parseAccessIds(` \t${A}\t,\t${B} `).length === 2, 'spaces and tabs');
for (const s of ['1', '0', '-1', `${A}x`, '18446744073709551616', `${A},`, `${A},${A}`, `${A};${B}`, `${A}\n`, ` , ${A}`])
    check(P.parseAccessIds(s) === null, `refused: ${JSON.stringify(s)}`);
const seventeen = Array.from({ length: 17 }, (_, i) => String(BigInt(A) + BigInt(i))).join(',');
check(P.parseAccessIds(seventeen) === null, 'at most 16');
check(P.parseAccessIds(seventeen.split(',').slice(0, 16).join(',')).length === 16, '16 is fine');

// ---- Steam IDs ----
check(P.individualSteamId(BigInt(A)), 'an individual');
check(!P.individualSteamId(0x0110000100000000n), 'account 0');
check(!P.individualSteamId(0x0110000200000001n), 'instance 2');
const lobby = 0x0184000000000001n; // public universe, chat, lobby instance flag
check(P.steamIdValid(lobby) && P.steamIdLobby(lobby), 'a lobby');
check(!P.steamIdLobby(BigInt(A)), 'a person is not a lobby');
check(!P.steamIdValid(0n) && !P.steamIdValid(0x0584000000000001n) && !P.steamIdValid(0x01b4000000000001n), 'invalid universe / type');

// ---- encode / decode ----
const fp = pad([1, 3, 5], 32), seed = pad([4, 2, 1], 16), stamp = pad([7], 8);
const host = new P.Session(), guest = new P.Session();
host.begin(true, fp, seed); guest.begin(false, fp, seed);
let buf = P.encode(T.Challenge, ++host.tx, host.nonce, fp);
check(buf.length === 64, 'challenge size');
let p = P.decode(buf);
check(p && guest.accept(p), 'challenge accepted');
check(!guest.accept(p), 'replay refused');
p = P.decode(P.encode(T.Hello, ++guest.tx, guest.nonce, fp)); check(p && host.accept(p), 'hello');
p = P.decode(P.encode(T.Ready, ++host.tx, host.nonce, fp)); check(p && guest.accept(p) && guest.phase === P.Phase.Ready, 'ready');
buf = P.encode(T.Ping, ++guest.tx, guest.nonce, stamp); p = P.decode(buf); check(p && host.accept(p), 'ping');
check(!host.accept(p), 'ping replay');
buf[16] ^= 1; buf.set([...new Uint8Array(new Uint32Array([host.rx + 1]).buffer)], 12); p = P.decode(buf); check(p && !host.accept(p), 'wrong nonce');
guest.begin(false, fp, seed); buf = P.encode(T.Challenge, 1, seed, fp); buf[32] ^= 1; p = P.decode(buf); check(p && !guest.accept(p), 'wrong fingerprint');
for (let size = 0; size < 64; size++) check(!P.decode(buf.subarray(0, size)), `short ${size}`);
check(!P.decode(new Uint8Array(P.MaxPacketBytes + 1)), 'too long');
buf = P.encode(T.Challenge, 1, seed, fp); buf[7] = 1; check(!P.decode(buf), 'reserved byte'); buf[7] = 0; buf[6] = 250; check(!P.decode(buf), 'unknown type');
buf = P.encode(T.Ping, 1, seed, stamp); buf.set([255, 255, 255, 255], 8); check(!P.decode(buf), 'size field');
check(P.encode(T.Hello, 0, seed, fp) === null, 'sequence 0');
check(P.encode(T.Hello, 1, seed, stamp) === null, 'wrong body size');

// every bit of the pack fingerprint is checked in Challenge, Hello and Ready
for (let bit = 0; bit < 256; bit++) {
    const other = fp.slice(); other[bit >> 3] ^= 1 << (bit & 7);
    for (const type of [T.Challenge, T.Hello, T.Ready]) {
        const r = new P.Session(); r.begin(type === T.Hello, fp, seed);
        if (type === T.Ready) { r.phase = P.Phase.AwaitReady; r.nonce.set(seed); }
        const q = P.decode(P.encode(type, 1, seed, other)), phase = r.phase;
        check(q && !r.accept(q) && r.rx === 0 && r.phase === phase, `fingerprint bit ${bit} type ${type}`);
    }
}
// no unknown type, appended byte, other version or game record before the handshake
for (let type = 0; type < 256; type++) if (!P.typeValid(type)) { buf = P.encode(T.Ping, 1, seed, stamp); buf[6] = type; check(!P.decode(buf), `type ${type}`); }
const pick = new Uint8Array(P.bodyBytes(T.Pick));
buf = P.encode(T.Pick, 1, seed, pick);
const longer = new Uint8Array(buf.length + 1); longer.set(buf); check(!P.decode(longer), 'appended byte');
buf[4] = 2; check(!P.decode(buf), 'other version');
for (const isHost of [false, true]) { const s = new P.Session(); s.begin(isHost, fp, seed); check(!s.accept(P.decode(P.encode(T.Pick, 1, seed, pick))), 'record before the handshake'); }

// who may send what once ready
const fromGuest = new Set([T.Pick, T.MissionInput, T.VotePick, T.MenuCommand, T.ReturnLobby, T.ReadyUp]);
for (let t = 6; t <= 37; t++) {
    const q = P.decode(P.encode(t, 1, seed, new Uint8Array(P.bodyBytes(t))));
    check(q, `type ${t} encodes`);
    for (const isHost of [false, true]) {
        const s = new P.Session(); s.begin(isHost, fp, seed); s.phase = P.Phase.Ready; s.nonce.set(seed);
        const expected = t === T.RoadPause || (isHost ? fromGuest.has(t) : !fromGuest.has(t));
        check(s.accept(q) === expected, `type ${t} to the ${isHost ? 'host' : 'guest'}`);
    }
}
// body sizes the JS records use
check(P.bodyBytes(T.Sound) === 160 && P.bodyBytes(T.Light) === 0xb0 && P.bodyBytes(T.ReadyUp) === 1 && P.bodyBytes(T.ReadyState) === 2 &&
    P.bodyBytes(T.Particles) === 656 && P.bodyBytes(T.World) === 668 && P.bodyBytes(T.Pick) === 211 && P.bodyBytes(T.SeatUpdate) === 220 &&
    P.bodyBytes(T.MissionInput) === 10 && P.bodyBytes(T.CrewEntry) === 202 && P.typeValid(T.World) && !P.typeValid(T.World + 1), 'body sizes');

// ---- the rate limit ----
const r = new P.Rate();
for (let i = 0; i < 60; i++) check(r.take(1000), `token ${i}`);
check(!r.take(1000) && r.take(1034) && !r.take(1033), 'refill every 34 ms');

// ---- hostile input: random bytes, and valid headers with random bodies ----
let rng = 83;
const next = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng >>> 24; };
const noise = new Uint8Array(P.MaxPacketBytes);
for (let t = 0; t < 100000; t++) { for (let i = 0; i < noise.length; i++) noise[i] = next(); P.decode(noise.subarray(0, t % (P.MaxPacketBytes + 1))); }
for (let t = 0; t < 10000; t++) {
    const type = 1 + (t % 37), body = new Uint8Array(P.bodyBytes(type));
    for (let i = 0; i < body.length; i++) body[i] = next();
    const q = P.decode(P.encode(type, 1 + t, seed, body));
    check(q && q.type === type && q.size === body.length && q.body.every((v, i) => v === body[i]), `random body ${t}`);
}

// ---- the modules' own copies of the packet types (`const Type = { ... }`) match protocol.js ----
const fs = require('fs'), path = require('path');
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
let copies = 0;
for (const file of walk(path.join(__dirname, '..', 'frida', 'src')).filter(f => f.endsWith('.js'))) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/const Type = \{([^}]*)\}/g)) {
        copies++;
        for (const [, name, value] of m[1].matchAll(/(\w+):\s*(\d+)/g))
            check(T[name] === Number(value), `${path.basename(file)}: Type.${name} = ${value}, protocol.js says ${T[name]}`);
    }
}
check(copies > 10, 'found the modules\' Type copies');

console.log(`PASS: ${checks} protocol / handshake / access / rate / module-type checks; 100000 malformed packets; 10000 random bodies`);
