'use strict';
// The feature pack's .drmod put in by JS on the stock exe (frida/src/drmod.js, step 47): reading the pack's
// exe and what differs, under plain Node: `node tests/drmod.test.js`. Putting it in is checked in the game
// (DRTC_TEST_DRMOD_FROM, A/B against the pack's exe).
const assert = require('assert');
const D = require('../frida/src/drmod');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };

// a small PE: the headers, then each section's raw bytes
function pe(list) {
    const head = 0x200, table = 0x40 + 24 + 0xe0;
    let raw = head;
    const placed = list.map(s => { const r = raw; raw += s.bytes.length; return { ...s, raw: r }; });
    const b = new Uint8Array(raw);
    const w16 = (o, v) => { b[o] = v & 0xff; b[o + 1] = (v >> 8) & 0xff; };
    const w32 = (o, v) => { w16(o, v & 0xffff); w16(o + 2, (v >>> 16) & 0xffff); };
    b[0] = 0x4d; b[1] = 0x5a; w32(0x3c, 0x40); w32(0x40, 0x4550);
    w16(0x40 + 6, list.length); w16(0x40 + 20, 0xe0);
    placed.forEach((s, i) => {
        const o = table + 40 * i;
        for (let k = 0; k < s.name.length; k++) b[o + k] = s.name.charCodeAt(k);
        w32(o + 8, s.vsize ?? s.bytes.length); w32(o + 12, s.va); w32(o + 16, s.bytes.length); w32(o + 20, s.raw);
        b.set(s.bytes, s.raw);
    });
    return b;
}

// ---- the differing runs ----
const a = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const runs = (x) => D.diffRuns(a, new Uint8Array(x)).map(r => r.join('-')).join(' ');
check(runs([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) === '', 'equal: none');
check(runs([0, 9, 2, 3, 4, 5, 6, 7, 8, 9]) === '1-2', 'one byte');
check(runs([0, 9, 9, 3, 4, 5, 6, 7, 8, 9]) === '1-3', 'two together');
check(runs([0, 9, 2, 9, 4, 5, 6, 7, 8, 9]) === '1-4', 'one equal byte between: joined');
check(runs([0, 9, 2, 3, 9, 5, 6, 7, 8, 9]) === '1-2 4-5', 'two apart: two runs');
check(runs([0, 1, 2, 3, 4, 5, 6, 7, 8, 0]) === '9-10', 'at the end');

// ---- the sections ----
const text = new Uint8Array(64).map((_, i) => i);
const section = new Uint8Array(32).fill(0xcc);
const packText = text.slice(); packText[3] = 0xe9; packText[4] = 0x11; packText[40] = 0x77;
const pack = pe([{ name: '.text', va: 0x1000, bytes: packText }, { name: '.drmod', va: D.DRMOD - 0x400000, bytes: section, vsize: 30 }]);
const s = D.sections(pack);
check(s['.text'].va === 0x1000 && s['.text'].rsize === 64 && s['.drmod'].vsize === 30, 'sections read');
let threw = false; try { D.sections(new Uint8Array(64)); } catch (e) { threw = true; }
check(threw, 'not an exe: refused');

// ---- the plan ----
const p = D.plan(pack, text);
check(p.text.length === 2 && p.text[0].at === 0x401003 && p.text[0].bytes.join() === '233,17' && p.text[1].at === 0x401028, 'the .text runs, at their addresses');
check(p.total === 3 && p.size === 30 && p.section.length === 30 && p.section[0] === 0xcc, 'the section: its virtual size');
threw = false; try { D.plan(pack, text.subarray(0, 60)); } catch (e) { threw = true; }
check(threw, 'a .text of another size: refused');
threw = false; try { D.plan(pe([{ name: '.text', va: 0x1000, bytes: packText }]), text); } catch (e) { threw = true; }
check(threw, 'no .drmod: refused');
threw = false; try { D.plan(pe([{ name: '.text', va: 0x1000, bytes: packText }, { name: '.drmod', va: 0x1000000, bytes: section }]), text); } catch (e) { threw = true; }
check(threw, '.drmod elsewhere: refused');
const far = new Uint8Array(6000), farPack = far.map((_, i) => (i % 2 ? 1 : 0));
threw = false; try { D.plan(pe([{ name: '.text', va: 0x1000, bytes: farPack }, { name: '.drmod', va: D.DRMOD - 0x400000, bytes: section }]), far); } catch (e) { threw = true; }
check(threw, 'too much differs: not the stock exe\'s pack');

console.log(`drmod: ${checks} checks passed`);
