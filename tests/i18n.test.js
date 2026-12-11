'use strict';
// The script text's translation (src/modules/i18n.js's words, utils/build-i18n.js's blocks), under plain Node:
// `node tests/i18n.test.js`. Made-up text only (no game text, no translation).
const assert = require('assert');
const I = require('../src/modules/i18n');
const B = require('../utils/build-i18n');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const same = (a, b) => JSON.stringify(Array.from(a)) === JSON.stringify(Array.from(b));

// the mixed encoding: U+E0xx are single bytes, U+0000-U+00FF single bytes, the rest UTF-8
check(same(I.encodeMixed('AB'), [0x41, 0xf3, 0x42]), 'a colour code is its byte');
check(same(I.encodeMixed('汉'), Buffer.from('汉', 'utf8')), 'CJK as UTF-8');
check(same(I.encodeMixed('a😀'), Buffer.from('a😀', 'utf8')), 'beyond the BMP as UTF-8');
check(same(I.encodeMixed('é'), [0xe9]), 'U+00E9 as one byte (as the mod loader)');
for (const b of [[], [0x41], [0xf3, 0x41, 0xe6, 0xb1, 0x89, 0], [0x80, 0xff]])
    check(same(I.encodeMixed(I.decodeMixed(b)), b), `bytes round trip ${b}`);
check(I.decodeMixed([0x41, 0xf0]) === 'A', 'a byte above 0x7f decodes to U+E0xx');

// templates
check(I.format('{0} and {1}{X}', { 0: 'a', 1: 'b' }) === 'a and b{X}', 'unknown keys stay');
check(I.colorArgs().RED === '' && I.colorArgs().GLOW === '', 'colour words are U+E0F0 + their index');

// script paths and the setting
check(I.scriptKey('deathforth/blurb/blogic.df') === 'blurb/blogic.df', 'a script path');
check(I.scriptKey('./deathforth\\Mods\\Online.df') === 'mods/online.df', 'backslashes, ./ and case');
check(I.scriptKey('gfx/x.png') === null && I.scriptKey('') === null && I.scriptKey(null) === null, 'not a script');
check(I.languageOf(' ZH ') === 'zh' && I.languageOf('') === 'en' && I.languageOf('klingon') === 'en', 'the language setting');

// the words' state, as a block runs: id! strlit! arg! fmt id@
const dict = {
    'text-block.1': { strlits: ['Hello ', '!'], 'translated.strlits': ['你好 ', '！'], template: '{RED}{0}{WHITE}，你好！' },
    'choice.2': { strlits: ['Big House'], 'translated.strlits': ['大房子'] },
    'text-block.3': { strlits: ['untranslated'] },
};
const w = new I.Words(dict);
w.idPush('text-block.1');
check(same(w.strlit(0, 'Hello '), Buffer.from('你好 ', 'utf8')), 'a translated string');
check(w.strlit(5, 'x') === null, 'a string with no translation stays');
w.arg(0, 'Zo'); // (a UTF-8 name read as mixed text)
check(same(w.fmt(), [0xf3, 0x5a, 0x6f, 0xc3, 0xab, 0xf0, ...Buffer.from('，你好！', 'utf8')]), 'the template with the colour and the name');
check(w.ids.length === 0, 'fmt ends the block');
w.idPush('text-block.3');
check(w.strlit(0, 'untranslated') === null && w.fmt() === null, 'an entry without a translation changes nothing');
w.idPush('nope.9');
check(w.strlit(0, 's') === null, 'an unknown id changes nothing');
w.idPop();
// choice-card: the English of the label just translated
w.idPush('choice.2');
const label = w.strlit(0, 'Big House');
w.idPop();
check(w.source(label) === 'Big House', 'i18n.source gives the English back');
check(w.source(Buffer.from('other', 'utf8')) === null, 'other text has no source');
w.idPush('text-block.3'); w.strlit(0, 'untranslated'); w.idPop();
check(w.source(label) === null, 'an untranslated string forgets the last source');

// the builder's blocks: ids from the tokens (comments and trailing spaces don't count), words put in
const a = B.toTemplate('($ "Hello " .. pname .. "!" $)', 'text-block');
const b = B.toTemplate('($ "Hello "   .. pname .. "!"  // a comment\n $)', 'text-block');
check(a.id === b.id && /^text-block\.\d+$/.test(a.id), 'the id is the tokens\'');
check(a.id === `text-block.${B.md5hash64('($ "Hello " .. pname .. "!" $)')}`, 'the id is the MD5\'s top 64 bits');
check(a.template === 'Hello {0}!', `template ${a.template}`);
check(a.i18nTokens.join(' ') === '($ "Hello " 0 i18n.strlit! .. pname 0 i18n.arg! .. "!" 1 i18n.strlit! $)', `tokens ${a.i18nTokens.join(' ')}`);
const c = B.toTemplate('"RED" evaluate "x" text!', 'cyoa-text', false);
check(same(c.codeStrlitIndexes, [0]) && c.i18nTokens.includes('i18n.code-strlit!'), 'a string evaluate runs is kept');
check(B.toTemplate('"Big House" choice-card', 'choice', false).strlits[0] === 'Big House', 'a choice card\'s label');
check(B.stripLineComments('"^///^" // gone\nx \\ gone') === '"^///^" \nx ', 'comments go, strings stay');
check(B.CHOICE_CARD_STABLE.includes('dup i18n.source >r') && B.CHOICE_CARD_STABLE.replace(' i18n.source', '') === B.CHOICE_CARD, 'choice-card: only names from the source');

// reusing a translation: only where tokens and string layout still fit
const en = { 'x.1': { tokens: 't1', strlits: ['a', 'b'] }, 'x.2': { tokens: 't2', strlits: ['c'], 'code-strlits': [0] }, 'x.3': { tokens: 't3', strlits: ['d'] } };
const base = {
    'x.1': { tokens: 't1', strlits: ['a', 'b'], 'translated.strlits': ['甲', '乙'], template: 'T' },
    'old.2': { tokens: 't2', strlits: ['c'], 'translated.strlits': ['丙'] },
    'x.3': { tokens: 't3 changed', strlits: ['d'], 'translated.strlits': ['丁'] },
};
const r = B.reuse(base, en);
check(r.reused === 2, `reused ${r.reused}`);
check(same(r.out['x.1']['translated.strlits'], ['甲', '乙']) && r.out['x.1'].template === 'T', 'same id and tokens');
check(same(r.out['x.2']['translated.strlits'], ['c']), 'found by tokens; a code string stays as it is');
check(!r.out['x.3']['translated.strlits'], 'changed tokens: not reused');

// the menus: what has no translation yet, by its English, from the strings files
const menu = { 'm.1': { strlits: ['A', 'x'] }, 'm.2': { strlits: ['A'], 'translated.strlits': ['乙'] }, 'm.3': { strlits: ['A'], 'code-strlits': [0] }, 'n.1': { strlits: ['A'] } };
check(B.fillMenus(menu, ['m.1', 'm.2', 'm.3'], { A: '甲' }) === 1 && same(menu['m.1']['translated.strlits'], ['甲', 'x']) &&
    menu['m.2']['translated.strlits'][0] === '乙' && !menu['m.3']['translated.strlits'] && !menu['n.1']['translated.strlits'], 'menu blocks filled');
check(B.wrapLiterals('"A" topmsg "A" 0 i18n.strlit! "B" "A" find // "A"', new Set(['A'])) === '"A" i18n.text topmsg "A" 0 i18n.strlit! "B" "A" find // "A"', 'menu literals wrapped');

// the labels the code looks for, by their translation
check(same(I.scriptLabels({ a: { strlits: ['BACK'], 'translated.strlits': ['乙'] }, b: { strlits: ['Back'], 'translated.strlits': ['乙'] },
    c: { strlits: ['NEXT'], 'translated.strlits': ['NEXT'] }, d: { strlits: ['NEXT'] } }), [['乙', 'BACK']]), 'script labels');

// a translated event reaches the guests (vote-flow.js): whole UTF-8 characters, colour codes dropped as before
const V = require('../src/modules/vote-flow');
const z = s => new Uint8Array([...Buffer.from(s, 'utf8'), 0]);
check(Buffer.from(V.clean(new Uint8Array([0xf3, ...Buffer.from('Hi 你好\n'), 0xf0, 0x41, 0]), 99, 99)).toString() === 'Hi 你好\nA', 'clean keeps UTF-8, drops colour bytes');
check(V.clean(z('汉汉'), 6, 6).length === 3 && V.clean(z('汉汉'), 7, 7).length === 6, 'clean never cuts a character');
check(V.plain(z('你好')) && !V.plain(new Uint8Array([65, 127, 0])) && !V.plain(new Uint8Array([65, 0, 66])), 'plain takes UTF-8');
const ev = V.eventPackets({ id: 5, count: 1, members: 3, mode: 0, seconds: 15, scripted: 1, title: z('标题'),
    text: z('汉'.repeat(100)), choices: Array(8).fill(z('好')) });
const st = { prompt: null, lastRemote: 0, received: 0, body: '', labels: [] };
let shown = 0;
const got = [V.receiveEvent(st, V.Type.VoteOpen, ev.open, {}), ...ev.texts.map(t => V.receiveEvent(st, V.Type.VoteText, t, { display: () => shown++ }))];
check(ev.lines === 2 && got.every(Boolean) && shown === 1, 'a 300-byte text in two records, a character split between them');
check(Buffer.from(st.body, 'latin1').toString() === '汉'.repeat(100) && Buffer.from(st.labels[0], 'latin1').toString() === '好', 'the guest gets the bytes back');

console.log(`${checks} checks passed`);
