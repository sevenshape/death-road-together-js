'use strict';
// The recruit words' pure parts (frida/src/modules/recruit.js, step 41) under plain Node:
// `node tests/recruit.test.js`. A rare's description, the queue file, %+.2f and the text buffer's limit.
// Whether they match the feature pack's DLL is checked in the game (the A/B check; DRTC_TEST_RECRUIT).
const assert = require('assert');
const R = require('../frida/src/modules/recruit');
const { ENTRY } = require('../frida/src/modules/rare-collection');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const bytes = s => Array.from(s, c => c.charCodeAt(0));

// ---- %+.2f ----
check(R.fixed2(0.5) === '+0.50' && R.fixed2(-1.25) === '-1.25' && R.fixed2(0.125) === '+0.12' && R.fixed2(0.375) === '+0.38', 'signs and ties to even');
check(R.fixed2(Math.fround(0.1)) === '+0.10' && R.fixed2(-0.001) === '-0.00', 'ordinary rounding');

// ---- the text buffer ----
const t = new R.Text();
t.add('x'.repeat(R.TEXT_CAP - 10)); t.add('y'.repeat(20));
check(t.s.length === R.TEXT_CAP - 1, 'cut at 0x95f');
t.add('z');
check(t.s.length === R.TEXT_CAP - 1, 'nothing once full');

// ---- the queue file ----
const raw = new Uint8Array(0x50); raw.set(bytes('Mechanic'), 0); raw.set(bytes('Paranoid'), 0x28);
const file = R.serializeNext(raw);
check(file.length === 0x60 && String.fromCharCode(...file.subarray(0, 4)) === 'DRCN' && file[4] === 1 && file[8] === 2, 'header');
const got = R.parseNext(file);
check(got && got[0] === 'Mechanic' && got[1] === 'Paranoid', 'read back');
const bad = file.slice(); bad[20] ^= 1; check(R.parseNext(bad) === null, 'hash');
check(R.parseNext(file.slice(0, 0x5f)) === null, 'short');

// ---- a rare's description ----
const e = new Uint8Array(ENTRY);
const put = (o, s) => e.set(bytes(s), o);
const put32 = (o, v) => { for (let i = 0; i < 4; i++) e[o + i] = (v >>> (8 * i)) & 0xff; };
put(0x2e0, 'Wrestler'); put(0x310, 'Wrestler Training'); put(0x338, 'Wrestler Nature');
for (let i = 0; i < 13; i++) e[0x1c9 + i] = i - 2 & 0xff;
e[0x1d5] = 7; e[0x1e3 + 9] = 2; e[0x1e3 + 11] = 0xff; e[0x1d6] = 0xfd;
// (the DLL reads the health from the 13th stat's byte, +0x1d5: Vitality shows the same 7)
new DataView(e.buffer).setFloat32(0x1f0, 0.25, true);
e[0x2ac] = 2; put32(0x2a8, 5); put32(0x2b0, 3); put32(0x2b4, 9); put32(0x2b8, 1); put32(0x2b0 + 12, 0); put32(0x2b4 + 12, 0x500);
put32(0x1f8, 1 | 4); put32(0x204, 0x1000);
e[0xd2] = 25; // the Last Bodybuilder's line
put(0x360, "events{ ' wrestler-main-events }");
const weapon = id => (id === 9 ? { name: 'Bat', unbreakable: true } : id === 5 ? { name: '', unbreakable: false } : null);
const perk = R.describeRare(e, 0, weapon);
check(perk.startsWith('Unlocked from Wrestler.\n\nCombat stats on application:\nMedical 4, Mechanical 5, Shooting 6,\nStrength 7, Dexterity 8, Fitness 9, Vitality 7.\n'), 'perk stats');
check(perk.includes('Sets current health to 7.\nStat bonuses: Strength +2, Fitness -1.\nCaptured status adjustments: Morale -3.\nMovement speed modifier: +0.25.\n\n'), 'health, bonuses, speed');
check(perk.includes('Weapon slots: 2.\nUnarmed attack: Unnamed weapon.\nStarting gear: Bat x3 (can\'t drop) (unbreakable), unknown weapon.\n'), 'weapons');
check(perk.includes("\nSick: -2 Morale, -1 Fitness.\nTired: -3 Fitness, Strength and Shooting.\nCan't shoot normally.\n"), 'flags');
check(perk.includes('\nThe Last Bodybuilder can leave the team and take carried gear at low morale.\n'), 'its ability');
check(perk.endsWith("\nSpecial behavior:\nAI grabs a nearby zombie at 55 fatigue or less and throws a zombie it is already carrying. Calls out a wrestling move on a zombie throw, or 'Foreign Object!' on an item throw.\n"), 'its event word');
const trait = R.describeRare(e, 1, weapon);
check(trait.startsWith('Unlocked from Wrestler.\n\nPersonality on application:\nMorale -2, Attitude -1, Composure 0,\nCharm 1, Wits 2, Loyalty 3.\n'), 'trait stats');
check(!trait.includes('Weapon slots'), 'a trait has no combat part');
put(0x360, "' someone-else-events");
check(R.describeRare(e, 1, weapon).endsWith("\nUses Wrestler's scripted character events when available.\n"), 'an unknown event word');
put(0x360, "' beepasdad" + '\0'.repeat(30));
check(R.describeRare(e, 1, weapon).endsWith('Loyalty 3.\n'), 'a known word with nothing to say');
e.fill(0, 0x360, 0x560);
check(R.describeRare(e, 1, weapon).endsWith('\nNo separate scripted ability on this trait.\n'), 'no event word');
e[0x2ac] = 0;
check(R.describeRare(e, 0, weapon).includes('Weapon slots: 0.\nUnarmed attack: Unnamed weapon.\nStarting gear: none.\n'), 'no slots');

console.log(`recruit: ${checks} checks passed`);
