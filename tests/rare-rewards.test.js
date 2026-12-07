'use strict';
// The rare-rewards feature's handlers (frida/src/modules/rare-rewards.js) on a fake memory under plain
// Node: `node tests/rare-rewards.test.js`. Whether they match the DLL is checked in the game (the A/B check;
// DRTC_TEST_RARE_REWARDS=2); these cover the rules, the DLL's part table and the paths that check didn't reach
// (slot 8, the cosmetics QA flag, the collection shrinking under slot 5, the arrows' edges, the frame's sizes).
const assert = require('assert');
const { RewardLogic, partBits, A } = require('../frida/src/modules/rare-rewards');
const RC = require('../frida/src/modules/rare-collection');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const ENTRY = 0x560, IMAGE = 0x2e0, BASE = 0x4000;

// the DLL's table at +0x4c1b0 (a byte per special, small bodies then large), read from the DLL file
const SMALL = [0, ...Array(86).fill(7), 3, ...Array(21).fill(7), 4, 4, ...Array(13).fill(7), 6, ...Array(11).fill(7), ...Array(8).fill(6), ...Array(24).fill(7)];
const LARGE = [0, 7, 7, 7, ...Array(164).fill(0)];
check(SMALL.length === 168 && LARGE.length === 168, 'the table is 0xa8 a side');
for (let v = 0; v < 168; v++) check(partBits(v, false) === SMALL[v] && partBits(v, true) === LARGE[v], `the part table at ${v}`);
check(partBits(0xa8, false) === 0 && partBits(0x3fff, true) === 0, 'past the table: nothing');
// bit 0 is rare-collection.js's fits (any slot)
const ent = new Uint8Array(ENTRY);
for (let v = 1; v < 168; v++) { ent[0xd2] = v; ent[0xd3] = 0; check(RC.fits(ent, 0, 0) === !!(SMALL[v] & 1), `bit 0 is fits at ${v}`); }

// the fake game
const put16 = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = v >> 8; };
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
function entry(t, i, f) { for (const [o, v] of Object.entries(f)) put16(t, i * ENTRY + Number(o), v); }
function setup() {
    const mem = new Map(), calls = [], registered = [];
    const r8 = a => mem.get(a >>> 0) || 0;
    const env = {
        r8, r16: a => r8(a) | (r8(a + 1) << 8), r32: a => (r8(a) | (r8(a + 1) << 8) | (r8(a + 2) << 16) | (r8(a + 3) << 24)) >>> 0,
        w16: (a, v) => { mem.set(a >>> 0, v & 0xff); mem.set((a + 1) >>> 0, (v >> 8) & 0xff); },
        w32: (a, v) => { for (let k = 0; k < 4; k++) mem.set((a + k) >>> 0, (v >>> (8 * k)) & 0xff); },
        read: (a, n) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = r8(a + k); return b; },
        write: (a, b) => b.forEach((x, k) => mem.set((a + k) >>> 0, x)),
        charAt: i => 0x100000 + i * IMAGE,
        orig: (slot, args) => { calls.push({ slot, args, region: env.read(t.ch + 0x94, 0x44), s: Object.assign({}, t.L.s) }); if (t.during) t.during(); return 0x1234; },
        table: () => t.table, count: () => t.count,
        qaStep: () => t.qa, qaFlag: () => { t.flagged++; },
        register: i => registered.push(i),
    };
    const t = { env, mem, calls, registered, table: new Uint8Array(8 * ENTRY), count: 6, qa: 0, flagged: 0, ch: 0x100000 };
    t.L = new RewardLogic(env);
    env.w32(A.spritesSmall, 0x500000); env.w32(A.spritesLarge, 0x600000); env.w32(A.largeRow, 3);
    // the collection: 0 a small rare (special 10, second look 20), 1 a large one (special 2), 2 special 87 (no
    // second head part), 3 second look 109 (only the second), 4 special 124 (both head parts? 6: the first no)
    entry(t.table, 0, { 0xbe: 11, 0xc6: 12, 0xc8: 13, 0xca: 14, 0xc4: 15, 0xc0: 16, 0xc2: 17, 0xd2: 10, 0xd6: 20 });
    entry(t.table, 1, { 0xbe: 21, 0xc0: 26, 0xc2: 27, 0xd0: 1, 0xd2: 2 });
    entry(t.table, 2, { 0xc0: 36, 0xc2: 37, 0xd2: 87 });
    entry(t.table, 3, { 0xc0: 46, 0xc2: 47, 0xd2: 5, 0xd6: 109 });
    entry(t.table, 4, { 0xc0: 56, 0xc2: 57, 0xd2: 124 });
    return t;
}
const charBytes = (t, f) => { for (const [o, v] of Object.entries(f)) t.env.w16(t.ch + Number(o), v); };
const region = t => t.env.read(t.ch + 0x94, 0x44);
const same = (a, b) => a.length === b.length && a.every((x, k) => x === b[k]);
// what dr_party_appearance makes of the character (mode), as the region the original sees
function resolved(t, mode, keep = []) {
    const img = t.env.read(t.ch, IMAGE), kept = keep.map(o => [o, u16(img, o)]);
    RC.resolveAppearance(img, t.table, t.count, mode);
    for (const [o, v] of kept) put16(img, o, v);
    return img.slice(0x94, 0xd8);
}

// slot 5: the rare ids zeroed for the original, put back after
{
    const t = setup();
    charBytes(t, { 0xbe: BASE + 0, 0xc6: BASE + 2, 0xc8: 7, 0xc0: BASE + 6, 0xc2: BASE + 5 });
    t.L.slot5(0);
    const r = t.calls[0].region, at = o => u16(r, o - 0x94);
    check(t.calls.length === 1 && t.calls[0].args[0] === 0, 'slot 5: the original, with the index');
    check(at(0xbe) === 0 && at(0xc6) === 0 && at(0xc2) === 0, 'slot 5: rare ids zeroed for the original');
    check(at(0xc8) === 7 && at(0xc0) === BASE + 6, 'slot 5: others (and past the collection) kept');
    check(t.env.r16(t.ch + 0xbe) === BASE && t.env.r16(t.ch + 0xc6) === BASE + 2 && t.env.r16(t.ch + 0xc2) === BASE + 5, 'slot 5: put back');
    // the collection shrinks under the original: only those still in it come back
    const t2 = setup();
    charBytes(t2, { 0xbe: BASE + 0, 0xc6: BASE + 3 });
    t2.during = () => { t2.count = 2; t2.env.w16(t2.ch + 0xc6, 9); };
    t2.L.slot5(0);
    check(t2.env.r16(t2.ch + 0xbe) === BASE && t2.env.r16(t2.ch + 0xc6) === 9, 'slot 5: one no longer collected: as the original left it');
    check(t2.L.paths['5 rare'] === 1, 'slot 5: path');
}

// slot 6: the head entries remembered, resolved (mode 0) keeping +0xd0 / +0xd6, all put back
{
    const t = setup();
    charBytes(t, { 0xbe: BASE + 0, 0xc0: BASE + 0, 0xc2: BASE + 2, 0xd0: 0, 0xd6: 99 });
    t.L.s = { cur: 7, h1: 1, h2: 1 };
    const before = region(t), want = resolved(t, 0, [0xd6, 0xd0]);
    const r = t.L.slot6(1, t.ch, 3);
    const c = t.calls[0];
    check(r === 0x1234 && c.slot === 6 && c.args.join() === `1,${t.ch},3`, 'slot 6: the original, its answer');
    check(same(c.region, want), 'slot 6: the original sees the resolved character');
    check(u16(c.region, 0xd6 - 0x94) === 99, 'slot 6: its second look kept');
    check(c.s.cur === t.ch && c.s.h1 === 0 && c.s.h2 === -1, 'slot 6: the head entries (87 is no second head part)');
    check(same(region(t), before) && t.L.s.cur === 7 && t.L.s.h1 === 1, 'slot 6: all put back');
    const t2 = setup();
    charBytes(t2, { 0xc0: BASE + 3, 0xc2: BASE + 3 });
    t2.L.slot6(0, t2.ch, 0);
    check(t2.calls[0].s.h1 === -1 && t2.calls[0].s.h2 === 3, 'slot 6: 109 is only a second head part');
    const t3 = setup();
    charBytes(t3, { 0xc0: BASE + 4, 0xc2: BASE + 1 });
    t3.L.slot6(0, t3.ch, 0);
    check(t3.calls[0].s.h1 === 4 && t3.calls[0].s.h2 === 1, 'slot 6: 124 a head part, a large body\'s 2 too');
    const t4 = setup();
    charBytes(t4, { 0xc0: 5, 0xc2: BASE + 7 });
    t4.L.slot6(0, t4.ch, 0);
    check(t4.calls[0].s.h1 === -1 && t4.calls[0].s.h2 === -1, 'slot 6: not rare, or not collected: none');
}

// slots 7 / 12: resolved (mode 1) around the original
for (const slot of [7, 12]) {
    const t = setup();
    charBytes(t, { 0xbe: BASE + 1, 0xc0: BASE + 0, 0xc2: BASE + 0, 0xd2: 4 });
    const before = region(t), want = resolved(t, 1);
    const r = slot === 7 ? t.L.slot7(9, t.ch) : t.L.slot12(t.ch, 1, 2, 3);
    check(r === 0x1234 && t.calls[0].slot === slot && (slot === 7 ? t.calls[0].args.join() === `9,${t.ch}` : t.calls[0].args.join() === `${t.ch},1,2,3`), `slot ${slot}: the original`);
    check(same(t.calls[0].region, want) && !same(want, before), `slot ${slot}: the original sees the resolved character`);
    check(same(region(t), before), `slot ${slot}: put back`);
}

// slot 8: a special's sprite without the original
{
    for (const x of [0, 1]) {
        const t = setup();
        charBytes(t, { 0xbe: BASE + 0 });
        const before = region(t);
        const r = t.L.slot8(t.ch, x);
        check(!t.calls.length, 'slot 8: a special: no original');
        check(r === 0x500000 + 70 * 32 - (x ? 32 : 64), `slot 8: the small body's sprite (x ${x})`);
        check(same(region(t), before), 'slot 8: put back');
    }
    const t = setup();
    charBytes(t, { 0xbe: BASE + 1 });
    check(t.L.slot8(t.ch, 0) === ((0x600000 + (3 << 5) + 14 * 32 - 64) >>> 0), 'slot 8: a large body\'s row');
    const t2 = setup();
    charBytes(t2, { 0xbe: 3 });
    check(t2.L.slot8(t2.ch, 5) === 0x1234 && t2.calls[0].args.join() === `${t2.ch},5`, 'slot 8: no special: the original');
}

// slot 24: the head entries' sprites, for the character slot 6 remembered
{
    const B = 0x200000, O = 0x300000;
    const t = setup();
    t.env.write(B + 0x152, [7, 3]);
    t.L.s = { cur: t.ch, h1: 0, h2: 1 };
    t.L.slot24(t.ch + 1, B, O, O + 4, O + 8);
    check(t.env.r32(O) === 0 && t.env.r32(O + 4) === 0, 'slot 24: another character: nothing');
    t.L.slot24(t.ch, B, O, O + 4, O + 8);
    check(t.env.r32(O + 4) === 0x500000 + (20 * 7 + 1) * 32 - 0x80, 'slot 24: the first head entry\'s sprite (+0x153 & 1)');
    const large = 0x600000 + 3 * 32;
    check(t.env.r32(O + 8) === large + (2 * 7 + 7 % 3) * 32 - 0xe0, 'slot 24: the second\'s (+0x152 % 3)');
    check(t.env.r32(O) === large + 2 * 0xe0 - 0xe0, 'slot 24: the second\'s row');
    check(t.flagged === 0, 'slot 24: no QA step: no flag');
    t.qa = 4; t.L.slot24(t.ch, B, O, O + 4, O + 8);
    check(t.flagged === 1, 'slot 24: in the cosmetics QA, two different entries: the flag');
    t.L.s = { cur: t.ch, h1: 1, h2: 1 }; t.L.slot24(t.ch, B, O, O + 4, O + 8);
    check(t.flagged === 1, 'slot 24: the same entry: no flag');
    const t2 = setup();
    t2.L.s = { cur: t2.ch, h1: -1, h2: -1 };
    t2.L.slot24(t2.ch, B, O, O + 4, O + 8);
    check(t2.env.r32(O) === 0 && t2.env.r32(O + 4) === 0 && t2.env.r32(O + 8) === 0, 'slot 24: no head entries: nothing');
    t2.L.s = { cur: t2.ch, h1: 0, h2: -1 };
    t2.L.slot24(t2.ch, B, O, O + 4, O + 8);
    check(t2.env.r32(O + 4) !== 0 && t2.env.r32(O) === 0 && t2.env.r32(O + 8) === 0, 'slot 24: only the first');
    // (as the DLL: nothing remembered yet is character 0)
    const t3 = setup();
    t3.L.slot24(0, B, O, O + 4, O + 8);
    check(t3.L.paths['24 h1 0'] === 1, 'slot 24: nothing remembered, character 0: no head entries');
}

// slot 25: every collected rare's perk and trait
{
    const t = setup();
    t.L.slot25();
    check(t.registered.join() === '0,1,2,3,4,5' && !t.calls.length, 'slot 25: each rare registered (the thunk calls the original)');
    t.count = 0; t.registered.length = 0; t.L.slot25();
    check(!t.registered.length, 'slot 25: none collected');
}

// part 2: the fake game's drawing, lists and strings
function setup2() {
    const t = setup(), env = t.env, fl = new Map(), str = new Map();
    t.fl = fl; t.str = str; t.gcalls = []; t.qbits = 0; t.texts = []; t.descs = new Map(); t.lists = [null, null];
    env.f32 = a => (fl.has(a >>> 0) ? fl.get(a >>> 0) : 0);
    env.cstr = a => str.get(a >>> 0) || '';
    env.call = (name, args) => { t.gcalls.push(`${name}(${args.join()})`); if (name !== 'button') env.w32(A.drawState, 0xdead); return name === 'button' ? 0x77 : 0; };
    env.lists = kind => t.lists[kind];
    env.rareDesc = (rec, kind) => (t.descs.has(`${rec},${kind}`) ? t.descs.get(`${rec},${kind}`) : null);
    env.text = s => { t.texts.push(s); return 0x7e00; };
    env.empty = () => 0xe0;
    env.qaBits = b => { t.qbits |= b; };
    return t;
}
const fput = (t, a, v) => t.fl.set(a >>> 0, Math.fround(v));
const W = 0x400000; // a widget
function widget(t, { field, plain = 0, cb = 0, x = 0, cx = 0, idx = 0 } = {}) {
    t.env.w32(W + 0xe8, field); t.env.w32(W + 0xfc, plain); t.env.w32(W + 0xf8, cb); t.env.w32(W + 4, idx);
    fput(t, W + 0x10, cx); fput(t, W + 0xb4, x);
}
// the collection entries offering a part kind (the DLL's +0x18a20: cross-checked against it in the game)
{
    const t = setup();
    check(t.L.offers(0, 5) === !!(partBits(20, false) & 2) && t.L.offers(0, 6) === !!(partBits(20, false) & 4), 'offers: head parts by the second look');
    check(t.L.offers(2, 5) === true && t.L.offers(2, 6) === false, 'offers: special 87 only the first head part');
    check(t.L.offers(3, 5) === false && t.L.offers(3, 6) === true, 'offers: second look 109 only the second');
    check(t.L.offers(1, 0) === RC.fits(t.table, ENTRY, 0), 'offers: a body is fits');
    check(t.L.offers(5, 1) === false, 'offers: an empty entry, a kind it has nothing for: no');
}
// slots 1 / 2 / 3: the maker's arrows
{
    const listOf = (t, kind) => [0, 1, 2, 3, 4, 5].filter(i => t.L.offers(i, kind)).map(i => BASE + i);
    const F = 0x100000 + 0xc0; // the first head part (kind 5) of character 0
    const t0 = setup2(), list = listOf(t0, 5);
    check(list.length >= 2, 'arrows: the test collection offers head parts');
    const click = (slot, v, opts = {}) => {
        const t = setup2();
        widget(t, Object.assign({ field: F, plain: 5 }, opts));
        t.env.w16(F, v);
        const r = t.L[`slot${slot}`](W, opts.event === undefined ? 3 : opts.event);
        return { t, r, v: t.env.r16(F) };
    };
    let c = click(1, 4);
    check(c.v === list[0] && c.r === 0x77 && !c.t.calls.length, 'slot 1: from the last plain value to the first rare offered');
    check(c.t.gcalls.join(' ') === `button(${W},3)`, 'slot 1: the generic button handler (3), no callback');
    c = click(1, 2);
    check(c.v === 3, 'slot 1: a plain value steps');
    c = click(1, list[list.length - 1]);
    check(c.v === 0, 'slot 1: from the last rare: wraps to 0');
    c = click(2, 0);
    check(c.v === list[list.length - 1], 'slot 2: from 0 left: the last rare');
    c = click(2, list[0]);
    check(c.v === 4, 'slot 2: from the first rare left: the last plain value');
    const notOffered = [0, 1, 2, 3, 4, 5].map(i => BASE + i).find(v => !list.includes(v));
    check(notOffered !== undefined, 'arrows: the test collection has a rare that does not offer head parts');
    c = click(1, notOffered);
    check(c.v === 1, 'slot 1: a rare not offered here counts as 0');
    c = click(3, 2, { x: 10, cx: 50 });
    check(c.v === 1, 'slot 3: clicked left of the centre: left');
    c = click(3, 2, { x: 90, cx: 50 });
    check(c.v === 3, 'slot 3: right of it: right');
    c = click(1, 2, { cb: 0x5000, idx: 7 });
    check(c.t.gcalls.join(' ') === `button(${W},3) callback(${0x5000},${F},7)` && c.v === 3, 'slot 1: the callback (field, b +4) after');
    c = click(1, list[0], { event: 0 });
    check(c.t.gcalls.join(' ') === `button(${W},0)` && !c.t.calls.length && c.v === list[0], 'slot 1: event 0 on a rare: the generic handler only');
    c = click(1, 2, { event: 0 });
    check(c.t.calls.length === 1 && c.t.calls[0].args.join() === `${W},0` && !c.t.gcalls.length, 'slot 1: event 0 on a plain value: the original');
    c = click(2, 2, { event: 6 });
    check(c.t.calls.length === 1 && c.v === 2, 'slot 2: other events: the original');
    c = click(1, 2, { field: 0 });
    check(c.t.calls.length === 1 && c.t.calls[0].args.join() === `${W},3`, 'slot 1: no field: the original');
    c = click(1, 2, { field: 0x100000 + 0xd0 });
    check(c.t.calls.length === 1 && c.v === 2, 'slot 1: not a part field: the original');
    c = click(1, 2, { field: 0x100000 + 0x2e000 });
    check(c.t.calls.length === 1, 'slot 1: past the characters: the original');
    // nothing offers the part: the original, with the click
    const t = setup2();
    t.count = 0;
    widget(t, { field: 0x100000 + 0xca, plain: 5 }); t.env.w16(0x100000 + 0xca, 2);
    t.L.slot1(W, 3);
    check(t.calls.length === 1 && t.calls[0].args.join() === `${W},3` && t.L.paths['1 click: none offered'] === 1, 'slot 1: none offered: the original');
    // a character other than 0 (the field's offset into the table)
    const t2 = setup2(), F2 = 0x100000 + 3 * IMAGE + 0xc0;
    widget(t2, { field: F2, plain: 5 }); t2.env.w16(F2, 4);
    t2.L.slot1(W, 3);
    check(t2.env.r16(F2) === list[0], 'slot 1: character 3\'s part');
}
// the gold frame (slots 9 / 10 / 11) and slot 21
{
    const R = 0x700000, REC = 0x138;
    const lists = t => { t.lists[0] = { recs: R, count: 4 }; t.lists[1] = { recs: R + 0x1000, count: 3 }; t.env.w32(R + 2 * REC + 0x12c, 1); t.env.w32(R + 0x1000 + 1 * REC + 0x12c, 1); };
    const sized = (t, w, h, u = 2) => { fput(t, A.unit, u); fput(t, W + 0x28, w); fput(t, W + 0x2c, h); fput(t, W + 0x10, 300); fput(t, W + 0x14, 40); };
    const FRAME = (w, h, u = 2) => `translate(${Math.fround(300)},${Math.fround(40)}) rotate(0) scale(${u}) colour(${[1, Math.fround(0.73), Math.fround(0.18), 1].join()}) frame(${Math.fround(w / u - 1)},${Math.fround(h / u - 1)})`;
    // slot 9: the list entry b +4 (modulo the list) is a rare's record
    let t = setup2(); lists(t); sized(t, 200, 24);
    t.env.w32(W + 4, 6); t.env.w32(A.drawState, 0x1111);
    let r = t.L.slot9(W, 6);
    check(r === 0x1234 && t.calls[0].slot === 9 && t.calls[0].args.join() === `${W},6`, 'slot 9: the original first');
    check(t.gcalls.join(' ') === FRAME(200, 24), 'slot 9: a rare\'s perk: the gold frame');
    check(t.env.r32(A.drawState) === 0x1111, 'slot 9: the draw state put back');
    check(t.qbits === 0, 'slot 9: no QA step: no bits');
    for (const [i, rare] of [[-2, true], [-3, false], [10, true], [1, false]]) {
        t = setup2(); lists(t); sized(t, 200, 24); t.env.w32(W + 4, i >>> 0); t.L.slot9(W, 6);
        check((t.gcalls.length === 5) === rare, `slot 9: entry ${i} (modulo 4) ${rare ? 'is' : 'is not'} the rare`);
    }
    t = setup2(); lists(t); sized(t, 200, 24); t.env.w32(W + 4, 2); t.L.slot9(W, 3);
    check(t.calls.length === 1 && !t.gcalls.length, 'slot 9: not a draw: the original only');
    t = setup2(); lists(t); sized(t, 200, 24); t.env.w32(A.traits, 1); t.env.w32(W + 4, 4); t.qa = 1; t.L.slot9(W, 6);
    check(t.gcalls.length === 5 && t.qbits === 8, 'slot 9: the trait list (record 1 of 3), in the QA: bit 4 << 1');
    t = setup2(); lists(t); sized(t, 200, 24); t.env.w32(W + 4, 2); t.qa = 1; t.L.slot9(W, 6);
    check(t.qbits === 4, 'slot 9: a perk in the QA: bit 4');
    t = setup2(); t.env.w32(W + 4, 2); t.L.slot9(W, 6);
    check(t.calls.length === 1 && !t.gcalls.length, 'slot 9: no lists: the original only');
    // too small for the frame: none (the QA bits all the same)
    for (const [w, h, u] of [[3, 24, 4], [200, 2, 2], [200, 24, 0], [200, 24, -1]]) {
        t = setup2(); lists(t); sized(t, w, h, u); t.env.w32(W + 4, 2); t.qa = 1; t.L.slot9(W, 6);
        check(!t.gcalls.length && t.qbits === 4 && t.L.paths['marker: too small'] === 1, `the frame: ${w}x${h} unit ${u}: too small`);
    }
    t = setup2(); lists(t); sized(t, 200, 24, NaN); t.env.w32(W + 4, 2); t.L.slot9(W, 6);
    check(t.gcalls.length === 5, "the frame: a NaN unit draws (as the DLL's compare)");
    // slots 10 / 11: the current character's perk / trait, by name
    const named = t => {
        t.env.w32(A.current, 2);
        const ch = t.env.charAt(2);
        t.str.set(ch + 0x44, 'Rare Perk'); t.str.set(ch + 0x6c, 'Plain Trait');
        t.str.set(R + 2 * REC, 'Rare Perk'); t.str.set(R + 0x1000 + 2 * REC, 'Plain Trait'); t.str.set(R + 0x1000 + REC, 'Rare Trait');
        return ch;
    };
    t = setup2(); lists(t); sized(t, 200, 24); named(t); t.qa = 1;
    r = t.L.slot10(W, 6);
    check(r === 0x1234 && t.calls[0].slot === 10 && t.gcalls.join(' ') === FRAME(200, 24) && t.qbits === 1, 'slot 10: a rare perk: the frame, QA bit 1');
    t = setup2(); lists(t); sized(t, 200, 24); named(t); t.qa = 1;
    t.L.slot11(W, 6);
    check(t.calls[0].slot === 11 && !t.gcalls.length && t.qbits === 0, 'slot 11: a plain trait: no frame, no bits');
    t = setup2(); lists(t); sized(t, 200, 24); t.str.set(named(t) + 0x6c, 'Rare Trait'); t.qa = 1;
    t.L.slot11(W, 6);
    check(t.gcalls.length === 5 && t.qbits === 2, 'slot 11: a rare trait: the frame, QA bit 2');
    t = setup2(); lists(t); sized(t, 200, 24); t.str.set(named(t) + 0x44, 'Nobody'); t.L.slot10(W, 6);
    check(!t.gcalls.length && t.L.paths['10 draw (not listed)'] === 1, 'slot 10: a name not in the list: nothing');
    t = setup2(); lists(t); sized(t, 200, 24); named(t); t.L.slot10(W, 2);
    check(t.calls.length === 1 && !t.gcalls.length, 'slot 10: not a draw: the original only');
    // slot 21: the record is the text less 0x28
    t = setup2(); t.descs.set(`${R + 2 * REC},0`, "A rare's description");
    r = t.L.slot21(R + 2 * REC + 0x28, 1, 2, 3);
    check(r === 0x1234 && t.calls[0].slot === 21 && t.calls[0].args.join() === `${0x7e00},1,2,3` && t.texts.join() === "A rare's description", "slot 21: a rare's description to the original");
    t = setup2(); t.env.w32(A.traits, 1); t.descs.set(`${R},1`, 'trait text');
    t.L.slot21(R + 0x28, 4, 5, 6);
    check(t.calls[0].args.join() === `${0x7e00},4,5,6` && t.texts.join() === 'trait text', 'slot 21: in the trait list: kind 1');
    t = setup2(); t.L.slot21(R + 0x28, 1, 2, 3);
    check(t.calls[0].args.join() === `${R + 0x28},1,2,3` && !t.texts.length && t.L.paths['21 own'] === 1, 'slot 21: not a rare: its own text');
    t = setup2(); t.L.slot21(0x28, 1, 2, 3);
    check(t.calls[0].args.join() === '224,1,2,3' && t.L.paths['21 no record'] === 1, 'slot 21: no record: an empty text');
}

// slot 4: the maker's picker label (its names, its label drawn, the grid opened)
{
    const PN = require('../frida/src/modules/picker-names');
    const GS = require('../frida/src/modules/grid-screen');
    const latin = b => Array.from(b, c => String.fromCharCode(c)).join('');
    const up = x => x.toUpperCase();
    const B4 = 0x6ca300 + 3 * 0x150; // a picker label, an arrow before it
    const GL = { entries: 0x800000, title: 0x8f0000, page: 0x8f0050, count: 0x8f0078, top: 0x8f007c, hovered: 0x8f0080, shown: 0x8f0084,
        current: 0x8f0088, kind: 0x8f008c, ch: 0x8f0090, cells: 0x8f0094 };
    const setup4 = () => {
        const t = setup2(), env = t.env;
        t.width = 10; t.fit = false; t.picks = 0; t.qa = 0;
        env.f64 = a => (t.f64 && t.f64.has(a) ? t.f64.get(a) : 0);
        env.w8 = (a, v) => { t.mem.set(a >>> 0, v & 0xff); t.flagWrites = (t.flagWrites || []).concat([v]); };
        env.grid = () => ({ L: GL, builder: 0xb0b0 });
        env.fitText = () => t.fit; env.fitFlag = () => 0x9a9a;
        env.qaPick = b => { t.picks |= b; };
        env.call = (name, args) => {
            t.gcalls.push(`${name}(${args.map(v => (v instanceof Uint8Array ? latin(v) : v)).join()})`);
            if (name !== 'textWidth') env.w32(A.drawState, 0xdead);
            return name === 'textWidth' ? t.width : 0;
        };
        // the sprite sheets (game words holding a first cell; one not a multiple of 32 below the root: towards 0)
        PN.SPRITES.forEach((at, k) => { if (at) env.w32(at, 0x600000 - 0x1000 + 5 + k * 0x40); });
        return t;
    };
    const owner = (t, i, name) => { for (let k = 0; k < name.length; k++) t.table[i * ENTRY + 0x2e0 + k] = name.charCodeAt(k); };
    const picker = (t, field, n = 0) => { t.env.w32(B4 + 0x110, field); t.env.w32(B4 - 0x54, n); };
    const at = (ch, kind) => 0x100000 + ch * IMAGE + [0xbe, 0xc6, 0xc8, 0xca, 0xc4, 0xc0, 0xc2][kind];
    const div = x => Math.trunc(x / 32);
    const cellOf = (t, table, c) => div(c * 32 + t.env.r32(table) - 0x600000);

    // not a part, other events
    let t = setup4(); picker(t, 0x100000 + 0x10);
    check(t.L.slot4(B4, 3) === 0x1234 && t.calls[0].slot === 4 && t.calls[0].args.join() === `${B4},3`, 'slot 4: not a part: the original');
    t = setup4(); picker(t, 0x100000 + 0xbf);
    check(t.L.slot4(B4, 7) === 0x1234 && t.calls.length === 1, 'slot 4: an odd offset (between parts): the original');
    t = setup4(); picker(t, 0);
    check(t.L.slot4(B4, 7) === 0x1234, 'slot 4: no field: the original');
    t = setup4(); picker(t, at(0, 0));
    check(t.L.slot4(B4, 2) === 1 && !t.calls.length && !t.gcalls.length, 'slot 4: event 2: 1');
    check(t.L.slot4(B4, 5) === 0x1234 && t.calls[0].args.join() === `${B4},5`, 'slot 4: event 5: the original');

    // names
    t = setup4();
    const ch = 0x100000;
    const plainName = (large, kind, v) => up(PN.NAMES[large][kind][v] || PN.TITLES[kind]);
    check(latin(t.L.nameOf(5, 0, ch)) === plainName(0, 0, 5), 'names: HEAD 5 by a small body');
    t.env.w16(ch + 0x94, 1);
    check(latin(t.L.nameOf(5, 0, ch)) === plainName(1, 0, 5), 'names: a large body\'s');
    t.env.w16(ch + 0x94, 0);
    check(latin(t.L.nameOf(0, 1, ch)) === 'NO HAIR' && latin(t.L.nameOf(0, 4, ch)) === 'CLEAN-SHAVEN', 'names: 0 of HAIR / BEARD: none');
    check(latin(t.L.nameOf(3, 1, ch)) === plainName(0, 1, 2), 'names: HAIR 3 is the table\'s 2');
    check(latin(t.L.nameOf(0x61, 1, ch)) === 'HAIR' && latin(t.L.nameOf(0x60, 1, ch)) === plainName(0, 1, 0x5f), 'names: past the table: the title');
    check(latin(t.L.nameOf(0x60, 0, ch)) === 'HEAD', 'names: HEAD 0x60: the title');
    const nul = PN.NAMES[0][0].findIndex(x => x === null);
    if (nul >= 0) check(latin(t.L.nameOf(nul, 0, ch)) === 'HEAD', 'names: a hole in the table: the title');
    check(latin(t.L.nameOf(0, 0, 0)) === plainName(0, 0, 0), 'names: no character: a small body');
    // rares: <owner>'s <look>
    owner(t, 0, 'Ann'); owner(t, 1, 'Bo'); owner(t, 2, 'x'.repeat(120));
    // entry 0: small, special 10 (bit 0), face table: 0x89 -> HAT shares the face
    check(t.L.shares(t.table, 0, 0) && t.L.shares(t.table, 0, 2) && !t.L.shares(t.table, 0, 1), 'shares: entry 0, HEAD and HAT');
    check(!t.L.shares(t.table, ENTRY, 2), 'shares: a large body: only HEAD');
    check(latin(t.L.nameOf(BASE, 2, ch)) === up(`Ann's ${PN.SPECIALS[0][0][10] || 'HAT'}`), 'names: a rare sharing the face: its special');
    check(latin(t.L.nameOf(BASE, 1, ch)) === up(`Ann's ${PN.NAMES[0][1][11] || 'HAIR'}`), 'names: a rare\'s own hair (12: the table\'s 11)');
    check(latin(t.L.nameOf(BASE, 5, ch)) === up(`Ann's ${PN.SPECIALS[0][1][20] || 'TOP'}`), 'names: TOP by the second look');
    check(latin(t.L.nameOf(BASE, 6, ch)) === up(`Ann's ${PN.SPECIALS[0][2][20] || 'BOTTOMS'}`), 'names: BOTTOMS by the second look');
    check(latin(t.L.nameOf(BASE + 1, 5, ch)) === up(`Bo's ${PN.SPECIALS[1][1][2] || 'TOP'}`), 'names: a large body\'s');
    check(latin(t.L.nameOf(BASE + 1, 3, ch)) === "BO'S NO EYEWEAR", 'names: a rare without the part: none');
    check(t.L.nameOf(BASE + 2, 0, ch).length === 0x5f, 'names: cut to 0x5f');
    check(latin(t.L.nameOf(BASE + 6, 0, ch)) === plainName(0, 0, 0x60) || latin(t.L.nameOf(BASE + 6, 0, ch)) === 'HEAD', 'names: past the collection: plain');

    // event 7: the label
    t = setup4(); picker(t, at(0, 1)); t.env.w16(at(0, 1), 3); t.env.w32(B4 + 0xc0, 0x200 * 0); t.mem.set(B4 + 0xc1, 1);
    fput(t, B4 + 0x28, 100); t.f64 = new Map([[A.drawState + 0x18, 2]]);
    t.env.w32(A.drawState, 0x1111);
    check(t.L.slot4(B4, 7) === 1, 'label: 1');
    const nm = plainName(0, 1, 2);
    check(t.gcalls.join(' ') === `scale(2) textWidth(${A.font},${nm}) text(${nm},1)`, 'label: scaled to its width, drawn');
    check(t.env.r32(A.drawState) === 0x1111, 'label: the draw state put back');
    t = setup4(); picker(t, at(0, 1)); t.env.w16(at(0, 1), 3); fput(t, B4 + 0x28, 100); t.f64 = new Map([[A.drawState + 0x18, 2]]); t.width = 200;
    t.L.slot4(B4, 7);
    check(t.gcalls.join(' ') === `scale(2) textWidth(${A.font},${nm}) scale(${2 * 180 / 200}) text(${nm},0)`, 'label: too wide: scaled down');
    t = setup4(); picker(t, at(0, 1)); t.env.w16(at(0, 1), 3); fput(t, B4 + 0x28, -1); t.width = 200;
    t.L.slot4(B4, 7);
    check(t.gcalls.length === 3, 'label: no width: not scaled down');
    t = setup4(); picker(t, at(0, 5)); t.env.w16(at(0, 5), BASE); owner(t, 0, 'Ann'); t.fit = true; t.qa = 1;
    t.L.slot4(B4, 7);
    const rn = up(`Ann's ${PN.SPECIALS[0][1][20] || 'TOP'}`);
    check(t.gcalls.join(' ') === `tint(1,${Math.fround(0.76)},${Math.fround(0.23)}) textFit(${rn},0,1,${A.font})`, 'label: a rare: gold, fitted text');
    check((t.flagWrites || []).join() === '1,0' && t.mem.get(0x9a9a) === 0, 'label: the fitted text\'s flag set around it');
    check(t.picks === 1 << 5, 'label: a rare: the QA bit of its kind');
    t = setup4(); picker(t, at(0, 5)); t.env.w16(at(0, 5), BASE); t.qa = 0;
    t.L.slot4(B4, 7);
    check(t.picks === 0, 'label: no QA step: no bit');
    t = setup4(); picker(t, at(0, 5)); t.env.w16(at(0, 5), 3); t.qa = 1;
    t.L.slot4(B4, 7);
    check(t.picks === 0 && !t.gcalls.some(c => c.startsWith('tint')), 'label: a plain value: no tint, no bit');
    // the label of another character's part: named by that character's body
    t = setup4(); picker(t, at(2, 0)); t.env.w16(at(2, 0), 5); t.env.w16(0x100000 + 2 * IMAGE + 0x94, 1);
    t.L.slot4(B4, 7);
    check(t.gcalls[1] === `textWidth(${A.font},${plainName(1, 0, 5)})`, 'label: the field\'s character\'s body');

    // event 3: the grid
    const entryOf = (t, i) => {
        const a = GL.entries + i * GS.ENTRY, b = t.env.read(a, GS.ENTRY);
        const s = (o, n) => { let k = o; while (k < o + n && b[k]) k++; return latin(b.subarray(o, k)); };
        const w = o => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) | 0;
        return { name: s(0, 0x60), hover: s(0x60, 0x100), id: w(0x160), sprite: w(0x164), gold: w(0x168), rest: b.subarray(0x16c).every(x => !x) };
    };
    const offered = (t, kind) => [0, 1, 2, 3, 4, 5, 6, 7].filter(i => i < t.count && t.L.offers(i, kind));
    // HEAD, 4 plain values
    t = setup4(); picker(t, at(0, 0), 4); t.env.w16(at(0, 0), 2); owner(t, 0, 'Ann'); owner(t, 1, 'Bo');
    t.env.w32(A.current, 0);
    check(t.L.slot4(B4, 3) === 1, 'grid: 1');
    let heads = offered(t, 0);
    check(t.env.r32(GL.count) === 4 + heads.length, 'grid: the plain values and the rares offering it');
    check(latin(t.env.read(GL.title, 5)) === 'HEAD\0' && t.env.r32(GL.top) === 0 && (t.env.r32(GL.hovered) | 0) === -1, 'grid: title, top, nothing hovered');
    check(t.env.r32(GL.current) === 2 && t.env.r32(GL.kind) === 0 && t.env.r32(GL.ch) === 0 && t.env.r32(GL.shown) === 1, 'grid: current value, kind, character, shown');
    check(t.gcalls.join(' ') === `open(${0xb0b0})`, 'grid: opened on its builder');
    let e0 = entryOf(t, 0), e3 = entryOf(t, 3);
    check(e0.id === 0 && e0.name === plainName(0, 0, 0) && e0.sprite === cellOf(t, PN.SPRITES[0], 0) && !e0.gold && e0.rest, 'grid: HEAD 0');
    check(e3.id === 3 && e3.name === plainName(0, 0, 3) && e3.sprite === cellOf(t, PN.SPRITES[0], 6), 'grid: HEAD 3: cell 6');
    check(e3.sprite < 0 && e3.sprite === Math.trunc((6 * 32 - 0x1000 + 5) / 32), 'grid: a cell below the root: towards 0');
    const r0 = entryOf(t, 4);
    check(r0.id === BASE + heads[0] && r0.gold === 1, 'grid: a rare: its id, gold');
    check(r0.hover === '' && r0.sprite === div(10 * 0xe0 + 0x500000 - 0x600000 - 0x40), 'grid: HEAD rare sharing the face: the face sprite, no hover text');
    // HAT: plain 2v - 2; rares' hover text
    t = setup4(); picker(t, at(0, 2), 3); owner(t, 0, 'Ann');
    t.L.slot4(B4, 3);
    const hats = offered(t, 2);
    check(entryOf(t, 0).name === 'NO HAT' && entryOf(t, 0).sprite === 0, 'grid: HAT 0: none, no sprite');
    check(entryOf(t, 2).sprite === cellOf(t, PN.SPRITES[2], 2) && entryOf(t, 2).name === plainName(0, 2, 1), 'grid: HAT 2: cell 2, the table\'s 1');
    if (hats.includes(0)) {
        const r = entryOf(t, 3 + hats.indexOf(0));
        check(r.hover === PN.FACE_TEXT && r.name === up(`Ann's ${PN.SPECIALS[0][0][10] || 'HAT'}`), 'grid: a rare sharing the face: the hover text');
    }
    // HAIR: a rare's own part
    // (entry 5: no special, a hair of its own)
    t = setup4(); picker(t, at(0, 1), 1); owner(t, 5, 'Cy'); entry(t.table, 5, { 0xc6: 12 });
    t.L.slot4(B4, 3);
    const hairs = offered(t, 1);
    check(hairs.includes(5), 'grid: entry 5 offers HAIR');
    let r = entryOf(t, 1 + hairs.indexOf(5));
    check(r.name === up(`Cy's ${PN.NAMES[0][1][11] || 'HAIR'}`), 'grid: HAIR rare: its own hair');
    check(r.hover === '' && r.sprite === div((12 << 6) - 0x40 + t.env.r32(PN.SPRITES[1]) - 0x600000), 'grid: HAIR rare: its part\'s cell (64 v - 64)');
    // TOP: plain 20 v + 3 + 5 (+0xbc & 3); a rare's body sprite
    t = setup4(); picker(t, at(0, 5), 3); t.env.w16(0x100000 + 0xbc, 6);
    t.L.slot4(B4, 3);
    check(entryOf(t, 0).sprite === cellOf(t, PN.SPRITES[5], 10 + 3) && entryOf(t, 2).sprite === cellOf(t, PN.SPRITES[5], 40 + 3 + 10), 'grid: TOP plain cells');
    const tops = offered(t, 5);
    r = entryOf(t, 3 + tops.indexOf(0));
    check(tops.includes(0) && r.sprite === div(((20 * 7 - 4) << 5) + 0x500000 - 0x600000), 'grid: TOP rare: the body sheet, row -4');
    t = setup4(); picker(t, at(0, 6), 1); t.L.slot4(B4, 3);
    const bots = offered(t, 6);
    if (bots.includes(1)) check(entryOf(t, 1 + bots.indexOf(1)).sprite === div(((2 * 7 - 7) << 5) + 0x600000 + (3 << 5) - 0x600000), 'grid: BOTTOMS rare, large: the large sheet\'s row, -7');
    // a large character: the large tables
    t = setup4(); picker(t, at(0, 0), 2); t.env.w16(0x100000 + 0x94, 1); t.L.slot4(B4, 3);
    check(entryOf(t, 1).name === plainName(1, 0, 1) && entryOf(t, 1).sprite === cellOf(t, PN.SPRITES[7], 2), 'grid: a large body: its names and sheet');
    t = setup4(); picker(t, at(0, 4), 2); t.env.w16(0x100000 + 0x94, 1); t.L.slot4(B4, 3);
    check(PN.SPRITES[7 + 4] === 0 && entryOf(t, 1).sprite === 0, 'grid: no sheet (a large BEARD): no sprite');
    // no arrow before the label: the rares only
    t = setup4(); t.env.w32(0x6ca300 + 0x110, at(0, 0)); t.env.w32(0x6ca300 - 0x54, 5);
    t.L.slot4(0x6ca300, 3);
    check(t.env.r32(GL.count) === heads.length && entryOf(t, 0).id === BASE + heads[0], 'grid: the first widget: no plain values');
    // the grid's limit
    t = setup4(); picker(t, at(0, 0), 2000); t.L.slot4(B4, 3);
    check(t.env.r32(GL.count) === 0x400 && entryOf(t, 0x3ff).id === 0x3ff, 'grid: 0x400 entries at most');
    // nothing collected: plain values only, still opened
    t = setup4(); t.count = 0; picker(t, at(0, 3), 2); t.L.slot4(B4, 3);
    check(t.env.r32(GL.count) === 2 && t.gcalls.length === 1, 'grid: no rares');
}

console.log(`rare rewards: ${checks} checks passed`);
