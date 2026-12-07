'use strict';
// The rare-rewards feature's dispatch handlers: the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll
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
//   1, 2, 3 (0x42b6a0 / 0x42b720 / 0x42b7b0, b, event: the character maker's appearance arrows, right / left /
//      the label, which goes left when clicked left of its centre +0x10, at +0xb4): on a click the field (b +0xe8,
//      a part of a character in 0x428bd0's table) steps through its b +0xfc plain values and then each collected
//      rare offering that part (wrapping); the generic button handler (0x47acf0, 3) and b +0xf8 (field, b +4)
//      after. Event 0 on a rare id: the generic handler instead of the original. Anything else: the original.
//   9  (0x489120, b, event: an entry of the perk / trait list, [0x871524] traits), 10 / 11 (0x42b9e0 /
//      0x42b910: the maker's PERK / TRAIT buttons, the current character's [0x71e248] +0x44 / +0x6c by name): the
//      original, then on its draw (6) a rare's record (+0x12c) gets a gold frame (0x447e10: the button's size
//      over the unit [0x4d14ac], less 1, at its centre; the draw state 0x4d10c0 put back)
//   21 (0x4341a0, a record's description +0x28, a, b, c): a rare's description built from its collection
//      entry (recruit.js's rareDesc, the DLL's +0x12f80) instead
//   4  (0x42bbf0, b, event: the maker's picker label; its field b +0x110, a part of a character in 0x428bd0's
//      table, else the original): event 2: 1. Event 7: the value's name (the DLL's +0x18b00, picker-names.js's
//      tables: a plain value's by the character's body and the kind, "NO HAIR" .. for 0 of HAIR / HAT / SHADES
//      / BEARD; a rare's "<OWNER>'S <its look>", upper-cased) drawn: a rare gold-tinted (0x409e40); the
//      main-menu feature's fitted text (0x474a80, the byte it reads set around it), else scaled down to
//      1.8 x the label's width (0x4039f0's) and drawn (0x474b80); the draw state put back; a rare: the
//      cosmetics QA bit (+0x14fc68, 1 << kind). Event 3: the grid screen (grid-screen.js's while it runs it,
//      else the DLL's) opened on the kind's title, the current value marked: the plain values (the arrow's
//      count, the widget before this one's +0xfc) and then each collected rare offering the kind (gold; the
//      hover text says when it shares the face's sprite), each with its sprite cell (see PICK). Others: the
//      original. (Not yet ported: the label's press / release routing, the DLL's +0x160a0 / +0x17000 in its
//      slot 15 filter, which calls its own +0x7d60 directly; so a click on the label still opens the DLL's
//      grid, also while this runs live.)
// Slot 0 (also this feature's) is cheats.js's.
// The QA bits the DLL's own cosmetics test reads (its per-frame handler) are written into the DLL while it is
// there.
// Test switch DRTC_TEST_RARE_REWARDS: 1 = A/B (the DLL's handlers run; this runs beside them on a shadow and
// what the originals see / what is left is compared), 2 = A/B and put collected rares' parts on the party,
// 3 = live and the same.

const log = require('../log');
const { afterRareInit } = require('../rare-init');
const RC = require('./rare-collection');
const PN = require('./picker-names');
const GS = require('./grid-screen');
const win = () => require('../win32');

const IMAGE = 0x2e0, ENTRY = 0x560, BASE = 0x4000, SAVE = 0x94, SAVE_N = 0x44;
const PARTS = [0xbe, 0xc6, 0xc8, 0xca, 0xc4, 0xc0, 0xc2];
const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 21, 24, 25];
const BUTTONS = [1, 2, 3, 4, 9, 10, 11];
// the game's
const A = { charAt: 0x428bd0, current: 0x71e248, spritesLarge: 0x86ca3c, largeRow: 0x86c8b0, spritesSmall: 0x86c96c,
    button: 0x47acf0, traits: 0x871524, unit: 0x4d14ac, drawState: 0x4d10c0, translate: 0x409ca0, rotate: 0x409c60, scale: 0x409ce0,
    colour: 0x409d20, frame: 0x447e10, tint: 0x409e40, textWidth: 0x4039f0, text: 0x474b80, textFit: 0x474a80, font: 0xa3fb04, open: 0x48ae20,
    picker: 0x42bbf0 };
// the DLL's (stock-runtime build)
const DLL = { handlers: { 1: 0x7d00, 2: 0x7d20, 3: 0x7d40, 4: 0x7d60, 5: 0x8640, 6: 0x8890, 7: 0x8a40, 8: 0x8aa0, 9: 0x8b40, 10: 0x8d20, 11: 0x8d40, 12: 0x8d60,
    21: 0xfd90, 24: 0xffe0, 25: 0x10150 }, table: 0x4bf70,
    cur: 0x14fc6c, h1: 0x14fc70, h2: 0x14fc74, qaStep: 0x14fc64, qaBits: 0x14fc78, qaPick: 0x14fc68, qaFlag: 0x152cd4, entries: 0x620b4, count: 0x620b0 };
// a part's kind by its field (the DLL's +0x5b6f0), and each kind's field (+0x4c194)
const KIND_OF = { 0xbe: 0, 0xc0: 5, 0xc2: 6, 0xc4: 4, 0xc6: 1, 0xc8: 2, 0xca: 3 };
const FIELD_OF = [0xbe, 0xc6, 0xc8, 0xca, 0xc4, 0xc0, 0xc2];
// the marker's colour (floats as the DLL pushes them)
const GOLD = [1, Math.fround(0.73), Math.fround(0.18), 1];
// slot 4: a rare's label tint; the switch on its kind (the DLL's jump table at +0x4b018, by the field). The
// sprite cells: a plain value v's (step: HEAD 2v; from0: 2v - 2 (and value 0's 0); else 20v + off + 5 (the
// character's +0xbc & 3)); a rare's: a body part's (body) (7 look + row) of the body's sheet, else (shares: the
// face's) 7 * 32 look - 2 of it, else its own part value's (HEAD 2v, else 2v - 2: 64 v (- 64)); face: a
// rare's hover text says whether it shares the face's sprite
const TINT = [1, Math.fround(0.76), Math.fround(0.23)];
const PICK = [
    { step: 1, from0: 1, body: 0, off: 0, face: 0, row: -7 }, // HEAD
    { step: 0, from0: 1, body: 0, off: 0, face: 1, row: -7 }, // HAIR
    { step: 0, from0: 1, body: 0, off: 0, face: 1, row: -7 }, // HAT
    { step: 0, from0: 1, body: 0, off: 0, face: 1, row: -7 }, // SHADES
    { step: 0, from0: 1, body: 0, off: 0, face: 1, row: -7 }, // BEARD
    { step: 0, from0: 0, body: 1, off: 3, face: 0, row: -4 }, // TOP
    { step: 0, from0: 0, body: 1, off: 0, face: 0, row: -7 }, // BOTTOMS
];
const OWNER = 0x2e0, NAME_N = 0x60, HOVER_N = 0x100;
// (x / 32 as the DLL's idiv by a shift: towards 0)
const div32 = x => { x |= 0; return (x < 0 ? (x + 31) | 0 : x) >> 5; };
// toupper in the C locale
const upper = b => b.map(c => (c >= 0x61 && c <= 0x7a ? c - 0x20 : c));
const cbytes = (b, o, n) => { let k = o; while (k < o + n && k < b.length && b[k]) k++; return b.slice(o, k); };
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0)); let k = 0; for (const x of parts) { out.set(x, k); k += x.length; } return out; };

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
//   register (i) (a collected rare's perk and trait into the lists), f32 (a), cstr (a, n), call (name, args)
//   (the game's: button (b, event), callback (fn, field, x), translate / rotate / scale / colour / frame),
//   lists (kind) -> { recs, count } or null, rareDesc (record, kind) -> text or null, text (s) -> its address,
//   empty () (an empty string's address), qaBits (bits) (the DLL's cosmetics QA)
// s: what slot 6 remembers for slot 24 (the character; its head entries, -1 for none).
class RewardLogic {
    constructor(env) { this.env = env; this.s = { cur: 0, h1: -1, h2: -1 }; this.paths = {}; }
    path(k) { this.paths[k] = (this.paths[k] || 0) + 1; this.lastPath = k; }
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
    // may collection entry i give this part kind (the DLL's +0x18a20)
    offers(i, kind) {
        const t = this.env.table(), e = i * ENTRY;
        if (kind === 5 || kind === 6) return !!(partBits(look2(t, e), u16(t, e + 0xd0) !== 0) & (kind === 5 ? 2 : 4));
        if (RC.fits(t, e, kind)) return true;
        if (!kind) return false;
        const v = (u16(t, e + 0xd4) & 0x3fff) || u16(t, e + 0xd2);
        if (v <= 0xa7 && (partBits(v, u16(t, e + 0xd0) !== 0) & 1)) return false;
        return u16(t, e + FIELD_OF[kind]) !== 0;
    }
    // 1 / 2 / 3: kind 1 steps right, 2 left, 3 by where it was clicked
    arrow(slot, b, event) {
        const e = this.env, field = e.r32(b + 0xe8), first = e.charAt(0) >>> 0;
        const off = (field - first) >>> 0, k = off % IMAGE;
        if (!field || off > 0x2dfff || KIND_OF[k] === undefined) { this.path(`${slot} not a part`); return e.orig(slot, [b, event]); }
        const n = e.count();
        if (event === 0 && isRare(e.r16(field), n)) { this.path(`${slot} rare`); return e.call('button', [b, 0]); }
        if (event !== 3) { this.path(`${slot} other`); return e.orig(slot, [b, event]); }
        const list = [];
        for (let i = 0; i < n; i++) if (this.offers(i, KIND_OF[k])) list.push(BASE + i);
        if (!list.length) { this.path(`${slot} click: none offered`); return e.orig(slot, [b, 3]); }
        const v = e.r16(field), plain = e.r32(b + 0xfc) | 0, total = (plain + list.length) | 0;
        const at = isRare(v, n) ? (list.indexOf(v) >= 0 ? plain + list.indexOf(v) : 0) : v;
        let dir = slot === 2 ? -1 : 1;
        if (slot === 3 && e.f32(b + 0x10) > e.f32(b + 0xb4)) dir = -1;
        const r = ((at + total + dir) | 0) % total, next = r - plain >= 0 ? list[r - plain] : r;
        this.path(`${slot} click${isRare(v, n) ? ' from a rare' : ''}${r - plain >= 0 ? ' to a rare' : ''}`);
        e.w16(field, next & 0xffff);
        const ret = e.call('button', [b, 3]), cb = e.r32(b + 0xf8);
        if (cb) e.call('callback', [cb, field, e.r32(b + 4)]);
        return ret;
    }
    slot1(b, event) { return this.arrow(1, b, event); }
    slot2(b, event) { return this.arrow(2, b, event); }
    slot3(b, event) { return this.arrow(3, b, event); }
    // a rare's record gets the gold frame on its button
    marker(b, rec, bits) {
        const e = this.env;
        if (!rec || !e.r32(rec + 0x12c)) return;
        const u = e.f32(A.unit), w = e.f32(b + 0x28), h = e.f32(b + 0x2c);
        if (!(0 >= u || u >= w || u >= h)) { // (as the DLL's ucomiss: NaN draws)
            this.path('marker');
            const saved = e.read(A.drawState, 0x60);
            e.call('translate', [e.f32(b + 0x10), e.f32(b + 0x14)]);
            e.call('rotate', [0]);
            e.call('scale', [u]);
            e.call('colour', GOLD);
            e.call('frame', [Math.fround(w / u - 1), Math.fround(h / u - 1)]);
            e.write(A.drawState, saved);
        } else this.path('marker: too small');
        if (e.qaStep()) e.qaBits(bits);
    }
    slot9(b, event) {
        const e = this.env, kind = e.r32(A.traits) ? 1 : 0, l = e.lists(kind), n = l ? l.count : 0;
        const rec = n > 0 ? l.recs + ((((e.r32(b + 4) | 0) % n) + n) % n) * 0x138 : 0;
        const r = e.orig(9, [b, event]);
        if (event === 6) { this.path(`9 draw ${kind ? 'trait' : 'perk'}`); this.marker(b, rec, 4 << kind); }
        return r;
    }
    perkButton(slot, kind, b, event) {
        const e = this.env, r = e.orig(slot, [b, event]);
        if (event !== 6) return r;
        const ch = e.charAt(e.r32(A.current));
        if (!ch) return r;
        const l = e.lists(kind);
        if (!l || !l.recs || l.count <= 0) return r;
        const name = e.cstr(ch + (kind ? 0x6c : 0x44), 0x100);
        let rec = 0;
        for (let i = 0; i < l.count; i++) if (e.cstr(l.recs + i * 0x138, 0x100) === name) { rec = l.recs + i * 0x138; break; }
        this.path(`${slot} draw${rec ? '' : ' (not listed)'}`);
        this.marker(b, rec, 1 << kind);
        return r;
    }
    slot10(b, event) { return this.perkButton(10, 0, b, event); }
    slot11(b, event) { return this.perkButton(11, 1, b, event); }
    slot21(text, a, b, c) {
        const e = this.env, rec = (text - 0x28) >>> 0;
        let s = null;
        if (rec) s = e.rareDesc(rec, e.r32(A.traits) ? 1 : 0);
        this.path(`21 ${!rec ? 'no record' : s === null ? 'own' : 'rare'}`);
        return e.orig(21, [!rec ? e.empty() : s === null ? text : e.text(s), a, b, c]);
    }
    // before the original (which the thunk then jumps to with its arguments untouched)
    // ---- 4: the maker's picker label (0x42bbf0, b, event): its field b +0x110 ----
    // does a small body's special share the face's sprite for this kind (the DLL's +0x12af0)
    shares(t, at, kind) {
        const v = (u16(t, at + 0xd4) & 0x3fff) || u16(t, at + 0xd2), large = u16(t, at + 0xd0) !== 0;
        if (v > 0xa7 || !(partBits(v, large) & 1)) return false;
        if (!kind) return true;
        if (large) return false;
        const k = (v + 0x7f) & 0xff;
        return (k <= 0xfc ? PN.FACES[k] || 0 : 0) === kind;
    }
    // a value's name for a kind, upper-cased (the DLL's +0x18b00): a plain one's by the character's body; a
    // rare's "<owner>'s <its look>"
    nameOf(v, kind, ch) {
        const e = this.env, title = PN.TITLES[kind];
        const plain = (large, x) => (x > 0x5f ? title : PN.NAMES[large][kind][x] || title);
        const one = kind >= 1 && kind <= 4;
        let s;
        if (isRare(v, e.count())) {
            const t = e.table(), at = (v - BASE) * ENTRY;
            let what;
            if (kind <= 4 && !this.shares(t, at, kind)) {
                let x = u16(t, at + FIELD_OF[kind]);
                if (one) { if (!x) what = PN.NONE[kind]; else x--; }
                if (what === undefined) what = plain(u16(t, at + 0x94) ? 1 : 0, x);
            } else {
                const j = kind >= 5 ? kind - 4 : 0, x = (u16(t, at + (j ? 0xd6 : 0xd4)) & 0x3fff) || u16(t, at + 0xd2);
                what = x >= 0xa8 ? title : PN.SPECIALS[u16(t, at + 0xd0) ? 1 : 0][j][x] || title;
            }
            s = cat(cbytes(t, at + OWNER, ENTRY - OWNER), GS.bytesOf(`'s ${what}`));
        } else {
            let x = v, what;
            if (one) { if (!x) what = PN.NONE[kind]; else x--; }
            if (what === undefined) what = plain(ch && e.r16(ch + 0x94) ? 1 : 0, x);
            s = GS.bytesOf(what);
        }
        return upper(s.subarray(0, NAME_N - 1));
    }
    slot4(b, event) {
        const e = this.env, field = e.r32(b + 0x110), first = e.charAt(0) >>> 0;
        const off = (field - first) >>> 0, k = off % IMAGE;
        if (!field || off > 0x2dfff || KIND_OF[k] === undefined) { this.path('4 not a part'); return e.orig(4, [b, event]); }
        const kind = KIND_OF[k];
        if (event === 2) { this.path('4 2'); return 1; }
        if (event === 7) return this.pickerLabel(b, field, kind, (first + off - k) >>> 0);
        if (event !== 3) { this.path('4 other'); return e.orig(4, [b, event]); }
        return this.pickerOpen(b, field, kind);
    }
    pickerLabel(b, field, kind, ch) {
        const e = this.env, v = e.r16(field), name = this.nameOf(v, kind, ch), saved = e.read(A.drawState, 0x60);
        const rare = isRare(v, e.count()), align = e.r8(b + 0xc1);
        if (rare) e.call('tint', TINT);
        if (e.fitText()) {
            this.path(`4 draw fitted${rare ? ', rare' : ''}`);
            const flag = e.fitFlag();
            e.w8(flag, 1);
            e.call('textFit', [name, align, 1, A.font]);
            e.w8(flag, 0);
        } else {
            const lim = e.f32(b + 0x28) * 1.8, cur = e.f64(A.drawState + 0x18);
            e.call('scale', [cur]);
            const w = e.call('textWidth', [A.font, name]);
            const fits = !(lim > 0 && w > lim);
            if (!fits) e.call('scale', [cur * lim / w]);
            this.path(`4 draw${fits ? '' : ' scaled'}${rare ? ', rare' : ''}`);
            e.call('text', [name, align]);
        }
        e.write(A.drawState, saved);
        if (e.qaStep() && rare) e.qaPick(1 << kind);
        return 1;
    }
    // the grid screen (grid-screen.js's, or the DLL's) opened on the values the field may take
    pickerOpen(b, field, kind) {
        const e = this.env, g = e.grid(), L = g.L, K = PICK[kind], root = e.r32(A.spritesLarge);
        e.write(L.title, GS.fit(GS.bytesOf(PN.TITLES[kind]), 0x50));
        e.w32(L.top, 0); e.w32(L.count, 0); e.w32(L.hovered, -1); e.w32(L.current, -1); e.w32(L.kind, kind);
        const cur = e.r32(A.current);
        e.w32(L.ch, cur);
        e.w32(L.current, e.r16(field));
        const add = (id, sprite, name, rare, hover) => {
            const n = e.r32(L.count) | 0;
            if (n > GS.MAX - 1) return;
            e.w32(L.count, n + 1);
            const x = new Uint8Array(GS.ENTRY);
            x.set(GS.fit(name, NAME_N));
            if (rare) x.set(GS.fit(hover, HOVER_N), GS.G.hover);
            const put = (o, v) => { for (let k = 0; k < 4; k++) x[o + k] = (v >>> (8 * k)) & 0xff; };
            put(GS.G.id, id); put(GS.G.sprite, sprite); if (rare) put(GS.G.gold, 1);
            e.write(L.entries + n * GS.ENTRY, x);
        };
        // a cell of a sprite table (a game word holding a sheet's first cell)
        const cell = (table, c) => (table ? div32(((c << 5) + e.r32(table) - root) | 0) : 0);
        const ch = e.charAt(cur);
        // the plain values: the arrow's (the widget before this one) count, when there is one before it
        if (((b - 0x6ca300) | 0) > 0x14f) {
            const n = e.r32(b - 0x54) | 0;
            if (n > 0) {
                const large = ch && e.r16(ch + 0x94) ? 1 : 0, table = PN.SPRITES[large * 7 + kind], five = ((ch ? e.r16(ch + 0xbc) : 0) & 3) * 5;
                const one = kind >= 1 && kind <= 4;
                add(0, one ? 0 : cell(table, K.from0 ? K.step * 2 - 2 : five + K.off), this.nameOf(0, kind, ch), false);
                for (let v = 1; v < n; v++) add(v, cell(table, K.step ? 2 * v : K.from0 ? 2 * v - 2 : 20 * v + K.off + five), this.nameOf(v, kind, ch), false);
                this.path(`4 open ${kind}: plain`);
            }
        }
        const nr = e.count(), t = e.table();
        let rares = 0;
        for (let i = 0; i < nr; i++) {
            if (!this.offers(i, kind)) continue;
            rares++;
            const id = BASE + i, at = i * ENTRY, name = this.nameOf(id, kind, ch);
            const face = K.from0 && K.face;
            const hover = face && this.shares(t, at, kind) ? GS.bytesOf(PN.FACE_TEXT) : new Uint8Array(0);
            let sprite;
            if (!face && K.body) {
                const v = (u16(t, at + 0xd6) & 0x3fff) || u16(t, at + 0xd2);
                sprite = div32((((v * 7 + K.row) << 5) + this.sprites(u16(t, at + 0xd0) !== 0) - root) | 0);
            } else if (this.shares(t, at, kind)) {
                const v = (u16(t, at + 0xd4) & 0x3fff) || u16(t, at + 0xd2);
                sprite = div32((v * 0xe0 + this.sprites(u16(t, at + 0xd0) !== 0) - root - 0x40) | 0);
            } else {
                const v = u16(t, at + FIELD_OF[kind]), table = PN.SPRITES[(u16(t, at + 0x94) ? 1 : 0) * 7 + kind];
                sprite = table && (kind === 0 || v) ? div32(((K.step ? v << 6 : (v << 6) - 0x40) + e.r32(table) - root) | 0) : 0;
            }
            add(id, sprite, name, true, hover);
        }
        if (rares) this.path(`4 open ${kind}: rares`);
        if (!(((b - 0x6ca300) | 0) > 0x14f)) this.path('4 open: no arrow');
        e.w32(L.shown, 1);
        e.call('open', [g.builder]);
        return 1;
    }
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
        const g = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        const button = g(A.button, 'int', ['uint32', 'int']), translate = g(A.translate, 'void', ['double', 'double']), rotate = g(A.rotate, 'void', ['double']),
            scale = g(A.scale, 'void', ['double']), colour = g(A.colour, 'void', ['float', 'float', 'float', 'float']), frame = g(A.frame, 'void', ['float', 'float']);
        const tint = g(A.tint, 'void', ['float', 'float', 'float']), textWidth = g(A.textWidth, 'double', ['pointer', 'pointer']),
            text = g(A.text, 'void', ['pointer', 'int']), textFit = g(A.textFit, 'void', ['pointer', 'int', 'int', 'pointer']), open = g(A.open, 'void', ['pointer']);
        // (slot 4's names: the DLL's are on its stack, read only during the call)
        this.nameBuf = Memory.alloc(0x110);
        const str = b => { this.nameBuf.writeByteArray(Array.from(b.subarray(0, 0x10f)).concat([0])); return this.nameBuf; };
        const callbacks = new Map();
        this.game = { button, translate, rotate, scale, colour, frame, tint,
            textWidth: (font, b) => textWidth(ptr(font), str(b)), text: (b, align) => text(str(b), align),
            textFit: (b, align, x, font) => textFit(str(b), align, x, ptr(font)), open: fn => open(ptr(fn)),
            callback: (fn, field, x) => { if (!callbacks.has(fn)) callbacks.set(fn, g(fn, 'void', ['uint32', 'uint32'])); callbacks.get(fn)(field, x); } };
        this.textBuf = Memory.alloc(0x960); this.emptyText = Memory.alloc(4);
        this.watchInit();
    }
    bind() {}
    begin() {}
    tick() { if (this.driving) { try { this.drive(); } catch (e) { this.fail('drive', e); } } }
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`rare rewards ${what} failed`, e); }
    get collection() { return this.core.modules && this.core.modules.RareCollection; }
    get recruit() { return this.core.modules && this.core.modules.Recruit; }
    get grids() { return this.core.modules && this.core.modules.GridScreen; }
    // slot 4's grid: grid-screen.js's while it runs the screen, else the DLL's (its state and builder)
    gridTarget(dllOnly) {
        const gs = this.grids;
        if (!dllOnly && gs && gs.live && gs.L && gs.cbs) return { L: gs.L, builder: gs.cbs.build.toUInt32() };
        const b = this.dll.base;
        return { L: Object.fromEntries(GS.LAYOUT_KEYS.map(k => [k, b.add(GS.DLL[k]).toUInt32()])), builder: b.add(GS.DLL.handlers.build).toUInt32() };
    }
    // (the main-menu feature's fitted text: its switch, a DLL of version 6 or later; the byte its text code reads)
    fitText() { const d = this.dll; return !!d && d.version >= 6 && (d.flags.readU32() & 1) !== 0; }
    fitFlag() {
        if (this.dll) return this.dll.base.add(GS.DLL.fitFlag).toUInt32();
        const gs = this.grids;
        return gs && gs.ownFlag ? gs.ownFlag.toUInt32() : 0;
    }

    liveEnv() {
        const P = a => ptr(a >>> 0), self = this;
        return {
            r8: a => P(a).readU8(), r16: a => P(a).readU16(), r32: a => P(a).readU32(), f64: a => P(a).readDouble(),
            w8: (a, v) => P(a).writeU8(v), w16: (a, v) => P(a).writeU16(v), w32: (a, v) => P(a).writeU32(v >>> 0),
            read: (a, n) => new Uint8Array(P(a).readByteArray(n)), write: (a, b) => P(a).writeByteArray(b),
            charAt: i => self.charAt(i), orig: (slot, args) => self.orig[slot](...args),
            grid: () => self.gridTarget(false), fitText: () => self.fitText(), fitFlag: () => self.fitFlag(),
            qaPick: bits => { if (self.dll) { const q = self.dll.base.add(DLL.qaPick); q.writeU32(q.readU32() | bits); } },
            table: () => self.collection.table, count: () => self.collection.rareCount(),
            // the DLL's cosmetics test (its per-frame handler) reads these; nothing without it
            qaStep: () => (self.dll ? self.dll.base.add(DLL.qaStep).readU32() : 0),
            qaFlag: () => { if (self.dll) self.dll.base.add(DLL.qaFlag).writeU8(1); },
            register: i => self.recruit && self.recruit.register(self.collection.table.subarray(i * ENTRY, (i + 1) * ENTRY)),
            f32: a => P(a).readFloat(), cstr: (a, n) => (P(a).readCString() || '').slice(0, n),
            call: (name, args) => self.game[name](...args),
            lists: kind => { const l = self.recruit && self.recruit.findLists(); return l ? { recs: l[kind].recs.toUInt32(), count: l[kind].count.readS32() } : null; },
            rareDesc: (rec, kind) => (self.recruit ? self.recruit.rareDesc(kind, P(rec)) : null),
            // (the DLL builds it on its stack: the original only reads it during the call)
            text: str => { const b = self.textBuf, n = Math.min(str.length, 0x95f); for (let k = 0; k < n; k++) b.add(k).writeU8(str.charCodeAt(k) & 0xff); b.add(n).writeU8(0); return b.toUInt32(); },
            empty: () => self.emptyText.toUInt32(),
            qaBits: bits => { if (self.dll) { const q = self.dll.base.add(DLL.qaBits); q.writeU32(q.readU32() | bits); } },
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
        this.dll = { base: m.base, flags, version };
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
        const button = ['int', ['uint32', 'int']];
        const sig = { 1: button, 2: button, 3: button, 4: button, 9: button, 10: button, 11: button, 21: ['uint32', ['uint32', 'uint32', 'uint32', 'uint32']],
            6: ['uint32', ['uint32', 'uint32', 'uint32']], 7: ['uint32', ['uint32', 'uint32']], 8: ['uint32', ['uint32', 'uint32']],
            12: ['uint32', ['uint32', 'uint32', 'uint32', 'uint32']], 24: ['void', ['uint32', 'uint32', 'uint32', 'uint32', 'uint32']] };
        this.sig = sig;
        const PLAIN = [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 21, 24];
        this.orig = Object.fromEntries(PLAIN.map(i => [i, new NativeFunction(this.originalAt[i], ...sig[i], 'mscdecl')]));
        this.logic = new RewardLogic(this.liveEnv());
        const L = this.logic, guard = (i, body) => new NativeCallback((...a) => {
            try { return body(...a); } catch (e) { this.fail(`slot ${i}`, e); return this.orig[i](...a); }
        }, ...sig[i], 'mscdecl');
        this.callbacks = {
            6: guard(6, (a, ch, c) => { this.note(ch); return L.slot6(a, ch, c); }), 7: guard(7, (a, ch) => { this.note(ch); return L.slot7(a, ch); }), 8: guard(8, (ch, x) => L.slot8(ch, x)),
            12: guard(12, (ch, b, c, d) => L.slot12(ch, b, c, d)), 24: guard(24, (a, b, c, d, e) => L.slot24(a, b, c, d, e)),
            1: guard(1, (b, ev) => L.slot1(b, ev)), 2: guard(2, (b, ev) => L.slot2(b, ev)), 3: guard(3, (b, ev) => L.slot3(b, ev)),
            4: guard(4, (b, ev) => L.slot4(b, ev)),
            9: guard(9, (b, ev) => L.slot9(b, ev)), 10: guard(10, (b, ev) => L.slot10(b, ev)), 11: guard(11, (b, ev) => L.slot11(b, ev)),
            21: guard(21, (t, a, b, c) => L.slot21(t, a, b, c)),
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
        this.entries = Object.assign({ 5: at5, 25: at25 }, Object.fromEntries(PLAIN.map(i => [i, this.callbacks[i]])));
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
        this.dllRange = [m.base, m.base.add(m.size)];
        this.stack = [];
        // the DLL's own calls of the game (not the originals' calls of them), into the innermost frame
        const watch = (name, read) => Interceptor.attach(ptr(A[name]), { onEnter() {
            const fr = self.stack[self.stack.length - 1];
            if (!fr || fr.opened || !self.fromDll(this.returnAddress)) return;
            try {
                fr.dllCalls.push(`${name}(${read(this.context.esp)})`);
                // (slot 4's grid as the DLL opens it: before its builder runs, whose calls (inside) aren't slot 4's)
                if (name === 'open' && fr.i === 4) { self.compareGrid(fr); fr.opened = true; }
                // the field as the DLL's step left it (the game's callback after it may change it again)
                if (name === 'button' && fr.field && fr.fieldStepped === undefined) fr.fieldStepped = ptr(fr.field).readU16();
            } catch (e) { self.fail('A/B game calls', e); }
        } });
        const at = (sp, k) => sp.add(4 + 4 * k);
        watch('button', sp => `${at(sp, 0).readU32()},${at(sp, 1).readS32()}`);
        watch('translate', sp => `${at(sp, 0).readDouble()},${at(sp, 2).readDouble()}`);
        watch('rotate', sp => `${at(sp, 0).readDouble()}`);
        watch('scale', sp => `${at(sp, 0).readDouble()}`);
        watch('colour', sp => [0, 1, 2, 3].map(k => at(sp, k).readFloat()).join());
        watch('frame', sp => `${at(sp, 0).readFloat()},${at(sp, 1).readFloat()}`);
        const cs = p => { const b = []; for (let k = 0; k < 0x100; k++) { const x = p.add(k).readU8(); if (!x) break; b.push(x); } return GS.latin(b); };
        watch('tint', sp => [0, 1, 2].map(k => at(sp, k).readFloat()).join());
        watch('textWidth', sp => `${at(sp, 0).readU32()},${cs(at(sp, 1).readPointer())}`);
        watch('text', sp => `${cs(at(sp, 0).readPointer())},${at(sp, 1).readS32()}`);
        watch('textFit', sp => `${cs(at(sp, 0).readPointer())},${at(sp, 1).readS32()},${at(sp, 2).readS32()},${at(sp, 3).readU32()}`);
        watch('open', sp => `${at(sp, 0).readU32()}`);
        this.watchedCallbacks = new Set();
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
    fromDll(p) { return p.compare(this.dllRange[0]) >= 0 && p.compare(this.dllRange[1]) < 0; }
    watchCallback(fn) {
        if (!fn || this.watchedCallbacks.has(fn)) return;
        this.watchedCallbacks.add(fn);
        const self = this;
        Interceptor.attach(ptr(fn), { onEnter() {
            const fr = self.stack[self.stack.length - 1];
            if (!fr || !self.fromDll(this.returnAddress)) return;
            const sp = this.context.esp;
            fr.dllCalls.push(`callback(${fn},${sp.add(4).readU32()},${sp.add(8).readU32()})`);
        } });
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
            read, write, r8: a => le(a, 1), r16: a => le(a, 2), r32: a => le(a, 4), w8: (a, v) => put(a, v & 0xff, 1), w16: (a, v) => put(a, v & 0xffff, 2), w32: (a, v) => put(a, v >>> 0, 4),
            // (beside the DLL: its grid; the text's width measured)
            grid: () => this.gridTarget(true), qaPick: bits => { fr.qaPick |= bits; },
            orig: (slot, args) => { fr.ours = { args: args.map(v => v >>> 0), seen: fr.ch ? read(fr.ch + SAVE, SAVE_N) : null, s: Object.assign({}, this.logic.s) }; fr.called = true; return 0; },
            qaFlag: () => { fr.qa = true; },
            register: i => { fr.registered.push(i); },
            call: (name, args) => {
                fr.ourCalls.push(`${name}(${args.map(v => (v instanceof Uint8Array ? GS.latin(v) : name === 'button' ? v | 0 : name === 'callback' ? v >>> 0 : v)).join()})`);
                return name === 'textWidth' ? this.game.textWidth(...args) : 0;
            },
            text: str => { fr.ourText = str; return 0x7fff0000; },
            empty: () => { fr.ourText = ''; return 0x7fff0004; },
            qaBits: bits => { fr.qaBits |= bits; },
        });
    }
    before(i, a, ctx) {
        const args = [0, 1, 2, 3, 4].map(k => a[k].toUInt32());
        const fr = { i, args, called: false, afterWrites: new Map(), registered: [], ours: null, dll: null, left: null, qa: false, ourCalls: [], dllCalls: [], qaBits: 0, qaPick: 0 };
        if (BUTTONS.includes(i)) { fr.field = i <= 3 ? ptr(args[0]).add(0xe8).readU32() : 0; if (fr.field) fr.fieldWas = new Uint8Array(ptr(fr.field).readByteArray(2)); if (i <= 3) this.watchCallback(ptr(args[0]).add(0xf8).readU32()); fr.qaBefore = this.dll.base.add(DLL.qaBits).readU32(); }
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
            else if (BUTTONS.includes(i)) L[`slot${i}`](args[0], args[1] | 0);
            else if (i === 21) L.slot21(args[0], args[1], args[2], args[3]);
            else { L.slot25(); fr.ours = { args: [], seen: null, s: Object.assign({}, L.s) }; } // (its thunk then jumps to the original)
        } finally { L.env = liveEnv; }
        fr.read = env.read; fr.sAfter = Object.assign({}, L.s);
        L.s = sBefore;
        this.stack.push(fr);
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
        if (BUTTONS.includes(i)) d.args = [0, 1].map(k => ctx.esp.add(4 + 4 * k).readU32());
        if (i === 21) { const t = ctx.esp.add(4).readPointer(); d.text = t.toUInt32() === fr.args[0] ? null : t.readCString() || ''; d.rest = [2, 3, 4].map(k => ctx.esp.add(4 * k).readU32()); }
        return d;
    }
    leftOriginal(i, fr) { return fr.ch ? new Uint8Array(ptr(fr.ch + SAVE).readByteArray(SAVE_N)) : null; }
    after(i, fr, r) {
        if (this.stack[this.stack.length - 1] === fr) this.stack.pop();
        const hex = b => (b ? Array.from(b, x => x.toString(16).padStart(2, '0')).join('') : 'none');
        if (BUTTONS.includes(i) || i === 21) {
            if (fr.ours && fr.dll) {
                if (i === 21) {
                    const ours = fr.ourText === undefined ? null : fr.ourText;
                    this.check('slot 21: the description the original gets', ours === null ? 'its own' : ours, fr.dll.text === null ? 'its own' : fr.dll.text);
                    this.check('slot 21: the other arguments', fr.args.slice(1, 4).join(), fr.dll.rest.join());
                } else this.check(`slot ${i}: the original's arguments`, `${fr.ours.args[0]},${fr.ours.args[1] | 0}`, `${fr.dll.args[0]},${fr.dll.args[1] | 0}`);
            }
            this.check(`slot ${i}: the game calls`, fr.ourCalls.join(' '), fr.dllCalls.join(' '));
            // (when the original ran it may change the field itself; the callback runs on the DLL's side only)
            if (i <= 3 && fr.field && !fr.ours) {
                const b = this.view(fr, fr.field, fr.fieldWas);
                if (fr.fieldStepped !== undefined && fr.fieldStepped !== ptr(fr.field).readU16()) this.logic.path(`${i} the callback changed the field`);
                const theirs = fr.fieldStepped === undefined ? ptr(fr.field).readU16() : fr.fieldStepped;
                if ((b[0] | (b[1] << 8)) !== theirs && this.ab.said < 30) log.error(`rare rewards A/B: slot ${i} field: was ${fr.fieldWas[0] | (fr.fieldWas[1] << 8)}, now ${ptr(fr.field).readU16()}, ours's path ${this.logic.lastPath}, plain ${ptr(fr.args[0]).add(0xfc).readS32()}, count ${this.logic.env.count()}; ours: ${fr.ourCalls.join(' ')}; the DLL's: ${fr.dllCalls.join(' ')}`);
                this.check(`slot ${i}: the field after`, b[0] | (b[1] << 8), theirs);
            }
            if (fr.qaBits) this.check(`slot ${i}: the QA bits set`, fr.qaBits, this.dll.base.add(DLL.qaBits).readU32() & fr.qaBits);
            if (fr.qaPick) this.check('slot 4: the QA bits set', fr.qaPick, this.dll.base.add(DLL.qaPick).readU32() & fr.qaPick);
        }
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
    // slot 4: the grid state ours wrote, against the DLL's as it calls its builder
    compareGrid(fr) {
        const b = this.dll.base, lo = b.add(GS.DLL.entries).toUInt32(), hi = b.add(GS.DLL.cells).toUInt32();
        let n = 0, first = '';
        for (const [a, v] of fr.over) {
            if (a < lo || a >= hi) continue;
            const x = ptr(a).readU8();
            if (x !== v && !n++) first = `, first +0x${(a - b.toUInt32()).toString(16)}: ours ${v}, the DLL's ${x}`;
        }
        this.check('slot 4: the grid as it opens', n ? `${n} bytes differ${first}` : 'the same', 'the same');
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
    // the test drive: the party's characters, and those the handlers were seen with (the character maker's), wear
    // collected rares' parts (a different mix every 3 s), and the current character a rare's perk and trait; in
    // the character maker the pointer clicks (SDL events, so the game's own input runs the handlers: calls from
    // here would pass Interceptor's hooks by) Random (0x42c780), the arrows (0x42b6a0 / 0x42b720), the label
    // (0x42b7b0), the picker labels (0x42bbf0: the grid screen, where a cell is then picked), the HEAD / BODY tabs
    // (0x42b640) by turns; from step 32 PERK (0x42b9e0), then its list's next
    // page (0x488f20, +4 = 1) until a rare's entry (0x489120) shows, which is clicked (its description: 21)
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
        const cur = ptr(this.charAt(ptr(A.current).readS32()));
        if (!cur.isNull() && step < 32) {
            const e = (step % n) * ENTRY, put = (o, from) => { const b = c.table.slice(e + from, e + from + 0x28); b[0x27] = 0; cur.add(o).writeByteArray(b); };
            if (step % 4) put(0x44, 0x310); else cur.add(0x44).writeUtf8String('Mechanic');
            if (step % 4 !== 1) put(0x6c, 0x338);
        }
        if (step % 10 === 0) log.info(`rare rewards: drive step ${step} (${this.clicks || 0} clicks, ${this.picks || 0} grid picks); ${this.abText()}`);
        const count = Math.min(ptr(0x6ca2e0).readS32(), 300), widgets = [];
        for (let k = 0; k < count; k++) { const w = ptr(0x6ca300 + k * 0x150); if (!w.add(0xbd).readU8() && w.add(0xe4).readU32()) widgets.push(w); }
        const all = h => widgets.filter(w => w.add(0xe4).readU32() === h);
        // a perk / trait list entry for a rare's record (the entries: any handler but the frame's, b +4 the index)
        const rareEntry = () => {
            const l = this.recruit && this.recruit.findLists(), kind = ptr(A.traits).readU32() ? 1 : 0;
            if (!l) return null;
            const recs = l[kind].recs, nr = l[kind].count.readS32();
            return widgets.find(w => {
                if (w.add(0xe4).readU32() !== 0x489120 || nr <= 0) return false;
                const k = ((w.add(4).readS32() % nr) + nr) % nr;
                return recs.add(k * 0x138 + 0x12c).readS32() !== 0 && w.add(0x14).readFloat() > 60;
            }) || null;
        };
        let w = null;
        const grid = this.gridShown();
        if (grid) {
            // the picker's grid: a cell (by turns the last shown, where the rares are, and another)
            const cells = all(grid.cell);
            w = cells.length ? cells[step % 2 ? cells.length - 1 : (step * 7) % cells.length] : null;
            this.picks = (this.picks || 0) + 1;
        } else if (step < 32) {
            // (a picker's click is followed by a pick: the tabs (by turns BODY, HEAD) after a step of their own)
            const pick = [0x42c780, A.picker, 0x42b6a0, A.picker, 0x42b720, 0x42b7b0, 0x42b640, A.picker][step % 8], ws = all(pick);
            const k = pick === 0x42b640 ? (step >> 3) + 1 : step;
            w = ws.length ? ws[k % ws.length] : null;
        } else if (step === 32) w = all(0x42b9e0)[0] || null;
        else if (!this.descOpened) { w = rareEntry(); if (w) this.descOpened = true; else w = all(0x488f20).find(x => x.add(4).readS32() === 1) || null; }
        if (w) { this.pointTo(w); this.clicks = (this.clicks || 0) + 1; }
    }
    // the picker's grid screen while it is up (not a grid of the words): its cells' handler
    gridShown() {
        const gs = this.grids, up = L => ptr(L.shown).readS32() && ptr(L.kind).readS32() >= 0;
        if (gs && gs.live && gs.L && up(gs.L)) return { cell: gs.cbs.cell.toUInt32() };
        if (this.dll && up(this.gridTarget(true).L)) return { cell: this.dll.base.add(GS.DLL.handlers.cell).toUInt32() };
        return null;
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
