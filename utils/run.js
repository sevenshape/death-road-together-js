#!/usr/bin/env node
// Dev runner (as dr2c-mod-loader's utils/run.js): start the game under Frida with dist/main.js (`npm run build`)
// injected before its first instruction runs.
//
//     node utils/run.js -t <game exe> [-s <script>]     (npm run dev -- -t <game exe>)
//     node utils/run.js --online <game folder>          (npm run dev -- --online <game folder>)
//
// Without -t it asks for prog.exe with a file picker. (Unlike the mod loader it doesn't look the game up in
// Steam: point it at a test copy, never at the real install and its saves.) -t only injects the JS host: the
// plain game has no lobby (party.df, online.df) and no feature pack.
// --online: online play. Copies this repo's `Online Mod` (its files in Git; the overlay's hashes in
// overlay-manifest.json recomputed, the version "<package.json's>-dev") into <game folder>\Online Mod, keeping
// what's already there (config, Profile, GameCache), and runs its "Launch Online.ps1 -Windowed -NoCloud -Frida
// <repo>": the game is copied into Online Mod\GameCache and made online there (the game's own files stay as
// they are), saves go to Online Mod\Profile, no Steam Cloud transfer, and the JS host is dist/main.js
// injected by this runner (-s is ignored). --prepare-only: only that far, without starting the game.
// The game inherits this process's environment and working directory, so "Online Mod/Launch Online.ps1 -Frida
// <repo>" uses it in place of Start-Process, and tests/two_copies.ps1 -Frida runs one per copy. Prints the
// script's console, waits for the game and exits with 0, or 3 if the game crashed.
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

// --online: this repo's `Online Mod` into <game>\Online Mod, then its launcher with the dev runner
function runOnline(gameArg, prepareOnly) {
    const repo = path.resolve(__dirname, '..');
    let game = path.resolve(gameArg);
    if (/\.exe$/i.test(game)) game = path.dirname(game);
    if (!fs.existsSync(path.join(game, 'prog.exe'))) throw new Error(`${game}: no prog.exe (pass the game's folder)`);
    const dest = path.join(game, 'Online Mod');
    const files = execFileSync('git', ['ls-files', '-z', '--', 'Online Mod'], { cwd: repo, encoding: 'utf8' })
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
    for (const name of Object.keys(manifest.files))
        manifest.files[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dest, 'overlay', name))).digest('hex');
    manifest.version = `${require('../package.json').version}-dev`;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    say(`[run] ${files.length} files of Online Mod (${manifest.version}) into ${dest}`);

    const launcher = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(dest, 'Launch Online.ps1'), '-Windowed', '-NoCloud', '-Frida', repo, ...(prepareOnly ? ['-PrepareOnly'] : [])],
        { stdio: 'inherit' });
    process.on('SIGINT', () => { }); // (Ctrl+C reaches the launcher and the game too; wait for them)
    launcher.on('exit', code => process.exit(code === null ? 1 : code));
}

async function main() {
    const program = new Command();
    program
        .description('Start the game under Frida with the JS host injected')
        .option('-t, --target <path>', 'the game exe (prog.exe of a test copy)')
        .option('-s, --script <path>', 'the script to inject', path.join(__dirname, '..', 'dist', 'main.js'))
        .option('--online <game folder>', "online play: this repo's Online Mod into the game folder, run through its launcher")
        .option('--prepare-only', 'with --online: put Online Mod in and prepare GameCache, without starting the game')
        .parse(process.argv);
    const args = program.opts();
    if (args.online) return runOnline(args.online, args.prepareOnly);

    if (!args.target && !(args.target = await openGameExeFile())) throw new Error('No game exe: pass -t <prog.exe>');
    const target = path.resolve(args.target);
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

main().catch(err => {
    say('[spawn]', err && err.stack || err);
    process.exit(1);
});
