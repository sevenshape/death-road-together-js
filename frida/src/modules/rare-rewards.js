'use strict';
// The rare-rewards feature's dispatch handlers (part 1): the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll
// lets a character wear a collected rare's parts: an appearance field (+0xbe .. +0xca) may hold 0x4000 + i,
// collection entry i (rare-collection.js). The game's own code can't draw those, so the DLL wraps the game's
// functions that read them (dispatch slots: an exe function -> .drmod stub -> the DLL's handler, which calls
// the original through .drmod's trampoline). Reimplemented here from the DLL's disassembly (stock-runtime
// build; credit: the DRTC-UVULA feature pack). Slots (the game function each wraps):
//   5  (0x42b170, eax = a character's index)   the rare ids zeroed for the original, put back after
//   6  (0x4609e0, a, char, c)                  the 0x44 bytes from +0x94 saved; the rare head entries (+0xc0 /
//      +0xc2, kept only where the table allows) remembered for slot 24; the ids resolved (mode 0) with the body
//      size (+0xd0) and second look (+0xd6) kept; the original; the bytes and the remembered ones put back
//   7  (0x45b580, a, char) / 12 (0x45cff0, char, b, c, d)   resolved (mode 1) around the original
//   8  (0x429a30, char, x)                     resolved (mode 1); with a special (+0xd4) its sprite is returned
//      ((x | 0x7fffffe) + 7 special) * 32 + the body's sprite table, else the original's answer
//   24 (the original is a bare ret; called while slot 6's original draws, a, b, out10, out14, out18): for the
//      character slot 6 remembered, the rare head entries' sprites
//   25 (0x42be70)                              every collected rare's perk and trait into the lists
//      (recruit.js's register, the DLL's +0x2960), then the original (its arguments untouched)
// Left to the DLL for now: 1-3 (the appearance buttons), 4 (the picker: with the grid screen, the cheats
// step), 9-11 (the rare perk / trait markers), 21, and 0 (also cheats).
// The QA bits the DLL's own cosmetics test reads (its per-frame handler) are written into the DLL while it is
// there.
// Test switch DRTC_TEST_RARE_REWARDS: 1 = A/B (the DLL's handlers run; this runs beside them on a shadow and
// what the originals see / what is left is compared), 2 = A/B and put collected rares' parts on the party,
// 3 = live and the same.

const log = require('../log');
const { afterRareInit } = require('../rare-init');
const RC = require('./rare-collection');
const win = () => require('../win32');

const IMAGE = 0x2e0, ENTRY = 0x560, BASE = 0x4000, SAVE = 0x94, SAVE_N = 0x44;
const PARTS = [0xbe, 0xc6, 0xc8, 0xca, 0xc4, 0xc0, 0xc2];
const SLOTS = [5, 6, 7, 8, 12, 24, 25];
// the game's
const A = { charAt: 0x428bd0, current: 0x71e248, spritesLarge: 0x86ca3c, largeRow: 0x86c8b0, spritesSmall: 0x86c96c };
// the DLL's (stock-runtime build)
const DLL = { handlers: { 5: 0x8640, 6: 0x8890, 7: 0x8a40, 8: 0x8aa0, 12: 0x8d60, 24: 0xffe0, 25: 0x10150 }, table: 0x4bf70,
    cur: 0x14fc6c, h1: 0x14fc70, h2: 0x14fc74, qaStep: 0x14fc64, qaFlag: 0x152cd4, entries: 0x620b4, count: 0x620b0 };

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
// what a special may be used for (the DLL's +0x4c1b0, a byte per special for small / large bodies): bit 0 a
// body part (rare-collection.js's fits), bit 1 the first head part (+0xc0), bit 2 the second (+0xc2)
function partBits(v, large) {
    if (v > 0xa7) return 0;
    if (large) return v >= 1 && v <= 3 ? 7 : 0;
    if (v === 0) return 0;
    if (v === 87) return 3;
    if (v === 109 || v === 110) return 4;
    if (v === 124 || (v >= 136 && v <= 143)) return 6;
    return 7;
}
// an entry's second look (+0xd6, else its special)
const look2 = (t, e) => (u16(t, e + 0xd6) & 0x3fff) || u16(t, e + 0xd2);
const isRare = (v, count) => v >= BASE && v < count + BASE;

// The handlers, on an env (memory and the game; tests/rare-rewards.test.js gives a fake one):
//   r8 / r16 / r32 (a), w16 / w32 (a, v), read (a, n) -> Uint8Array, write (a, bytes)
//   charAt (i), orig (slot, args), table () -> the collection's bytes, count (), qaStep (), qaFlag (),
//   register (i) (a collected rare's perk and trait into the lists)
// s: what slot 6 remembers for slot 24 (the character; its head entries, -1 for none).
class RewardLogic {
    constructor(env) { this.env = env; this.s = { cur: 0, h1: -1, h2: -1 }; this.paths = {}; }
    path(k) { this.paths[k] = (this.paths[k] || 0) + 1; }
    // the character's ids resolved as dr_party_appearance (rare-collection.js); written back from +0x94
    resolve(ch, mode, keep) {
        const e = this.env, img = e.read(ch, IMAGE);
        const kept = keep ? keep.map(o => [o, u16(img, o)]) : [];
        RC.resolveAppearance(img, e.table(), e.count(), mode);
        for (const [o, v] of kept) { img[o] = v & 0xff; img[o + 1] = v >> 8; }
        e.write(ch + SAVE, img.subarray(SAVE, SAVE + SAVE_N));
    }
    slot5(index) {
        const e = this.env, ch = e.charAt(index), n = e.count();
        const was = PARTS.map(o => e.r16(ch + o));
        PARTS.forEach((o, k) => { if (isRare(was[k], n)) e.w16(ch + o, 0); });
        if (was.some(v => isRare(v, n))) this.path('5 rare'); else this.path('5 none');
        e.orig(5, [index]);
        const n2 = e.count();
        PARTS.forEach((o, k) => { if (isRare(was[k], n2)) e.w16(ch + o, was[k]); });
    }
    slot6(a, ch, c) {
        const e = this.env, saved = e.read(ch + SAVE, SAVE_N), old = Object.assign({}, this.s), n = e.count(), t = e.table();
        const head = (v, bit) => {
            if (!isRare(v, n)) return -1;
            const i = v - BASE, at = i * ENTRY;
            return partBits(look2(t, at), u16(t, at + 0xd0) !== 0) & bit ? i : -1;
        };
        this.s = { cur: ch >>> 0, h1: head(e.r16(ch + 0xc0), 2), h2: head(e.r16(ch + 0xc2), 4) };
        this.path(`6 heads ${this.s.h1 >= 0 ? 1 : 0}${this.s.h2 >= 0 ? 1 : 0}`);
        this.resolve(ch, 0, [0xd6, 0xd0]);
        const r = e.orig(6, [a, ch, c]);
        e.write(ch + SAVE, saved);
        this.s = old;
        return r;
    }
    wrapped(slot, ch, args) {
        const e = this.env, saved = e.read(ch + SAVE, SAVE_N);
        this.resolve(ch, 1);
        const r = e.orig(slot, args);
        e.write(ch + SAVE, saved);
        return r;
    }
    slot7(a, ch) { this.path('7'); return this.wrapped(7, ch, [a, ch]); }
    slot12(ch, b, c, d) { this.path('12'); return this.wrapped(12, ch, [ch, b, c, d]); }
    slot8(ch, x) {
        const e = this.env, saved = e.read(ch + SAVE, SAVE_N);
        this.resolve(ch, 1);
        const special = e.r16(ch + 0xd4);
        let r;
        if (special) {
            this.path('8 special');
            r = (((((x | 0x7fffffe) + special * 7) >>> 0) << 5) + this.sprites(e.r16(ch + 0xd0) !== 0)) >>> 0;
        } else { this.path('8 original'); r = e.orig(8, [ch, x]); }
        e.write(ch + SAVE, saved);
        return r;
    }
    sprites(large) { const e = this.env; return large ? (e.r32(A.spritesLarge) + (e.r32(A.largeRow) << 5)) >>> 0 : e.r32(A.spritesSmall); }
    slot24(a, b, o10, o14, o18) {
        const e = this.env, s = this.s;
        if ((a >>> 0) !== s.cur) { this.path('24 other'); return; }
        const t = e.table();
        if (s.h1 >= 0) {
            const at = s.h1 * ENTRY, v = look2(t, at);
            e.w32(o14, (this.sprites(u16(t, at + 0xd0) !== 0) + ((v * 7 + (e.r8(b + 0x153) & 1)) << 5) - 0x80) >>> 0);
        }
        if (s.h2 < 0) { this.path(`24 h1 ${s.h1 >= 0 ? 1 : 0}`); return; }
        const at = s.h2 * ENTRY, v = look2(t, at), base = this.sprites(u16(t, at + 0xd0) !== 0);
        e.w32(o18, (base + ((v * 7 + e.r8(b + 0x152) % 3) << 5) - 0xe0) >>> 0);
        e.w32(o10, (base + v * 0xe0 - 0xe0) >>> 0);
        this.path(`24 h1 ${s.h1 >= 0 ? 1 : 0} h2`);
        if (e.qaStep() !== 0 && s.h1 >= 0 && s.h1 !== s.h2) e.qaFlag();
    }
    // before the original (which the thunk then jumps to with its arguments untouched)
    slot25() {
        const e = this.env, n = e.count();
        for (let i = 0; i < n; i++) e.register(i);
        this.path(n ? '25 rares' : '25 none');
    }
}

class RareRewards {
    constructor(core) {
        this.core = core;
        this.test = Number(win().getEnv('DRTC_TEST_RARE_REWARDS')) || 0;
        this.compare = this.test === 1 || this.test === 2; this.driving = this.test >= 2;
        this.ab = { checks: 0, mismatches: 0, said: 0 };
        this.installed = false; this.boots = 0; this.driveTick = 0; this.seen = new Set();
        this.charAt = new NativeFunction(ptr(A.charAt), 'uint32', ['int'], 'mscdecl');
        this.watchInit();
    }
    bind() {}
    begin() {}
    tick() { if (this.driving) { try { this.drive(); } catch (e) { this.fail('drive', e); } } }
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`rare rewards ${what} failed`, e); }
    get collection() { return this.core.modules && this.core.modules.RareCollection; }
    get recruit() { return this.core.modules && this.core.modules.Recruit; }

    liveEnv() {
        const P = a => ptr(a >>> 0), self = this;
        return {
            r8: a => P(a).readU8(), r16: a => P(a).readU16(), r32: a => P(a).readU32(),
            w16: (a, v) => P(a).writeU16(v), w32: (a, v) => P(a).writeU32(v >>> 0),
            read: (a, n) => new Uint8Array(P(a).readByteArray(n)), write: (a, b) => P(a).writeByteArray(b),
            charAt: i => self.charAt(i), orig: (slot, args) => self.orig[slot](...args),
            table: () => self.collection.table, count: () => self.collection.rareCount(),
            // the DLL's cosmetics test (its per-frame handler) reads these; nothing without it
            qaStep: () => (self.dll ? self.dll.base.add(DLL.qaStep).readU32() : 0),
            qaFlag: () => { if (self.dll) self.dll.base.add(DLL.qaFlag).writeU8(1); },
            register: i => self.recruit && self.recruit.register(self.collection.table.subarray(i * ENTRY, (i + 1) * ENTRY)),
        };
    }

    watchInit() {
        afterRareInit('rare rewards', (m, p) => { this.initArg = p; try { this.afterInit(m); } catch (e) { this.fail('after dr_rare_init', e); } });
    }

    afterInit(m) {
        this.boots++;
        const p = this.initArg, version = p.readU32();
        if (version < 7) { log.warn(`rare rewards: dr_rare_init's struct is version ${version}; the DLL keeps its handlers`); return; }
        const originals = p.add(0x14).readPointer(), dispatch = p.add(0x18).readPointer(), flags = p.add(0x24).readPointer();
        this.dll = { base: m.base, flags };
        if (!(flags.readU32() & 2)) { if (this.boots === 1) log.info('rare rewards: feature off (no rare-rewards.df)'); return; }
        if (!this.collection) { log.warn('rare rewards: no rare collection module; the DLL keeps its handlers'); return; }
        for (const i of SLOTS) {
            if (!m.base.add(DLL.table + 4 * i).readPointer().equals(m.base.add(DLL.handlers[i]))) { log.warn(`rare rewards: the DLL's slot ${i} isn't the known one; the DLL keeps its handlers`); return; }
        }
        if (!this.logic) this.setUp(originals);
        if (this.compare) { this.watchDll(m); log.info(`rare rewards: A/B against the DLL's handlers (boot ${this.boots}); ${this.abText()}`); return; }
        const current = SLOTS.map(i => dispatch.add(4 * i).readPointer());
        if (SLOTS.some((i, k) => !current[k].equals(m.base.add(DLL.handlers[i])) && !current[k].equals(this.entries[i]))) {
            log.warn('rare rewards: the dispatch slots hold something unexpected; the DLL keeps its handlers'); return;
        }
        this.syncFromDll();
        const range = Process.findRangeByAddress(dispatch), was = range ? range.protection : 'rw-';
        if (!was.includes('w')) Memory.protect(dispatch, 4 * 40, 'rw-');
        for (const i of SLOTS) dispatch.add(4 * i).writePointer(this.entries[i]);
        if (!was.includes('w')) Memory.protect(dispatch, 4 * 40, was);
        if (!this.installed) log.info(`rare rewards: slots ${SLOTS.join(', ')} in JS (boot ${this.boots})`);
        this.installed = true;
    }

    setUp(originals) {
        this.originalAt = Object.fromEntries(SLOTS.map(i => [i, originals.add(4 * i).readPointer()]));
        // the original's address where a thunk can jump through it
        this.cells = Memory.alloc(4 * 40);
        for (const i of SLOTS) this.cells.add(4 * i).writePointer(this.originalAt[i]);
        this.code = Memory.alloc(Process.pageSize);
        const sig = { 6: ['uint32', ['uint32', 'uint32', 'uint32']], 7: ['uint32', ['uint32', 'uint32']], 8: ['uint32', ['uint32', 'uint32']],
            12: ['uint32', ['uint32', 'uint32', 'uint32', 'uint32']], 24: ['void', ['uint32', 'uint32', 'uint32', 'uint32', 'uint32']] };
        this.sig = sig;
        const fn = i => new NativeFunction(this.originalAt[i], ...sig[i], 'mscdecl');
        this.orig = { 6: fn(6), 7: fn(7), 8: fn(8), 12: fn(12), 24: fn(24) };
        this.logic = new RewardLogic(this.liveEnv());
        const L = this.logic, guard = (i, body) => new NativeCallback((...a) => {
            try { return body(...a); } catch (e) { this.fail(`slot ${i}`, e); return this.orig[i](...a); }
        }, ...sig[i], 'mscdecl');
        this.callbacks = {
            6: guard(6, (a, ch, c) => { this.note(ch); return L.slot6(a, ch, c); }), 7: guard(7, (a, ch) => { this.note(ch); return L.slot7(a, ch); }), 8: guard(8, (ch, x) => L.slot8(ch, x)),
            12: guard(12, (ch, b, c, d) => L.slot12(ch, b, c, d)), 24: guard(24, (a, b, c, d, e) => L.slot24(a, b, c, d, e)),
            // 5 takes its index in eax; 25 passes its arguments through
            5: new NativeCallback(index => { try { L.slot5(index); } catch (e) { this.fail('slot 5', e); this.orig[5](index); } }, 'void', ['int'], 'mscdecl'),
            25: new NativeCallback(() => { try { L.slot25(); } catch (e) { this.fail('slot 25', e); } }, 'void', [], 'mscdecl'),
        };
        // thunks: 5's entry (push eax; call; pop; ret) and its original (eax = the argument; jmp [original]);
        // 25's entry (call; jmp [original])
        const at5 = this.code, at5o = this.code.add(32), at25 = this.code.add(64);
        Memory.patchCode(this.code, 128, c => {
            const w = new X86Writer(c, { pc: this.code });
            w.putPushReg('eax'); w.putCallAddress(this.callbacks[5]); w.putAddRegImm('esp', 4); w.putRet();
            w.putPadding(at5o.sub(this.code).toInt32() - w.offset);
            w.putMovRegRegOffsetPtr('eax', 'esp', 4); w.putJmpNearPtr(this.cells.add(4 * 5));
            w.putPadding(at25.sub(this.code).toInt32() - w.offset);
            w.putCallAddress(this.callbacks[25]); w.putJmpNearPtr(this.cells.add(4 * 25));
            w.flush();
        });
        this.orig[5] = new NativeFunction(at5o, 'void', ['int'], 'mscdecl');
        this.entries = Object.assign({ 5: at5, 25: at25 }, Object.fromEntries([6, 7, 8, 12, 24].map(i => [i, this.callbacks[i]])));
    }

    // the DLL's state (slot 6's remembered character and head entries), as ours
    dllState() {
        const b = this.dll.base, idx = a => (a.isNull() ? -1 : a.sub(b.add(DLL.entries)).toInt32() / ENTRY);
        return { cur: b.add(DLL.cur).readU32(), h1: idx(b.add(DLL.h1).readPointer()), h2: idx(b.add(DLL.h2).readPointer()) };
    }
    syncFromDll() { this.logic.s = this.dllState(); }

    // ---- A/B: the DLL's handlers run; this code runs beside them on a shadow ----
    watchDll(m) {
        if (this.watching) return;
        this.watching = true;
        const self = this, frames = Object.fromEntries(SLOTS.map(i => [i, []]));
        const top = i => frames[i][frames[i].length - 1];
        for (const i of SLOTS) {
            if (i !== 24) {
                Interceptor.attach(this.originalAt[i], {
                    onEnter() { const fr = top(i); if (fr && !fr.dll) { try { fr.dll = self.atOriginal(i, fr, this.context); } catch (e) { self.fail(`A/B slot ${i}`, e); } } },
                    onLeave() { const fr = top(i); if (fr && fr.dll && !fr.left) { try { fr.left = self.leftOriginal(i, fr); } catch (e) { self.fail(`A/B slot ${i}`, e); } } },
                });
            }
            Interceptor.attach(m.base.add(DLL.handlers[i]), {
                onEnter(a) { try { frames[i].push(self.before(i, a, this.context)); } catch (e) { frames[i].push(null); self.fail(`A/B slot ${i}`, e); } },
                onLeave(r) { const fr = frames[i].pop(); if (fr) { try { self.after(i, fr, r); } catch (e) { self.fail(`A/B slot ${i}`, e); } } },
            });
        }
    }
    // a byte overlay over live memory; writes after ours's call of the original are kept apart
    shadowEnv(fr) {
        const live = this.logic.env, over = new Map();
        const read = (a, n) => { const b = live.read(a, n); for (let k = 0; k < n; k++) { const v = over.get((a + k) >>> 0); if (v !== undefined) b[k] = v; } return b; };
        const write = (a, b) => { for (let k = 0; k < b.length; k++) { over.set((a + k) >>> 0, b[k]); if (fr.called) fr.afterWrites.set((a + k) >>> 0, b[k]); } };
        const le = (a, n) => { const b = read(a, n); let v = 0; for (let k = n - 1; k >= 0; k--) v = v * 256 + b[k]; return v; };
        const put = (a, v, n) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) { b[k] = v & 0xff; v = Math.floor(v / 256); } write(a, b); };
        fr.over = over;
        return Object.assign({}, live, {
            read, write, r8: a => le(a, 1), r16: a => le(a, 2), r32: a => le(a, 4), w16: (a, v) => put(a, v & 0xffff, 2), w32: (a, v) => put(a, v >>> 0, 4),
            orig: (slot, args) => { fr.ours = { args: args.map(v => v >>> 0), seen: fr.ch ? read(fr.ch + SAVE, SAVE_N) : null, s: Object.assign({}, this.logic.s) }; fr.called = true; return 0; },
            qaFlag: () => { fr.qa = true; },
            register: i => { fr.registered.push(i); },
        });
    }
    before(i, a, ctx) {
        const args = [0, 1, 2, 3, 4].map(k => a[k].toUInt32());
        const fr = { i, args, called: false, afterWrites: new Map(), registered: [], ours: null, dll: null, left: null, qa: false };
        const L = this.logic, liveEnv = L.env, env = this.shadowEnv(fr);
        this.syncFromDll();
        const sBefore = Object.assign({}, L.s);
        if (i === 5) { fr.index = ctx.eax.toInt32(); fr.ch = this.charAt(fr.index); } else if (i === 6 || i === 7) fr.ch = args[1]; else if (i === 8 || i === 12) fr.ch = args[0];
        if (fr.ch) { fr.region = liveEnv.read(fr.ch + SAVE, SAVE_N); this.note(fr.ch); }
        if (i === 24) fr.outs = [args[2], args[3], args[4]].map(o => ({ o, was: o ? ptr(o).readU32() : 0 }));
        if (i === 25) fr.lists = this.listBytes();
        L.env = env;
        try {
            if (i === 5) L.slot5(fr.index);
            else if (i === 6) L.slot6(args[0], args[1], args[2]);
            else if (i === 7) L.slot7(args[0], args[1]);
            else if (i === 8) fr.ret = L.slot8(args[0], args[1]);
            else if (i === 12) L.slot12(args[0], args[1], args[2], args[3]);
            else if (i === 24) L.slot24(...args);
            else { L.slot25(); fr.ours = { args: [], seen: null, s: Object.assign({}, L.s) }; } // (its thunk then jumps to the original)
        } finally { L.env = liveEnv; }
        fr.read = env.read; fr.sAfter = Object.assign({}, L.s);
        L.s = sBefore;
        // 25: ours on the real lists, kept to compare, then the lists as they were (the DLL adds its own)
        if (i === 25 && fr.lists) {
            for (const k of fr.registered) liveEnv.register(k);
            fr.oursLists = this.listText(this.listBytes());
            this.restoreLists(fr.lists);
        }
        return fr;
    }
    atOriginal(i, fr, ctx) {
        const d = { s: this.dllState() };
        if (fr.ch) d.seen = new Uint8Array(ptr(fr.ch + SAVE).readByteArray(SAVE_N));
        if (i === 5) d.args = [ctx.eax.toUInt32()];
        if (i === 25) d.lists = this.listText(this.listBytes());
        return d;
    }
    leftOriginal(i, fr) { return fr.ch ? new Uint8Array(ptr(fr.ch + SAVE).readByteArray(SAVE_N)) : null; }
    after(i, fr, r) {
        const hex = b => (b ? Array.from(b, x => x.toString(16).padStart(2, '0')).join('') : 'none');
        this.check(`slot ${i}: the original called`, !!fr.ours, !!fr.dll);
        if (fr.ours && fr.dll) {
            if (fr.ours.seen) this.check(`slot ${i}: the character the original sees`, hex(fr.ours.seen), hex(fr.dll.seen));
            if (i === 5) this.check('slot 5: the index', fr.ours.args[0], fr.dll.args[0]);
            if (i === 6) for (const k of ['cur', 'h1', 'h2']) this.check(`slot 6: the remembered ${k} for the original`, fr.ours.s[k], fr.dll.s[k]);
            if (i === 25) this.check('slot 25: the perk / trait lists', fr.oursLists, fr.dll.lists);
        }
        if (fr.ch) {
            // what is left: as the original left it (or as it was), with ours's writes after the original
            const want = fr.left ? fr.left.slice() : fr.region.slice();
            if (!fr.ours) want.set(this.view(fr, fr.ch + SAVE, fr.region));
            for (const [a, v] of fr.afterWrites) { const k = a - (fr.ch + SAVE); if (k >= 0 && k < SAVE_N) want[k] = v; }
            this.check(`slot ${i}: the character after`, hex(want), hex(new Uint8Array(ptr(fr.ch + SAVE).readByteArray(SAVE_N))));
        }
        if (i === 8 && !fr.ours) this.check('slot 8: the sprite', fr.ret >>> 0, r.toUInt32());
        if (i === 6) { const s = this.dllState(); for (const k of ['cur', 'h1', 'h2']) this.check(`slot 6: the remembered ${k} after`, fr.sAfter[k], s[k]); }
        if (i === 24) {
            for (const { o, was } of fr.outs) {
                if (!o) continue;
                const b = this.view(fr, o, new Uint8Array(new Uint32Array([was]).buffer)), want = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
                this.check(`slot 24: out +${(fr.outs.findIndex(x => x.o === o) * 4 + 0x10).toString(16)}${want === was ? ' (unchanged)' : ''}`, want, ptr(o).readU32());
            }
            if (fr.qa) this.check('slot 24: the QA flag', 1, this.dll.base.add(DLL.qaFlag).readU8());
        }
        this.syncFromDll();
    }
    // bytes as ours left them: what was there, with ours's writes over it
    view(fr, a, was) { const b = was.slice(); for (let k = 0; k < b.length; k++) { const v = fr.over.get((a + k) >>> 0); if (v !== undefined) b[k] = v; } return b; }
    // the perk and trait lists (counts, then the records up to the count)
    listBytes() {
        const l = this.recruit && this.recruit.findLists();
        if (!l) return null;
        return l.map(x => { const n = Math.max(0, x.count.readS32()); return { n, bytes: x.recs.readByteArray(n * 0x138) }; });
    }
    listText(lists) { return lists ? lists.map(x => `${x.n}:${Array.from(new Uint8Array(x.bytes), b => b.toString(16)).join('')}`).join('|') : 'none'; }
    // (records past the old count stay: each add writes its whole record)
    restoreLists(lists) { const l = this.recruit.findLists(); lists.forEach((x, k) => { l[k].count.writeS32(x.n); l[k].recs.writeByteArray(x.bytes); }); }

    note(ch) { if (this.driving && this.seen.size < 16) this.seen.add(ch >>> 0); }
    // the test drive: the party's characters wear collected rares' parts (a different mix every 3 s)
    // the test drive: the party's characters, and those the handlers were seen with (the character maker's), wear
    // collected rares' parts (a different mix every 3 s); in the character maker the pointer clicks (SDL events,
    // so the game's own input runs the handlers: calls from here would pass Interceptor's hooks by) Random
    // (0x42c780), an arrow (0x42b6a0) and the HEAD / BODY tab (0x42b640) by turns, and every 8th step PERK
    // (0x42b9e0), a perk in its list, then Good
    drive() {
        const c = this.collection;
        if (!c || !this.logic) return;
        const t = ++this.driveTick % 180;
        if (this.pending && t === 12) this.button(0x401);
        if (this.pending && t === 16) { this.button(0x402); this.pending = null; }
        if (t) return;
        const n = c.rareCount();
        if (!n) return;
        const step = this.driveTick / 180;
        const chars = new Set(this.seen);
        for (let i = 0; i < 8; i++) {
            const ch = ptr(this.charAt(i));
            if (!ch.isNull() && ch.add(0xf).readU8() === 2 && ch.add(0x14).readS32()) chars.add(ch.toUInt32());
        }
        let i = 0;
        for (const at of chars) {
            const ch = ptr(at);
            PARTS.forEach((o, k) => { if ((step + i + k) % 3) ch.add(o).writeU16(BASE + ((step + i + (k >= 5 ? 0 : k)) % n)); });
            i++;
        }
        if (step % 10 === 0) log.info(`rare rewards: drive step ${step} (${this.clicks || 0} clicks); ${this.abText()}`);
        const count = Math.min(ptr(0x6ca2e0).readS32(), 300), widgets = [];
        for (let k = 0; k < count; k++) { const w = ptr(0x6ca300 + k * 0x150); if (!w.add(0xbd).readU8() && w.add(0xe4).readU32()) widgets.push(w); }
        const byHandler = h => widgets.find(w => w.add(0xe4).readU32() === h);
        // (the list's entries share a handler made at run time: the most common one there but the frame's)
        const listEntry = () => {
            const seen = new Map();
            for (const w of widgets) { const h = w.add(0xe4).readU32(); if (![0x47b960, 0x485e50, 0x47c050].includes(h)) seen.set(h, (seen.get(h) || []).concat([w])); }
            let best = null;
            for (const ws of seen.values()) if (ws.length > 3 && (!best || ws.length > best.length)) best = ws;
            return best && best[0];
        };
        const bottomRight = () => widgets.reduce((b, w) => (!b || w.add(0x10).readFloat() + w.add(0x14).readFloat() > b.add(0x10).readFloat() + b.add(0x14).readFloat() ? w : b), null);
        const w = step % 8 === 0 ? byHandler(0x42b9e0) : step % 8 === 1 ? listEntry() : step % 8 === 2 ? bottomRight() : byHandler([0x42c780, 0x42b6a0, 0x42b640][step % 3]);
        if (w) { this.pointTo(w); this.clicks = (this.clicks || 0) + 1; }
    }
    pointTo(w) {
        if (!this.sdl) {
            const sdl = Process.findModuleByName('SDL2.dll'), sf = (n, r, a) => new NativeFunction(sdl.getExportByName(n), r, a, 'mscdecl');
            const win = sf('SDL_GL_GetCurrentWindow', 'pointer', [])();
            this.sdl = { push: sf('SDL_PushEvent', 'int', ['pointer']), window: win.isNull() ? 1 : sf('SDL_GetWindowID', 'uint32', ['pointer'])(win), e: Memory.alloc(56) };
        }
        const x = Math.round(w.add(0x10).readFloat()), y = Math.round(w.add(0x14).readFloat()), e = this.sdl.e, MX = 0x9525a0, MY = 0x9525a4;
        e.writeByteArray(new Uint8Array(56));
        e.writeU32(0x400); e.add(8).writeU32(this.sdl.window); e.add(20).writeS32(x); e.add(24).writeS32(y);
        e.add(28).writeS32(x - ptr(MX).readS32()); e.add(32).writeS32(y - ptr(MY).readS32());
        this.sdl.push(e);
        ptr(MX).writeS32(x); ptr(MY).writeS32(y);
        this.pending = { x, y };
    }
    // a left button press (0x401) or release (0x402) where the pointer was put
    button(type) {
        const e = this.sdl.e, { x, y } = this.pending;
        e.writeByteArray(new Uint8Array(56));
        e.writeU32(type); e.add(8).writeU32(this.sdl.window); e.add(16).writeU8(1); e.add(17).writeU8(type === 0x401 ? 1 : 0); e.add(18).writeU8(1);
        e.add(20).writeS32(x); e.add(24).writeS32(y);
        this.sdl.push(e);
    }

    check(what, ours, theirs) {
        this.ab.checks++;
        if (ours === theirs) return;
        this.ab.mismatches++;
        if (this.ab.said++ < 30) log.error(`rare rewards A/B: ${what}: ours ${ours}, the DLL's ${theirs}`);
    }
    abText() { return `A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches; paths ${JSON.stringify(this.logic ? this.logic.paths : {})}`; }
}

module.exports = { RareRewards, RewardLogic, partBits, look2, A, DLL, SLOTS };
