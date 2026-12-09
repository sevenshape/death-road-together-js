'use strict';
// UTF-8 for drawn text (src/utf8.js: Steam names on the lobby cards and in the script's labels), under plain
// Node: `node tests/utf8.test.js`.
const assert = require('assert');
const U = require('../src/utf8');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const same = (a, b) => JSON.stringify(Array.from(a)) === JSON.stringify(Array.from(b));

// round trips, against Node's own codec
for (const s of ['', 'Tester 2', '玩家二号', 'Ölçü', 'Привет', 'a😀b', 'ｶﾀｶﾅ', '\u0080߿ࠀ￿'])
    check(same(U.encode(s), Buffer.from(s, 'utf8')) && U.decode(Buffer.from(s, 'utf8')) === s, `round trip ${JSON.stringify(s)}`);
check(U.decode([0x41, 0, 0x42]) === 'A', 'stops at 0');
// invalid input (overlong, surrogates, beyond U+10FFFF, cut, stray): U+FFFD for each byte that starts nothing valid
for (const b of [[0xc0, 0x80], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80], [0xf5, 0x80], [0xe4, 0xb8], [0x80], [0xf4, 0x90, 0x80, 0x80], [0xe4, 0x41]])
    check(U.decode(b).includes('�'), `invalid ${b}`);
check(U.decode([0xe4, 0xb8, 0x41]) === '��A', 'a cut character, then ASCII');
for (let i = 0; i < 20000; i++) {
    const b = Array.from({ length: 1 + (i % 9) }, () => (Math.random() * 256) | 0);
    const s = U.decode(b);
    check(same(U.encode(s.replace(/�/g, '?')), Buffer.from(s.replace(/�/g, '?'), 'utf8')), 'random bytes decode to valid text');
}
check(same(U.encode('\ud800'), [63]), 'a lone surrogate is ?');

// fit: a byte budget, never half a character
check(same(U.fit('ab玩家', 4), [0x61, 0x62]), '3-byte character cut whole');
check(same(U.fit('ab玩家', 5), Buffer.from('ab玩')), 'fits exactly');
check(same(U.fit('Tester 2', 47), Buffer.from('Tester 2')), 'ASCII unchanged');
for (let n = 0; n < 40; n++) {
    const b = U.fit('玩家Ölçü😀x'.repeat(3), n);
    check(b.length <= n && U.decode(b) === Buffer.from(b).toString('utf8') && !U.decode(b).includes('�'), `fit ${n}`);
}

// drawable: what a label can show
check(U.drawable('玩家 "x" \\ $5', '"\\$') === '玩家 ?x? ? ?5', 'listed characters');
check(U.drawable('a\u0001b\u007f\u0085c') === 'a?b??c', 'control characters');
check(U.drawable('a😀b�') === 'a?b??', 'beyond the plane, private use, U+FFFD');
check(U.drawable('Привет 玩家') === 'Привет 玩家', 'the plane stays');

// charAt: as unicode-text.js's C reads a character (its byte count, and what it draws)
const at = (s, i = 0, len) => U.charAt(Buffer.from(s, 'utf8'), i, len);
check(JSON.stringify(at('玩')) === '{"n":3,"kind":1,"cp":29609}', 'a character of the plane');
check(at('ë').n === 2 && at('ë').kind === 1 && at('A').n === 1 && at('A').kind === 0, 'two bytes, one byte');
check(at('😀').n === 4 && at('😀').kind === 2, 'beyond the plane');
check(at('').n === 3 && at('').kind === 0, 'private use: bytes as they are');
check(at('玩', 0, 2).n === 1 && at('玩', 0, 2).kind === 0, 'a character cut by the length');
check(U.advance(0x41) === 5 && U.advance(0x4e00) === 8 && U.advance(0xff76) === 5, 'advances');
for (const s of ['玩家', 'Zoë·', 'Привет'])
    for (let i = 0, b = Buffer.from(s, 'utf8'); i < b.length; i += U.charAt(b, i).n) check(U.charAt(b, i).kind === (b[i] >= 0x80 ? 1 : 0), `walks ${s}`);

// main-menu.js's scroll never starts inside a character (w.mid)
const { scrollPlan } = (() => { try { return require('../src/modules/main-menu'); } catch (e) { return {}; } })();
if (scrollPlan) {
    const w = [0, 8, 8, 8, 16, 16, 16, 21]; w.mid = [false, true, true, false, true, true, false, false];
    for (let t = 0; t < 3000; t += 7) { const p = scrollPlan(w, 7, t, 10, 0, 1); check(!w.mid[p.first] && !w.mid[p.last], `scroll at ${t} ms`); }
}

console.log(`PASS: ${checks} UTF-8 checks`);
