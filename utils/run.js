#!/usr/bin/env node
// Dev runner (as dr2c-mod-loader's utils/run.js): the game online with this repo's code, dist/main.js
// (`npm run build`) injected by Frida before the game's first instruction runs.
//
//     node utils/run.js [-t <game folder or prog.exe>] [--prepare-only]     (npm run dev)
//     node utils/run.js --inject-only -t <prog.exe> [-s <script>]
//
// The game: -t, else (as the mod loader) Death Road to Canada in Steam (the registry's Steam folder and its
// other library folders), else a file picker for prog.exe.
// Default: copies this repo's `Online Mod` (its files in Git and the new ones Git doesn't ignore; the overlay's hashes in overlay-manifest.json
// recomputed, the version "<package.json's>-dev") into <game folder>\Online Mod, keeping what's already there
// (config, Profile, GameCache), and runs its "Launch Online.ps1 -Windowed -NoCloud -Frida <repo>": the game is
// copied into Online Mod\GameCache and made online there (the game's own files stay as they are), saves go to
// Online Mod\Profile, no Steam Cloud transfer, and the launcher starts the game with --inject-only.
// --prepare-only: only that far, without starting the game.
// --inject-only: only start <prog.exe> under Frida with the script (-s, default dist/main.js): what
// "Online Mod/Launch Online.ps1 -Frida <repo>" and tests/two_copies.ps1 -Frida use (on a plain game folder there
// is no lobby: party.df, online.df and the feature pack come with Online Mod). The game inherits this process's
// environment. Prints the script's console, waits for the game and exits with 0, or 3 if the game crashed.
//   DRT_SPAWN_PIDFILE=<path>: write the game's process id there once it runs (the bench finds its window).
//   DRT_SPAWN_LOG=<path>: write what it would print to that file instead.
//   DRT_FRIDA_RUNTIME=qjs: Frida's QuickJS instead of V8.
const fs = require('fs');
const path = require('path');
const { Command } = require('commander');
const crypto = require('crypto');
const { execFile, execFileSync, spawn } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

const frida = require('frida');

const LOG = process.env.DRT_SPAWN_LOG;

function say(...parts) {
    const text = parts.map(String).join(' ');
    if (LOG) fs.appendFileSync(LOG, text + '\n', 'utf-8');
    else console.log(text);
}

async function openGameExeFile(title = 'Select Game File') {
    if (process.platform !== 'win32') return null;
    try {
        // PowerShell + .NET OpenFileDialog (-Sta is needed)
        const escTitle = title.replace(/'/g, "''");
        const ps = `
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
        Add-Type -AssemblyName System.Windows.Forms
        $f = New-Object System.Windows.Forms.OpenFileDialog
        $f.Title = '${escTitle}'
        $f.Filter = 'prog.exe|prog.exe'
        $f.Multiselect = $false
        if ($f.ShowDialog() -eq 'OK') { Write-Output $f.FileName }
      `;
        const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Sta', '-Command', ps], { encoding: 'utf8' });
        // (only the path's line: PowerShell may print more, e.g. "10000 46000000" after it)
        return stdout.split(/\r?\n/).map(s => s.trim()).find(s => /prog\.exe$/i.test(s)) || null;
    } catch (e) {
        return null; // cancelled
    }
}

// the Steam folder from the registry (as the mod loader), or ''
async function steamPath() {
    for (const [key, value] of [['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'], ['HKCU\\Software\\Valve\\Steam', 'SteamPath']]) {
        try {
            const { stdout } = await execFileAsync('reg', ['query', key, '/v', value], { encoding: 'utf8' });
            const m = stdout.match(new RegExp(`${value}\\s+REG_SZ\\s+(.+)`));
            if (m) return path.normalize(m[1].trim());
        } catch (e) { }
    }
    return '';
}

// Death Road to Canada's folder in Steam: the Steam folder's library, then the others in libraryfolders.vdf
async function findGameDir() {
    if (process.platform !== 'win32') return '';
    const steam = await steamPath();
    if (!steam) return '';
    const libraries = [steam];
    try {
        const vdf = fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8');
        for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libraries.push(path.normalize(m[1].replace(/\\\\/g, '\\')));
    } catch (e) { }
    for (const lib of libraries) {
        const dir = path.join(lib, 'steamapps', 'common', 'DeathRoadToCanada');
        if (fs.existsSync(path.join(dir, 'prog.exe'))) return dir;
    }
    return '';
}

// the game's folder: -t (a folder or its prog.exe), else Steam, else the picker
async function gameDir(target) {
    let dir = target ? path.resolve(target) : await findGameDir();
    if (!dir) {
        const exe = await openGameExeFile();
        if (!exe) throw new Error('Death Road to Canada not found in Steam: pass -t <game folder>');
        dir = path.dirname(exe);
    }
    if (/\.exe$/i.test(dir)) dir = path.dirname(dir);
    if (!fs.existsSync(path.join(dir, 'prog.exe'))) throw new Error(`${dir}: no prog.exe (pass the game's folder)`);
    return dir;
}

// the standalone launcher's file in the game folder (as npm run dev, without Node or this repo)
const STANDALONE_CMD = 'Play Online (dev).cmd';
const standaloneCmd = () => [
    '@echo off',
    'rem Death Road Together, as `npm run dev` starts it (windowed, online, saves in Online Mod\\Profile, no Steam',
    'rem Cloud), without Node: the JS host (Online Mod\\overlay\\drt-online.js) runs in the Frida Gadget',
    'rem (overlay\\dr_online.dll). Made by `npm run dev -- --standalone --gadget <dll>`; run that again to update.',
    'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Online Mod\\Launch Online.ps1" -Windowed -NoCloud %*',
    'if errorlevel 1 pause',
    '',
].join('\r\n');

// the default: this repo's `Online Mod` into <game>\Online Mod, then its launcher with the dev runner;
// standalone (a Gadget DLL): the JS host into its overlay too (as utils/pack.py) and the launcher's .cmd beside
// prog.exe, without starting the game
function runOnline(game, prepareOnly, standalone) {
    const repo = path.resolve(__dirname, '..');
    say(`[run] game: ${game}`);
    const dest = path.join(game, 'Online Mod');
    // (Git's files and the new ones it doesn't ignore: .gitignore is a whitelist)
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'Online Mod'], { cwd: repo, encoding: 'utf8' })
        .split('\0').filter(Boolean);
    if (!files.length) throw new Error('no Online Mod files in Git');
    for (const f of files) {
        const out = path.join(dest, path.relative('Online Mod', f));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.copyFileSync(path.join(repo, f), out);
    }
    // as utils/pack.py: the overlay's hashes and the version
    const manifestPath = path.join(dest, 'overlay-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const host = ['dr_online.dll', 'dr_online.config', 'drt-online.js'];
    if (standalone) {
        const script = path.join(repo, 'dist', 'main.js');
        if (!fs.existsSync(script)) throw new Error('dist/main.js is missing: run `npm run build` first');
        const data = fs.readFileSync(standalone), pe = data.length > 0x40 ? data.readUInt32LE(0x3c) : 0;
        if (data.toString('latin1', 0, 2) !== 'MZ' || data.toString('latin1', pe, pe + 4) !== 'PE\0\0' || data.readUInt16LE(pe + 4) !== 0x14c)
            throw new Error(`${standalone}: not a 32-bit Windows DLL (use frida-gadget-<version>-windows-x86.dll)`);
        const overlay = path.join(dest, 'overlay');
        fs.copyFileSync(standalone, path.join(overlay, 'dr_online.dll'));
        fs.copyFileSync(script, path.join(overlay, 'drt-online.js'));
        const config = { interaction: { type: 'script', path: 'drt-online.js', on_change: 'ignore' }, runtime: 'v8' };
        fs.writeFileSync(path.join(overlay, 'dr_online.config'), JSON.stringify(config, null, 2) + '\n');
        for (const name of host) manifest.files[name] = '';
    } else {
        // (a standalone install's JS host stays, for its .cmd: host.js runs one JS host a process)
        for (const name of host) if (fs.existsSync(path.join(dest, 'overlay', name))) manifest.files[name] = '';
    }
    for (const name of Object.keys(manifest.files))
        manifest.files[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dest, 'overlay', name))).digest('hex');
    manifest.version = `${require('../package.json').version}-dev`;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    say(`[run] ${files.length} files of Online Mod (${manifest.version}) into ${dest}`);
    if (standalone) {
        const cmd = path.join(game, STANDALONE_CMD);
        fs.writeFileSync(cmd, standaloneCmd());
        say(`[run] the JS host (dist/main.js, ${path.basename(standalone)}) in ${path.join(dest, 'overlay')}; start the game with ${cmd}`);
        return;
    }

    const launcher = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(dest, 'Launch Online.ps1'), '-Windowed', '-NoCloud', '-Frida', repo, ...(prepareOnly ? ['-PrepareOnly'] : [])],
        { stdio: 'inherit' });
    process.on('SIGINT', () => { }); // (Ctrl+C reaches the launcher and the game too; wait for them)
    launcher.on('exit', code => process.exit(code === null ? 1 : code));
}

async function main() {
    const program = new Command();
    program
        .description("The game online with this repo's code: Online Mod into the game folder, started through its launcher with the JS host injected")
        .option('-t, --target <path>', 'the game folder or its prog.exe (default: found in Steam, else a picker)')
        .option('--prepare-only', 'put Online Mod in and prepare GameCache, without starting the game')
        .option('--standalone', `put Online Mod in with the JS host for the Frida Gadget (--gadget) and write "${STANDALONE_CMD}" beside prog.exe: the game as npm run dev starts it, without Node (not started)`)
        .option('--gadget <dll>', 'with --standalone: frida-gadget-<version>-windows-x86.dll (default: DRT_GADGET)', process.env.DRT_GADGET)
        .option('--inject-only','only start prog.exe under Frida with the script (the launcher and the bench use it)')
        .option('-s, --script <path>', 'with --inject-only: the script to inject', path.join(__dirname, '..', 'dist', 'main.js'))
        .parse(process.argv);
    const args = program.opts();
    if (args.standalone && !args.gadget) throw new Error('--standalone needs --gadget <frida-gadget-...-windows-x86.dll> (or DRT_GADGET)');
    if (!args.injectOnly) return runOnline(await gameDir(args.target), args.prepareOnly, args.standalone ? path.resolve(args.gadget) : null);

    const target = path.join(await gameDir(args.target), 'prog.exe');
    const source = fs.readFileSync(args.script, 'utf-8');

    const device = await frida.getLocalDevice();
    // (a game folder with the production Gadget as dr_online.dll: host.js runs one JS host a process)
    const pid = await device.spawn(target, { cwd: path.dirname(target), env: { ...process.env } });
    const session = await device.attach(pid);
    let code = 0;
    const exited = new Promise(resolve => {
        session.detached.connect((reason, crash) => {
            if (crash) {
                say('[spawn] game crashed:', crash.summary);
                code = 3;
            } else if (reason !== 'process-terminated' && reason !== 'application-requested') say('[spawn] detached:', reason);
            resolve();
        });
    });

    // V8, not Frida's default QuickJS: the vote art's per-frame drawing is several times faster
    const runtime = process.env.DRT_FRIDA_RUNTIME === 'qjs' ? frida.ScriptRuntime.QJS : frida.ScriptRuntime.V8;
    const script = await session.createScript(source, { name: 'death-road-together', runtime });
    script.message.connect(message => {
        if (message.type === 'error') say('[drt-js] SCRIPT ERROR', message.stack || message.description);
        else say(typeof message.payload === 'string' ? message.payload : JSON.stringify(message.payload));
    });
    script.logHandler = (level, text) => say(text);
    await script.load();
    await device.resume(pid);
    if (process.env.DRT_SPAWN_PIDFILE) fs.writeFileSync(process.env.DRT_SPAWN_PIDFILE, String(pid));
    say(`[spawn] game pid ${pid} running with ${path.basename(args.script)}`);

    process.on('SIGINT', async () => {
        try { await session.detach(); } catch (_) { }
        process.exit(0);
    });
    await exited;
    process.exit(code);
}

if (require.main === module) {
    main().catch(err => {
        say('[run]', err && err.message || err);
        process.exit(1);
    });
}
module.exports = { findGameDir, gameDir };
