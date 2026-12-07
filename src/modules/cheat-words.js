'use strict';
// The cheats feature's words (step 43): the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll defines five
// "<word>-native" words its cheats.df uses (put into the deferred <word> with `' x to y`); reimplemented here
// from the DLL's observed behaviour (disassembly of the stock-runtime build; credit: the DRTC-UVULA feature
// pack). Stack effects (top last):
//   dr-hold-mission-time ( flag -- )     1: the mission time (the game's 0x9e20fc) held where it is; again 1:
//                                        put back there; 0: let go
//   dr-grid-begin        ( title -- )    a new picker grid (the title cut to 0x4f)
//   dr-grid-entry        ( id name hover-text sprite gold? -- )   an entry (at most 0x400)
//   dr-grid-loot         ( sprite -- )   the last entry's next loot icon (6; 0 ignored)
//   dr-grid-open         ( -- )          shows the grid (grid-screen.js's screen, or while that is left to the
//                                        DLL its own; it answers with dr-grid-picked / dr-grid-cancelled)
// The grid's screen and the DLL code that keeps a held mission time held (its per-frame handler and others,
// in the exe's dispatch slots) still read the DLL's own copies: so while the DLL is there its word also runs
// on the same arguments (it is the one that shows the grid), and its state is compared with this one's (A/B,
// mismatches logged as errors). The DLL's state is found through its own instructions. Without the DLL
// (step 46) the grid can be built but not shown until its screen is ported.
// Test switch: DRTC_TEST_CHEAT_WORDS=1 (bench profiles): once wired, a grid past its limit (long texts, loot)
// and a hold / let go sequence on a changing mission time (the time put back after).

const log = require('../log');
const win = () => require('../win32');
const vm = () => require('../vm');

const WORDS = ['dr-hold-mission-time', 'dr-grid-begin', 'dr-grid-entry', 'dr-grid-loot', 'dr-grid-open'];
const MISSION_TIME_AT = 0x9e20fc; // (a pointer made in the constructor: the pure parts run under plain Node)
const TITLE = 0x50, NAME = 0x60, HOVER = 0x100, GRID_MAX = 0x400, ENTRY = 0x184, LOOT = 6;
const G = { name: 0, hover: 0x60, id: 0x160, sprite: 0x164, gold: 0x168, loot: 0x16c };

// snprintf(field, size, "%s", s) into a zeroed field: what fits, then a NUL
function field(bytes, size) { const out = new Uint8Array(size); out.set(bytes.slice(0, size - 1)); return out; }
const put32 = (b, o, v) => { for (let i = 0; i < 4; i++) b[o + i] = (v >>> (8 * i)) & 0xff; };

// dr-hold-mission-time on state {held, saved, aux}: the mission time after it
function holdMissionTime(s, flag, time) {
    const f = flag ? 1 : 0;
    if (f && !s.held) { s.saved = time >>> 0; s.aux = 0; s.held = 1; return s.saved; }
    s.held = f;
    return f ? s.saved : time >>> 0;
}

// the grid as the DLL keeps it (strings as byte arrays)
class Grid {
    constructor() { this.title = new Uint8Array(TITLE); this.entries = []; this.shown = 0; this.r264 = 0; this.r268 = 0; this.r270 = 0; this.r274 = 0; }
    // (snprintf into the title: the bytes after its NUL are what the last title left there)
    begin(title) { const t = this.title.slice(), b = title.slice(0, TITLE - 1); t.set(b); t[b.length] = 0; this.title = t; this.entries = []; this.r264 = 0; this.r268 = -1; this.r270 = -1; this.r274 = -1; this.began = (this.began || 0) + 1; }
    entry(id, name, hover, sprite, gold) {
        if (this.entries.length >= GRID_MAX) return;
        const e = new Uint8Array(ENTRY);
        e.set(field(name, NAME), G.name); e.set(field(hover, HOVER), G.hover);
        put32(e, G.id, id); put32(e, G.sprite, sprite); put32(e, G.gold, gold);
        this.entries.push(e);
    }
    loot(sprite) {
        if (!this.entries.length || !sprite) return;
        const e = this.entries[this.entries.length - 1];
        for (let k = 0; k < LOOT; k++) {
            const o = G.loot + 4 * k;
            if (!(e[o] | e[o + 1] | e[o + 2] | e[o + 3])) { put32(e, o, sprite); return; }
        }
    }
    open() { this.shown = 1; }
}

class CheatWords {
    constructor(core) {
        this.core = core;
        this.time = ptr(MISSION_TIME_AT);
        this.hold = { held: 0, saved: 0, aux: 0 };
        this.grid = new Grid();
        this.wiredFor = null; this.dll = {}; this.at = null;
        this.ab = { checks: 0, mismatches: 0 }; this.calls = {};
        this.test = Number(win().getEnv('DRTC_TEST_CHEAT_WORDS')) || 0;
        const g = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.v = { pop: g(0x425560, 'int', ['pointer']), push: g(0x424b00, 'void', ['pointer', 'int']), pushStr: g(0x424b80, 'void', ['pointer', 'pointer']),
            cell: g(0x4238e0, 'pointer', ['pointer', 'pointer', 'int']), drop: g(0x423860, 'void', ['pointer', 'pointer']) };
        this.strBuf = [Memory.alloc(0x400), Memory.alloc(0x400)];
    }
    bind() {}
    begin() {}
    dllModule() { return Process.findModuleByName('dr_rare_unlocks.dll'); }
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`cheat word ${what} failed`, e); }

    tick() {
        const v = vm(), marker = v.find('dr-rare-refresh-native');
        if (!marker || (this.wiredFor && marker.equals(this.wiredFor))) return;
        this.wiredFor = marker;
        try { this.wire(); } catch (e) { log.error('cheat words: wiring failed', e); return; }
        if (this.test) { const n = this.test; this.test = 0; try { this.selfTest(n); } catch (e) { log.error('cheat words test failed', e); } }
    }
    // the DLL's C function behind "<word>-native" (the first pointer into its code in the word's entry)
    dllWord(word) {
        const m = this.dllModule(), e = m && vm().find(`${word}-native`);
        if (!e) return null;
        for (let k = 0; k < 16; k++) {
            const p = e.add(4 * k).readPointer();
            if (p.compare(m.base) >= 0 && p.compare(m.base.add(m.size)) < 0) return p;
        }
        return null;
    }
    wire() {
        const v = vm();
        this.dll = {};
        for (const w of WORDS) { const p = this.dllWord(w); if (p) this.dll[w] = { addr: p, fn: new NativeFunction(p, 'void', ['pointer'], 'mscdecl') }; }
        this.at = this.findState();
        if (this.at) { const mb = this.dllModule().base; log.info('cheat words: DLL state ' + Object.entries(this.at).map(([k, a]) => `${k} +${a.sub(mb).toString(16)}`).join(' ')); }
        // a new VM: the DLL's state starts over with it (its globals keep what they had; ours too)
        if (!v.find('drt-grid-begin')) {
            const def = (w, fn) => v.define(`drt-${w.replace(/^dr-/, '')}`, p => { this.calls[w] = (this.calls[w] || 0) + 1; try { fn(p); } catch (e) { this.fail(w, e); } });
            def('dr-hold-mission-time', p => this.holdWord(p));
            def('dr-grid-begin', p => this.gridWord(p, 'dr-grid-begin', ['s'], ([t]) => this.grid.begin(t)));
            def('dr-grid-entry', p => this.gridWord(p, 'dr-grid-entry', ['i', 'i', 's', 's', 'i'], ([gold, sprite, hover, name, id]) => this.grid.entry(id, name, hover, sprite, gold)));
            def('dr-grid-loot', p => this.gridWord(p, 'dr-grid-loot', ['i'], ([s]) => this.grid.loot(s)));
            def('dr-grid-open', p => this.openWord(p));
        }
        const dllThere = !!this.dllModule(), missing = WORDS.filter(w => dllThere && !this.dll[w]);
        const targets = WORDS.filter(w => !missing.includes(w) && v.find(w));
        if (targets.length) v.evaluate(targets.map(w => `' drt-${w.replace(/^dr-/, '')} to ${w}`).join(' '));
        log.info(`cheat words: in JS (${targets.length} of ${WORDS.length} deferred words there${dllThere ? `; compared with dr_rare_unlocks.dll${this.at ? '' : ' (its state not found: answers only)'}${missing.length ? `; left to it: ${missing.join(', ')}` : ''}` : ''})`);
    }

    // the DLL's globals, from its words' instructions: the addresses inside the DLL they use, in order
    refs(addr) {
        const m = this.dllModule(), out = [];
        let p = addr;
        for (let n = 0; n < 200; n++) {
            const ins = Instruction.parse(p);
            for (const t of ins.opStr.match(/0x[0-9a-f]+/g) || []) {
                const a = ptr(t);
                if (a.compare(m.base) >= 0 && a.compare(m.base.add(m.size)) < 0) out.push({ a, mn: ins.mnemonic, op: ins.opStr });
            }
            if (ins.mnemonic === 'ret') break;
            p = ins.next;
        }
        return out;
    }
    findState() {
        const d = this.dll;
        if (!['dr-hold-mission-time', 'dr-grid-begin', 'dr-grid-entry', 'dr-grid-open'].every(w => d[w])) return null;
        try {
            const h = this.refs(d['dr-hold-mission-time'].addr).filter(r => r.op.includes('[')), b = this.refs(d['dr-grid-begin'].addr).filter(r => r.op.includes('['));
            const title = this.refs(d['dr-grid-begin'].addr).filter(r => r.mn === 'push').map(r => r.a);
            const e = this.refs(d['dr-grid-entry'].addr), o = this.refs(d['dr-grid-open'].addr).filter(r => r.op.includes('['));
            const lea = e.find(r => r.mn === 'lea');
            const at = { held: h[0].a, saved: h[1].a, aux: h[2].a, title: title[1], r264: b[0].a, count: b[1].a, r268: b[2].a, r270: b[3].a, r274: b[4].a,
                entries: lea && lea.a, shown: o[0] && o[0].a };
            return Object.values(at).every(Boolean) ? at : null;
        } catch (err) { return null; }
    }

    // ---- the words: the arguments off the stack (top first; 'i' a number, 's' a string's bytes), the DLL's
    // word on the same ones, then ours, then the two states compared ----
    take(p, kinds) {
        const a = [];
        for (const k of kinds) {
            if (k === 'i') { a.push(this.v.pop(p)); continue; }
            const stack = p.add(8).readPointer(), c = this.v.cell(p, stack, -1);
            let bytes = new Uint8Array(0);
            if (c.readU32() === 3) { const s = c.add(8).readPointer(); let n = 0; while (s.add(n).readU8()) n++; bytes = new Uint8Array(s.readByteArray(n)); }
            this.v.drop(p, stack);
            a.push(bytes);
        }
        return a;
    }
    giveBack(p, kinds, a) {
        let sb = 0;
        for (let i = a.length - 1; i >= 0; i--) {
            if (kinds[i] === 'i') this.v.push(p, a[i]);
            else { const buf = this.strBuf[sb++]; buf.writeByteArray(Array.from(a[i].slice(0, 0x3ff)).concat([0])); this.v.pushStr(p, buf); }
        }
    }
    viaDll(p, word, kinds, a) {
        const d = this.dll[word];
        if (!d) return false;
        this.giveBack(p, kinds, a);
        d.fn(p);
        return true;
    }
    holdWord(p) {
        const [f] = this.take(p, ['i']);
        const time = holdMissionTime(this.hold, f, this.time.readU32());
        this.time.writeU32(time);
        if (this.viaDll(p, 'dr-hold-mission-time', ['i'], [f])) this.compareHold(`dr-hold-mission-time ${f}`, time);
    }
    // dr-grid-open: grid-screen.js's screen while it is in (the DLL's word not run: it would open its own)
    openWord(p) {
        const gs = this.core.modules && this.core.modules.GridScreen;
        if (gs && gs.takesOpen()) { this.grid.open(); gs.open(this.grid); return; }
        this.gridWord(p, 'dr-grid-open', [], () => this.grid.open());
    }
    gridWord(p, word, kinds, fn) {
        const a = this.take(p, kinds);
        fn(a);
        if (this.viaDll(p, word, kinds, a)) this.compareGrid(word);
    }

    // ---- A/B against the DLL ----
    compare(what, ours, theirs) {
        this.ab.checks++;
        if (ours === theirs) return;
        this.ab.mismatches++;
        if (this.ab.mismatches <= 20) log.error(`cheat words A/B: ${what} differs from dr_rare_unlocks.dll: ${ours} here, ${theirs} there`);
    }
    compareBytes(what, ours, theirs) {
        for (let i = 0; i < ours.length; i++) if (ours[i] !== theirs[i]) return this.compare(`${what} byte +0x${i.toString(16)}`, ours[i], theirs[i]);
        this.compare(what, 0, 0);
    }
    compareHold(what, time) {
        const at = this.at;
        this.compare(`${what}: the mission time`, time, this.time.readU32());
        if (!at) return;
        this.compare(`${what}: held`, this.hold.held, at.held.readS32());
        if (this.hold.held) this.compare(`${what}: saved`, this.hold.saved, at.saved.readU32());
        this.compare(`${what}: +e91a8`, this.hold.aux, at.aux.readS32());
    }
    compareGrid(word) {
        const at = this.at, g = this.grid;
        if (!at) return;
        this.compareBytes(`${word}: the title`, g.title, new Uint8Array(at.title.readByteArray(TITLE)));
        this.compare(`${word}: count`, g.entries.length, at.count.readS32());
        // (the screen moves these and clears shown itself: compared where the words set them)
        if (word === 'dr-grid-begin') for (const [k, v] of [['r264', g.r264], ['r268', g.r268], ['r270', g.r270], ['r274', g.r274]]) this.compare(`${word}: ${k}`, v, at[k].readS32());
        if (word === 'dr-grid-open') this.compare(`${word}: shown`, g.shown, at.shown.readS32());
        const n = Math.min(g.entries.length, at.count.readS32());
        if (word === 'dr-grid-begin' || !n) return;
        // the last entry (the one a word changes)
        this.compareBytes(`${word}: entry ${n - 1}`, g.entries[n - 1], new Uint8Array(at.entries.add((n - 1) * ENTRY).readByteArray(ENTRY)));
    }
    // the whole grid, once (the test)
    compareAll(when) {
        const at = this.at, g = this.grid;
        if (!at) return;
        for (let i = 0; i < Math.min(g.entries.length, at.count.readS32()); i++) this.compareBytes(`entry ${i} (${when})`, g.entries[i], new Uint8Array(at.entries.add(i * ENTRY).readByteArray(ENTRY)));
    }

    // DRTC_TEST_CHEAT_WORDS: a grid past its limit, then holding the mission time
    selfTest() {
        const v = vm(), q = s => `"${s}"`;
        let seed = 77;
        const rnd = k => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % k; };
        const text = n => { let s = ''; for (let i = 0; i < n; i++) s += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz0123456789.,!?'[rnd(68)]; return s; };
        v.evaluate(`${q(text(30))} drt-grid-begin 7 drt-grid-loot`);
        v.evaluate(`${q('A title longer than the eighty bytes the grid keeps for it, so that it gets cut at the end')} drt-grid-begin`);
        for (let i = 0; i < GRID_MAX + 5; i++) {
            const long = i % 50 === 0;
            v.evaluate(`${i * 3 - 7} ${q(text(long ? 120 : 1 + rnd(20)))} ${q(text(long ? 300 : rnd(60)))} ${rnd(400)} ${rnd(3) - 1} drt-grid-entry`);
            const loot = i % 7 === 0 ? 8 : rnd(3);
            for (let k = 0; k < loot; k++) v.evaluate(`${rnd(5) ? 1 + rnd(300) : 0} drt-grid-loot`);
        }
        this.compareAll('the test grid');
        const was = this.time.readU32();
        for (const [f, t] of [[1, 1000], [1, 1500], [1, 2000], [0, 2500], [0, 3000], [1, 3500], [1, 4000], [0, 4500], [7, 5000], [0, 5500]]) {
            this.time.writeU32(t);
            v.evaluate(`${f} drt-hold-mission-time`);
        }
        v.evaluate('0 drt-hold-mission-time');
        this.time.writeU32(was);
        log.info(`cheat words test: grid ${this.grid.entries.length} entries; A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches; calls ${JSON.stringify(this.calls)}`);
    }
}

module.exports = { CheatWords, Grid, holdMissionTime, GRID_MAX, ENTRY, G };
