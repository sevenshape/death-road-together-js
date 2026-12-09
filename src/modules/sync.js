'use strict';
// The host's sound and lighting on the guests, ported from src/online/sound_sync.h and light_sync.h.
//
// Sound: the game synthesizes its effects in "voices" (0x6a8180, 0xa8 bytes each, count at 0x4d1050; +0 the
// generator, +0xc the frame it started, +0x14 priority, +0x18 = -1 released, the rest synth parameters).
// Each tick the host sends a voice that started since the last look (at most 60 a second) and a stop for
// one that ended or was released; a guest starts the same voice with the game's own 0x4090b0 and releases
// it when the host's does. Only the known synth generators are accepted: a guest never calls an address it
// didn't check.
// Light: the host sends its lighting block (0x9d62b0, 0xb0 bytes) when it changes, at most 4 times a
// second; a guest checks every value (finite floats, the size and mode small integers) and keeps it for
// the drawing (world-view.js applies it: this.lightBlock, 0xb0 bytes, then the have flag).

const log = require('../log');

const Type = { Sound: 32, Light: 33 }; // protocol.js (checked by tests/protocol.test.js)
const VOICES = 0x6a8180, VOICE_BYTES = 0xa8, MAX_VOICES = 64, SOUND_BYTES = 160, LIGHT_BYTES = 0xb0;
const Op = { Start: 1, Stop: 2 };
const GENERATORS = new Set([0x4aa580, 0x4aa850, 0x4aaa90, 0x4aad50, 0x4aaf60, 0x4ab200, 0x4ab580, 0x4ab830, 0x4aba10, 0x4abd70,
    0x4abf40, 0x4ac610, 0x4ac7a0, 0x4acbb0, 0x4acdb0, 0x4acf90, 0x4ad200, 0x4ad5c0, 0x4ad7c0, 0x4ada20, 0x4ade80, 0x4ae120, 0x4ae500,
    0x4ae740, 0x4aea50, 0x4aec00]);

// light_sync.h receive's check: every value an ordinary number; the light size (0x18) and mode (0x1c)
// small non-negative integers
function lightValid(block) {
    const dv = new DataView(block.buffer, block.byteOffset, LIGHT_BYTES);
    for (let o = 0; o < LIGHT_BYTES; o += 4) {
        if (o === 0x18 || o === 0x1c) { const v = dv.getInt32(o, true); if (v < 0 || v > 1000000) return false; continue; }
        const x = dv.getFloat32(o, true);
        if (!Number.isFinite(x) || Math.abs(x) > Math.fround(1e7)) return false;
    }
    return true;
}
// sound_sync.h receive's check
function soundValid(b) {
    const slot = b[0], op = b[1], generator = new DataView(b.buffer, b.byteOffset).getUint32(4, true);
    return slot < MAX_VOICES && (op === Op.Start || op === Op.Stop) && GENERATORS.has(generator);
}

class Sync {
    constructor(core) {
        this.core = core;
        this.startVoice = new NativeFunction(ptr(0x4090b0), 'pointer', ['uint32', 'int'], 'mscdecl');
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.seen = [...Array(MAX_VOICES)].map(() => ({ gen: 0, start: 0, released: false }));
        this.local = [...Array(MAX_VOICES)].map(() => null);
        this.window = 0; this.inWindow = 0;
        this.lastLight = new Uint8Array(LIGHT_BYTES); this.lightSentAt = 0;
        this.lightBlock = Memory.alloc(LIGHT_BYTES + 4); // (the host's block as received, then the have flag at +0xb0)
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('sound_tick', () => this.soundTick(), 'void', [], undefined),
            cb('sound_receive', (body, size) => (this.soundReceive(new Uint8Array(body.readByteArray(size))) ? 1 : 0), 'int', ['pointer', 'int'], 0),
            cb('sound_reset', () => { this.seen.forEach(s => { s.gen = 0; s.start = 0; s.released = false; }); this.local.fill(null); }, 'void', [], undefined),
            cb('light_tick', () => this.lightTick(), 'void', [], undefined),
            cb('light_receive', (body, size) => (this.lightReceive(new Uint8Array(body.readByteArray(size))) ? 1 : 0), 'int', ['pointer', 'int'], 0),
            cb('light_reset', () => { this.lastLight.fill(0); this.lightBlock.add(LIGHT_BYTES).writeU8(0); }, 'void', [], undefined),
        ];
        core.syncClaim(...this.callbacks); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`sync ${what} failed`, e);
    }
    bind() {}
    begin() {}
    tick() {}

    get s() { return this._s || (this._s = this.core.syncState()); }
    partyActive() { return !!this.core.runState().partyActive.readU8(); }
    audioOn() { return ptr(0x9526eb).readU8() !== 0; }
    count() { const n = ptr(0x4d1050).readS32(); return n < 0 ? 0 : n > MAX_VOICES ? MAX_VOICES : n; }
    bump(p) { p.writeU32((p.readU32() + 1) >>> 0); }

    // host: new and ended voices since the last look
    soundTick() {
        if (!this.core.lobby().hosting || !this.partyActive() || !this.audioOn()) return;
        const n = this.count();
        if (!n) return;
        const voices = new Uint8Array(ptr(VOICES).readByteArray(n * VOICE_BYTES)), dv = new DataView(voices.buffer);
        for (let i = 0; i < n; i++) {
            const o = i * VOICE_BYTES, gen = dv.getUint32(o, true), start = dv.getUint32(o + 0xc, true), released = dv.getInt32(o + 0x18, true) === -1;
            const seen = this.seen[i];
            if (gen && (gen !== seen.gen || start !== seen.start)) {
                // (at most 60 new sounds a second go out: a huge fight can't flood the guests)
                const now = this.now();
                if (now - this.window >= 1000) { this.window = now; this.inWindow = 0; }
                if (GENERATORS.has(gen) && this.inWindow < 60) {
                    ++this.inWindow;
                    const s = new Uint8Array(SOUND_BYTES); s[0] = i; s[1] = Op.Start;
                    new DataView(s.buffer).setUint32(4, gen, true);
                    s.set(voices.subarray(o + 0x10, o + VOICE_BYTES), 8);
                    this.core.broadcast(Type.Sound, Array.from(s));
                    this.bump(this.s.soundSent);
                }
            } else if (seen.gen && GENERATORS.has(seen.gen) && (!gen || (released && !seen.released))) {
                const s = new Uint8Array(SOUND_BYTES); s[0] = i; s[1] = Op.Stop;
                new DataView(s.buffer).setUint32(4, seen.gen, true);
                this.core.broadcast(Type.Sound, Array.from(s));
            }
            seen.gen = gen; seen.start = start; seen.released = released;
        }
    }
    // guest: start or release the voice the host's slot holds
    soundReceive(b) {
        if (this.core.lobby().hosting || b.length < SOUND_BYTES || !soundValid(b)) return false;
        this.bump(this.s.soundReceived);
        if (!this.partyActive() || !this.audioOn()) return true;
        const slot = b[0], generator = new DataView(b.buffer, b.byteOffset).getUint32(4, true);
        const params = b.subarray(8, SOUND_BYTES); // the voice's bytes 0x10..0xa8
        if (b[1] === Op.Stop) {
            const l = this.local[slot];
            if (l && l.v.readU32() === l.gen && l.v.add(0xc).readU32() === l.start) l.v.add(0x18).writeS32(-1);
            this.local[slot] = null;
            return true;
        }
        const v = this.startVoice(generator, (params[0x14 - 0x10] << 24) >> 24);
        if (v.isNull() || v.compare(ptr(VOICES)) < 0 || v.compare(ptr(VOICES + MAX_VOICES * VOICE_BYTES)) >= 0) return true; // (no free voice)
        // the host's parameters; our own fresh playback state (+0x1c..+0x2b, zeroed by 0x4090b0) and release flag
        v.add(0x10).writeByteArray(Array.from(params.subarray(0, 0x18 - 0x10)));
        v.add(0x2c).writeByteArray(Array.from(params.subarray(0x2c - 0x10, VOICE_BYTES - 0x10)));
        this.local[slot] = { v, gen: v.readU32(), start: v.add(0xc).readU32() };
        this.bump(this.s.soundPlayed);
        return true;
    }

    // host: the lighting block when it changed (at most every 250 ms)
    lightTick() {
        if (!this.core.lobby().hosting || !this.partyActive()) return;
        const now = this.now();
        if (now - this.lightSentAt < 250) return;
        const block = new Uint8Array(ptr(0x9d62b0).readByteArray(LIGHT_BYTES));
        if (block.every((x, i) => x === this.lastLight[i])) return;
        this.lastLight = block; this.lightSentAt = now;
        this.core.broadcast(Type.Light, Array.from(block));
    }
    // guest: the host's lighting, checked, kept for the native draw
    lightReceive(b) {
        if (this.core.lobby().hosting || b.length < LIGHT_BYTES || !lightValid(b)) return false;
        this.lightBlock.writeByteArray(Array.from(b.subarray(0, LIGHT_BYTES)));
        this.lightBlock.add(LIGHT_BYTES).writeU8(1);
        return true;
    }
}

module.exports = { Sync, lightValid, soundValid, Type, GENERATORS };
