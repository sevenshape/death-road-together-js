'use strict';
// The cheats feature's handlers, part 1 (frida/src/modules/cheats.js) on a fake memory under plain Node:
// `node tests/cheats.test.js`. Whether they match the DLL is checked in the game (the A/B check;
// DRTC_TEST_CHEATS=1 / 2); these cover the rules, and the cases that check didn't reach.
const assert = require('assert');
const { CheatLogic, A, SNAP, APPLIED_LINE, nameBytes, cstrOf } = require('../frida/src/modules/cheats');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const REC = 0x138, CH = 0x100000, BEFORE = 0x110000, LISTS = [0x200000, 0x300000];

function setup() {
    const mem = new Map(), t = { mem, calls: [], collected: [], evals: [], logs: [], cleared: 0, queue: new Uint8Array(0x50), starting: 0, cheats: true,
        hold: { held: 0, saved: 0, aux: 0, snap: new Uint8Array(SNAP) }, snaps: [], lists: [{ recs: LISTS[0], count: 3 }, { recs: LISTS[1], count: 2 }] };
    const r8 = a => mem.get(a >>> 0) || 0;
    const env = {
        r8, r16: a => r8(a) | (r8(a + 1) << 8), r32: a => (r8(a) | (r8(a + 1) << 8) | (r8(a + 2) << 16) | (r8(a + 3) << 24)) >>> 0,
        w32: (a, v) => { for (let k = 0; k < 4; k++) mem.set((a + k) >>> 0, (v >>> (8 * k)) & 0xff); },
        read: (a, n) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = r8(a + k); return b; },
        write: (a, b) => b.forEach((x, k) => mem.set((a + k) >>> 0, x)),
        cstr: a => { let s = ''; for (let k = 0; r8(a + k); k++) s += String.fromCharCode(r8(a + k)); return s; },
        // the character slot: what was there before the original, the new one after
        charOf: () => (t.calls.length ? t.after : t.before),
        orig: (slot, args) => { t.calls.push({ slot, args }); if (t.during) t.during(); return 0x77; },
        collect: ch => t.collected.push(ch), ready: () => true, cheatsOn: () => t.cheats, starting: () => t.starting,
        queue: () => t.queue, lists: k => t.lists[k],
        clearQueue: () => { t.cleared++; t.queue.fill(0); }, evaluate: s => t.evals.push(s), log: l => t.logs.push(l),
        hold: () => t.hold, snapshot: s => { t.snaps.push(s); t.hold.snap = s; t.hold.aux = 1; },
    };
    t.env = env; t.L = new CheatLogic(env); t.before = BEFORE; t.after = CH;
    const str = (a, s) => env.write(a, [...Buffer.from(s, 'latin1'), 0]);
    ['Mechanic', 'Athlete', 'Rare Perk'].forEach((s, k) => str(LISTS[0] + k * REC, s));
    ['Nice', 'Rare Trait'].forEach((s, k) => str(LISTS[1] + k * REC, s));
    for (const [l, k] of [[0, 1], [0, 2], [1, 1]]) env.w32(LISTS[l] + k * REC + 0x134, 0x5000 + k); // apply words (Mechanic has none)
    // the new character: alive (kind 2, +0x14), its own perk / trait
    env.write(CH + 0xf, [2]); env.w32(CH + 0x14, 1); str(CH + 0x44, 'Own Perk xxxxxxxxxxxx'); str(CH + 0x6c, 'Own Trait');
    t.queueSet = (perk, trait) => { t.queue.fill(0); t.queue.set(Buffer.from(perk, 'latin1'), 0); t.queue.set(Buffer.from(trait, 'latin1'), 0x28); };
    return t;
}
const name = (t, a) => t.env.cstr(a);

// helpers
check(cstrOf(new Uint8Array([65, 66, 0, 67])) === 'AB' && cstrOf(new Uint8Array([65, 66])) === 'AB', 'cstrOf: to the NUL or the end');
check(nameBytes('x'.repeat(60)).length === 0x28 && nameBytes('x'.repeat(60))[0x27] === 0 && nameBytes('ab').length === 3, 'nameBytes: snprintf 0x28');

// slot 0: the original, the collect, then the queued perk / trait
{
    const t = setup();
    t.queueSet('Athlete', 'Rare Trait');
    const r = t.L.slot0(3, 9);
    check(r === 0x77 && t.calls.length === 1 && t.calls[0].args.join() === '3,9', 'slot 0: the original, its answer');
    check(t.collected.join() === `${CH}`, 'slot 0: the collect on the character after');
    check(name(t, CH + 0x44) === 'Athlete' && name(t, CH + 0x6c) === 'Rare Trait', 'slot 0: both applied');
    check(t.cleared === 1 && t.evals.join() === '3 #c 3 dr-next-recruit-apply' && t.logs.join() === APPLIED_LINE, 'slot 0: cleared, evaluated (3), logged');
    // only what is queued, the rest of the field untouched (snprintf)
    const t2 = setup();
    t2.queueSet('Athlete', '');
    t2.L.slot0(1, 0);
    check(name(t2, CH + 0x44) === 'Athlete' && t2.env.r8(CH + 0x44 + 8) === 'Own Perk xxxxxxxxxxxx'.charCodeAt(8) && name(t2, CH + 0x6c) === 'Own Trait', 'slot 0: the perk only (bytes after its NUL kept)');
    check(t2.evals.join() === '1 #c 1 dr-next-recruit-apply', 'slot 0: perk: 1');
    const t3 = setup();
    t3.queueSet('', 'Rare Trait');
    t3.L.slot0(2, 0);
    check(t3.evals.join() === '2 #c 2 dr-next-recruit-apply' && name(t3, CH + 0x44) === 'Own Perk xxxxxxxxxxxx', 'slot 0: trait: 2');
    // a perk without an apply word: not applied; with a trait that is, still cleared (the DLL's flow)
    const t4 = setup();
    t4.queueSet('Mechanic', 'Rare Trait');
    t4.L.slot0(0, 0);
    check(name(t4, CH + 0x44) === 'Own Perk xxxxxxxxxxxx' && t4.evals.join() === '0 #c 2 dr-next-recruit-apply' && t4.cleared === 1, 'slot 0: a perk without an apply word: only the trait');
    const t5 = setup();
    t5.queueSet('Mechanic', 'Nice');
    t5.L.slot0(0, 0);
    check(!t5.cleared && !t5.evals.length && !t5.logs.length && t5.queue[0] === 'M'.charCodeAt(0), 'slot 0: nothing applied: the queue kept');
    const t6 = setup();
    t6.queueSet('Nobody', 'Nothing');
    t6.L.slot0(0, 0);
    check(!t6.cleared && t6.L.paths['0 nothing applied'] === 1, 'slot 0: names not in the lists: nothing');
    const t7 = setup();
    t7.L.slot0(0, 0);
    check(!t7.cleared && !t7.evals.length, 'slot 0: nothing queued: nothing');
    // a perk name of 0x28 bytes runs into the trait's (strcmp on the DLL's 0x50 bytes)
    const t8 = setup();
    t8.queue.set(Buffer.from('A'.repeat(0x28), 'latin1'), 0); t8.queue.set(Buffer.from('thlete', 'latin1'), 0x28);
    t8.L.slot0(0, 0);
    check(!t8.cleared, 'slot 0: a perk name without its NUL is read on into the trait\'s');
}
// slot 0: the gates
{
    const gate = (what, f) => { const t = setup(); t.queueSet('Athlete', 'Rare Trait'); f(t); t.L.slot0(5, 0); check(!t.cleared && !t.evals.length && t.calls.length === 1, `slot 0: ${what}: no guarantee`); return t; };
    let t = gate('the cheats feature off', t => { t.cheats = false; });
    check(t.collected.length === 1, 'slot 0: the cheats feature off: the collect still');
    gate('a starting party being made', t => { t.starting = 1; });
    gate('the character was there before', t => { t.env.write(BEFORE + 0xf, [2]); t.env.w32(BEFORE + 0x14, 1); });
    gate('not alive after', t => { t.env.w32(CH + 0x14, 0); });
    gate('not a party character after (+0xf)', t => { t.env.write(CH + 0xf, [1]); });
    gate('+0x96 set', t => { t.env.write(CH + 0x96, [0, 1]); });
    t = gate('no character after', t => { t.after = 0; });
    check(!t.collected.length, 'slot 0: no character: no collect');
    // there before but not alive: new
    const t2 = setup(); t2.queueSet('Athlete', ''); t2.env.write(BEFORE + 0xf, [2]);
    t2.L.slot0(5, 0);
    check(t2.cleared === 1, 'slot 0: there before, not alive: a new recruit');
    const t3 = setup(); t3.queueSet('Athlete', ''); t3.before = 0;
    t3.L.slot0(5, 0);
    check(t3.cleared === 1, 'slot 0: nothing there before: a new recruit');
    const t4 = setup(); t4.queueSet('Athlete', ''); t4.lists = [null, null];
    t4.L.slot0(5, 0);
    check(!t4.cleared, 'slot 0: no lists: nothing');
}

// slot 20: the mission time held
{
    const block = [1, 2, 3, 4], dbl = Array.from({ length: 48 }, (_, k) => k + 10);
    const live = t => { t.env.write(A.block, block); t.env.write(A.doubles, dbl); t.env.w32(A.time, 5000); };
    let t = setup(); live(t);
    check(t.L.slot20() === 0x77 && t.calls.length === 1 && !t.snaps.length && t.env.r32(A.time) === 5000, 'slot 20: not held: the original');
    t = setup(); live(t); t.hold = { held: 1, saved: 1234, aux: 0, snap: new Uint8Array(SNAP) };
    t.during = () => { check(t.env.r32(A.time) === 1234, 'slot 20: held: the time put back before the original'); };
    check(t.L.slot20() === 0x77 && t.calls.length === 1, 'slot 20: held, no snapshot yet: the original');
    check(t.snaps.length === 1 && Array.from(t.snaps[0]).join() === [...block, ...dbl].join() && t.hold.aux === 1, 'slot 20: then the snapshot taken');
    // the next step: put back instead of the original
    t.calls.length = 0; t.during = null;
    t.env.write(A.block, [9, 9, 9, 9]); t.env.write(A.doubles, new Array(48).fill(7)); t.env.w32(A.time, 9999);
    const r = t.L.slot20();
    check(!t.calls.length && r === 0x04030201, 'slot 20: held: no original; the answer the snapshot\'s first word');
    check(t.env.r32(A.time) === 1234 && Array.from(t.env.read(A.block, 4)).join() === block.join() && Array.from(t.env.read(A.doubles, 48)).join() === dbl.join(), 'slot 20: the time and the snapshot put back');
    check(t.env.r32(A.block + 4) === 0, 'slot 20: 0x9d62cc untouched');
    t = setup(); live(t); t.hold = { held: 0, saved: 1, aux: 1, snap: new Uint8Array(SNAP) };
    t.L.slot20();
    check(t.calls.length === 1 && t.env.r32(A.time) === 5000 && !t.snaps.length, 'slot 20: let go (a snapshot left): the original, nothing taken');
}

console.log(`cheats: ${checks} checks passed`);
