'use strict';
// The rare-rewards feature's handlers, part 1 (frida/src/modules/rare-rewards.js) on a fake memory under plain
// Node: `node tests/rare-rewards.test.js`. Whether they match the DLL is checked in the game (the A/B check;
// DRTC_TEST_RARE_REWARDS=2); these cover the rules, the DLL's part table and the paths that check didn't reach
// (slot 8, the cosmetics QA flag, the collection shrinking under slot 5).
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

console.log(`rare rewards: ${checks} checks passed`);
