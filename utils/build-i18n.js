#!/usr/bin/env node
'use strict';
// Makes the translatable copy of the game's scripts that src/modules/i18n.js loads (language=zh in online-ui.ini).
//
// Ported from sevenshape/dr2c-mod-loader's utils/build-df.js (https://github.com/sevenshape/dr2c-mod-loader, at
// e476cad): the same text-block search, ids (the type and the top 64 bits of the MD5 of the block's tokens) and
// i18n.* words, so its translation (assets/dr2c/i18n/zh.json) can be reused. What differs here:
//   - the source is the online game's scripts (<game>\Online Mod\GameCache\deathforth: the feature pack's and
//     the online edits in), so blocks those edits changed get new ids and stay English until translated;
//   - the output stays outside this repo (its Chinese, i18n/, is the mod loader's): <game>\Online Mod\i18n,
//     with manifest.json (each source script's SHA-256: the game uses a translated script only while its source
//     is unchanged);
//   - perk and trait names (their identities, which saves and the online protocol carry) stay English: no --lang;
//   - choice-card: names its word from the English text (i18n.source), so saved decks keep their names in any
//     language (the mod loader's stable choice-card names don't match an English player's).
//
//   node utils/build-i18n.js [-t <game folder>] [--zh <zh.json>] [--strings <folder>] [--source <deathforth>] [--output <dir>]
//   (npm run build:i18n)
//
// Writes <output>\deathforth\... (only the scripts with text found), en.json (the source strings), zh.json (the
// translation of --zh, this repo's i18n/zh.json by default, where an entry's tokens and string layout still match, else the source
// strings), <language>.strings.json (those of --strings, i18n/ by default: the strings for the game's own text, its C code's,
// one file per language but English), data.json (each block: where it came from and what it became) and
// manifest.json.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Command } = require('commander');
const XRegExp = require('xregexp');

const program = new Command();
program
    .description('Makes the translatable copy of the online game\'s scripts (outside this repo)')
    .option('-t, --target <folder>', 'the game folder (default: Death Road to Canada in Steam)')
    .option('--source <directory>', 'the scripts to instrument (default: <game>\\Online Mod\\GameCache\\deathforth)')
    .option('--output <directory>', 'where to write (default: <game>\\Online Mod\\i18n)')
    .option('--zh <file>', 'the Chinese translation (default: this repo\'s i18n/zh.json)', path.join(__dirname, '..', 'i18n', 'zh.json'))
    .option('--strings <folder>', 'a folder with the game\'s own (C) strings, <language>.strings.json (default: this repo\'s i18n)', path.join(__dirname, '..', 'i18n'))
    .parse(process.argv);
const args = program.opts();

// a skipped block of text, by file
const SKIP_FILES = new Set(['boot-end.df', 'cyoa.df', 'locals.df']);

function md5hash64(text) {
    const hex = crypto.createHash('md5').update(text, 'utf8').digest('hex');
    return BigInt('0x' + hex.slice(0, 16));
}
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

// string literals or runs of non-space
function tokenize(src) {
    return src.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? [];
}

// DeathForth's // and \ line comments, never inside a string
function stripLineComments(src) {
    let result = '';
    let inString = false;
    let escaped = false;
    for (let index = 0; index < src.length; index++) {
        const ch = src[index];
        if (inString) {
            result += ch;
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') { inString = true; result += ch; continue; }
        if ((ch === '/' && src[index + 1] === '/') || ch === '\\') {
            while (index < src.length && src[index] !== '\n') index++;
            if (index < src.length) result += '\n';
            continue;
        }
        result += ch;
    }
    return result;
}

const COLOR_NAMES = ['WHITE', 'BLUE', 'GREEN', 'RED', 'PURPLE', 'SKULL', 'FLICKER', 'TOGGLE', 'RAINBOW', 'FLASHY', 'BLINKY', 'BOUNCY', 'BOUNCY_OFF', 'ROLLCLR', 'BRIGHTER', 'GLOW'];

// A block's tokens with the i18n words put in, its id, its strings and (argInsert) its template: the text
// with {n} for what the script puts in at run time and {RED} etc. for the colour words.
function toTemplate(src, type, argInsert = true) {
    let strCount = 0;
    let varCount = 0;
    const stack = [];
    const strlits = [];
    const codeStrlitIndexes = []; // strings that are script source (evaluate): never translated
    src = stripLineComments(src).replace(/[ \t]+$/gm, '');
    const tokens = tokenize(src);
    const i18nTokens = [...tokens];
    let i18nTokensOffset = 0;
    const id = type + '.' + md5hash64(tokens.join(' '));

    for (let index = 0; index < tokens.length; index++) {
        function i18nArgPush() {
            stack.push(`{${varCount}}`);
            i18nTokens.splice(index + i18nTokensOffset++, 0, `${varCount++}`);
            i18nTokens.splice(index + i18nTokensOffset++, 0, 'i18n.arg!');
        }
        const join = () => {
            if (stack.length === 0) { stack.push(''); i18nArgPush(); }
            if (stack.length === 1) i18nArgPush();
            const a = stack.splice(stack.length - 2, 2);
            stack.push(a[0] + a[1]);
        };
        const STACK_OPS = {
            '($': { arity: 0, fn: () => stack.push('') },
            '$)': { arity: 2, fn: join },
            '..': { arity: 2, fn: join },
            'if': {
                arity: 0, fn: () => {
                    // (`then;` too; an incomplete block has none: refuse it rather than run off the end)
                    const thenIndex = tokens.findIndex((token, i) => i > index && (token === 'then' || token === 'then;'));
                    if (thenIndex === -1) throw new Error(`Unclosed if expression in ${type} candidate; refusing to instrument this block.`);
                    index = thenIndex;
                }
            },
        };
        STACK_OPS['weegeetm'] = STACK_OPS['..'];
        STACK_OPS['choice('] = STACK_OPS['($'];
        STACK_OPS[')choice'] = STACK_OPS['$)'];
        for (const name of COLOR_NAMES) STACK_OPS[name] = { arity: 0, fn: () => stack.push(`{${name}}`) };
        // the bold words (base.df: rbold ($ RED .. swap .. WHITE $) ; ...)
        for (const [word, color] of [['rbold', 'RED'], ['rainbold', 'RAINBOW'], ['pbold', 'PURPLE'], ['bbold', 'BLUE'], ['fbold', 'SKULL']])
            STACK_OPS[word] = { arity: 1, fn: () => stack.push(`{${color}}${stack.pop()}{WHITE}`) };

        const tok = tokens[index];
        if (tok.startsWith('"')) {
            if (tok.length < 2 || !tok.endsWith('"')) throw new Error(`Unterminated string literal in candidate block: ${JSON.stringify(tok)}`);
            const strlit = tok.slice(1, -1);
            stack.push(strlit);
            // a string `evaluate` runs is script source (RED, not 红色): its slot is kept, never translated
            if (tokens[index + 1]?.toLocaleLowerCase('en-US') === 'evaluate') {
                i18nTokens.splice(index + 1 + i18nTokensOffset++, 0, 'i18n.code-strlit!');
                codeStrlitIndexes.push(strCount);
            } else {
                i18nTokens.splice(index + 1 + i18nTokensOffset++, 0, `${strCount}`);
                i18nTokens.splice(index + 1 + i18nTokensOffset++, 0, 'i18n.strlit!');
            }
            strlits.push(strlit);
            strCount++;
        } else if (argInsert && Object.prototype.hasOwnProperty.call(STACK_OPS, tok)) {
            STACK_OPS[tok].fn();
        }
    }
    if (argInsert && stack.length !== 1)
        throw new Error(`Stack not converged, ${stack.length} item(s) remaining: ${JSON.stringify(stack)}, \ntokens: ${JSON.stringify(tokens)}, \nsrc: ${JSON.stringify(src)}`);
    return { src, tokens, i18nTokens, template: argInsert ? stack[0] : undefined, strCount, varCount, strlits, codeStrlitIndexes, id };
}

// blocks between a pair of delimiters (nested ones inside), delimiters included
function findDelimitedBlocks(src, leftDelim, rightDelim) {
    const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const inners = XRegExp.matchRecursive(src, escape(leftDelim), escape(rightDelim), 'g', { unbalanced: 'skip', escapeChar: '\\' });
    return inners.map(inner => leftDelim + inner + rightDelim);
}

function replaceInContent(content, replacements) {
    let modifiedContent = content;
    let changes = 0;
    for (const { orig, i18n } of Object.values(replacements)) {
        for (const o of orig) {
            if (!o) continue;
            const parts = modifiedContent.split(o);
            if (parts.length > 1) { changes += parts.length - 1; modifiedContent = parts.join(i18n); }
        }
    }
    return { modified: changes > 0, changes, content: modifiedContent };
}

function tokenId(tokens, idPos, idPopPos, id) {
    tokens.splice(idPos, 0, `"${id}"`);
    tokens.splice(idPos + 1, 0, 'i18n.id!');
    tokens.splice(idPopPos, 0, 'i18n.id@');
}
const matchAll = (content, res) => res.flatMap(re => [...content.matchAll(re)].map(m => m[0]));
const boldOrCr = tokens => (tokens.at(-2).endsWith('bold') || tokens.at(-2) === '+cr' ? -2 : -1);

// what to look for in a script, and where its words go
function finders(content) {
    return [
        { type: 'text-block', result: findDelimitedBlocks(content, '($', '$)'), argInsert: true,
            insert: (id, t) => { t.splice(1, 0, `"${id}"`); t.splice(2, 0, 'i18n.id!'); t.push('i18n.fmt'); } },
        { type: 'choice-block', result: findDelimitedBlocks(content, 'choice( ', ' )choice'), argInsert: true,
            insert: (id, t) => {
                t.splice(1, 0, `"${id}"`); t.splice(2, 0, 'i18n.id!');
                t.splice(-1, 0, '$)'); t.splice(-1, 0, 'i18n.fmt'); t.splice(-1, 0, '($'); t.splice(-1, 0, 'swap');
            } },
        { type: 'choice', result: [...(content.match(/"[^"]*?" choice-card/g) ?? []), ...(content.match(/"[^"]*?" cyoa-choice-text!/g) ?? [])],
            argInsert: false, insert: (id, t) => tokenId(t, 0, -1, id) },
        { type: 'cyoa-title', result: content.match(/"[^"]*?" cyoa-title!/g) ?? [], argInsert: false, insert: (id, t) => tokenId(t, 0, -1, id) },
        { type: 'cyoa-text', result: matchAll(content, [/"[^"]*?" cyoa-text!/g, /"[^"]*?" [a-z]+bold text!/g, /"[^"]*?" text!/g, /"[^"]*?" [a-z]+bold \+crtext/g, /"[^"]*?" \+crtext/g]),
            argInsert: false, insert: (id, t) => tokenId(t, 0, boldOrCr(t), id) },
        { type: 'cyoa-text-append', result: matchAll(content, [/"[^"]*?" \+text/g, /"[^"]*?" [a-z]+bold \+text/g, /"[^"]*?" \+cr \+text/g]),
            argInsert: false, insert: (id, t) => tokenId(t, 0, boldOrCr(t), id) },
        { type: 'shove', result: content.match(/"[^"]*?" shove/g) ?? [], argInsert: false, insert: (id, t) => tokenId(t, 0, -1, id) },
        { type: 'sign-text', result: matchAll(content, [/"[^"]*?" sign-text!/g, /^(.*) sign-text!$/gm]), argInsert: false, insert: (id, t) => tokenId(t, 0, -1, id) },
        { type: 'blurbsay', result: matchAll(content, [/"[^"]*?"[a-zA-Z\s]*blurbsay/g]), argInsert: false, insert: (id, t) => tokenId(t, 0, -1, id) },
        { type: 'desc', result: matchAll(content, [/"[^"]*?" \$desc/g]), argInsert: false, insert: (id, t) => tokenId(t, 0, -1, id) },
        { type: 'colon-def', result: matchAll(content, [
            /: [^\n]+? if [^\n]+? else [^\n]+? then ;/g,
            /: [a-zA-Z]+?-oneline[\d]*? "[^"]*?"/g,
            /: [a-zA-Z]+?-emote[\d]*? "[^"]*?"/g,
            /: swarmforecast[\s\S]*?\n;/g,
            /: timeforecast[\s\S]*?\n;/g,
            /: aggroforecast[\s\S]*?\n;/g,
            /: siegeforecast[\s\S]*?\n;/g,
            /: siegetime[\s\S]*?\n;/g,
            /: car-menu-setup args\( me \)[\s\S]*?\n;/g,
        ]), argInsert: false, insert: (id, t) => {
            t.splice(2, 0, `"${id}"`); t.splice(3, 0, 'i18n.id!');
            for (let i = t.length - 1; i >= 0; i--) if (t[i] === ';' || t[i] === 'then;') t.splice(i, 0, 'i18n.id@');
        } },
    ];
}

// names, weapon ids and perk/trait identities shown as they are (never looked up as text)
const CODE_RULES = [
    ['chara .trait@ +text', 'chara .trait@ i18n.code-strlit! +text'],
    ['chara .perk@ +text', 'chara .perk@ i18n.code-strlit! +text'],
    ['<- name $upper pbold', '<- name i18n.code-strlit! $upper pbold'],
    ['<- level unlockupgrade? 0 i18n.arg! .. <- name pbold', '<- level unlockupgrade? 0 i18n.arg! .. <- name i18n.code-strlit! pbold'],
    ['<- chara .weapona@ weaponid$ +text', '<- chara .weapona@ weaponid$ i18n.code-strlit! +text'],
    ['<- chara .weaponb@ weaponid$ +text', '<- chara .weaponb@ weaponid$ i18n.code-strlit! +text'],
    ['<- chara .weaponc@ weaponid$ +text', '<- chara .weaponc@ weaponid$ i18n.code-strlit! +text'],
];

// cyoa.df's choice-card: names the card's word from its text ("Big House" -> Big-House), and saved decks
// keep those names: from the English text then (i18n.source: the source of the string the last
// i18n.strlit! translated), in every language
const CHOICE_CARD = ": choice-card: (') swap dup >r char - 32 r> $replace _choicer last shove ;";
const CHOICE_CARD_STABLE = ": choice-card: (') swap dup i18n.source >r char - 32 r> $replace _choicer last shove ;";

// This mod's own menus (and the start-game page): what --zh has no translation for comes from the strings files,
// by the English. A block's strings through its i18n.strlit! words (reuse, below), and the other literals the
// strings files have through i18n.text.
const isMenu = rel => /^mods\//.test(rel) || rel === 'game-select.df';
function wrapLiterals(content, keys) {
    let out = '', i = 0;
    while (i < content.length) {
        const ch = content[i];
        if ((ch === '/' && content[i + 1] === '/') || ch === '\\') { // a comment
            const end = content.indexOf('\n', i), stop = end < 0 ? content.length : end;
            out += content.slice(i, stop); i = stop; continue;
        }
        if (ch !== '"') { out += ch; i++; continue; }
        const m = /^"(?:[^"\\]|\\.)*"/.exec(content.slice(i));
        if (!m) return out + content.slice(i);
        out += m[0]; i += m[0].length;
        const next = /^\s+(\S+)(?:\s+(\S+))?/.exec(content.slice(i)) || [];
        if (keys.has(m[0].slice(1, -1)) && next[2] !== 'i18n.strlit!' && !/^(?:i18n\.|find$|evaluate$|\$=$|\$swrite$|filesave\{$)/.test(next[1] || '')) out += ' i18n.text';
    }
    return out;
}

function build(sourceDir, outputDir, zhPath, stringsPath) {
    if (!fs.existsSync(sourceDir)) throw new Error(`No scripts at ${sourceDir} (run npm run dev once: it makes the GameCache)`);
    // the output is ours alone: an existing folder must be one this made
    if (fs.existsSync(outputDir) && fs.readdirSync(outputDir).length && !fs.existsSync(path.join(outputDir, 'manifest.json')))
        throw new Error(`${outputDir} has other files: not writing there`);
    fs.rmSync(path.join(outputDir, 'deathforth'), { recursive: true, force: true });
    fs.mkdirSync(outputDir, { recursive: true });

    const dfFiles = fs.readdirSync(sourceDir, { recursive: true, withFileTypes: true })
        .filter(f => f.isFile() && path.extname(f.name) === '.df' && f.name !== 'base.df')
        .map(f => path.join(f.parentPath, f.name));
    console.log(`Found ${dfFiles.length} .df file(s) in ${sourceDir}`);

    const english = stringsPath && path.join(stringsPath, 'en.strings.json');
    const keys = new Set(english && fs.existsSync(english) ? Object.keys(JSON.parse(fs.readFileSync(english, 'utf8'))) : []);
    const menuIds = new Set();
    const map = { error: [] };
    const manifest = { tool: 'utils/build-i18n.js (from dr2c-mod-loader utils/build-df.js at e476cad)', source: sourceDir, files: {} };
    const write = (file, content) => {
        const rel = path.relative(sourceDir, file).split(path.sep).join('/');
        const target = path.join(outputDir, 'deathforth', rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
        manifest.files[rel] = sha256(fs.readFileSync(file));
    };

    for (const file of dfFiles) {
        if (SKIP_FILES.has(path.basename(file))) continue;
        const content = fs.readFileSync(file, 'utf-8');
        if (content.includes('\0')) { console.warn(`Skipping binary .df file: ${file}`); continue; }
        const mapTemp = {}, menu = isMenu(path.relative(sourceDir, file).split(path.sep).join('/'));
        for (const mat of finders(content)) {
            for (const item of mat.result) {
                try {
                    const t = toTemplate(item, mat.type, mat.argInsert);
                    if (t.strCount === 0) continue;
                    if (menu) menuIds.add(t.id);
                    mat.insert(t.id, t.i18nTokens);
                    const byType = mapTemp[mat.type] ??= {};
                    if (byType[t.id]) byType[t.id].orig = [...new Set([...byType[t.id].orig, item])];
                    else byType[t.id] = {
                        orig: [item], tokens: t.tokens.join(' '), i18n: t.i18nTokens.join(' '), template: t.template, strlits: t.strlits,
                        ...(t.codeStrlitIndexes.length > 0 ? { 'code-strlits': t.codeStrlitIndexes } : {}),
                    };
                } catch (e) {
                    map.error.push({ file: path.relative(sourceDir, file), error: String(e) });
                }
            }
        }
        let current = content, changes = 0;
        for (const value of Object.values(mapTemp)) {
            const rep = replaceInContent(current, value);
            if (rep.modified) { current = rep.content; changes += rep.changes; }
        }
        if (menu) {
            const wrapped = wrapLiterals(current, keys);
            if (wrapped !== current) { current = wrapped; changes++; }
        }
        if (changes > 0) {
            for (const [from, to] of CODE_RULES) current = current.replace(from, to);
            write(file, current);
        }
        for (const [key, obj] of Object.entries(mapTemp)) map[key] = { ...(map[key] ?? {}), ...obj };
    }

    const cyoa = path.join(sourceDir, 'cyoa.df');
    if (fs.existsSync(cyoa)) {
        const content = fs.readFileSync(cyoa, 'utf-8');
        if (!content.includes(CHOICE_CARD)) throw new Error(`cyoa.df's choice-card: isn't the one this knows: ${cyoa}`);
        write(cyoa, content.replace(CHOICE_CARD, CHOICE_CARD_STABLE));
    }

    const en = {};
    for (const [key, value] of Object.entries(map)) {
        if (key === 'error') continue;
        for (const [id, e] of Object.entries(value))
            en[id] = { tokens: e.tokens, strlits: e.strlits, ...(e['code-strlits']?.length > 0 ? { 'code-strlits': e['code-strlits'] } : {}) };
    }
    fs.writeFileSync(path.join(outputDir, 'data.json'), JSON.stringify(map, null, 4));
    fs.writeFileSync(path.join(outputDir, 'en.json'), JSON.stringify(en, null, 4));
    const total = Object.keys(en).length;
    console.log(`${total} text entries in ${Object.keys(manifest.files).length} script(s) -> ${outputDir}`);
    if (map.error.length > 0)
        console.warn(`Skipped ${map.error.length} block(s) it couldn't convert in ${new Set(map.error.map(e => e.file)).size} file(s) (left as they are; see data.json)`);

    manifest.languages = ['en'];
    if (zhPath) {
        const zh = reuse(JSON.parse(fs.readFileSync(zhPath, 'utf8')), en);
        const zhStrings = stringsPath && path.join(stringsPath, 'zh.strings.json');
        if (zhStrings && fs.existsSync(zhStrings)) console.log(`${fillMenus(zh.out, menuIds, JSON.parse(fs.readFileSync(zhStrings, 'utf8')))} menu entries from ${path.basename(zhStrings)}.`);
        fs.writeFileSync(path.join(outputDir, 'zh.json'), JSON.stringify(zh.out, null, 4));
        manifest.languages.push('zh');
        manifest.zh = { from: path.resolve(zhPath), sha256: sha256(fs.readFileSync(zhPath)), translated: zh.reused, entries: total };
        console.log(`Reused ${zh.reused}/${total} compatible Chinese entries.`);
    } else {
        fs.rmSync(path.join(outputDir, 'zh.json'), { force: true });
        console.log('No --zh: only en.json (no translation).');
    }
    // the game's own strings: <language>.strings.json for each language but English (the keys)
    for (const f of fs.readdirSync(outputDir)) if (f.endsWith('.strings.json')) fs.rmSync(path.join(outputDir, f));
    if (stringsPath) {
        const found = [], hashes = {};
        for (const f of fs.readdirSync(stringsPath).filter(f => f.endsWith('.strings.json') && f !== 'en.strings.json')) {
            const l = f.slice(0, -'.strings.json'.length), data = fs.readFileSync(path.join(stringsPath, f));
            const strings = JSON.parse(data);
            fs.writeFileSync(path.join(outputDir, f), JSON.stringify(strings, null, 4));
            found.push(`${l} (${Object.keys(strings).length})`);
            hashes[l] = sha256(data);
        }
        manifest.strings = { from: path.resolve(stringsPath), sha256: hashes, languages: Object.keys(hashes) };
        console.log(`The game's own strings: ${found.join(', ') || 'none'}`);
    }
    fs.writeFileSync(path.join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

// a baseline translation's entries that still fit: the same tokens, string layout and code-string layout (the id
// alone isn't trusted); the rest keep the source strings (the game shows those)
function reuse(baseline, entries) {
    const nl = v => String(v).replace(/\r\n?/g, '\n');
    const sameStrlits = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => nl(x) === nl(b[i]));
    const sameCode = (base, cur) => !Array.isArray(base) || (Array.isArray(cur) && base.length === cur.length && base.every((x, i) => x === cur[i]));
    const fits = (c, e) => c && typeof c.tokens === 'string' && nl(c.tokens) === nl(e.tokens) && sameStrlits(c.strlits, e.strlits)
        && Array.isArray(c['translated.strlits']) && c['translated.strlits'].length === e.strlits.length && sameCode(c['code-strlits'], e['code-strlits']);
    const byTokens = new Map();
    for (const e of Object.values(baseline)) {
        if (!e || typeof e.tokens !== 'string') continue;
        const k = nl(e.tokens);
        byTokens.set(k, [...(byTokens.get(k) ?? []), e]);
    }
    const out = {};
    let reused = 0;
    for (const [id, e] of Object.entries(entries)) {
        const found = [...(baseline[id] ? [baseline[id]] : []), ...(byTokens.get(nl(e.tokens)) ?? [])].find(c => fits(c, e));
        if (!found) { out[id] = e; continue; }
        const translated = [...found['translated.strlits']];
        for (const i of e['code-strlits'] ?? []) translated[i] = e.strlits[i]; // script source stays as it is
        out[id] = { ...e, ...(found.template ? { template: found.template } : {}), 'translated.strlits': translated };
        reused++;
    }
    return { out, reused };
}

// the menus' blocks with no translation yet: each of their strings that `strings` has (no template: the script's
// own order stays)
function fillMenus(out, ids, strings) {
    let filled = 0;
    for (const id of ids) {
        const e = out[id];
        if (!e || e['translated.strlits']) continue;
        const code = e['code-strlits'] ?? [];
        const to = e.strlits.map((s, i) => (!code.includes(i) && typeof strings[s] === 'string' ? strings[s] : s));
        if (to.every((s, i) => s === e.strlits[i])) continue;
        e['translated.strlits'] = to;
        filled++;
    }
    return filled;
}

async function main() {
    let game = null;
    if (!args.source || !args.output) game = await require('./run').gameDir(args.target);
    const online = game && path.join(game, 'Online Mod');
    build(path.resolve(args.source || path.join(online, 'GameCache', 'deathforth')), path.resolve(args.output || path.join(online, 'i18n')), args.zh && path.resolve(args.zh), args.strings && path.resolve(args.strings));
}

if (require.main === module) main().catch(e => { console.error(e && e.message || e); process.exit(1); });
module.exports = { md5hash64, tokenize, stripLineComments, toTemplate, reuse, fillMenus, wrapLiterals, CHOICE_CARD, CHOICE_CARD_STABLE };
