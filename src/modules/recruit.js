'use strict';
// The recruit words (step 41): the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll defines nine script words
// its .df scripts use for Rare Recruitment and Rare Rewards (each as "<word>-native", put into the deferred
// <word> with `' x to y`); reimplemented here from the DLL's observed behaviour (disassembly of the
// stock-runtime build; credit: the DRTC-UVULA feature pack, which also wrote the description texts in
// recruit-text.js). Stack effects (top last):
//   dr-recruit-count     ( kind -- n )          kind 0 perks, 1 traits
//   dr-recruit-name      ( i kind -- name )
//   dr-recruit-desc      ( i kind -- text )     a rare's perk / trait: built from its collection entry
//   dr-recruit-rare?     ( i kind -- flag )
//   dr-recruit-queued    ( kind -- name )       the perk / trait the next recruit gets
//   dr-recruit-set       ( i kind -- flag )     queue one (i = -1: none); saved
//   dr-recruit-clear     ( -- )                 none queued; saved
//   dr-recruit-starting! ( flag -- )            a counter: +1, or -1 down to 0
//   dr-clear-rare-rewards ( -- ok )             the collection emptied (no .bak); queued rare ones dropped
//   dr-rare-refresh      ( -- )                 every collected rare's perk and trait into the lists
// The perk and trait lists are the feature pack's own (in the exe's .drmod section, 0x138-byte records: name
// 0x28, description 0x100, +0x128 added for a rare, +0x12c a rare's, +0x134 the word that applies it; at most
// 0x200), found through the structure .drmod passes to dr_rare_init (0xab0ba0 in the stock-runtime build).
// The queue is %APPDATA%\.madgarden\DR2C\dr-next-recruit.v1.data: u32 "DRCN", 1, 2, FNV-1a of 0x50 bytes (the
// perk's name, 0x28, then the trait's), then those; read at startup only with the rare-recruitment feature
// on, and only names the lists have then.
//
// While the DLL is there (steps 41-45) every call is also passed to its own word (its other code reads its
// queue and counter; it writes the files), and the answers compared (A/B, mismatches logged as errors).
// Test switch: DRTC_TEST_RECRUIT=1 (bench profiles): once wired, every word on every perk and trait, the
// queue set and cleared; =2 also empties the collection (dr-clear-rare-rewards).

const log = require('../log');
const T = require('./recruit-text');
const win = () => require('../win32');
const vm = () => require('../vm');
const RC = require('./rare-collection');

const REC = 0x138, CAP = 0x200, NAME = 0x28, DESC = 0x100, TEXT_CAP = 0x960;
const R = { name: 0, desc: 0x28, added: 0x128, rare: 0x12c, seen: 0x130, apply: 0x134 };
const NEXT_MAGIC = 0x4e435244, NEXT_FILE = 'dr-next-recruit.v1.data';
const WORDS = ['dr-recruit-count', 'dr-recruit-name', 'dr-recruit-desc', 'dr-recruit-rare?', 'dr-recruit-queued', 'dr-recruit-set', 'dr-recruit-clear',
    'dr-recruit-starting!', 'dr-clear-rare-rewards', 'dr-rare-refresh'];
// an entry's fields (rare-collection.js's 0x560-byte entries: the character first)
const F = { stats: 0x1c9, health: 0x1d5, captured: 0x1d6, bonus: 0x1e3, speed: 0x1f0, flags: 0x1f8, limits: 0x200, blocks: 0x204, unarmed: 0x2a8, slots: 0x2ac,
    gear: 0x2b0, large: 0xd0, special: 0xd2, name: 0x2e0, perk: 0x310, trait: 0x338, path: 0x360 };

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const s8 = x => (x << 24) >> 24;
const cstr = (b, o, n) => { let s = ''; for (let i = 0; i < n && b[o + i]; i++) s += String.fromCharCode(b[o + i]); return s; };
const f32 = (b, o) => new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, true);
const signed = v => (v < 0 ? `${v}` : `+${v}`);
// printf %+.2f (round half to even on exact ties, as the C runtime)
function fixed2(x) {
    const t = Math.abs(x) * 200;
    let s;
    if (Number.isInteger(t) && t % 2 === 1) { let n = (t - 1) / 2; if (n % 2) n += 1; s = (n / 100).toFixed(2); } else s = Math.abs(x).toFixed(2);
    return (x < 0 || Object.is(x, -0) ? '-' : '+') + s;
}

// the DLL's text buffer: appends what fits in 0x960 bytes (0x95f characters), nothing once fewer than 2 are left
class Text {
    constructor() { this.s = ''; }
    add(x) {
        const room = TEXT_CAP - this.s.length;
        if (room < 2 || !x.length) return;
        this.s += x.length < room ? x : x.slice(0, TEXT_CAP - 1 - this.s.length);
    }
}

// the description of a rare's perk (kind 0) or trait (1), from its collection entry e (bytes);
// weapon(id) -> {name, unbreakable} for ids up to 0x400
function describeRare(e, kind, weapon) {
    const t = new Text();
    const entryName = cstr(e, F.name, 40);
    t.add(`Unlocked from ${entryName}.\n\n${kind ? 'Personality' : 'Combat stats'} on application:\n`);
    const from = kind ? 0 : 6, to = kind ? 6 : 13;
    for (let i = from; i < to; i++) t.add(`${T.STATS[i]} ${s8(e[F.stats + i])}${i + 1 === to ? '.\n' : i === from + 2 ? ',\n' : ', '}`); // a new line after the third
    if (kind) {
        if (!e[F.path]) t.add('\nNo separate scripted ability on this trait.\n');
    } else {
        t.add(`Sets current health to ${e[F.health]}.\n`);
        for (const [at, head] of [[F.bonus, 'Stat bonuses: '], [F.captured, 'Captured status adjustments: ']]) {
            let n = 0;
            for (let i = 0; i < 13; i++) { const v = s8(e[at + i]); if (v) t.add(`${n++ ? ', ' : head}${T.STATS[i]} ${signed(v)}`); }
            if (n) t.add('.\n');
        }
        const speed = f32(e, F.speed);
        if (Number.isFinite(speed) && Math.abs(speed) > Math.fround(0.00001)) t.add(`Movement speed modifier: ${fixed2(speed)}.\n`);
        t.add('\n');
        const slots = e[F.slots];
        t.add(`Weapon slots: ${slots}.\n`);
        const named = id => { const w = weapon(id); return { name: w && w.name ? w.name.slice(0, 63) : 'Unnamed weapon', unbreakable: !!(w && w.unbreakable) }; };
        const unarmed = u32(e, F.unarmed);
        if (unarmed) {
            t.add('Unarmed attack: ');
            if (unarmed > 0x400) t.add('unknown weapon');
            else { const w = named(unarmed); t.add(w.name); if (w.unbreakable) t.add(' (unbreakable)'); }
            t.add('.\n');
        }
        let n = 0;
        for (let k = 0; k < Math.min(slots, 3); k++) {
            const at = F.gear + 12 * k, count = u32(e, at), id = u32(e, at + 4), bound = u32(e, at + 8);
            if (!id) continue;
            t.add(n++ ? ', ' : 'Starting gear: ');
            if (id > 0x400) { t.add('unknown weapon'); continue; }
            const w = named(id);
            t.add(w.name);
            if (count) t.add(` x${count}`);
            if (bound) t.add(" (can't drop)");
            if (w.unbreakable) t.add(' (unbreakable)');
        }
        t.add(n ? '.\n' : 'Starting gear: none.\n');
        const flags = u32(e, F.flags), limits = u32(e, F.limits), blocks = u32(e, F.blocks);
        if (flags || limits || blocks) t.add('\n');
        for (const [mask, line] of T.FLAGS) if (flags & mask) t.add(`${line}\n`);
        for (const [mask, line] of T.LIMITS) if (limits & mask) t.add(`${line}\n`);
        for (const [mask, line] of T.BLOCKS) if (blocks & mask) t.add(`${line}\n`);
        for (const [special, large, line] of T.ABILITIES) if (special === u16(e, F.special) && large === u16(e, F.large)) t.add(`\n${line}\n`);
    }
    // its event word's behaviour, by the word's name
    const path = cstr(e, F.path, 0x200), at = path.indexOf("' ");
    if (at >= 0) {
        const rest = path.slice(at + 2), m = rest.search(/[ \t\r\n}]/), word = m < 0 ? rest : rest.slice(0, m);
        const known = T.EVENTS.find(([key]) => key === word);
        if (known) { if (known[1]) t.add(`\nSpecial behavior:\n${known[1]}\n`); } else t.add(`\nUses ${entryName}'s scripted character events when available.\n`);
    }
    return t.s;
}

// the queue file
function parseNext(bytes) {
    if (!bytes || bytes.length !== 16 + 0x50) return null;
    if (u32(bytes, 0) !== NEXT_MAGIC || u32(bytes, 4) !== 1 || u32(bytes, 8) !== 2) return null;
    if (RC.fnv1a(bytes, 16) !== u32(bytes, 12)) return null;
    return [cstr(bytes, 16, 0x27), cstr(bytes, 16 + 0x28, 0x27)];
}
function serializeNext(raw) { // raw: the 0x50 bytes as the DLL keeps them
    const out = new Uint8Array(16 + 0x50), put = (o, v) => { for (let i = 0; i < 4; i++) out[o + i] = (v >>> (8 * i)) & 0xff; };
    put(0, NEXT_MAGIC); put(4, 1); put(8, 2); out.set(raw, 16); put(12, RC.fnv1a(raw));
    return out;
}

class Recruit {
    constructor(core) {
        this.core = core;
        this.path = `${core.saveDir}\\${NEXT_FILE}`;
        this.queue = new Uint8Array(0x50); // perk name at 0, trait name at 0x28, as the DLL keeps them
        this.starting = 0;
        this.loaded = false; this.wiredFor = null;
        this.ab = { checks: 0, mismatches: 0 }; this.calls = {};
        this.test = Number(win().getEnv('DRTC_TEST_RECRUIT')) || 0;
        const g = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.v = { pop: g(0x425560, 'int', ['pointer']), popPointer: g(0x425370, 'pointer', ['pointer']), push: g(0x424b00, 'void', ['pointer', 'int']),
            pushStr: g(0x424b80, 'void', ['pointer', 'pointer']), cell: g(0x4238e0, 'pointer', ['pointer', 'pointer', 'int']), drop: g(0x423860, 'void', ['pointer', 'pointer']) };
        this.weaponAt = g(0x4be5e0, 'pointer', ['int']);
        const k32 = Process.getModuleByName('kernel32.dll');
        this.move = new NativeFunction(k32.getExportByName('MoveFileExW'), 'int', ['pointer', 'pointer', 'uint32'], 'stdcall');
        this.slots = {}; // a string buffer per word (the VM keeps the pointer)
        for (const w of ['name', 'desc', 'queued']) { this.slots[w] = Memory.alloc(TEXT_CAP); }
        this.callbacks = [];
        this.watchInit();
    }
    bind() {}
    begin() {}

    // the lists: the structure .drmod gives dr_rare_init ({7, perks, &perk count, traits, &trait count, ...})
    watchInit() {
        const hook = m => {
            if (m.name.toLowerCase() !== 'dr_rare_unlocks.dll' || this.initHooked) return;
            const init = m.findExportByName('dr_rare_init');
            if (!init) return;
            this.initHooked = true;
            Interceptor.attach(init, { onEnter: args => { if (!this.lists) this.readLists(args[0]); } });
        };
        const m = Process.findModuleByName('dr_rare_unlocks.dll');
        if (m) hook(m); else Process.attachModuleObserver({ onAdded: hook });
    }
    readLists(s) {
        try {
            if (s.readU32() < 1 || s.readU32() > 7) return false;
            const perks = s.add(4).readPointer(), perkCount = s.add(8).readPointer(), traits = s.add(12).readPointer(), traitCount = s.add(16).readPointer();
            if ([perks, perkCount, traits, traitCount].some(p => p.isNull())) return false;
            this.lists = [{ recs: perks, count: perkCount }, { recs: traits, count: traitCount }];
            return true;
        } catch (e) { return false; }
    }
    // the stock-runtime build's, when this script came after dr_rare_init
    findLists() { if (!this.lists && !this.readLists(ptr(0xab0ba0))) this.lists = null; return this.lists; }
    count(kind) { const l = this.findLists(); return l && kind >= 0 && kind < 2 ? l[kind].count.readS32() : 0; }
    record(kind, i) { const l = this.findLists(); return l && kind >= 0 && kind < 2 && i >= 0 && i < l[kind].count.readS32() ? l[kind].recs.add(i * REC) : null; }
    recordNamed(kind, name) {
        const l = this.findLists(); if (!l) return null;
        for (let i = 0, n = l[kind].count.readS32(); i < n; i++) { const r = l[kind].recs.add(i * REC); if (r.readCString() === name) return r; }
        return null;
    }
    applyWord(kind) { return vm().find(kind ? 'dr-rare-apply-trait' : 'dr-rare-apply-perk') || NULL; }
    get collection() { return this.core.modules.RareCollection; }

    // ---- the DLL (while it is there) ----
    dllModule() { return Process.findModuleByName('dr_rare_unlocks.dll'); }
    // its C function behind "<word>-native": the first pointer into its code in the word's entry
    dllWord(word) {
        const m = this.dllModule(), e = m && vm().find(`${word}-native`);
        if (!e) return null;
        for (let k = 0; k < 16; k++) {
            const p = e.add(4 * k).readPointer();
            if (p.compare(m.base) >= 0 && p.compare(m.base.add(m.size)) < 0) return new NativeFunction(p, 'void', ['pointer'], 'mscdecl');
        }
        return null;
    }

    tick() {
        const v = vm(), marker = v.find('dr-rare-refresh-native');
        if (!marker || (this.wiredFor && marker.equals(this.wiredFor))) return;
        // a VM the DLL has set its words up in: ours go in after them
        this.wiredFor = marker;
        try { this.wire(); } catch (e) { log.error('recruit words: wiring failed', e); return; }
        if (this.test) { const n = this.test; this.test = 0; try { this.selfTest(n); } catch (e) { log.error('recruit test failed', e); } }
    }
    wire() {
        if (!this.loaded) this.load();
        this.dll = {};
        for (const w of WORDS) this.dll[w] = this.dllWord(w);
        const v = vm();
        if (!v.find('drt-recruit-count')) {
            const def = (w, fn) => v.define(`drt-${w.replace(/^dr-/, '')}`, vmp => { this.calls[w] = (this.calls[w] || 0) + 1; try { fn(vmp); } catch (e) { this.fail(w, e); } });
            def('dr-recruit-count', p => this.answerInt(p, 'dr-recruit-count', 1, ([k]) => this.count(k)));
            def('dr-recruit-name', p => this.answerStr(p, 'dr-recruit-name', 2, ([k, i]) => { const r = this.record(k, i); return r ? r.readCString() || '' : ''; }, this.slots.name));
            def('dr-recruit-desc', p => this.answerStr(p, 'dr-recruit-desc', 2, ([k, i]) => this.desc(k, i), this.slots.desc));
            def('dr-recruit-rare?', p => this.answerInt(p, 'dr-recruit-rare?', 2, ([k, i]) => { const r = this.record(k, i); return r && r.add(R.rare).readS32() ? 1 : 0; }));
            def('dr-recruit-queued', p => this.answerStr(p, 'dr-recruit-queued', 1, ([k]) => (k >>> 0 < 2 ? cstr(this.queue, 0x28 * k, 0x28) : ''), this.slots.queued));
            def('dr-recruit-set', p => this.answerInt(p, 'dr-recruit-set', 2, ([k, i]) => this.set(k, i)));
            def('dr-recruit-clear', p => this.answerNone(p, 'dr-recruit-clear', 0, () => this.clear()));
            def('dr-recruit-starting!', p => this.answerNone(p, 'dr-recruit-starting!', 1, ([f]) => { if (f) this.starting++; else if (this.starting) this.starting--; }));
            def('dr-clear-rare-rewards', p => this.answerInt(p, 'dr-clear-rare-rewards', 0, () => this.clearRewards()));
            def('dr-rare-refresh', p => this.answerNone(p, 'dr-rare-refresh', 0, () => this.refresh()));
        }
        // with the DLL, a word whose C function wasn't found stays the DLL's (its state must stay right)
        const dllThere = !!this.dllModule(), missing = WORDS.filter(w => dllThere && !this.dll[w]);
        v.evaluate(WORDS.filter(w => !missing.includes(w)).map(w => `' drt-${w.replace(/^dr-/, '')} to ${w}`).join(' '));
        log.info(`recruit words: in JS (${this.count(0)} perks, ${this.count(1)} traits${this.dllModule() ? `; compared with dr_rare_unlocks.dll${missing.length ? `; left to it: ${missing.join(', ')}` : ''}` : ''})`);
    }
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`recruit word ${what} failed`, e); }

    // a word: its arguments off the stack (top first), the DLL's word on the same ones (its answer taken off
    // and compared), then ours
    args(p, n) { const a = []; for (let i = 0; i < n; i++) a.push(this.v.pop(p)); return a; }
    viaDll(p, word, a, takes) {
        const f = this.dll && this.dll[word];
        if (!f) return undefined;
        for (let i = a.length - 1; i >= 0; i--) this.v.push(p, a[i]);
        f(p);
        return takes === 'int' ? this.v.pop(p) : takes === 'str' ? this.popString(p) : null;
    }
    // the stack is 24-byte cells (+0 the type: 1 a number, 3 a string, its own copy at +8); null when the top
    // isn't a string
    popString(p) {
        const stack = p.add(8).readPointer(), c = this.v.cell(p, stack, -1);
        const s = c.readU32() === 3 ? (c.add(8).readPointer().readCString() || '') : null;
        this.v.drop(p, stack);
        return s;
    }
    answerInt(p, word, n, fn) {
        const a = this.args(p, n), theirs = this.viaDll(p, word, a, 'int'), ours = fn(a) | 0;
        if (theirs !== undefined) this.compare(`${word} ${a.join(' ')}`, ours, theirs);
        this.v.push(p, ours);
    }
    answerStr(p, word, n, fn, slot) {
        const a = this.args(p, n), theirs = this.viaDll(p, word, a, 'str'), ours = fn(a);
        if (theirs !== undefined) this.compare(`${word} ${a.join(' ')}`, ours, theirs);
        slot.writeByteArray(Array.from(ours.slice(0, TEXT_CAP - 1), c => c.charCodeAt(0) & 0xff).concat([0]));
        this.v.pushStr(p, slot);
    }
    answerNone(p, word, n, fn) {
        const a = this.args(p, n);
        this.viaDll(p, word, a, null);
        fn(a);
    }
    compare(what, ours, theirs) {
        this.ab.checks++;
        if (ours === theirs) return;
        this.ab.mismatches++;
        const show = x => JSON.stringify(typeof x === 'string' && x.length > 120 ? `${x.slice(0, 120)}...` : x);
        if (this.ab.mismatches <= 20) log.error(`recruit A/B: ${what} differs from dr_rare_unlocks.dll: ${show(ours)} here, ${show(theirs)} there`);
    }

    // ---- the words ----
    desc(kind, i) {
        const r = this.record(kind, i);
        if (!r) return '';
        const rare = this.rareDesc(kind, r);
        return rare === null ? r.add(R.desc).readCString() || '' : rare;
    }
    // a record's description built from its rare's collection entry (the DLL's +0x12f80; also the rare-rewards
    // slot 21's), or null: not a rare's (its apply word isn't ours) or no rare with that name
    rareDesc(kind, r) {
        if (!r.add(R.apply).readPointer().equals(this.applyWord(kind))) return null;
        const c = this.collection;
        const n = c ? c.rareCount() : 0, name = r.readCString() || '';
        for (let k = 0; k < n; k++) {
            const e = c.table.subarray(k * RC.ENTRY, (k + 1) * RC.ENTRY);
            if (cstr(e, kind ? F.trait : F.perk, 0x28) === name) return describeRare(e, kind, id => this.weapon(id));
        }
        return null;
    }
    weapon(id) {
        const w = this.weaponAt(id);
        return w.isNull() ? null : { name: w.readCString() || '', unbreakable: w.add(0x81).readU8() !== 0 };
    }
    set(kind, i) {
        if (kind >>> 0 >= 2 || i < 0) {
            if (kind >>> 0 < 2 && i === -1) { this.queue[0x28 * kind] = 0; this.saveQueue(); return 1; }
            return 0;
        }
        const r = this.record(kind, i);
        if (!r || r.add(R.apply).readPointer().isNull() || !r.readU8()) return 0;
        const name = (r.readCString() || '').slice(0, 0x27);
        // (as snprintf: the name and a NUL; the rest of the field keeps what it had, and is saved as it is)
        for (let k = 0; k < name.length; k++) this.queue[0x28 * kind + k] = name.charCodeAt(k) & 0xff;
        this.queue[0x28 * kind + name.length] = 0;
        this.saveQueue();
        return 1;
    }
    clear() { this.queue.fill(0); this.saveQueue(); }
    // dr-clear-rare-rewards: the empty collection saved (no .bak); a queued perk / trait that was a rare's is dropped
    clearRewards() {
        const c = this.collection;
        if (!c) return 0;
        const ok = c.clearAll();
        if (!ok) return 0;
        let changed = false, perkActive = !!this.queue[0];
        for (const e of ok.entries) {
            if (perkActive && cstr(this.queue, 0, 0x28) === cstr(e, F.perk, 0x28)) {
                const r = this.recordNamed(0, cstr(e, F.perk, 0x28));
                if (r && r.add(R.apply).readPointer().equals(this.applyWord(0))) { this.queue[0] = 0; changed = true; perkActive = false; }
            }
            if (this.queue[0x28] && cstr(this.queue, 0x28, 0x28) === cstr(e, F.trait, 0x28)) {
                const r = this.recordNamed(1, cstr(e, F.trait, 0x28));
                if (r && r.add(R.apply).readPointer().equals(this.applyWord(1))) { this.queue[0x28] = 0; changed = true; }
            }
        }
        if (changed) this.saveQueue();
        return 1;
    }
    // dr-rare-refresh: each rare's perk and trait in the lists (only without the DLL: it does its own)
    refresh() {
        const c = this.collection;
        if (!c || this.dllModule()) return;
        for (let i = 0; i < c.rareCount(); i++) this.register(c.table.subarray(i * RC.ENTRY, (i + 1) * RC.ENTRY));
    }
    // a rare's perk and trait in the lists: marked as a rare's when there, else added (up to 0x200)
    register(e) {
        const l = this.findLists(); if (!l) return;
        for (const kind of [0, 1]) {
            const name = cstr(e, kind ? F.trait : F.perk, 0x28), r = this.recordNamed(kind, name);
            if (r) { r.add(R.seen).writeS32(0); r.add(R.rare).writeS32(1); continue; }
            const n = l[kind].count.readS32();
            if (n > 0x1ff) continue;
            l[kind].count.writeS32(n + 1);
            const rec = l[kind].recs.add(n * REC), bytes = new Uint8Array(REC);
            const put = (o, s, size) => { const t = s.slice(0, size - 1); for (let k = 0; k < t.length; k++) bytes[o + k] = t.charCodeAt(k) & 0xff; };
            put(R.name, name, NAME);
            put(R.desc, (kind ? T.TRAIT_UNLOCKED : T.PERK_UNLOCKED).replace('%.40s', cstr(e, F.name, 40)), DESC);
            rec.writeByteArray(bytes);
            rec.add(R.added).writeS32(1); rec.add(R.rare).writeS32(1); rec.add(R.apply).writePointer(this.applyWord(kind));
        }
    }

    // ---- the queue file ----
    load() {
        this.loaded = true;
        let on = true;
        if (vm().find('dr-feature-rare-recruitment')) { vm().evaluate('dr-feature-rare-recruitment'); on = this.v.pop(ptr(0xa3fb20)) !== 0; }
        if (!on) return;
        let got = null;
        try { got = parseNext(new Uint8Array(File.readAllBytes(this.path))); } catch (e) { got = null; }
        if (!got) return;
        // only names the lists have at startup (the feature pack's own; a rare's is added after)
        got.forEach((name, kind) => {
            if (!name) return;
            const r = this.recordNamed(kind, name);
            if (r && !r.add(R.added).readS32()) for (let k = 0; k < name.length; k++) this.queue[0x28 * kind + k] = name.charCodeAt(k) & 0xff;
        });
    }
    // written by the DLL while it is there (compared); without it here, or when own (cheats.js's slot 0 in
    // place of the DLL's, which would have written it)
    saveQueue(own = false) {
        const bytes = serializeNext(this.queue);
        if (this.dllModule() && !own) {
            let theirs = null;
            try { theirs = new Uint8Array(File.readAllBytes(this.path)); } catch (e) { theirs = null; }
            this.compare('the saved queue', Array.from(bytes).join(','), theirs ? Array.from(theirs).join(',') : '');
            return;
        }
        const tmp = `${this.path}.tmp`;
        try { const f = new File(tmp, 'wb'); f.write(bytes.buffer); f.flush(); f.close(); } catch (e) { this.collection && this.collection.appendLog('Could not write next recruit settings'); return; }
        if (!this.move(Memory.allocUtf16String(tmp), Memory.allocUtf16String(this.path), 9)) this.collection && this.collection.appendLog('Could not commit next recruit settings');
    }

    // DRTC_TEST_RECRUIT: every word on every perk and trait (the A/B check compares each)
    selfTest(level) {
        const ev = s => vm().evaluate(s);
        for (const k of [0, 1, 2, -1]) {
            ev(`${k} dr-recruit-count drop ${k} dr-recruit-queued drop`);
            const n = this.count(k);
            for (let i = -1; i <= n; i++) ev(`${i} ${k} dr-recruit-name drop ${i} ${k} dr-recruit-desc drop ${i} ${k} dr-recruit-rare? drop`);
        }
        for (const k of [0, 1]) {
            const n = this.count(k);
            for (const i of [0, n - 1, n, -1, -2]) ev(`${i} ${k} dr-recruit-set drop 0 dr-recruit-queued drop 1 dr-recruit-queued drop`);
            ev(`${Math.max(0, n - 1)} ${k} dr-recruit-set drop`);
        }
        ev('dr-recruit-clear 0 dr-recruit-queued drop 1 dr-recruit-queued drop');
        ev('1 dr-recruit-starting! 1 dr-recruit-starting! 0 dr-recruit-starting! 0 dr-recruit-starting! 0 dr-recruit-starting!');
        ev('dr-rare-refresh 0 dr-recruit-count drop 1 dr-recruit-count drop');
        if (level >= 2) ev('dr-clear-rare-rewards drop 0 dr-recruit-queued drop 1 dr-recruit-queued drop');
        log.info(`recruit test: ${this.count(0)} perks, ${this.count(1)} traits; A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches; calls ${JSON.stringify(this.calls)}`);
    }
}

module.exports = { Recruit, describeRare, parseNext, serializeNext, fixed2, Text, TEXT_CAP };
