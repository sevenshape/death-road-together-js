'use strict';
// The cheats feature's words' pure parts (frida/src/modules/cheat-words.js, step 43) under plain Node:
// `node tests/cheat-words.test.js`. Holding the mission time, and the picker grid as the DLL keeps it.
// Whether they match the feature pack's DLL is checked in the game (the A/B check; DRTC_TEST_CHEAT_WORDS).
const assert = require('assert');
const W = require('../frida/src/modules/cheat-words');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const bytes = s => new Uint8Array(Array.from(s, c => c.charCodeAt(0)));
const str = (b, o, n) => { let s = ''; for (let i = 0; i < n && b[o + i]; i++) s += String.fromCharCode(b[o + i]); return s; };
const s32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);

// ---- dr-hold-mission-time ----
const h = { held: 0, saved: 0, aux: 5 };
check(W.holdMissionTime(h, 1, 1000) === 1000 && h.held === 1 && h.saved === 1000 && h.aux === 0, 'hold: kept where it is');
check(W.holdMissionTime(h, 1, 1600) === 1000 && h.saved === 1000, 'held again: put back');
check(W.holdMissionTime(h, 0, 1700) === 1700 && h.held === 0, 'let go: left as it is');
check(W.holdMissionTime(h, 0, 1800) === 1800, 'let go again');
check(W.holdMissionTime(h, 7, 2000) === 2000 && h.held === 1 && h.saved === 2000, 'any non-zero holds, from the new time');

// ---- the grid ----
const g = new W.Grid();
g.loot(5);
check(g.entries.length === 0, 'loot with no entry: nothing');
g.begin(bytes('x'.repeat(100)));
check(str(g.title, 0, 0x50) === 'x'.repeat(0x4f) && g.title[0x4f] === 0, 'title cut at 0x4f');
check(g.r264 === 0 && g.r268 === -1 && g.r270 === -1 && g.r274 === -1, 'begin resets the selection');
g.entry(42, bytes('n'.repeat(200)), bytes('h'.repeat(300)), 17, -1);
let e = g.entries[0];
check(str(e, W.G.name, 0x60).length === 0x5f && str(e, W.G.hover, 0x100).length === 0xff, 'name and hover text cut');
check(s32(e, W.G.id) === 42 && s32(e, W.G.sprite) === 17 && s32(e, W.G.gold) === -1, 'id, sprite, gold');
for (const s of [3, 0, 4, 5, 6, 7, 8, 9]) g.loot(s);
check([0, 1, 2, 3, 4, 5].map(k => s32(e, W.G.loot + 4 * k)).join() === '3,4,5,6,7,8', 'six loot icons, 0 skipped, the rest dropped');
for (let i = 1; i < W.GRID_MAX + 3; i++) g.entry(i, bytes('a'), bytes(''), 0, 0);
check(g.entries.length === W.GRID_MAX, 'at most 0x400 entries');
g.begin(bytes('again'));
check(g.entries.length === 0 && str(g.title, 0, 0x50) === 'again', 'begin empties it');
check(g.title[6] === 0x78 && g.title[0x4f] === 0, 'begin: the bytes after the new title NUL as the last one left them (snprintf)');
check(!g.shown && (g.open(), g.shown === 1), 'open');

console.log(`cheat words: ${checks} checks passed`);
