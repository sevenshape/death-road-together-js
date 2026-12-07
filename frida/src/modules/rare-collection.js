'use strict';
// The rare collection (step 40): the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll keeps the rare survivors
// a player has recruited in %APPDATA%\.madgarden\DR2C\dr-rare-unlocks.v1.data and answers five exports about
// them, which only our JS calls: dr_party_rare_count / rare / collect / appearance / restore_rare. This is
// those five and the collection, reimplemented from the DLL's observed behaviour (disassembly of the
// stock-runtime build; credit: the DRTC-UVULA feature pack).
//
// The file: a 16-byte header (u32 "DRCR" 0x52435244, u32 version 1, u32 count <= 400, u32 FNV-1a of the
// entries), then count entries of 0x560 bytes, nothing after. Read as is, else <file>.bak. Written to
// <file>.tmp, the old file copied to <file>.bak, then moved over (MOVEFILE_REPLACE_EXISTING | WRITE_THROUGH).
// An entry: the game's 0x2e0-byte character as recruited (its event word pointer at +0x2dc cleared), then
//   +0x2e0 the name ("%.40s", 0x30 bytes), +0x310 the perk (0x28; "<name> Training" when it had none),
//   +0x338 the trait (0x28; "<name> Nature"), +0x360 the script path of its event word (0x200), e.g.
//   "events{ ' wrestler-event }" (vocabularies from the outermost, without forth / root).
// Not in the file: each entry's event word pointer (a side table, filled when recruited this session, and for
// the entries read from the file by dr-rare-import-event at each VM boot: rare-words.js, step 42).
//
// While the DLL is there (steps 40-45) it still runs: its own words read its own table. So collect is also
// passed to it, the DLL writes the file, and every answer here is compared with the DLL's (an A/B check,
// mismatches logged). Without the DLL (step 46) this writes the file itself.
// Test switch: DRTC_TEST_RARE_COLLECT=n (bench profiles only): once the DLL is ready, collect n made-up rares
// (twice each), then compare appearance and restore on generated characters.

const log = require('../log');
// Frida-only (the functions above the class are tested under plain Node: tests/rare-collection.test.js)
const win = () => require('../win32');
const vm = () => require('../vm');

const ENTRY = 0x560, MAX = 400, IMAGE = 0x2e0, HEADER = 16, MAGIC = 0x52435244, RARE_BASE = 0x4000;
const E = { name: 0x2e0, perk: 0x310, trait: 0x338, path: 0x360, event: 0x2dc };
const C = { name: 0x1c, perk: 0x44, trait: 0x6c, kind: 0xf, alive: 0x14, large: 0xd0, special: 0xd2, look: 0xd4, look2: 0xd6, state: 0x1fc, event: 0x2dc };
const PATH_BYTES = 0x200, NAME_LIMIT = 63, PATH_DEPTH = 12;
const FILE_NAME = 'dr-rare-unlocks.v1.data', LOG_NAME = 'dr-rare-unlocks.log';

// which specials a body may wear (the DLL's table: bit 0 of a byte per special, small / large bodies)
const SMALL_OK = [[1, 108], [111, 123], [125, 135], [144, 167]], LARGE_OK = [[1, 3]];
const inRanges = (v, r) => r.some(([a, b]) => v >= a && v <= b);
// the slot (1-4) each special fills, by (special + 0x7f) & 0xff (0 = none); from the DLL
const SLOT = [2,0,2,2,2,2,2,0,2,2,2,0,0,2,2,1,2,0,0,1,1,2,2,1,2,3,0,2,1,2,1,4,2,2,2,2,2,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2,2,2,0,0,2,2,0,2,2,3,0,3,2,4,1,2,0,1,0,0,2,0,0,0,0,0,2,0,0,1,0,0,4,2,2,2,0,0,2,2,2,2,2,1,3,0,4,0,0,2,2,3,2,0,0,2,2,3,2,0,0,0,0,1,3,0,2,2,0,0,4,0,2,0,0,0,4,2,2,2,0,2,2,0,4,2,2,2,2,0,2,1,2,0,2,2,2,2,2,1,2,2,2,0,2,2,2,0,0,2,3,2,0,2,0,2,2,2,2,2,2,0,3];

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const put16 = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = (v >> 8) & 0xff; };
const s32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
const put32 = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = (v >>> 8) & 0xff; b[o + 2] = (v >>> 16) & 0xff; b[o + 3] = (v >>> 24) & 0xff; };
// a C string's bytes (up to the NUL, at most n)
function cstr(b, o, n) { const out = []; for (let i = 0; i < n && b[o + i]; i++) out.push(b[o + i]); return out; }
const bytesOf = s => Array.from(s, ch => ch.charCodeAt(0) & 0xff);
const text = a => String.fromCharCode(...a);
// snprintf into a field of `size` bytes: what fits, then a NUL; the rest of the field is left as it was
function putField(b, o, size, bytes) { const n = Math.min(bytes.length, size - 1); for (let i = 0; i < n; i++) b[o + i] = bytes[i]; b[o + n] = 0; }

function fnv1a(b, from = 0, to = b.length) {
    let h = 0x811c9dc5;
    for (let i = from; i < to; i++) h = Math.imul(h ^ b[i], 0x1000193) >>> 0;
    return h >>> 0;
}

// the file's bytes -> the entries (count * ENTRY bytes), or null when it isn't a good collection
function parseCollection(bytes) {
    if (!bytes || bytes.length < HEADER) return null;
    const count = s32(bytes, 8) >>> 0;
    if (s32(bytes, 0) >>> 0 !== MAGIC || s32(bytes, 4) !== 1 || count > MAX) return null;
    if (bytes.length !== HEADER + count * ENTRY) return null;
    if (fnv1a(bytes, HEADER) !== s32(bytes, 12) >>> 0) return null;
    const entries = bytes.slice(HEADER);
    // the DLL ends every text field after reading
    for (let i = 0; i < count; i++) for (const end of [0x30f, 0x337, 0x35f, 0x55f]) entries[i * ENTRY + end] = 0;
    return { count, entries };
}
function serializeCollection(table, count) {
    const out = new Uint8Array(HEADER + count * ENTRY);
    put32(out, 0, MAGIC); put32(out, 4, 1); put32(out, 8, count);
    out.set(table.subarray(0, count * ENTRY), HEADER);
    put32(out, 12, fnv1a(out, HEADER));
    return out;
}

// an event word's script path from its names, innermost first (the word, its vocabulary, ...): the outer
// ones as "voc{ " (forth and root left out), then "' word", then a " }" for each; at most 0x1ff bytes
function wordPath(names) {
    const out = [];
    const cat = b => { for (const x of b) { if (out.length >= PATH_BYTES - 1) break; out.push(x); } };
    const skip = n => { const s = text(n); return s === 'forth' || s === 'root'; };
    const n = names.length;
    if (!n) return out;
    for (let j = n - 1; j >= 1; j--) if (!skip(names[j])) { cat(names[j]); cat(bytesOf('{ ')); }
    cat(bytesOf("' ")); cat(names[0]);
    for (let j = 1; j < n; j++) if (!skip(names[j])) cat(bytesOf(' }'));
    return out;
}

// may this entry's special go on a body slot (mode 0: any; 1-4: that slot, small bodies only)
function fits(t, e, mode) {
    let v = u16(t, e + 0xd4) & 0x3fff;
    if (!v) v = u16(t, e + 0xd2);
    if (v > 0xa7) return false;
    const large = u16(t, e + 0xd0) !== 0;
    if (!inRanges(v, large ? LARGE_OK : SMALL_OK)) return false;
    if (!mode) return true;
    if (large) return false;
    const i = (v + 0x7f) & 0xff;
    return (i <= 0xfc ? SLOT[i] : 0) === mode;
}

// dr_party_appearance on a character's bytes (c, IMAGE long, changed in place): part ids from 0x4000 on name a
// collection entry (id - 0x4000); each becomes that entry's own part, and the last entry whose special fits
// its slot gives the character its special (+0xd4: special | 0x4000 | large << 15)
function resolveAppearance(c, t, count, mode = 0) {
    if (s32(c, C.state) < 0) put16(c, C.special, 0);
    const isRare = p => p >= RARE_BASE && p < count + RARE_BASE;
    const at = p => (p - RARE_BASE) * ENTRY;
    const p2 = u16(c, 0xc2), p1 = u16(c, 0xc0);
    let src = -1;
    for (const [o, slot] of [[0xbe, 0], [0xc6, 1], [0xc4, 4], [0xca, 3], [0xc8, 2]]) {
        const p = u16(c, o);
        if (!isRare(p)) continue;
        const e = at(p);
        put16(c, o, u16(t, e + o));
        if (fits(t, e, slot)) src = e;
    }
    if (src >= 0) {
        let d = u16(t, src + 0xd4) & 0x3fff;
        if (!d) d = u16(t, src + 0xd2);
        put16(c, C.look, d | 0x4000 | (u16(t, src + 0xd0) ? 0x8000 : 0));
    }
    const p1Rare = isRare(p1), p2Rare = isRare(p2);
    if (p1Rare) put16(c, 0xc0, u16(t, at(p1) + 0xc0));
    if (p2Rare) put16(c, 0xc2, u16(t, at(p2) + 0xc2));
    // both head parts from the same entry: its second look and its body size too
    if (!mode && p1Rare && p2Rare && p1 === p2) {
        const e = at(p1);
        let d = u16(t, e + 0xd6) & 0x3fff;
        if (!d) d = u16(t, e + 0xd2);
        put16(c, C.look2, d);
        put16(c, C.large, u16(t, e + 0xd0));
        return;
    }
    if (!mode) return;
    const v = u16(c, C.look);
    if (v & 0x4000) { put16(c, C.large, v >> 15); put16(c, C.look, v & 0x3fff); }
}

// a new entry from a character's bytes (c, IMAGE long) and its event word's path
function makeEntry(c, path) {
    const e = new Uint8Array(ENTRY);
    e.set(c.subarray(0, IMAGE));
    const name = cstr(c, C.name, 40);
    putField(e, E.name, 0x30, name);
    const named = (src, size, fallback) => {
        const own = cstr(c, src, 39);
        return own.length ? own : [...name.slice(0, 24), 0x20, ...bytesOf(fallback)];
    };
    putField(e, E.perk, 0x28, named(C.perk, 0x28, 'Training'));
    putField(e, E.trait, 0x28, named(C.trait, 0x28, 'Nature'));
    putField(e, E.path, PATH_BYTES, path);
    put32(e, E.event, 0);
    return e;
}

// dr_party_collect on bytes: the collection after recruiting c ({table, count, side, changed, added})
// eventNames: the character's event word's names (innermost first), or null when it has none; event: its
// pointer (kept in side); on: the rare-rewards feature
// normalize: dr_party_collect makes c a living recruit first (dr-rare-capture doesn't: rare-words.js)
function collectInto(state, c, event, eventNames, on, normalize = true) {
    if (normalize) { c[C.kind] = 2; put32(c, C.alive, 1); } else if (c[C.kind] !== 2 || !s32(c, C.alive)) return { changed: false };
    if (!on) return { changed: false };
    const special = u16(c, C.special);
    if (!special || s32(c, C.state) < 0) return { changed: false };
    const t = state.table;
    for (let i = 0; i < state.count; i++) {
        const e = i * ENTRY;
        if (u16(t, e + 0xd2) !== special || u16(t, e + 0xd0) !== u16(c, C.large)) continue;
        // already collected: it gets its event word if it had none
        if (!event || t[e + E.path]) return { changed: false };
        state.side[i] = event;
        putField(t, e + E.path, PATH_BYTES, eventNames ? wordPath(eventNames) : []);
        return { changed: true, index: i };
    }
    if (state.count === MAX) return { changed: false };
    const i = state.count++;
    t.set(makeEntry(c, event && eventNames ? wordPath(eventNames) : []), i * ENTRY);
    state.side[i] = event;
    return { changed: true, index: i, added: true };
}

// dr_party_restore_rare: the entry with that body, special and name gives the character its event word
function restoreIndex(t, count, large, special, name) {
    for (let i = 0; i < count; i++) {
        const e = i * ENTRY;
        if (u16(t, e + 0xd0) !== large || u16(t, e + 0xd2) !== special) continue;
        if (text(cstr(t, e + E.name, 0x30)) === name) return i;
    }
    return -1;
}

// dr-rare-apply-perk / -trait (step 42, rare-words.js): the entry whose perk (kind 0) or trait (1) is the
// character's; -1 when none (C strings compared to their NUL, as strcmp)
function applyIndex(t, count, kind, c) {
    const want = text(cstr(c, kind ? C.trait : C.perk, 0x28));
    for (let i = 0; i < count; i++) if (text(cstr(t, i * ENTRY + (kind ? E.trait : E.perk), 0x28)) === want) return i;
    return -1;
}
// what it gives the character c (IMAGE bytes) from entry e: a trait the six personality stats; a perk the
// rest of the rare's make-up (combat stats and health, captured status, bonuses, speed, its flags OR-ed in and
// marked 0x80000000 at +0x1fc, body and special, gear and weapons, +0x27c..); then the entry's event word
// (event: its address, 0 for none)
function applyRare(c, e, kind, event) {
    const copy = (from, to) => { for (let o = from; o < to; o++) c[o] = e[o]; };
    if (kind) copy(0x1c9, 0x1cf);
    else {
        copy(0x1cf, 0x1f8);
        for (const o of [0x1f8, 0x1fc, 0x200, 0x204]) put32(c, o, (s32(c, o) | s32(e, o) | (o === 0x1fc ? 0x80000000 : 0)) >>> 0);
        copy(0xd0, 0xd4); copy(0x27c, 0x288); copy(0x2a8, 0x2dc);
        put32(c, 0x140, e[0x1d5]);
    }
    if (event) put32(c, E.event, event);
}

class RareCollection {
    constructor(core) {
        this.core = core;
        this.path = `${core.saveDir}\\${FILE_NAME}`;
        this.native = Memory.alloc(MAX * ENTRY); // what dr_party_rare points into
        this.table = new Uint8Array(MAX * ENTRY); // its copy here
        this.count = 0; this.side = new Array(MAX).fill(null);
        this.loaded = false;
        this.ab = { checks: 0, mismatches: 0 };
        this.scratch = Memory.alloc(IMAGE); this.scratch2 = Memory.alloc(IMAGE);
        const k32 = Process.getModuleByName('kernel32.dll');
        const k = (name, ret, args) => new NativeFunction(k32.getExportByName(name), ret, args, 'stdcall');
        this.k = { copy: k('CopyFileW', 'int', ['pointer', 'pointer', 'int']), move: k('MoveFileExW', 'int', ['pointer', 'pointer', 'uint32']),
            remove: k('DeleteFileW', 'int', ['pointer']) };
        const pop = new NativeFunction(ptr(0x425560), 'int', ['pointer'], 'mscdecl');
        this.pop = () => pop(ptr(0xa3fb20));
        this.testCollect = Number(win().getEnv('DRTC_TEST_RARE_COLLECT')) || 0;
        this.findDll();
    }
    bind() {}
    begin() {}
    tick() {
        // read the collection between frames (it evaluates the feature's switch); with the DLL, once its
        // startup has read its own (so the two can be compared)
        if (!this.loaded && (this.findDll() ? this.dllReady() : true)) this.ensureLoaded();
        if (this.testCollect && this.dllReady()) {
            const n = this.testCollect; this.testCollect = 0;
            try { this.selfTest(n); } catch (e) { log.error('rare collection test failed', e); }
        }
    }

    // the feature pack's DLL, for comparing while it is there
    findDll() {
        const m = Process.findModuleByName('dr_rare_unlocks.dll');
        if (!m) { this.dll = null; return null; }
        if (this.dll && this.dll.base.equals(m.base)) return this.dll;
        const at = name => m.findExportByName(name);
        const f = (name, ret, args) => (at(name) ? new NativeFunction(at(name), ret, args, 'mscdecl') : null);
        this.dll = { base: m.base, count: f('dr_party_rare_count', 'int', []), rare: f('dr_party_rare', 'pointer', ['int']),
            collect: f('dr_party_collect', 'void', ['pointer']), appearance: f('dr_party_appearance', 'void', ['pointer']),
            restore: f('dr_party_restore_rare', 'int', ['pointer', 'int', 'int', 'pointer']) };
        if (!this.dll.count || !this.dll.rare) this.dll = null;
        return this.dll;
    }
    // its startup has run (its collection read, its words defined)
    dllReady() { return !!this.findDll() && !!vm().find('dr-rare-refresh-native'); }
    // the collection exists in this install (step 40: the DLL is there; step 46 decides without it)
    get present() { return !!this.findDll(); }

    // the feature's switch, as the scripts have it (1 value dr-feature-rare-rewards); on without the word
    featureOn() {
        if (!vm().find('dr-feature-rare-rewards')) return true;
        vm().evaluate('dr-feature-rare-rewards');
        return this.pop() !== 0;
    }

    ensureLoaded() {
        if (this.loaded) return;
        this.loaded = true;
        // as the DLL: the switch is read once, at startup
        this.on = this.featureOn();
        if (this.on) {
            const got = this.readFile(this.path) || this.readFile(`${this.path}.bak`);
            if (got) { this.table.set(got.entries); this.count = got.count; this.native.writeByteArray(got.entries.buffer); }
        }
        log.info(`rare collection: ${this.count} rare characters`);
        this.compareTable('read');
    }
    readFile(path) {
        try { return parseCollection(new Uint8Array(File.readAllBytes(path))); } catch (e) { return null; }
    }
    // the DLL's save (only without the DLL: while it is there it writes the same bytes itself): with backup the
    // old file is copied to .bak first; without (emptying it), .bak is deleted after
    save(backup = true) {
        const tmp = `${this.path}.tmp`, bak = `${this.path}.bak`, w = s => Memory.allocUtf16String(s);
        try { const f = new File(tmp, 'wb'); f.write(serializeCollection(this.table, this.count).buffer); f.flush(); f.close(); } catch (e) {
            this.k.remove(w(tmp)); this.appendLog('Could not write collection'); return false;
        }
        if (backup) this.k.copy(w(this.path), w(bak), 0);
        if (this.k.move(w(tmp), w(this.path), 9)) { if (!backup) this.k.remove(w(bak)); return true; }
        this.appendLog('Could not commit collection');
        return false;
    }
    // dr-clear-rare-rewards (recruit.js): the collection emptied and saved (the DLL does its own while it is
    // there); the entries it had, or null when it couldn't be saved
    clearAll() {
        this.ensureLoaded();
        const entries = [];
        for (let i = 0; i < this.count; i++) entries.push(this.table.slice(i * ENTRY, (i + 1) * ENTRY));
        const was = this.count;
        this.count = 0;
        if (!this.findDll() && !this.save(false)) { this.count = was; return null; }
        this.side.fill(null);
        if (this.findDll()) this.compareTable('clear');
        log.info(`rare collection: emptied (${was} rare characters)`);
        return { entries };
    }
    appendLog(line) {
        try { const f = new File(`${this.core.saveDir}\\${LOG_NAME}`, 'a'); f.write(`${line}\n`); f.close(); } catch (e) { /* as the DLL: best effort */ }
    }
    syncNative(i) { this.native.add(i * ENTRY).writeByteArray(this.table.slice(i * ENTRY, (i + 1) * ENTRY).buffer); }

    // ---- the five exports ----
    rareCount() { this.ensureLoaded(); return this.count; }
    rare(i) { this.ensureLoaded(); return i >= 0 && i < this.count ? this.native.add(i * ENTRY) : NULL; }
    // the names of an event word and its vocabularies (+4 its name, +0x34 the one it is in), innermost first;
    // null when they loop
    eventNames(word) {
        const names = [], seen = [];
        for (let p = word; ;) {
            if (seen.some(s => s.equals(p))) return null;
            seen.push(p);
            const name = p.add(4).readPointer();
            if (name.isNull() || !name.readU8()) break;
            names.push(bytesOf((name.readCString() || '').slice(0, NAME_LIMIT)));
            const up = p.add(0x34).readPointer();
            if (up.isNull() || names.length >= PATH_DEPTH) break;
            p = up;
        }
        return names;
    }
    collect(image) {
        const dll = this.findDll();
        this.gather(image, true, dll && dll.collect ? () => dll.collect(image) : null, 'collect');
    }
    // dr-rare-capture (rare-words.js): only a living recruit; viaDll runs the DLL's own word (null without it)
    capture(image, viaDll) { this.gather(image, false, viaDll, 'capture'); }
    gather(image, normalize, viaDll, what) {
        this.ensureLoaded();
        const c = new Uint8Array(image.readByteArray(IMAGE));
        const event = image.add(C.event).readPointer();
        const names = event.isNull() ? null : this.eventNames(event);
        const r = collectInto(this, c, event.isNull() ? null : event, names || [], this.on, normalize);
        if (normalize) { image.add(C.kind).writeU8(2); image.add(C.alive).writeS32(1); }
        if (r.changed) this.syncNative(r.index);
        if (viaDll) {
            viaDll();
            this.compareTable(what);
            this.compareFile();
        } else if (r.changed) {
            // the DLL adds a new rare's perk and trait to the feature pack's lists (recruit.js), then saves
            if (r.added && this.core.modules.Recruit) this.core.modules.Recruit.register(this.table.subarray(r.index * ENTRY, (r.index + 1) * ENTRY));
            this.save();
            if (r.added) {
                const e = r.index * ENTRY, s = o => text(cstr(this.table, e + o, 0x30));
                this.appendLog(`Unlocked ${s(E.name)}: ${s(E.perk)} / ${s(E.trait)}`);
            }
        }
        if (r.changed) log.info(`rare collection: ${r.added ? 'collected' : 'gave an event to'} ${text(cstr(this.table, r.index * ENTRY + E.name, 0x30))} (${this.count} now)`);
    }
    appearance(p) {
        this.ensureLoaded();
        const dll = this.findDll();
        if (dll && dll.appearance) Memory.copy(this.scratch2, p, IMAGE);
        const c = new Uint8Array(p.readByteArray(IMAGE));
        resolveAppearance(c, this.table, this.count, 0);
        p.writeByteArray(c.buffer);
        if (dll && dll.appearance) {
            dll.appearance(this.scratch2);
            this.compareBytes('appearance', c, new Uint8Array(this.scratch2.readByteArray(IMAGE)));
        }
    }
    restoreRare(dest, large, special, namePtr) {
        this.ensureLoaded();
        const name = namePtr.readCString() || '';
        const i = restoreIndex(this.table, this.count, large & 0xffff, special & 0xffff, name);
        const dll = this.findDll();
        let theirs = null, theirsOk = 0;
        if (dll && dll.restore) {
            Memory.copy(this.scratch2, dest, IMAGE);
            theirsOk = dll.restore(this.scratch2, large, special, namePtr);
            theirs = this.scratch2.add(C.event).readPointer();
        }
        if (i < 0) { if (theirs) this.compareValue('restore', 0, theirsOk); return 0; }
        const event = this.side[i];
        dest.add(C.event).writePointer(event || NULL);
        const ok = event ? 1 : 0;
        if (theirs) { this.compareValue('restore', ok, theirsOk ? 1 : 0); this.compareValue('restore event', (event || NULL).toString(), theirs.toString()); }
        return ok;
    }

    // ---- A/B against the DLL ----
    mismatch(what, detail) {
        this.ab.mismatches++;
        if (this.ab.mismatches <= 20) log.error(`rare collection A/B: ${what} differs from dr_rare_unlocks.dll: ${detail}`);
    }
    compareValue(what, ours, theirs) { this.ab.checks++; if (ours !== theirs) this.mismatch(what, `${ours} here, ${theirs} there`); }
    compareBytes(what, ours, theirs) {
        this.ab.checks++;
        for (let i = 0; i < ours.length; i++) if (ours[i] !== theirs[i]) { this.mismatch(what, `byte +0x${i.toString(16)}: ${ours[i]} here, ${theirs[i]} there`); return false; }
        return true;
    }
    compareTable(when) {
        const dll = this.findDll();
        if (!dll || !this.dllReady()) return;
        const n = dll.count();
        this.compareValue(`count (${when})`, this.count, n);
        for (let i = 0; i < Math.min(n, this.count); i++)
            this.compareBytes(`entry ${i} (${when})`, this.table.subarray(i * ENTRY, (i + 1) * ENTRY), new Uint8Array(dll.rare(i).readByteArray(ENTRY)));
    }
    compareFile() {
        const got = this.readFile(this.path);
        if (!got && !this.count) return;
        this.compareBytes('the saved file', serializeCollection(this.table, this.count), got ? serializeCollection(got.entries, got.count) : new Uint8Array(0));
    }

    // DRTC_TEST_RARE_COLLECT: made-up rares (real event words where the game has them), then appearance and
    // restore on generated characters
    selfTest(n) {
        this.ensureLoaded();
        const events = this.core.modules.Characters ? this.core.modules.Characters.refs.rareEvents : null;
        const image = Memory.alloc(IMAGE), name = Memory.alloc(40);
        let seed = 12345;
        const rnd = k => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % k; };
        for (let k = 0; k < n; k++) {
            const special = 1 + rnd(120);
            const c = new Uint8Array(IMAGE);
            putField(c, C.name, 40, bytesOf(`Test Rare ${k}`));
            if (k % 2) { putField(c, C.perk, 40, bytesOf('Strong')); putField(c, C.trait, 40, bytesOf('Fast')); }
            put16(c, C.special, special);
            for (const o of [0xbe, 0xc0, 0xc2, 0xc4, 0xc6, 0xc8, 0xca]) put16(c, o, rnd(20));
            image.writeByteArray(c.buffer);
            const ev = events ? events.add(4 * special).readPointer() : NULL;
            image.add(C.event).writePointer(ev);
            for (let again = 0; again < 2; again++) this.collect(image);
        }
        for (let k = 0; k < 300; k++) {
            const c = new Uint8Array(IMAGE);
            for (const o of [0xbe, 0xc0, 0xc2, 0xc4, 0xc6, 0xc8, 0xca]) put16(c, o, rnd(3) ? RARE_BASE + rnd(this.count + 2) : rnd(30));
            put16(c, C.special, rnd(200)); put16(c, C.large, rnd(2)); put16(c, C.look, rnd(4) ? 0 : rnd(0x10000)); put16(c, C.look2, rnd(0x4000));
            put32(c, C.state, rnd(5) ? rnd(100) : -1);
            image.writeByteArray(c.buffer);
            this.appearance(image);
        }
        for (let i = 0; i < this.count; i++) {
            const e = i * ENTRY;
            name.writeByteArray(new Uint8Array(40).fill(0).buffer); name.writeByteArray(cstr(this.table, e + E.name, 39));
            image.writeByteArray(new Uint8Array(IMAGE).buffer);
            this.restoreRare(image, u16(this.table, e + 0xd0), u16(this.table, e + 0xd2), name);
            this.restoreRare(image, u16(this.table, e + 0xd0), u16(this.table, e + 0xd2) ^ 1, name);
        }
        log.info(`rare collection test: ${this.count} rare characters; A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches`);
    }
}

module.exports = { RareCollection, parseCollection, serializeCollection, fnv1a, wordPath, fits, resolveAppearance, collectInto, restoreIndex, makeEntry, applyIndex, applyRare, cstr, text, ENTRY, MAX, IMAGE, E, C };
