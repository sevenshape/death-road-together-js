'use strict';
// The game's script text in another language (Language=zh in online-ui.ini's [Display]; English, the default,
// leaves the text as it is), which the settings' LANGUAGE page changes as the game runs. Ported from sevenshape/dr2c-mod-loader (https://github.com/sevenshape/dr2c-mod-loader, at
// e476cad): its index.js i18n words (hookI18n) and its scripts' redirect (the Windows file_data_path hooks), on
// what utils/build-i18n.js (its build-df.js) makes from this game's scripts:
//   <Online Mod>\i18n\manifest.json   each translated script's source SHA-256
//   <Online Mod>\i18n\deathforth\...  the scripts with the i18n words in
//   <Online Mod>\i18n\<language>.json  the text: per block id, its strings ('translated.strlits') and template
// A script is read from i18n\deathforth only while the game's own copy (GameCache) is the one it was made from;
// the others stay as they are (English).
//
// The words (put in at each forth_init, before the scripts compile):
//   i18n.id!          ( s -- )      a block starts: its id
//   i18n.id@          ( -- )        it ends
//   i18n.strlit!      ( s n -- s' ) the block's string n, translated
//   i18n.arg!         ( s n -- s )  remember s as {n} (what the script puts into the block's text)
//   i18n.fmt          ( s -- s' )   the block ends: its translated template with the {n} and colour codes in
//   i18n.code-strlit! ( s -- s )    a name or script source: as it is
//   i18n.text         ( s -- s' )  a string of <language>.strings.json, by its English (this mod's own menus)
//   i18n.source       ( s -- s0 )   the English of the string i18n.strlit! last translated (choice-card: names
//                                   its word from that: saved decks keep their names in any language)
// The text is the mod loader's mixed encoding: U+E000-U+E0FF are the game's single bytes (colour codes), other
// characters UTF-8 (unicode-text.js draws them).

const log = require('../log');
const win = () => require('../win32'); // (lazy: Node loads this file for its test)

const A = { fileDataPath: 0x402f70, fileOpenDataRead: 0x4030f0, forthInit: 0x443500 };
// the first bytes of each, on the stock exe (the hooks go in only on that)
const EXPECT = { fileDataPath: '5383ec188b5c2420', fileOpenDataRead: '5381ec18040000e8', forthInit: '5383ec188b5c2420' };
// the game's own strings: the functions the mod loader hooks for them (its symbols' addresses in this exe),
// the return addresses it tells callers by, and the `NONE` its equipment swap stores (mov [ebx+0xc8], imm32)
const C = {
    buttonEx: 0x41cb70, plotText: 0x474b80, mainBtnWrap: 0x47b300, musicSlider: 0x487520, stextf: 0x474ee0, snprintf: 0x4c87e0,
    uppercase: 0x476060, thingReport: 0x44f8c0, statName: 0x428980, buddy: 0x459700, lootRow: 0x476840, buttonStep: 0x47ad50,
    noneStore: 0x4b06b2, none: 0x4e17fe, statsButtons: 0x4b0e30, weaponInfo: 0x4b4a60, lootReturns: [0x4b2951, 0x4b29d7],
};
const C_EXPECT = {
    buttonEx: '5557565331db83ec', plotText: '83ec1c8b442424c7', mainBtnWrap: '57565383ec408b44', musicSlider: '5383ec188b542424',
    stextf: '83ec1c8d442424c7', snprintf: '83ec1c8d44242c89', uppercase: '5653bb00cf860083', thingReport: '565383ec348b5c24',
    statName: '8b44240483f80c77', buddy: '538b44240c8b5424', lootRow: '5557565383ec3c8b', buttonStep: '5557565381eccc00',
    noneStore: 'c783c8000000fe174e00', statsButtons: '5557565381ec0c02', weaponInfo: '57565383ec208904',
};
const STATS = ['morale', 'attitude', 'composure', 'charm', 'wits', 'loyalty', 'medical', 'mechanical', 'shooting', 'strength', 'dexterity', 'fitness', 'vitality'];
// a printf conversion (its letter in group 1)
const FORMAT = /%(?:\d+\$)?[-+ #0']*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|j|z|t|L|I64|I32|I)?([diuoxXfFeEgGaAcspn%])/g;
const COLORS = ['WHITE', 'BLUE', 'GREEN', 'RED', 'PURPLE', 'SKULL', 'FLICKER', 'TOGGLE', 'RAINBOW', 'FLASHY', 'BLINKY', 'BOUNCY', 'BOUNCY_OFF', 'ROLLCLR', 'BRIGHTER', 'GLOW'];
const LANGUAGES = ['en', 'zh'];
// the language page: each one's own name, and its lines
const PAGE = {
    en: { name: 'English', now: 'Language: English' },
    zh: { name: '简体中文', now: '语言: 简体中文' },
};

// bytes -> the mixed text (each byte above 0x7f as U+E0xx), and back (U+E0xx and U+0000-U+00FF as one byte,
// the rest UTF-8), as the mod loader's readByteString / allocMixedString
function decodeMixed(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b > 0x7f ? 0xe000 | b : b);
    return s;
}
function encodeMixed(s) {
    const out = [];
    for (let i = 0; i < s.length; i++) {
        let c = s.charCodeAt(i);
        if (c >= 0xe000 && c <= 0xe0ff) { out.push(c & 0xff); continue; }
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { c = 0x10000 + ((c - 0xd800) << 10) + (s.charCodeAt(i + 1) - 0xdc00); i++; }
        if (c <= 0xff) out.push(c);
        else if (c <= 0x7ff) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        else if (c <= 0xffff) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return out;
}
// {key} from values; an unknown key stays as it is
function format(template, values) {
    return template.replace(/\{(\w+)\}/g, (m, key) => (key in values ? String(values[key]) : m));
}
function colorArgs() {
    const a = {};
    COLORS.forEach((name, i) => { a[name] = String.fromCharCode(0xe0f0 + i); });
    return a;
}
// the game's path for a script ("deathforth/x.df", "deathforth\x.df", "./deathforth/x.df") -> "x.df"; null
// when it isn't one
function scriptKey(p) {
    const m = /^(?:\.[\\/])*deathforth[\\/](.+)$/i.exec(p || '');
    return m ? m[1].replace(/\\/g, '/').toLowerCase() : null;
}
function languageOf(text) {
    const v = String(text || '').trim().toLowerCase();
    return LANGUAGES.includes(v) ? v : 'en';
}
// the strings the mod loader makes from others (addPCDynamicChineseTranslations: only those, not its own text);
// an entry of the file's own comes first
function withDerived(t) {
    const out = { ...t };
    if (typeof t.Load === 'string' && !('LOAD' in out)) out.LOAD = t.Load;
    if (typeof t['No buddy'] === 'string' && !('No Buddy' in out)) out['No Buddy'] = t['No buddy'];
    const storage = '%s - USED %d/%d - PAGE %d/%d';
    if ((typeof t.USED === 'string' || typeof t.PAGE === 'string') && !(storage in out))
        out[storage] = `%s - ${t.USED || 'USED'} %d/%d - ${t.PAGE || 'PAGE'} %d/%d`;
    return out;
}
function allocBytes(bytes) {
    const m = Memory.alloc(bytes.length + 1);
    m.writeByteArray(bytes.concat([0]));
    return m;
}

// A label the game shows, in English whatever the language: code that finds a button or a page by its text
// compares this. A translated string of the game's own is known by its address (two may read the same); a script's
// (its copy is made as it runs) by its text, only for those the code looks for.
const SCRIPT_LABELS = ['BACK', 'BACK TO GAME', 'PREVIOUS', 'NEXT', 'Road Choices', 'REFRESH LOBBY ACCESS',
    'ROAD ROSTER', 'FEATURE SETTINGS', 'MULTIPLAYER SETTINGS', 'LANGUAGE SETTINGS', 'DEATH ROAD CHEATS', 'ROAD CHOICES',
    'Upgrade warning: ON', 'Upgrade warning: OFF', 'Steam Cloud: ON', 'Steam Cloud: OFF'];
const englishAt = new Map(), englishOf = new Map();
function labelText(p) {
    if (p.isNull()) return null;
    const known = englishAt.get(p.toString());
    if (known !== undefined) return known;
    const s = p.readCString();
    return englishOf.has(s) ? englishOf.get(s) : s;
}
// The texts of <language>.strings.json (null in English), for this mod's own text: t() a string, with {0} {1} filled
// in; label() a button's label (kept for good; labelText still knows its English). Ask for them as they are shown:
// the modules made before this one would get English from their constructors.
let texts = null, current = 'en';
const madeLabels = new Map();
function t(s, ...values) {
    const own = texts && Object.prototype.hasOwnProperty.call(texts, s) && typeof texts[s] === 'string' ? texts[s] : s;
    return values.length ? own.replace(/[{]([0-9])[}]/g, (m, i) => (i in values ? String(values[i]) : m)) : own;
}
function label(s) {
    const key = `${current} ${s}`;
    let p = madeLabels.get(key);
    if (!p) {
        const to = t(s);
        p = to === s ? Memory.allocAnsiString(s) : allocBytes(encodeMixed(to));
        if (to !== s) englishAt.set(p.toString(), s);
        madeLabels.set(key, p);
    }
    return p;
}
function scriptLabels(dict) {
    const out = [];
    for (const e of Object.values(dict)) {
        const s = e.strlits, t = e['translated.strlits'];
        if (t && s && s.length === 1 && t[0] !== s[0] && SCRIPT_LABELS.includes(s[0])) out.push([t[0], s[0]]);
    }
    return out;
}

// The block-by-block state of the words: an id stack and the {n} values, as the mod loader keeps them.
class Words {
    constructor(dict) {
        this.dict = dict;
        this.ids = [];
        this.args = colorArgs();
        this.last = null; // { source, bytes } of the last translated string
        this.translated = 0;
    }
    idPush(id) { this.ids.push(id); }
    idPop() { this.ids.pop(); }
    // string n of the current block: its translation (mixed text), or null to leave the source
    strlit(n, source) {
        const e = this.dict[this.ids[this.ids.length - 1]], t = e && e['translated.strlits'];
        if (!t || typeof t[n] !== 'string') { this.last = null; return null; }
        this.translated++;
        const bytes = encodeMixed(t[n]);
        this.last = { source, bytes };
        return bytes;
    }
    arg(n, value) { this.args[String(n)] = value; }
    // the block's template filled in (bytes), or null to keep what the script made
    fmt() {
        const e = this.dict[this.ids.pop()];
        return e && typeof e.template === 'string' ? encodeMixed(format(e.template, this.args)) : null;
    }
    // the source of the last translation when `bytes` are it, else null
    source(bytes) {
        const l = this.last;
        if (!l || l.bytes.length !== bytes.length || l.bytes.some((b, i) => b !== bytes[i])) return null;
        return l.source;
    }
}

class I18n {
    constructor(core) {
        this.core = core;
        this.language = 'en';
        this.table = new Map(); this.loaded = new Map(); this.stringsOk = this.hooked = false;
        this.redirects = new Map(); // script key -> the path the game reads instead (kept: the game reads it)
        this.redirected = 0; this.inits = 0; this.reported = false;
        try { this.setUp(); } catch (e) { this.redirects.clear(); log.error('i18n: setting up failed; the game stays in English', e); }
    }
    bind() {}
    begin() {}

    // With an i18n folder the translated scripts and their words go in whatever the language, so that it can change
    // at any time (use()): in English the words leave the text as it is.
    setUp() {
        const test = win().getEnv('DRTC_TEST_LANGUAGE');
        const wanted = languageOf(test || this.readSetting());
        if (test) this.seen = new Set();
        const found = this.findDir();
        if (!found) { if (wanted !== 'en') log.warn(`i18n: language=${wanted}, but no i18n folder with manifest.json beside the game (npm run build:i18n makes it); English`); return; }
        const { dir, rel } = found;
        this.dir = dir;
        if (this.available().length < 2) return;
        const scripts = this.setUpScripts(rel, JSON.parse(File.readAllText(`${dir}\\manifest.json`)));
        const wrong = this.check(C_EXPECT, C);
        if (wrong) log.warn(`i18n: not the expected game code for its strings (${wrong})`);
        this.stringsOk = !wrong;
        if (wanted !== 'en') this.use(wanted);
        log.info(`i18n: ${this.language}, from ${dir}: ${scripts || 'scripts in English'}; ${this.table.size} of the game's own strings`);
    }

    // the scripts whose source is still the one translated, read from the translation
    setUpScripts(rel, manifest) {
        const wrong = this.check(EXPECT, A);
        if (wrong) { log.warn(`i18n: not the expected game code for the scripts (${wrong})`); return ''; }
        const changed = [];
        for (const [file, hash] of Object.entries(manifest.files || {})) {
            const own = `${this.core.gameDir}\\deathforth\\${file.replace(/\//g, '\\')}`;
            const ok = win().exists(own) && Checksum.compute('sha256', File.readAllBytes(own)) === hash;
            if (!ok) { changed.push(file); continue; }
            this.redirects.set(file.toLowerCase(), Memory.allocUtf8String(`${rel}/deathforth/${file}`));
        }
        if (changed.length) log.warn(`i18n: ${changed.length} script(s) changed since npm run build:i18n stay English (run it again): ${changed.slice(0, 8).join(', ')}${changed.length > 8 ? ', ...' : ''}`);
        if (!this.redirects.size) { log.warn('i18n: no script matches its translation'); return ''; }
        this.words = new Words({});
        this.hookFiles();
        this.hookInit();
        return `${this.redirects.size} of ${Object.keys(manifest.files || {}).length} script(s)`;
    }

    // a language's text, read once: the scripts' (<language>.json) and the game's own strings' (<language>.strings.json,
    // the mod loader's lang.json for that language)
    load(language) {
        const known = this.loaded.get(language);
        if (known) return known;
        const out = { dict: {}, table: new Map(), texts: null };
        if (language !== 'en') {
            const path = `${this.dir}\\${language}.json`, strings = `${this.dir}\\${language}.strings.json`;
            out.dict = JSON.parse(File.readAllText(path));
            for (const [text, english] of scriptLabels(out.dict)) englishOf.set(text, english);
            if (!win().exists(strings)) log.warn(`i18n: no ${language}.strings.json in ${this.dir} (npm run build:i18n)`);
            else if (this.stringsOk) {
                const table = out.texts = withDerived(JSON.parse(File.readAllText(strings)));
                for (const [k, v] of Object.entries(table)) {
                    if (typeof v !== 'string' || v === k) continue;
                    const p = allocBytes(encodeMixed(v));
                    out.table.set(k, p); englishAt.set(p.toString(), k);
                }
                for (const s of SCRIPT_LABELS) if (typeof table[s] === 'string' && table[s] !== s) englishOf.set(table[s], s);
            }
        }
        this.loaded.set(language, out);
        return out;
    }
    // the game in this language from now on
    use(language) {
        const { dict, table, texts: own } = this.load(language);
        this.language = current = language;
        this.table = table; this.texts = texts = own;
        if (this.words) { this.words.dict = dict; this.words.last = null; }
        if (!this.stringsOk) return;
        if (table.size && !this.hooked) { this.hooked = true; this.hookStrings(); } // (English alone never needs them)
        // the equipment swap's "NONE" (its own key: NONE is translated differently elsewhere)
        const none = table.get('equipment slot none');
        if (this.hooked) Memory.patchCode(ptr(C.noneStore + 6), 4, code => code.writeU32(none ? none.toUInt32() : C.none));
    }
    // the buttons on the screen now (the next screens make theirs in the new language)
    relabel() {
        if (!this.stringsOk) return;
        const n = ptr(0x6ca2e0).readS32();
        for (let i = 0; i < n && i < 300; i++) {
            const field = ptr(0x6ca300).add(0x150 * i + 0xc8);
            try {
                const p = field.readPointer(), was = englishAt.get(p.toString()), k = was !== undefined ? was : this.key(p);
                if (k === null) continue;
                const to = this.table.get(k) || (was !== undefined ? label(was) : null);
                if (to) field.writePointer(to);
            } catch (e) { /* not a string */ }
        }
    }

    // [Display] Language in online-ui.ini (the save folder)
    readSetting() {
        const k = Process.getModuleByName('kernel32.dll');
        const get = new NativeFunction(k.getExportByName('GetPrivateProfileStringW'), 'uint32', ['pointer', 'pointer', 'pointer', 'pointer', 'uint32', 'pointer'], 'stdcall');
        const out = Memory.alloc(64 * 2);
        const s = x => Memory.allocUtf16String(x);
        get(s('Display'), s('Language'), s(''), out, 64, s(`${this.core.saveDir}\\online-ui.ini`));
        return out.readUtf16String();
    }
    // the language page (party.df's dr-language-settings): the languages there is text for, English first; a choice
    // counts at once, and is saved
    available() {
        return LANGUAGES.filter(l => l === 'en' || (this.dir && win().exists(`${this.dir}\\${l}.json`)));
    }
    languageName(i) { const l = this.available()[i]; return l ? PAGE[l].name : ''; }
    languageStatus() { return PAGE[this.language].now; }
    chooseLanguage(i) {
        const l = this.available()[i];
        if (!l) return false;
        if (l !== this.language) {
            try { this.use(l); this.relabel(); } catch (e) { log.error(`i18n: switching to ${l} failed`, e); return false; }
        }
        const k = Process.getModuleByName('kernel32.dll');
        const put = new NativeFunction(k.getExportByName('WritePrivateProfileStringW'), 'int', ['pointer', 'pointer', 'pointer', 'pointer'], 'stdcall');
        const s = x => Memory.allocUtf16String(x);
        const ok = put(s('Display'), s('Language'), s(l), s(`${this.core.saveDir}\\online-ui.ini`)) !== 0;
        if (ok) log.info(`i18n: language set to ${l}`); else log.warn('i18n: could not save the language to online-ui.ini');
        return ok;
    }
    // Online Mod\i18n (the game copy is Online Mod\GameCache), or i18n in the game folder; with the path the
    // game reads it by (relative to its folder: its data paths are "./" + the file)
    findDir() {
        const game = this.core.gameDir || '';
        for (const [dir, rel] of [[`${game}\\..\\i18n`, '../i18n'], [`${game}\\i18n`, 'i18n']])
            if (win().exists(`${dir}\\manifest.json`)) return { dir: win().fullPath(dir), rel };
        return null;
    }
    check(expect, at) {
        const hex = (a, n) => Array.from(new Uint8Array(ptr(a).readByteArray(n)), b => b.toString(16).padStart(2, '0')).join('');
        for (const [name, bytes] of Object.entries(expect)) {
            const now = hex(at[name], bytes.length / 2);
            if (now !== bytes) return `${name} at ${ptr(at[name])} is ${now}`;
        }
        return '';
    }

    // a string the game passes: its text as the table's keys are (bytes above 0x7f as U+E0xx), or null
    key(p) {
        if (p.isNull()) return null;
        const s = p.readCString();
        if (s === null || !/[^\x00-\x7f]/.test(s)) return s;
        let n = 0; while (p.add(n).readU8() !== 0) n++;
        return decodeMixed(new Uint8Array(p.readByteArray(n)));
    }
    // its translation (kept: the game may keep the pointer), or null
    tr(p) { if (!this.table.size) return null; const k = this.key(p), t = k === null ? null : this.table.get(k) || null; if (t && this.seen) this.saw(k); return t; }
    // with DRTC_TEST_LANGUAGE: each string translated, once
    saw(k) { if (this.seen.has(k)) return; this.seen.add(k); log.info(`i18n: translated ${JSON.stringify(k)}`); }
    // made-up text for one call (the last 256 kept)
    once(text) {
        const p = allocBytes(encodeMixed(text));
        this.recent.push(p); if (this.recent.length > 256) this.recent.shift();
        return p;
    }

    // the mod loader's Windows hooks (index.js hookI18n and hookWindowsLateMenuTranslations), at this exe's addresses
    hookStrings() {
        const self = this, hits = this.hits = {};
        this.recent = [];
        const hit = name => { hits[name] = (hits[name] || 0) + 1; };
        const guard = (name, f) => function (...a) { try { f.apply(this, a); } catch (e) { self.fail(name, e); } };
        const on = (name, at, hooks) => {
            const h = {};
            for (const [k, f] of Object.entries(hooks)) h[k] = guard(name, f);
            Interceptor.attach(ptr(at), h);
        };
        const arg = (name, i) => ({ onEnter(a) { const t = self.tr(a[i]); if (t) { a[i] = t; hit(name); } } });
        // a button's label (+200) put back translated
        const label = (name, b, only) => {
            if (b.isNull() || !self.table.size) return;
            const f = b.add(200), k = self.key(f.readPointer());
            if (k === null || (only && !only.includes(k))) return;
            const t = self.table.get(k);
            if (t) { f.writePointer(t); hit(name); if (self.seen) self.saw(k); }
        };
        on('button', C.buttonEx, arg('button', 3));
        on('text', C.plotText, arg('text', 0));
        on('menu button', C.mainBtnWrap, { onEnter(a) { label('menu button', a[0]); } });
        on('music slider', C.musicSlider, { onEnter(a) { this.b = a[0]; }, onLeave() { label('music slider', this.b); } });
        on('stextf', C.stextf, this.formatHook('stextf', 0, hit));
        on('snprintf', C.snprintf, this.formatHook('snprintf', 2, hit));
        const msvcrt = Process.findModuleByName('msvcrt.dll'), sprintf = msvcrt && msvcrt.findExportByName('sprintf');
        if (sprintf) on('sprintf', sprintf, this.formatHook('sprintf', 1, hit));
        // uppercase: only the weapon info's (its call is in update_weapon_info_text's first 0xff bytes)
        on('uppercase', C.uppercase, {
            onEnter(a) {
                const r = this.returnAddress;
                if (r.compare(ptr(C.weaponInfo)) < 0 || r.compare(ptr(C.weaponInfo + 0xff)) >= 0) return;
                const t = self.tr(a[0]); if (t) { a[0] = t; hit('uppercase'); }
            },
        });
        on('report', C.thingReport, arg('report', 1));
        // a stat's name, for display only (called from above team_btn_char_stats): the VM's STAT_ words are
        // made from it too
        on('stat', C.statName, {
            onEnter(a) { this.i = a[0].toInt32(); },
            onLeave(r) {
                if (this.returnAddress.compare(ptr(C.statsButtons)) <= 0) return;
                const t = self.table.get((this.i >>> 0) > 12 ? 'invalid' : STATS[this.i]);
                if (t) { r.replace(t); hit('stat'); }
            },
        });
        // the starting buddy toggle (its layout pass, event 5)
        on('buddy', C.buddy, { onEnter(a) { this.b = a[0]; this.layout = a[1].toInt32() === 5; }, onLeave() { if (this.layout) label('buddy', this.b, ['No buddy', 'With buddy']); } });
        // the team loot panel's rows: "nothing" in the finished text
        on('loot row', C.lootRow, {
            onEnter(a) {
                const nothing = self.texts && self.texts.nothing;
                if (typeof nothing !== 'string') return;
                if (!C.lootReturns.some(x => this.returnAddress.equals(ptr(x)))) return;
                const k = self.key(a[0]);
                if (k && /\bnothing\b/.test(k)) { a[0] = self.once(k.replace(/\bnothing\b/g, nothing)); hit('loot row'); }
            },
        });
        // a custom character slot's "empty", after the game wrote it
        on('empty slot', C.buttonStep, { onEnter(a) { label('empty slot', a[0], ['empty']); } });
    }
    // a printf-like function: its format (argument `fi`) translated, and its %s arguments that are keys
    formatHook(name, fi, hit) {
        const self = this;
        return {
            onEnter(a) {
                if (!self.table.size) return;
                const k = self.key(a[fi]), t = k !== null && self.table.get(k);
                if (!t) return;
                a[fi] = t; hit(name); if (self.seen) self.saw(k);
                let slot = fi + 1;
                for (const m of k.matchAll(FORMAT)) {
                    const conv = m[1];
                    if (conv === '%') continue;
                    slot += (m[0].match(/\*/g) || []).length;
                    if (conv === 's') { const v = self.tr(a[slot]); if (v) a[slot] = v; }
                    slot += /[eEfFgGaA]/.test(conv) ? 2 : /ll|j/.test(m[0]) && /[diuoxX]/.test(conv) ? 2 : 1;
                }
            },
        };
    }

    // file_data_path and file_open_data_read: a translated script's path instead of the game's
    hookFiles() {
        const self = this;
        for (const at of [A.fileDataPath, A.fileOpenDataRead]) {
            Interceptor.attach(ptr(at), {
                onEnter(args) {
                    const p = args[0];
                    if (p.isNull()) return;
                    const key = scriptKey(p.readCString());
                    const to = key && self.redirects.get(key);
                    if (to) { args[0] = to; self.redirected++; }
                },
            });
        }
    }

    // the words, into each VM forth_init sets up (the game's first boot and each run's rebuild)
    hookInit() {
        const g = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        const v = this.v = {
            define: g(0x4242a0, 'pointer', ['pointer', 'pointer', 'pointer', 'int']), pop: g(0x425560, 'int', ['pointer']),
            cell: g(0x4238e0, 'pointer', ['pointer', 'pointer', 'int']), drop: g(0x423860, 'void', ['pointer', 'pointer']),
            pushStr: g(0x424b80, 'void', ['pointer', 'pointer']),
        };
        this.buf = Memory.alloc(this.bufSize = 4096);
        const w = this.words;
        // the top cell's string bytes (null when it isn't a string: +0 the type, 3 a string, +8 its copy)
        const top = p => {
            const c = v.cell(p, p.add(8).readPointer(), -1);
            if (c.readU32() !== 3) return null;
            const s = c.add(8).readPointer();
            if (s.isNull()) return [];
            let n = 0; while (s.add(n).readU8() !== 0) n++;
            return Array.from(new Uint8Array(s.readByteArray(n)));
        };
        const drop = p => v.drop(p, p.add(8).readPointer());
        const push = (p, bytes) => {
            if (bytes.length + 1 > this.bufSize) this.buf = Memory.alloc(this.bufSize = bytes.length + 1024);
            this.buf.writeByteArray(bytes.concat([0]));
            v.pushStr(p, this.buf); // (it copies the string)
        };
        const replace = (p, bytes) => { if (bytes) { drop(p); push(p, bytes); } };
        const words = {
            'i18n.id!': p => { const s = top(p); drop(p); if (s) w.idPush(decodeMixed(s)); },
            'i18n.id@': () => w.idPop(),
            'i18n.strlit!': p => { const n = v.pop(p), s = top(p); if (s) replace(p, w.strlit(n, decodeMixed(s))); },
            'i18n.arg!': p => { const n = v.pop(p), s = top(p); w.arg(n, s ? decodeMixed(s) : ''); },
            'i18n.fmt': p => replace(p, w.fmt()),
            'i18n.code-strlit!': () => {},
            'i18n.text': p => { const s = top(p), k = s && decodeMixed(s), to = k === null ? k : t(k); if (k !== null && to !== k) replace(p, encodeMixed(to)); },
            'i18n.source': p => { const s = top(p), src = s && w.source(s); if (src !== null && src !== undefined) replace(p, encodeMixed(src)); },
        };
        this.callbacks = Object.entries(words).map(([name, fn]) => ({
            name: Memory.allocAnsiString(name),
            cb: new NativeCallback(p => { try { fn(p); } catch (e) { this.fail(name, e); } }, 'void', ['pointer'], 'mscdecl'),
        }));
        const self = this;
        Interceptor.attach(ptr(A.forthInit), {
            onEnter(args) { this.vm = args[0]; },
            onLeave() {
                self.inits++;
                for (const { name, cb } of self.callbacks) v.define(this.vm, name, cb, 0);
                w.ids.length = 0;
            },
        });
    }
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`i18n: word ${what} failed`, e); }

    tick() {
        if (this.language === 'en') return;
        if (!this.reported) {
            this.reported = true; this.since = Date.now();
            if (this.words) log.info(`i18n: by the first frame: words put in ${this.inits} time(s), ${this.redirected} script read(s) from the translation, ${this.words.translated} string(s) translated`
                + (this.inits ? '' : ' (this script came after the first boot: the title screen stays English until a run starts)'));
        }
        // the game's own strings: how many of each were translated, once a minute while there are new ones
        if (this.hits && Date.now() - this.since >= 60000) {
            this.since = Date.now();
            const now = JSON.stringify(this.hits);
            if (now !== this.lastHits) { this.lastHits = now; log.info(`i18n: the game's own strings translated so far: ${Object.entries(this.hits).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`); }
        }
    }
}

module.exports = { I18n, Words, decodeMixed, encodeMixed, format, scriptKey, languageOf, colorArgs, withDerived, labelText, scriptLabels, t, label, FORMAT };
