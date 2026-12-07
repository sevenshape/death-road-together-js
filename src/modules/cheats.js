'use strict';
// The cheats feature's dispatch handlers, part 1: the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll wraps
// two game functions for it (dispatch slots: an exe function -> .drmod stub -> the DLL's handler, which calls
// the original through .drmod's trampoline). Reimplemented here from the DLL's disassembly (stock-runtime
// build; credit: the DRTC-UVULA feature pack). Slots (the game function each wraps):
//   0  (0x4492f0, i, b: a character joins the party, `.recruit`; also the rare-rewards feature's, so in when
//      either is on): the character (0x428ae0 (i)) looked at before; the original; then the rare collect on
//      it (rare-collection.js's capture: the DLL's +0x1420, which checks the rare-rewards switch itself);
//      then, with the cheats feature on, no starting party being made (recruit.js's dr-recruit-starting!
//      counter) and a character that wasn't there before, alive (+0xf 2, +0x14), without +0x96: the queued
//      next-survivor perk / trait (recruit.js's queue) found by name in the feature pack's lists, each written
//      to +0x44 / +0x6c where its record has an apply word (+0x134); when one was, the queue cleared and saved,
//      "<i> #c <1 perk | 2 trait> dr-next-recruit-apply" evaluated (cheats.df applies them) and a log line.
//   20 (0x4488a0, no arguments: the mission's time step): while the mission time is held (cheat-words.js's
//      dr-hold-mission-time) the time (0x9e20fc) put back; once a snapshot is taken, also 0x9d62c8 (4 bytes)
//      and 0x9d62d0 (6 doubles) put back instead of the original; otherwise the original, then (held) that
//      snapshot taken.
// The grid screen (part 2a) is grid-screen.js; the maker's picker that opens it on the parts on offer (part
// 2b, dispatch slot 4, which the rare-rewards switch puts in) is rare-rewards.js's.
// While the DLL is there its other code reads the hold state and the queue (its per-frame handler, its QA
// flows, its words): what these change is written into its copies too.
// Test switch DRTC_TEST_CHEATS: 1 = A/B (the DLL's handlers run, called from ours in the slots; ours runs
// beside them on what it would have seen, and the results are compared), 2 = A/B and a drive (a perk / trait
// queued, survivors recruited, the mission time held and let go), 3 = live and the same drive.

const log = require('../log');
const { afterRareInit } = require('../rare-init');
const win = () => require('../win32');
const vm = () => require('../vm');

const SLOTS = [0, 20];
// the game's
const A = { charOf: 0x428ae0, evaluate: 0x48fb60, time: 0x9e20fc, block: 0x9d62c8, doubles: 0x9d62d0 };
// the DLL's (stock-runtime build)
const DLL = { handlers: { 0: 0x7a80, 20: 0xfc70 }, table: 0x4bf70, collect: 0x1420, ready: 0xe8cf4, starting: 0xe9030, queue: 0xe903d,
    held: 0xe91a4, aux: 0xe91a8, saved: 0xe91ac, snap: 0xe91b0 };
const C = { kind: 0xf, alive: 0x14, perk: 0x44, trait: 0x6c, owner: 0x96 };
const REC = 0x138, APPLY = 0x134, NAME = 0x28, SNAP = 4 + 48;
const APPLIED_LINE = 'Applied and cleared the one-use next survivor guarantee';
const MASK = { 0: 6, 20: 4 }; // the features whose switch puts each slot in (bit 1 rare-rewards, bit 2 cheats)

// a C string from bytes (to the first NUL, or the end)
function cstrOf(b, o = 0) { let s = ''; for (let i = o; i < b.length && b[i]; i++) s += String.fromCharCode(b[i]); return s; }
// snprintf(dst, 0x28, "%s", s): what fits and a NUL (nothing after it touched)
function nameBytes(s) { const n = Math.min(s.length, NAME - 1), b = new Uint8Array(n + 1); for (let i = 0; i < n; i++) b[i] = s.charCodeAt(i) & 0xff; return b; }

// The handlers on an env (memory and the game; tests/cheats.test.js gives a fake one):
//   r8 / r16 / r32 (a), w32 (a, v), read (a, n) -> Uint8Array, write (a, bytes), cstr (a) -> string
//   charOf (i), orig (slot, args), collect (ch), ready (), cheatsOn (), starting (), queue () -> 0x50 bytes,
//   lists (kind) -> { recs, count } or null, clearQueue (), evaluate (text), log (line)
//   hold () -> { held, saved, aux, snap (SNAP bytes) }, snapshot (bytes) (taken: aux 1)
class CheatLogic {
    constructor(env) { this.env = env; this.paths = {}; }
    path(k) { this.paths[k] = (this.paths[k] || 0) + 1; this.lastPath = k; }
    slot0(i, b) {
        const e = this.env, before = e.charOf(i);
        const was = !!before && e.r8(before + C.kind) === 2 && e.r32(before + C.alive) !== 0;
        const r = e.orig(0, [i, b]);
        const ch = e.charOf(i);
        if (ch) e.collect(ch);
        if (!ch || !e.ready() || !e.cheatsOn() || e.starting() !== 0 || was) { this.path('0 not a new recruit'); return r; }
        if (e.r8(ch + C.kind) !== 2 || !e.r32(ch + C.alive) || e.r16(ch + C.owner)) { this.path('0 not a new recruit'); return r; }
        const q = e.queue();
        let none = true, applied = 0, traitDone = false;
        // (strcmp with what is queued: the perk's name may run into the trait's)
        if (q[0]) {
            const rec = this.find(0, cstrOf(q, 0));
            if (rec && e.r32(rec + APPLY)) { e.write(ch + C.perk, nameBytes(e.cstr(rec))); applied = 1; none = false; }
        }
        if (q[NAME]) {
            const rec = this.find(1, cstrOf(q, NAME));
            if (rec && e.r32(rec + APPLY)) { e.write(ch + C.trait, nameBytes(e.cstr(rec))); applied += 2; traitDone = true; }
        }
        if (none && !traitDone) { this.path('0 nothing applied'); return r; }
        this.path(`0 applied ${applied}`);
        e.clearQueue();
        e.evaluate(`${i | 0} #c ${applied >>> 0} dr-next-recruit-apply`);
        e.log(APPLIED_LINE);
        return r;
    }
    // the first record of the list with this name (the DLL stops there, applying or not)
    find(kind, name) {
        const e = this.env, l = e.lists(kind);
        if (!l || !l.recs || l.count <= 0) return 0;
        for (let k = 0; k < l.count; k++) if (e.cstr(l.recs + k * REC) === name) return l.recs + k * REC;
        return 0;
    }
    slot20() {
        const e = this.env, h = e.hold();
        if (h.held) {
            e.w32(A.time, h.saved);
            if (h.aux) {
                e.write(A.block, h.snap.subarray(0, 4)); e.write(A.doubles, h.snap.subarray(4, SNAP));
                this.path('20 held');
                return (h.snap[0] | (h.snap[1] << 8) | (h.snap[2] << 16) | (h.snap[3] << 24)) >>> 0;
            }
        }
        const r = e.orig(20, []);
        if (h.held) {
            const s = new Uint8Array(SNAP);
            s.set(e.read(A.block, 4), 0); s.set(e.read(A.doubles, 48), 4);
            e.snapshot(s);
            this.path('20 snapshot');
        } else this.path('20 run');
        return r;
    }
}

class Cheats {
    constructor(core) {
        this.core = core;
        this.test = Number(win().getEnv('DRTC_TEST_CHEATS')) || 0;
        this.compare = this.test === 1 || this.test === 2; this.driving = this.test >= 2;
        this.ab = { checks: 0, mismatches: 0, said: 0 };
        this.installed = false; this.boots = 0; this.driveTick = 0; this.abTick = 0;
        this.charOf = new NativeFunction(ptr(A.charOf), 'uint32', ['int'], 'mscdecl');
        this.evalFn = new NativeFunction(ptr(A.evaluate), 'void', ['pointer'], 'mscdecl');
        this.evalBuf = Memory.alloc(0xa0);
        afterRareInit('cheats', (m, p) => { this.initArg = p; try { this.afterInit(m); } catch (e) { this.fail('after dr_rare_init', e); } });
    }
    bind() {}
    begin() {}
    tick() { if (this.compare && this.installed && ++this.abTick % 1800 === 0) log.info(`cheats: ${this.abText()}`); }
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`cheats ${what} failed`, e); }
    get collection() { return this.core.modules && this.core.modules.RareCollection; }
    get recruit() { return this.core.modules && this.core.modules.Recruit; }
    get words() { return this.core.modules && this.core.modules.CheatWords; }
    flags() { return this.dll ? this.dll.flags.readU32() : 0; }
    // the DLL's copy of the hold state, the queue (while it is there its other code reads them)
    dllAt(o) { return this.dll.base.add(o); }

    liveEnv() {
        const P = a => ptr(a >>> 0), self = this;
        return {
            r8: a => P(a).readU8(), r16: a => P(a).readU16(), r32: a => P(a).readU32(), w32: (a, v) => P(a).writeU32(v >>> 0),
            read: (a, n) => new Uint8Array(P(a).readByteArray(n)), write: (a, b) => P(a).writeByteArray(b),
            cstr: a => P(a).readCString() || '',
            charOf: i => self.charOf(i), orig: (slot, args) => self.orig[slot](...args),
            collect: ch => self.collect(P(ch)),
            ready: () => true, cheatsOn: () => (self.flags() & 4) !== 0,
            starting: () => self.starting(),
            queue: () => (self.recruit ? self.recruit.queue : new Uint8Array(0x50)),
            lists: kind => { const l = self.recruit && self.recruit.findLists(); return l ? { recs: l[kind].recs.toUInt32(), count: l[kind].count.readS32() } : null; },
            clearQueue: () => {
                if (!self.recruit) return;
                self.recruit.queue.fill(0);
                if (self.dll) self.dllAt(DLL.queue).writeByteArray(new Uint8Array(0x50));
                self.recruit.saveQueue(true);
            },
            evaluate: text => self.evaluate(text),
            log: line => self.collection && self.collection.appendLog(line),
            hold: () => self.holdState(),
            snapshot: s => {
                const h = self.holdState();
                h.snap.set(s); h.aux = 1;
                if (self.dll) { self.dllAt(DLL.snap).writeByteArray(s); self.dllAt(DLL.aux).writeS32(1); }
            },
        };
    }
    // cheat-words.js's hold (its words keep it), with the snapshot this slot takes
    holdState() {
        const w = this.words;
        if (!w) return this.ownHold || (this.ownHold = { held: 0, saved: 0, aux: 0, snap: new Uint8Array(SNAP) });
        if (!w.hold.snap) w.hold.snap = new Uint8Array(SNAP);
        return w.hold;
    }
    // recruit.js's dr-recruit-starting! counter; while the DLL is there, its (its word gets the calls the scripts
    // make right after a VM boot, before recruit.js has put its own words in: the start of a run)
    starting() {
        const r = this.recruit;
        if (!r) return 0;
        if (this.dll) {
            const theirs = this.dllAt(DLL.starting).readS32();
            if (theirs !== r.starting) { if (!this.saidStarting) { this.saidStarting = true; log.info(`cheats: the starting counter taken from the DLL (${theirs}; recruit.js had ${r.starting})`); } r.starting = theirs; }
        }
        return r.starting;
    }
    evaluate(text) {
        const n = Math.min(text.length, 0x9f);
        for (let k = 0; k < n; k++) this.evalBuf.add(k).writeU8(text.charCodeAt(k) & 0xff);
        this.evalBuf.add(n).writeU8(0);
        this.evalFn(this.evalBuf);
    }
    // the rare collect on a joining character: ours, and (while it is there) the DLL's own, compared
    collect(ch) {
        const c = this.collection;
        if (!c) return;
        c.capture(ch, this.dll ? () => this.dllCollect(ch) : null);
    }

    afterInit(m) {
        this.boots++;
        const p = this.initArg, version = p.readU32();
        if (version < 7) { log.warn(`cheats: dr_rare_init's struct is version ${version}; the DLL keeps its handlers`); return; }
        const originals = p.add(0x14).readPointer(), dispatch = p.add(0x18).readPointer(), flags = p.add(0x24).readPointer();
        this.dll = { base: m.base, flags, originals, dispatch };
        const on = SLOTS.filter(i => flags.readU32() & MASK[i]);
        if (!on.length) { if (this.boots === 1) log.info('cheats: feature off (no cheats.df / rare-rewards.df)'); return; }
        if (!this.recruit || !this.collection) { log.warn('cheats: no recruit / rare collection module; the DLL keeps its handlers'); return; }
        for (const i of SLOTS) {
            if (!m.base.add(DLL.table + 4 * i).readPointer().equals(m.base.add(DLL.handlers[i]))) { log.warn(`cheats: the DLL's slot ${i} isn't the known one; the DLL keeps its handlers`); return; }
        }
        const current = on.map(i => dispatch.add(4 * i).readPointer());
        if (on.some((i, k) => !current[k].equals(m.base.add(DLL.handlers[i])) && !(this.entries && current[k].equals(this.entries[i])))) {
            log.warn('cheats: the dispatch slots hold something unexpected; the DLL keeps its handlers'); return;
        }
        if (!this.logic) this.setUp(originals);
        this.dllCollect = new NativeFunction(m.base.add(DLL.collect), 'void', ['pointer'], 'fastcall');
        this.dllHandler = { 0: new NativeFunction(m.base.add(DLL.handlers[0]), 'uint32', ['int', 'uint32'], 'mscdecl'),
            20: new NativeFunction(m.base.add(DLL.handlers[20]), 'uint32', [], 'mscdecl') };
        this.syncFromDll();
        const put = (table, i, v) => {
            const range = Process.findRangeByAddress(table), was = range ? range.protection : 'rw-';
            if (!was.includes('w')) Memory.protect(table, 4 * 40, 'rw-');
            table.add(4 * i).writePointer(v);
            if (!was.includes('w')) Memory.protect(table, 4 * 40, was);
        };
        for (const i of on) {
            put(dispatch, i, this.compare ? this.abEntries[i] : this.entries[i]);
            // (A/B: the DLL calls the original through this table: ours sees it)
            if (this.compare) put(originals, i, this.abOriginals[i]);
        }
        if (this.driving) this.pump(dispatch, put);
        if (!this.installed) log.info(`cheats: slots ${on.join(', ')} ${this.compare ? "A/B against the DLL's handlers" : 'in JS'} (boot ${this.boots})`);
        this.installed = true;
    }

    setUp(originals) {
        this.originalAt = Object.fromEntries(SLOTS.map(i => [i, originals.add(4 * i).readPointer()]));
        this.sig = { 0: ['uint32', ['int', 'uint32']], 20: ['uint32', []] };
        this.orig = Object.fromEntries(SLOTS.map(i => [i, new NativeFunction(this.originalAt[i], ...this.sig[i], 'mscdecl')]));
        this.logic = new CheatLogic(this.liveEnv());
        const L = this.logic;
        this.entries = {
            0: new NativeCallback((i, b) => { try { return L.slot0(i, b); } catch (e) { this.fail('slot 0', e); return 0; } }, ...this.sig[0], 'mscdecl'),
            20: new NativeCallback(() => { try { return L.slot20(); } catch (e) { this.fail('slot 20', e); return this.orig[20](); } }, ...this.sig[20], 'mscdecl'),
        };
        // A/B: the DLL's handler called from ours (so it is seen however the call came: hooks are passed by
        // in calls made from inside another hook's callback), and the original through ours
        this.frames = [];
        this.abEntries = {
            0: new NativeCallback((i, b) => this.abCall(0, [i, b]), ...this.sig[0], 'mscdecl'),
            20: new NativeCallback(() => this.abCall(20, []), ...this.sig[20], 'mscdecl'),
        };
        this.abOriginals = {
            0: new NativeCallback((i, b) => this.abOriginal(0, [i, b]), ...this.sig[0], 'mscdecl'),
            20: new NativeCallback(() => this.abOriginal(20, []), ...this.sig[20], 'mscdecl'),
        };
    }

    // ours's hold state from the DLL's (where the DLL's own code changed it: its QA flows)
    syncFromDll() {
        if (!this.dll) return;
        const h = this.holdState();
        h.aux = this.dllAt(DLL.aux).readS32();
        h.snap.set(new Uint8Array(this.dllAt(DLL.snap).readByteArray(SNAP)));
    }

    // ---- A/B ----
    abCall(i, args) {
        let fr = null;
        try { fr = this.before(i, args); } catch (e) { this.fail(`A/B slot ${i}`, e); }
        if (fr) this.frames.push(fr);
        let r;
        try { r = this.dllHandler[i](...args); } finally { if (fr) this.frames.pop(); }
        if (fr) { try { this.after(i, fr, r); } catch (e) { this.fail(`A/B slot ${i}`, e); } }
        return r;
    }
    abOriginal(i, args) {
        const fr = this.frames[this.frames.length - 1];
        const r = this.orig[i](...args);
        if (fr && fr.i === i && !fr.dll) {
            fr.dll = { args: args.map(a => a >>> 0).join(), r };
            try { this.leftOriginal(i, fr); } catch (e) { this.fail(`A/B slot ${i}`, e); }
        }
        return r;
    }
    before(i, args) {
        const fr = { i, args, dll: null };
        if (i === 0) {
            fr.queue = this.recruit.queue.slice();
            fr.starting = this.starting();
            this.check('slot 0: the queue (before)', Array.from(fr.queue).join(), Array.from(new Uint8Array(this.dllAt(DLL.queue).readByteArray(0x50))).join());
            fr.charBefore = this.charOf(args[0]);
            // (what the original then changes there: read before it)
            fr.head = fr.charBefore ? new Uint8Array(ptr(fr.charBefore).readByteArray(0x18)) : null;
            fr.applies = [];
        } else {
            const h = this.holdState();
            fr.hold = { held: h.held, saved: h.saved, aux: h.aux, snap: h.snap.slice() };
            this.check('slot 20: held (before)', h.held, this.dllAt(DLL.held).readS32());
            this.check('slot 20: aux (before)', h.aux, this.dllAt(DLL.aux).readS32());
            if (h.held) this.check('slot 20: the saved time (before)', h.saved >>> 0, this.dllAt(DLL.saved).readU32());
            if (h.aux) this.check('slot 20: the snapshot (before)', Array.from(h.snap).join(), Array.from(new Uint8Array(this.dllAt(DLL.snap).readByteArray(SNAP))).join());
        }
        return fr;
    }
    // the original has run: what ours would then have seen
    leftOriginal(i, fr) {
        if (i === 0) {
            fr.ch = this.charOf(fr.args[0]);
            fr.names = fr.ch ? new Uint8Array(ptr(fr.ch).add(C.perk).readByteArray(0x50)) : null;
        } else {
            fr.block = new Uint8Array(ptr(A.block).readByteArray(4)); fr.doubles = new Uint8Array(ptr(A.doubles).readByteArray(48));
        }
    }
    // ours, on what it would have seen; its writes and calls recorded
    shadowEnv(fr) {
        const live = this.logic.env, writes = new Map(), out = { calls: [], writes, cleared: false, evals: [], logs: [], snap: null, collected: 0 };
        const P = a => ptr(a >>> 0);
        const read = (a, n) => {
            let b;
            if (fr.i === 0 && !out.calls.length && fr.head && a >= fr.charBefore && a + n <= fr.charBefore + 0x18) b = fr.head.slice(a - fr.charBefore, a - fr.charBefore + n);
            else if (fr.i === 0 && fr.ch && a >= fr.ch + C.perk && a + n <= fr.ch + C.perk + 0x50 && fr.names) b = fr.names.slice(a - fr.ch - C.perk, a - fr.ch - C.perk + n);
            else if (fr.i === 20 && a === A.block && n === 4 && fr.block) b = fr.block.slice();
            else if (fr.i === 20 && a === A.doubles && n === 48 && fr.doubles) b = fr.doubles.slice();
            else b = new Uint8Array(P(a).readByteArray(n));
            for (let k = 0; k < n; k++) { const v = writes.get((a + k) >>> 0); if (v !== undefined) b[k] = v; }
            return b;
        };
        const env = Object.assign({}, live, {
            r8: a => read(a, 1)[0], r16: a => { const b = read(a, 2); return b[0] | (b[1] << 8); },
            r32: a => { const b = read(a, 4); return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0; },
            w32: (a, v) => { for (let k = 0; k < 4; k++) writes.set((a + k) >>> 0, (v >>> (8 * k)) & 0xff); },
            write: (a, b) => b.forEach((x, k) => writes.set((a + k) >>> 0, x)),
            // (before the original: what it was; after: what the original left)
            charOf: i => (!out.calls.length ? fr.charBefore : fr.ch !== undefined ? fr.ch : live.charOf(i)),
            orig: (slot, args) => { out.calls.push(`${slot}(${args.map(a => a >>> 0).join()})`); return fr.dll ? fr.dll.r : 0; },
            collect: () => { out.collected++; },
            starting: () => fr.starting, queue: () => fr.queue,
            clearQueue: () => { out.cleared = true; },
            evaluate: t => out.evals.push(t), log: l => out.logs.push(l),
            hold: () => fr.hold, snapshot: s => { out.snap = s; },
        });
        return { env, out };
    }
    after(i, fr, r) {
        const { env, out } = this.shadowEnv(fr);
        const L = new CheatLogic(env);
        L.paths = this.logic.paths;
        const ours = i === 0 ? L.slot0(fr.args[0], fr.args[1]) : L.slot20();
        this.check(`slot ${i}: the original called`, out.calls.join(' '), fr.dll ? `${i}(${fr.dll.args})` : '');
        if (i === 20 && !fr.dll) this.check('slot 20: the answer', ours >>> 0, r >>> 0);
        // what ours wrote, against what is there now
        for (const [a, v] of out.writes) {
            if (i === 20 && fr.dll && a >= A.time && a < A.time + 4) continue; // (the original moves the time on)
            this.check(`slot ${i}: +0x${a.toString(16)} after`, v, ptr(a).readU8());
        }
        if (i === 0) {
            const dllQueue = new Uint8Array(this.dllAt(DLL.queue).readByteArray(0x50));
            this.check('slot 0: the queue cleared', out.cleared ? 0 : Array.from(fr.queue).join(), out.cleared ? dllQueue.reduce((s, x) => s | x, 0) : Array.from(dllQueue).join());
            this.check('slot 0: what was evaluated', out.evals.join(' | '), fr.applies.join(' | '));
            // carried on: the JS collection takes the same rare (the DLL's already did: compared), the queue
            if (out.collected && fr.ch) this.collection.capture(ptr(fr.ch), () => {});
            if (out.cleared) { this.recruit.queue.fill(0); this.recruit.saveQueue(); }
        } else {
            if (out.snap) {
                this.check('slot 20: the snapshot taken', Array.from(out.snap).join(), Array.from(new Uint8Array(this.dllAt(DLL.snap).readByteArray(SNAP))).join());
                this.check('slot 20: aux after', 1, this.dllAt(DLL.aux).readS32());
            }
            this.syncFromDll();
        }
    }
    // A/B: what the DLL evaluates during slot 0 (its text)
    watchEval() {
        if (this.evalWatched) return;
        this.evalWatched = true;
        const self = this, m = Process.findModuleByName('dr_rare_unlocks.dll');
        Interceptor.attach(ptr(A.evaluate), { onEnter(a) {
            const fr = self.frames[self.frames.length - 1];
            if (!fr || fr.i !== 0 || !m || this.returnAddress.compare(m.base) < 0 || this.returnAddress.compare(m.base.add(m.size)) >= 0) return;
            try { fr.applies.push(a[0].readCString()); } catch (e) { self.fail('A/B evaluate', e); }
        } });
    }
    // A/B: dr-next-recruit-apply as the DLL evaluates it, seen through a word of the same name defined after
    // cheats.df's (which it then runs)
    watchApply() {
        const v = vm();
        if (!v.find('dr-next-recruit-apply') || v.find('drt-next-recruit-apply-was')) return;
        v.evaluate(': drt-next-recruit-apply-was dr-next-recruit-apply ;');
        const pop = new NativeFunction(ptr(0x425560), 'int', ['pointer'], 'mscdecl'), push = new NativeFunction(ptr(0x424b00), 'void', ['pointer', 'int'], 'mscdecl');
        v.define('dr-next-recruit-apply', p => {
            const flags = pop(p), chara = pop(p), fr = this.frames[this.frames.length - 1];
            if (fr && fr.i === 0) fr.applies.push(`${this.indexOfChara(chara, fr.args[0])} #c ${flags >>> 0} dr-next-recruit-apply`);
            push(p, chara); push(p, flags);
            v.evaluate('drt-next-recruit-apply-was');
        });
        log.info('cheats: A/B sees dr-next-recruit-apply');
    }
    // (#c makes a character of the index: shown as that index when it is the one slot 0 had)
    indexOfChara(chara, i) { return (chara >>> 0) === (this.charOf(i) >>> 0) ? (i | 0) : `chara ${(chara >>> 0).toString(16)}`; }
    check(what, ours, theirs) {
        this.ab.checks++;
        if (ours === theirs) return;
        this.ab.mismatches++;
        if (this.ab.said++ < 30) log.error(`cheats A/B: ${what}: ours ${ours}, the DLL's ${theirs} (path ${this.logic && this.logic.lastPath})`);
    }
    abText() { return `A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches; paths ${JSON.stringify(this.logic ? this.logic.paths : {})}`; }

    // the drive runs from the per-frame dispatch slot (19), called by the game's own code: the frame hook's
    // callback would pass Interceptor's hooks by (the DLL's evaluate, watched in A/B); a thunk keeps the
    // registers and goes on to what the slot had
    pump(dispatch, put) {
        if (!this.pumpCode) {
            this.pumpCell = Memory.alloc(4);
            this.pumpCb = new NativeCallback(() => { try { this.drive(); } catch (e) { this.fail('drive', e); } }, 'void', [], 'mscdecl');
            this.pumpCode = Memory.alloc(Process.pageSize);
            Memory.patchCode(this.pumpCode, 64, c => {
                const w = new X86Writer(c, { pc: this.pumpCode });
                w.putPushax(); w.putPushfx(); w.putCallAddress(this.pumpCb); w.putPopfx(); w.putPopax(); w.putJmpNearPtr(this.pumpCell);
                w.flush();
            });
        }
        const at = dispatch.add(4 * 19).readPointer();
        if (at.equals(this.pumpCode)) return;
        this.pumpCell.writePointer(at);
        put(dispatch, 19, this.pumpCode);
    }
    // the drive (=2 / 3): in a run, every 4 s: a perk / trait queued (by turns: a perk, a trait, both, a rare's,
    // none), a survivor recruited (`char-gen to recruitee recruitee .recruit`); the mission time held for a
    // while and let go
    drive() {
        if (!this.installed || !this.recruit) return;
        if (this.compare) this.watchEval();
        const t = ++this.driveTick;
        if (t % 240) return;
        const step = t / 240, v = vm();
        if (!v.find('char-gen') || !v.find('dr-recruit-set')) return;
        const n0 = this.recruit.count(0), n1 = this.recruit.count(1);
        if (n0 <= 0 || n1 <= 0) return;
        const q = [[step % n0, -1], [-1, step % n1], [step % n0, step % n1], [n0 - 1, n1 - 1], [-1, -1]][step % 5];
        v.evaluate(`${q[0]} 0 dr-recruit-set drop ${q[1]} 1 dr-recruit-set drop`);
        if (step % 2) v.evaluate('char-gen to recruitee recruitee .recruit');
        if (step % 7 === 3) v.evaluate('1 dr-hold-mission-time');
        if (step % 7 === 6) v.evaluate('0 dr-hold-mission-time');
        if (step % 10 === 0) log.info(`cheats: drive step ${step}; ${this.abText()}`);
    }
}

module.exports = { Cheats, CheatLogic, A, DLL, SLOTS, SNAP, APPLIED_LINE, nameBytes, cstrOf };
