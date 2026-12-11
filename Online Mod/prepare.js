#!/usr/bin/env node
'use strict';
// Makes GameCache, the online copy of the game (what Sync Online.ps1, Content Catalog.ps1 and Feature Settings.ps1
// did), from the game's own files, which stay as they are. Plain Node, no packages:
//     node prepare.js [--game <game folder>] [--vanilla] [--windowed] [--json]
// The game is this folder's parent (or its ModdedGame, or the folder in config\main-game.txt).
// Then GameCache\prog.exe is started as it is: its SDL2.dll is the Frida Gadget with SDL2 in it
// (https://github.com/sevenshape/frida-gadget-sdl), SDL2.config makes it run main.js, and main.js sets the saves,
// the fingerprint and Steam's app id (src/standalone.js). prog.exe's entry point waits for that (gate() below).
// --vanilla: the original game's files (checked against overlay/vanilla-files.json, a main mod install's backups
//   included) into GameCacheVanilla. --windowed: the game starts in a window (else its saved display mode).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// the JS host's files (from overlay/, if they are there: utils/run.js, utils/pack.py): not in the cache's signature,
// so a new main.js doesn't rebuild the cache
const HOST = ['SDL2.dll', 'SDL2_mixer.dll', 'SDL2.config', 'main.js'];
const RECEIPT = 'online-cache-receipt.json';
const MARK = '.online-generated';
const DISPLAY = 'deathforth/mods/display.df';

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const hashFile = file => sha256(fs.readFileSync(file));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const fingerprint = hashes => sha256(Object.keys(hashes).map(k => `${k}=${hashes[k]}`).join('\n'));

function child(parent, relative) {
    if (path.isAbsolute(relative)) throw new Error('Absolute runtime file path.');
    const full = path.resolve(parent, relative);
    if (!full.toLowerCase().startsWith(path.resolve(parent).toLowerCase() + path.sep)) throw new Error('Runtime file path escapes its folder.');
    return full;
}
function stat(p) {
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink()) throw new Error(`${p} is a link: unsupported.`);
    return s;
}
function copyInto(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    fs.chmodSync(to, 0o666); // (a read-only game file would make the cache read-only)
}

// { relative name: sha256 }, in ordinal order. runtime: GameCache's own (online-content.dat in, the host's files out)
function inventory(root, runtime = false) {
    const files = [];
    const walk = rel => {
        if (!stat(path.join(root, rel)).isDirectory()) throw new Error(`Expected a folder at ${path.join(root, rel)}`);
        for (const name of fs.readdirSync(path.join(root, rel))) {
            const r = `${rel}/${name}`;
            if (stat(path.join(root, r)).isDirectory()) walk(r);
            else if (r !== DISPLAY) files.push(r);
        }
    };
    for (const dir of ['data', 'deathforth', 'gfx']) walk(dir);
    const names = new Set(['prog.exe', 'steam_api.dll', 'steam_wrapper.dll', 'SDL2.dll', 'SDL2_mixer.dll', 'smpeg2.dll']);
    for (const name of fs.readdirSync(root)) { // (native modules besides the original game's too)
        if (name === 'steam_appid.txt' || (/\.(dll|exe)$/i.test(name) && !/^(dr_online\.dll|online-probe\.exe|drt-gadget\.dll)$/i.test(name))) names.add(name);
    }
    if (runtime) { names.add('online-content.dat'); for (const name of HOST) names.delete(name); }
    for (const name of names) {
        if (!stat(path.join(root, name)).isFile()) throw new Error(`Invalid game file ${name}`);
        files.push(name);
    }
    return Object.fromEntries(files.sort().map(name => [name, hashFile(child(root, name))]));
}

// ---- where the game is ----
function sourceFolder(root, requested) {
    if (requested) return path.resolve(requested);
    const file = path.join(root, 'config', 'main-game.txt');
    if (fs.existsSync(file)) return path.resolve(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim());
    const parent = path.dirname(root);
    for (const dir of [path.join(parent, 'ModdedGame'), parent]) if (fs.existsSync(path.join(dir, 'prog.exe'))) return dir;
    throw new Error("Place Online Mod in the game's folder, or put the game folder's path in config\\main-game.txt.");
}
function vanillaFolder(root) {
    const file = path.join(root, 'config', 'vanilla-game.txt');
    if (fs.existsSync(file)) return path.resolve(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim());
    let steam = '';
    try { steam = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/SteamPath\s+REG_SZ\s+(.+)/)[1].trim(); } catch (e) { }
    if (!steam) steam = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam');
    const libraries = [steam];
    try {
        for (const m of fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8').matchAll(/^\s*"path"\s+"([^"]+)"/gm)) libraries.push(m[1].replace(/\\\\/g, '\\'));
    } catch (e) { }
    for (const lib of libraries) {
        try {
            const m = fs.readFileSync(path.join(lib, 'steamapps', 'appmanifest_252610.acf'), 'utf8').match(/^\s*"installdir"\s+"([^"\\/]+)"/m);
            const dir = m && path.join(lib, 'steamapps', 'common', m[1]);
            if (dir && fs.existsSync(path.join(dir, 'prog.exe'))) return path.resolve(dir);
        } catch (e) { }
    }
    return sourceFolder(root);
}
// the original game's files, from the game or a main mod install's backups of them
function copyVanilla(source, dest, hashes) {
    const pack = path.join(source, 'DRTC-ModPack'), state = path.join(pack, 'install-state.json'), backups = {};
    if (fs.existsSync(state)) {
        for (const e of readJson(state).originals || []) if (e.backup && e.original_sha256 === hashes[e.path]) backups[e.path] = child(pack, e.backup);
    }
    for (const rel of Object.keys(hashes)) {
        const from = [child(source, rel), backups[rel]].find(f => f && fs.existsSync(f) && hashFile(f) === hashes[rel]);
        if (!from) throw new Error(`Could not find the original UVULA file '${rel}'. Put a clean UVULA game folder path in config\\vanilla-game.txt.`);
        copyInto(from, child(dest, rel));
    }
}

// ---- the changes ----
function applyStockRuntime(dest, recipe) {
    for (const [name, change] of Object.entries(readJson(recipe))) {
        const file = child(dest, name), old = fs.existsSync(file) ? fs.readFileSync(file) : null;
        if (old && sha256(old) === change.output) continue;
        if (!!old !== !!change.input || (old && sha256(old) !== change.input)) throw new Error(`Unsupported UVULA source file: ${name}`);
        const out = Buffer.concat(change.parts.map(p => typeof p === 'string' ? Buffer.from(p, 'base64') : old.subarray(p[0], p[0] + p[1])));
        if (sha256(out) !== change.output) throw new Error(`Shared runtime reconstruction failed: ${name}`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, out);
    }
}
function applyScripts(dest, recipe) {
    const edits = readJson(recipe);
    for (const [name, list] of Object.entries(edits.patches)) {
        const file = child(dest, name);
        let text = fs.readFileSync(file, 'latin1').replace(/\r\n/g, '\n');
        if (text.startsWith('\xef\xbb\xbf')) text = text.slice(3);
        for (const edit of list) {
            const i = text.indexOf(edit.old);
            if (i < 0 || text.indexOf(edit.old, i + edit.old.length) >= 0)
                throw new Error(`This main update changed an online integration point in ${name}. Update the Online Mod add-on to match.`);
            text = text.slice(0, i) + edit.new + text.slice(i + edit.old.length);
        }
        fs.writeFileSync(file, text, 'latin1');
    }
    for (const [name, from] of Object.entries(edits.added)) {
        const file = child(dest, name);
        if (fs.existsSync(file)) throw new Error(`Main game already contains online script ${name}`);
        copyInto(child(path.dirname(recipe), from), file);
    }
}
// the feature pack's settings page in party.df, with no settings on it: its features are off
const FEATURE_SETTINGS = [
    '',
    ': dr-fs-bounds  0 ;',
    ': dr-fs-snapshot  ;',
    '0 to dr-feature-pages',
    ': dr-fs-list dr-panel "FEATURE SETTINGS" cyoa-title!',
    ' 0 10 dr-party-action 2 = 8 34 dr-party-action 0= and if "Waiting for host settings." text! dr-feature-navigation exit then',
    ' dr-feature-navigation ; last to dr-feature-screen',
    '',
].join('\n');

// A PNG's size and, if asked for, which pixels aren't transparent (8-bit RGBA or palette, not interlaced: the game's)
function png(file, withAlpha = false) {
    const b = fs.readFileSync(file), out = { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (b.toString('latin1', 1, 4) !== 'PNG') throw new Error(`${file}: not a PNG`);
    if (!withAlpha) return out;
    const type = b[25], bpp = type === 6 ? 4 : 1;
    if (b[24] !== 8 || b[28] || (type !== 6 && type !== 3)) throw new Error(`${file}: an unsupported kind of PNG`);
    const idat = []; let trns = Buffer.alloc(0);
    for (let p = 8; p < b.length;) {
        const n = b.readUInt32BE(p), kind = b.toString('latin1', p + 4, p + 8), data = b.subarray(p + 8, p + 8 + n);
        if (kind === 'IDAT') idat.push(data); else if (kind === 'tRNS') trns = data;
        p += n + 12;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat)), stride = out.width * bpp;
    let prev = Buffer.alloc(stride); const rows = [];
    for (let y = 0; y < out.height; y++) {
        const filter = raw[y * (stride + 1)], row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? row[x - bpp] : 0, up = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
            let add = 0;
            if (filter === 1) add = a;
            else if (filter === 2) add = up;
            else if (filter === 3) add = (a + up) >> 1;
            else if (filter === 4) { const q = a + up - c, pa = Math.abs(q - a), pb = Math.abs(q - up), pc = Math.abs(q - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
            row[x] = (row[x] + add) & 255;
        }
        rows.push(row); prev = row;
    }
    out.visible = (x, y) => bpp === 4 ? rows[y][4 * x + 3] !== 0 : (rows[y][x] < trns.length ? trns[rows[y][x]] !== 0 : true);
    return out;
}
// online-content.dat: which character looks this copy has, from its sprite sheets (the core checks others' against it)
function writeContentCatalog(game) {
    const bytes = Buffer.alloc(552), chars = name => child(game, `gfx/chars/${name}`);
    bytes.write('DRAC0002', 'latin1');
    const parts = ['heads', 'hair', 'hats', 'glasses', 'beards', 'bodies', 'bodies'];
    for (let gender = 0; gender < 2; gender++) for (let part = 0; part < 7; part++) {
        if (gender === 1 && part === 4) continue; // (the game only loads a male beard atlas)
        const frames = part >= 5 ? 20 : 2; let count = 0;
        for (const extra of ['', '_extra']) {
            const file = chars(`dr2c_${gender ? 'female' : 'male'}_${parts[part]}${extra}.png`);
            if (!fs.existsSync(file)) { if (!extra) throw new Error('A required base character sprite sheet is missing.'); continue; }
            const { width, height } = png(file);
            if (width % 24 || height % 24 || (width * height) % (576 * frames)) throw new Error('Unsupported installed character sprite sheet dimensions.');
            count += width * height / (576 * frames);
        }
        if (!count || count > (part === 0 || part >= 5 ? 256 : 255)) throw new Error('Installed character sprite count is outside the online protocol limits.');
        bytes.writeUInt16LE(count, 8 + 2 * (gender * 7 + part));
    }
    ['skinpalette.png', 'hairpalette.png'].forEach((name, i) => {
        const { width, height } = png(chars(name));
        if (height !== 1 || width > 256) throw new Error('Unsupported installed character palette.');
        bytes.writeUInt16LE(width, 36 + 2 * i);
    });
    ['dr2c_special_chars.png', 'dr2c_special_chars48.png'].forEach((name, mode) => {
        const size = 24 * (mode + 1), image = png(chars(name), true);
        if (image.width !== 7 * size || image.height % size || image.height / size > 255) throw new Error('Unsupported installed rare sprite sheet dimensions.');
        for (let row = 1; row <= image.height / size; row++) {
            let mask = 0;
            [[5, 7], [3, 5], [0, 3]].forEach(([from, to], layer) => {
                for (let y = (row - 1) * size; y < row * size; y++) for (let x = from * size; x < to * size; x++)
                    if (image.visible(x, y)) { mask |= 1 << layer; return; }
            });
            bytes[40 + mode * 256 + row] = mask;
        }
    });
    fs.writeFileSync(path.join(game, 'online-content.dat'), bytes);
}
// prog.exe's entry point waits until main.js has run. The Gadget starts main.js on a thread of its own, at the same
// time as the game, which reads %APPDATA% (where the saves are) early: without this it could use the player's real
// saves. The wait is in the spare bytes at the end of .drmod: "DRTG", a flag (src/standalone.js sets it), the code:
// 10 ms sleeps until the flag is set, then the real entry point; after 20-30 s the process ends.
function gate(exe) {
    const b = fs.readFileSync(exe), pe = b.readUInt32LE(0x3c), opt = pe + 24, base = b.readUInt32LE(opt + 28), entry = base + b.readUInt32LE(opt + 16);
    const table = opt + b.readUInt16LE(pe + 20), count = b.readUInt16LE(pe + 6);
    const sections = Array.from({ length: count }, (_, i) => {
        const at = table + 40 * i;
        return { at, name: b.toString('latin1', at, at + 8).replace(/\0+$/, ''), vsize: b.readUInt32LE(at + 8), va: b.readUInt32LE(at + 12), rsize: b.readUInt32LE(at + 16), raw: b.readUInt32LE(at + 20) };
    });
    const off = rva => { const s = sections.find(x => x.rsize && rva >= x.va && rva < x.va + x.rsize); if (!s) throw new Error('prog.exe: unexpected layout'); return rva - s.va + s.raw; };
    const imports = {};
    for (let d = off(b.readUInt32LE(opt + 104)); b.readUInt32LE(d + 12); d += 20) {
        const names = off(b.readUInt32LE(d) || b.readUInt32LE(d + 16)), slots = base + b.readUInt32LE(d + 16);
        for (let i = 0; ; i++) {
            const n = b.readUInt32LE(names + 4 * i);
            if (!n) break;
            if (n < 0x80000000) { const at = off(n) + 2; imports[b.toString('latin1', at, b.indexOf(0, at))] = slots + 4 * i; }
        }
    }
    const s = sections.find(x => x.name === '.drmod'), start = s ? (s.vsize + 15) & ~15 : 0;
    if (!s || !imports.Sleep || !imports.ExitProcess || start + 64 > s.rsize || b.subarray(s.raw + start, s.raw + start + 64).some(x => x))
        throw new Error('prog.exe: no room for the wait for main.js');
    const u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24], va = base + s.va + start, flag = va + 4, code = va + 8;
    const x = [
        0x56, 0xbe, ...u32(2000),                       // push esi; mov esi, 2000
        0x83, 0x3d, ...u32(flag), 0, 0x75, 19,          // L: cmp dword [flag], 0; jne done
        0x6a, 10, 0xff, 0x15, ...u32(imports.Sleep),    // push 10; call [Sleep]
        0x4e, 0x75, 0xec,                               // dec esi; jne L
        0x6a, 1, 0xff, 0x15, ...u32(imports.ExitProcess), // push 1; call [ExitProcess]
        0x5e,                                           // done: pop esi
    ];
    x.push(0xe9, ...u32((entry - (code + x.length + 5)) >>> 0)); // jmp the real entry point
    Buffer.from([0x44, 0x52, 0x54, 0x47, 0, 0, 0, 0, ...x]).copy(b, s.raw + start);
    b.writeUInt32LE(s.rsize, s.at + 8);
    b.writeUInt32LE((b.readUInt32LE(s.at + 36) | 0xe0000020) >>> 0, s.at + 36); // read, write, execute
    b.writeUInt32LE(code - base, opt + 16);
    fs.writeFileSync(exe, b);
}

// ---- GameCache ----
function removeOwned(root, dir) {
    if (!fs.existsSync(dir)) return;
    if (path.dirname(dir) !== root || !/^GameCache(Vanilla)?\.(previous|pending-[a-f0-9]{32})$/.test(path.basename(dir))) throw new Error('Unexpected cache cleanup path.');
    if (!stat(dir).isDirectory() || !fs.existsSync(path.join(dir, MARK))) throw new Error('Unexpected folder at the online cache location.');
    fs.rmSync(dir, { recursive: true, force: true });
}
function assertStopped(cache) {
    const exe = path.join(cache, 'prog.exe');
    if (!fs.existsSync(exe)) return;
    try { fs.closeSync(fs.openSync(exe, 'r+')); } catch (e) { throw new Error(`Close the running online game first (${e.code}: ${exe}).`); }
}
// the language: English until the player chooses one on the settings' LANGUAGE page (online-ui.ini also has the text size; src/modules/i18n.js)
function seedLanguage(root) {
    const save = path.join(root, 'Profile', '.madgarden', 'DR2C'), file = path.join(save, 'online-ui.ini');
    fs.mkdirSync(save, { recursive: true });
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'latin1').split(/\r?\n/) : [];
    if (lines.some(l => /^\s*Language\s*=/i.test(l))) return;
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const at = lines.findIndex(l => /^\s*\[Display\]/i.test(l));
    if (at < 0) lines.push('[Display]', 'Language=en');
    else lines.splice(at + 1, 0, 'Language=en');
    fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'latin1');
}
// this PC's own character library into the online saves, once: never runs, global stats or preferences
function seedSaves(root, source) {
    const save = path.join(root, 'Profile', '.madgarden', 'DR2C'), marker = path.join(save, 'local-library-initialized');
    fs.mkdirSync(save, { recursive: true });
    if (fs.existsSync(marker)) return;
    const names = ['custchars.save', 'dr-rare-unlocks.v1.data'], tail = ['.madgarden', 'DR2C'];
    const places = [path.join(source, 'DRTC-ModPack', 'Profile', ...tail), path.join(path.dirname(source), 'Profile', ...tail)];
    if (process.env.APPDATA) places.push(path.join(process.env.APPDATA, ...tail));
    for (const dir of places) {
        const found = names.filter(n => fs.existsSync(path.join(dir, n)));
        for (const n of found) if (!fs.existsSync(path.join(save, n))) fs.copyFileSync(path.join(dir, n), path.join(save, n));
        if (found.length) break;
    }
    fs.writeFileSync(marker, '1');
}

// opts: root (the Online Mod folder), game (the game folder), vanilla, windowed, seed (false: the saves aren't touched).
// Returns { Game, Fingerprint, Source, Refreshed }.
function prepare(opts = {}) {
    const root = path.resolve(opts.root || __dirname), cache = path.join(root, opts.vanilla ? 'GameCacheVanilla' : 'GameCache');
    const source = opts.vanilla && !opts.game ? vanillaFolder(root) : sourceFolder(root, opts.game);
    if (!stat(source).isDirectory() || (source + path.sep).toLowerCase().startsWith((root + path.sep).toLowerCase())) throw new Error('Choose the game folder outside Online Mod.');
    if (!fs.existsSync(path.join(source, 'prog.exe'))) throw new Error(`${source}: no prog.exe.`);
    assertStopped(cache);
    const manifest = readJson(path.join(root, 'overlay-manifest.json')), payload = path.join(root, 'overlay'), overlay = {}, host = {};
    for (const [name, want] of Object.entries(manifest.files)) {
        const actual = hashFile(child(payload, name));
        if (actual !== want) throw new Error(`Online add-on file differs: ${name}`);
        if (HOST.includes(name)) host[name] = actual;
        else if (opts.vanilla || name !== 'vanilla-files.json') overlay[name] = actual;
    }
    const base = opts.vanilla ? readJson(path.join(payload, 'vanilla-files.json')) : inventory(source), dll = 'dr_rare_unlocks.dll';
    const stock = base['prog.exe'] === manifest.stock_exe && !base[dll];
    if (!stock && !(base['prog.exe'] === manifest.r5.exe && base[dll] === manifest.r5.addon)) {
        const local = path.join(source, 'build-info.json'), installed = path.join(source, 'DRTC-ModPack', 'manifest.json');
        let info, exe, addon, stockExe;
        const of = (list, name) => ((list || []).find(f => f.path === name) || {}).sha256;
        if (fs.existsSync(local)) { info = readJson(local); exe = info.modded_exe_sha256; addon = info.native_addon_sha256; stockExe = info.source_exe_sha256; }
        else if (fs.existsSync(installed)) { info = readJson(installed); exe = of(info.files, 'prog.exe'); addon = of(info.files, dll); stockExe = of(info.base_files, 'prog.exe'); }
        else throw new Error("This prog.exe isn't the game version the mod supports.");
        if (info.online_mod_abi !== manifest.main_online_abi || base['prog.exe'] !== exe || base[dll] !== addon || stockExe !== manifest.stock_exe)
            throw new Error('Main mod binary or UVULA build is incompatible with this online add-on.');
    }
    const signature = { base: fingerprint(base), overlay: fingerprint(overlay), prepare: hashFile(__filename) }, input = fingerprint(signature);

    let content = null, refreshed = false;
    if (fs.existsSync(cache)) {
        if (!stat(cache).isDirectory() || !fs.existsSync(path.join(cache, MARK))) throw new Error('Unexpected folder at the online cache location.');
        try {
            const old = readJson(path.join(cache, RECEIPT));
            if (old.input === input && old.content === fingerprint(inventory(cache, true))) content = old.content;
        } catch (e) { /* (rebuilt) */ }
    }
    if (!content) {
        const previous = `${cache}.previous`, stage = `${cache}.pending-${crypto.randomUUID().replace(/-/g, '')}`;
        fs.mkdirSync(stage);
        fs.writeFileSync(path.join(stage, MARK), 'Online Mod runtime cache');
        try {
            if (opts.vanilla) copyVanilla(source, stage, base);
            else for (const rel of Object.keys(base)) copyInto(child(source, rel), child(stage, rel));
            if (fingerprint(inventory(stage)) !== signature.base) throw new Error('The game changed while being copied. Finish updating it and try again.');
            if (stock) applyStockRuntime(stage, path.join(payload, 'stock-runtime.json'));
            // never the feature pack's dr_rare_unlocks.dll (a main mod install's comes with its files): the JS host
            // does its part (src/modules/no-dll.js) and the feature pack's features are off
            fs.rmSync(path.join(stage, dll), { force: true });
            applyScripts(stage, path.join(payload, 'script-edits.json'));
            fs.appendFileSync(path.join(stage, 'deathforth', 'mods', 'party.df'), FEATURE_SETTINGS, 'latin1');
            fs.writeFileSync(path.join(stage, 'steam_appid.txt'), '252610\n');
            writeContentCatalog(stage);
            gate(path.join(stage, 'prog.exe'));
            content = fingerprint(inventory(stage, true));
            removeOwned(root, previous);
            if (fs.existsSync(cache)) fs.renameSync(cache, previous);
            try { fs.renameSync(stage, cache); } catch (e) {
                if (fs.existsSync(previous) && !fs.existsSync(cache)) fs.renameSync(previous, cache);
                throw e;
            }
            removeOwned(root, previous);
            refreshed = true;
        } finally { removeOwned(root, stage); }
    }
    for (const name of HOST) if (fs.existsSync(path.join(payload, name))) copyInto(path.join(payload, name), path.join(cache, name));
    fs.writeFileSync(path.join(cache, DISPLAY), opts.windowed ? '0 fullscreen\n' : '// Use the saved display mode.\n');
    // (a package lists the host's files: then they are part of what a lobby compares)
    const Fingerprint = Object.keys(host).length ? fingerprint({ content, ...host }) : content;
    fs.writeFileSync(path.join(cache, RECEIPT), JSON.stringify({ input, content, fingerprint: Fingerprint }, null, 2) + '\n');
    if (opts.seed !== false) { seedSaves(root, source); seedLanguage(root); }
    return { Game: cache, Fingerprint, Source: source, Refreshed: refreshed };
}

module.exports = { prepare, gate, png, HOST };

if (require.main === module) {
    const args = process.argv.slice(2), has = name => args.includes(name), value = name => (has(name) ? args[args.indexOf(name) + 1] : undefined);
    try {
        const state = prepare({ game: value('--game'), vanilla: has('--vanilla'), windowed: has('--windowed'), seed: !has('--no-seed') });
        if (has('--json')) console.log(JSON.stringify(state));
        else {
            console.log(state.Refreshed ? `Prepared the online game in ${state.Game}.` : `The online game in ${state.Game} is up to date.`);
            console.log(fs.existsSync(path.join(state.Game, 'SDL2.config')) ? `Start ${path.join(state.Game, 'prog.exe')}` : "No SDL2.config: the JS host isn't in it (see docs/js-host.md).");
        }
    } catch (e) { console.error(e.message); process.exit(1); }
}
