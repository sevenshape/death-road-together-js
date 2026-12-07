'use strict';
// The feature pack's QA file runner, log lines and test words' values (frida/src/modules/qa-words.js,
// step 44) under plain Node: `node tests/qa-words.test.js`. Whether they match the DLL is checked in the game
// (the A/B check; DRTC_TEST_QA_WORDS, DRTC_RARE_QA_FILE).
const assert = require('assert');
const Q = require('../frida/src/modules/qa-words');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };

// ---- the QA file ----
const file = new Uint8Array(Q.QA_LIMIT + 50).fill(0x41);
check(Q.qaText(file).length === Q.QA_LIMIT, 'at most 0x4e1f bytes');
file[10] = 0;
check(Q.qaText(file).length === 10, 'up to a NUL');
check(Q.qaText(new Uint8Array([0x31, 0x0d, 0x0a, 0x32])).length === 4, 'read as bytes ("rb"): CRLF kept');
check(Q.qaText(new Uint8Array(0)).length === 0, 'empty');

// ---- the log ----
check(Q.logLine('Unlocked X: A / B') === 'Unlocked X: A / B\r\n', 'text-mode "%s\\n": CRLF');
check(Q.readyLine(3, 35, 36) === 'Collection ready: 3 rare characters, 35 perks, 36 traits', 'the startup line');

// ---- the words' values ----
const t = 0x1_2345_6789n;
check(Q.values(Q.SPEC['dr-qa-title-extra'], 0, t).join() === [1, 0x23456789, 1].join(), 'title-extra: the time (high, low), the flag');
check(Q.values(Q.SPEC['dr-qa-arm-gameplay'], 0, t).join() === [1, 1, 0x23456789].join(), 'arm-gameplay: the flag, the time');
check(Q.values(Q.SPEC['dr-qa-mouse-aim'], 9, t).join() === [9, 0x23456789, 1].join(), 'mouse-aim: n, the time, the flag');
check(Q.values(Q.SPEC['dr-qa-display'], -2, t).join() === [-2, 1].join(), 'display: n, the flag');
check(Q.SPEC['dr-title-test-cars'].pushes === 120 && Q.SPEC['dr-mouse-arm-test'].pushes === 1, 'what they leave');

console.log(`qa words: ${checks} checks passed`);
