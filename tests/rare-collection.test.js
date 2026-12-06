'use strict';
// The rare collection's pure parts (frida/src/modules/rare-collection.js, step 40) under plain Node:
// `node tests/rare-collection.test.js`. The file format, the event word path, a new entry, collect,
// restore and appearance on hand-made cases. Whether they match the feature pack's DLL is checked in the game
// (the A/B check; DRTC_TEST_RARE_COLLECT on a bench profile).
const assert = require('assert');
const R = require('../frida/src/modules/rare-collection');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const { ENTRY, MAX, IMAGE } = R;
const bytes = s => Array.from(s, c => c.charCodeAt(0));
const str = (b, o, n) => { let s = ''; for (let i = 0; i < n && b[o + i]; i++) s += String.fromCharCode(b[o + i]); return s; };
const put16 = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = v >> 8; };
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const put32 = (b, o, v) => { for (let i = 0; i < 4; i++) b[o + i] = (v >>> (8 * i)) & 0xff; };
const setText = (b, o, s) => b.set(bytes(s), o);

// ---- FNV-1a ----
check(R.fnv1a(new Uint8Array(0)) === 0x811c9dc5, 'fnv of nothing');
check(R.fnv1a(Uint8Array.from(bytes('a'))) === 0xe40c292c, 'fnv of "a"');
check(R.fnv1a(Uint8Array.from(bytes('foobar'))) === 0xbf9cf968, 'fnv of "foobar"');

// ---- the file ----
const table = new Uint8Array(MAX * ENTRY);
for (let i = 0; i < 3 * ENTRY; i++) table[i] = (i * 7 + 3) & 0xff;
let file = R.serializeCollection(table, 3);
check(file.length === 16 + 3 * ENTRY, 'size');
check(str(file, 0, 4) === 'DRCR' && file[4] === 1 && file[8] === 3, 'header');
let got = R.parseCollection(file);
check(got && got.count === 3, 'read back');
for (const end of [0x30f, 0x337, 0x35f, 0x55f]) check(got.entries[ENTRY + end] === 0, `field ended at +0x${end.toString(16)}`);
const ended = table.slice(0, 3 * ENTRY); for (let i = 0; i < 3; i++) for (const end of [0x30f, 0x337, 0x35f, 0x55f]) ended[i * ENTRY + end] = 0;
check(got.entries.every((x, i) => x === ended[i]), 'entries');
check(R.parseCollection(R.serializeCollection(table, 0)).count === 0, 'empty collection');
const bad = (f, what) => check(R.parseCollection(f) === null, what);
bad(file.slice(0, file.length - 1), 'short');
bad(Uint8Array.from([...file, 0]), 'a byte after');
let f2 = file.slice(); f2[20] ^= 1; bad(f2, 'hash');
f2 = file.slice(); f2[4] = 2; bad(f2, 'version 2');
f2 = file.slice(); f2[0] = 0x45; bad(f2, 'magic');
f2 = R.serializeCollection(table, 3); put32(f2, 8, 401); bad(f2, 'more than 400');
bad(new Uint8Array(10), 'no header');

// ---- the event word's path ----
const path = names => String.fromCharCode(...R.wordPath(names.map(bytes)));
check(path(['wrestler-event']) === "' wrestler-event", 'a word alone');
check(path(['ev', 'events', 'forth']) === "events{ ' ev }", 'one vocabulary, forth left out');
check(path(['ev', 'inner', 'outer', 'root']) === "outer{ inner{ ' ev } }", 'two vocabularies, root left out');
check(path(['ev', 'forth']) === "' ev", 'only forth');
check(path([]) === '', 'no names');
check(R.wordPath([bytes('x'.repeat(63)), ...Array(11).fill(bytes('v'.repeat(63)))]).length === 0x1ff, 'at most 0x1ff bytes');

// ---- a new entry ----
const image = (name, special, perk = '', trait = '') => {
    const c = new Uint8Array(IMAGE);
    setText(c, 0x1c, name); if (perk) setText(c, 0x44, perk); if (trait) setText(c, 0x6c, trait);
    put16(c, 0xd2, special); put32(c, 0x2dc, 0x12345678);
    return c;
};
let e = R.makeEntry(image('Wrestler', 9), bytes("' w"));
check(str(e, 0x2e0, 0x30) === 'Wrestler' && str(e, 0x310, 0x28) === 'Wrestler Training' && str(e, 0x338, 0x28) === 'Wrestler Nature', 'default perk and trait');
check(str(e, 0x360, 0x200) === "' w" && e[0x2dc] === 0 && e[0x2df] === 0 && e[0x1c] === 0x57, 'path, no pointer, the character');
e = R.makeEntry(image('A very long name for a rare survivor', 9, 'Strong', 'Fast'), []);
check(str(e, 0x310, 0x28) === 'Strong' && str(e, 0x338, 0x28) === 'Fast', 'its own perk and trait');
e = R.makeEntry(image('A very long name for a rare survivor', 9), []);
check(str(e, 0x310, 0x28) === 'A very long name for a r Training', 'the name cut at 24 for the default');

// ---- collect ----
const state = () => ({ table: new Uint8Array(MAX * ENTRY), count: 0, side: new Array(MAX).fill(null) });
let s = state(), c = image('One', 5);
let r = R.collectInto(s, c, 'ev1', [bytes('ev1')], true);
check(r.added && s.count === 1 && s.side[0] === 'ev1' && c[0xf] === 2 && c[0x14] === 1, 'collected');
check(str(s.table, 0x360, 0x200) === "' ev1", 'with its path');
r = R.collectInto(s, image('One again', 5), 'ev2', [bytes('ev2')], true);
check(!r.changed && s.count === 1, 'the same body and special again: nothing');
s = state(); R.collectInto(s, image('Two', 6), null, null, true);
check(s.count === 1 && !s.table[0x360], 'no event word: no path');
r = R.collectInto(s, image('Two', 6), 'ev', [bytes('ev'), bytes('events')], true);
check(r.changed && !r.added && s.side[0] === 'ev' && str(s.table, 0x360, 0x200) === "events{ ' ev }", 'its event word later');
s = state(); c = image('Big', 6); put16(c, 0xd0, 1); R.collectInto(s, image('Small', 6), null, null, true); R.collectInto(s, c, null, null, true);
check(s.count === 2, 'large and small bodies are different rares');
s = state();
check(!R.collectInto(s, image('Off', 5), null, null, false).changed && s.count === 0, 'feature off');
check(!R.collectInto(s, image('None', 0), null, null, true).changed, 'no special');
c = image('Dead', 5); put32(c, 0x1fc, -1);
check(!R.collectInto(s, c, null, null, true).changed, 'negative state');
s = state(); for (let i = 1; i <= MAX + 1; i++) R.collectInto(s, image(`R${i}`, i), null, null, true);
check(s.count === MAX, 'at most 400');

// ---- restore ----
s = state(); R.collectInto(s, image('One', 5), null, null, true); R.collectInto(s, image('Two', 6), null, null, true);
check(R.restoreIndex(s.table, s.count, 0, 6, 'Two') === 1, 'found by body, special and name');
check(R.restoreIndex(s.table, s.count, 0, 6, 'One') === -1 && R.restoreIndex(s.table, s.count, 1, 6, 'Two') === -1, 'any difference: none');

// ---- appearance ----
s = state();
const entryWith = (special, parts, large = 0) => { const x = image('P', special); put16(x, 0xd0, large); for (const [o, v] of parts) put16(x, o, v); return x; };
R.collectInto(s, entryWith(35, [[0xbe, 3], [0xc0, 4], [0xc2, 5], [0xc4, 6], [0xc6, 7], [0xc8, 8], [0xca, 9]]), null, null, true); // 0x4000
R.collectInto(s, entryWith(2, [[0xc0, 11], [0xc2, 12]], 1), null, null, true); // 0x4001
s.table[ENTRY + 0xd6] = 40; // its second look
c = new Uint8Array(IMAGE); put16(c, 0xbe, 0x4000); put16(c, 0xc4, 0x4000); put16(c, 0xc8, 2);
R.resolveAppearance(c, s.table, s.count, 0);
check(u16(c, 0xbe) === 3 && u16(c, 0xc4) === 6 && u16(c, 0xc8) === 2, 'rare parts become the entry\'s');
check(u16(c, 0xd4) === (35 | 0x4000), 'its special (fits slot 4) as the look');
c = new Uint8Array(IMAGE); put16(c, 0xc0, 0x4001); put16(c, 0xc2, 0x4001);
R.resolveAppearance(c, s.table, s.count, 0);
check(u16(c, 0xc0) === 11 && u16(c, 0xc2) === 12 && u16(c, 0xd6) === 40 && u16(c, 0xd0) === 1, 'both head parts from one entry: its second look and body');
c = new Uint8Array(IMAGE); put16(c, 0xbe, 0x4002); put16(c, 0xd2, 7); put32(c, 0x1fc, -1);
R.resolveAppearance(c, s.table, s.count, 0);
check(u16(c, 0xbe) === 0x4002 && u16(c, 0xd2) === 0, 'past the collection: left; negative state: no special');
check(R.fits(s.table, 0, 0) && R.fits(s.table, 0, 4) && !R.fits(s.table, 0, 1), 'special 35 fills slot 4');
check(R.fits(s.table, ENTRY, 0) && !R.fits(s.table, ENTRY, 2), 'large bodies fit no slot');
c = new Uint8Array(IMAGE); put16(c, 0xc4, 0x4000);
R.resolveAppearance(c, s.table, s.count, 4);
check(u16(c, 0xd4) === 35 && u16(c, 0xd0) === 0, 'mode != 0: the look split into special and body');

console.log(`rare collection: ${checks} checks passed`);
