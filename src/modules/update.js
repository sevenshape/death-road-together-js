'use strict';
// Updates from GitHub, ported from src/online/update.h. Same behaviour:
//  - at start, ask GitHub for the newest release of SicksSens3/death-road-together; when it is newer than
//    this install (overlay-manifest.json "version"), the title shows NEW UPDATE (drawn by the C++ title
//    code, which asks us through drt_update_state);
//  - clicking it starts "Online Mod\Update Online.ps1" (waits for the game to close, downloads
//    Online-Mod.zip, checks its SHA-256, installs, restarts the game) and asks the game to quit;
//  - EXTRA's UPDATE entry: dr-update-label (its text) and dr-update-now (check now / install).
// Tests: DRTC_UPDATE_API=<url of a "latest release" JSON>; DRTC_NO_UPDATE_CHECK=1 turns the check off;
// DRTC_UPDATE_NO_RESTART=1 passes -NoRestart to the updater.
//
// Differences from the C++ version: the request runs in a hidden PowerShell child (a blocking HTTP call
// on Frida's JS thread would stall the game's frame hook), and the release JSON is parsed with
// JSON.parse instead of string searching.

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');

const API = 'https://api.github.com/repos/SicksSens3/death-road-together/releases/latest';
const CHECK_TIMEOUT_MS = 30000;

// "0.4.29+drt.1" -> 0,4,29,1: every run of digits, compared in order (update.h's compare()).
function compareVersions(a, b) {
    const x = (String(a).match(/\d+/g) || []).map(Number);
    const y = (String(b).match(/\d+/g) || []).map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const p = x[i] || 0, q = y[i] || 0;
        if (p !== q) return p < q ? -1 : 1;
    }
    return 0;
}

// The release JSON -> {tag, url, sha256}, or a reason it can't be used.
function readRelease(json, testApi) {
    let release;
    try { release = JSON.parse(json); } catch (e) { return { problem: 'the answer is not JSON' }; }
    const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
    const asset = Array.isArray(release.assets) ? release.assets.find(a => a && a.name === 'Online-Mod.zip') : null;
    if (!tag || !asset || typeof asset.browser_download_url !== 'string' || typeof asset.digest !== 'string') {
        return { problem: "the newest release isn't complete yet (no Online-Mod.zip or checksum); try again in a minute." };
    }
    const digest = /^sha256:([0-9a-f]{64})$/.exec(asset.digest);
    if (!digest || (!asset.browser_download_url.startsWith('https://') && !testApi)) {
        return { problem: "the release's download or checksum looks wrong; ignored." };
    }
    return { tag, url: asset.browser_download_url, sha256: digest[1] };
}

class Update {
    constructor(core) {
        this.core = core;
        this.installed = '';
        this.latest = null;      // {tag, url, sha256} once a newer release is known
        this.startedScript = false;
        this.check = null;       // {child, out} while a check runs
        this.asked = false;      // the player asked (EXTRA menu): tell them the answer
        this.labelSlot = new vm.StringSlot(64);
        this.clickCallback = new NativeCallback(() => this.safely('click', () => this.clicked()), 'void', [], 'mscdecl');
        core.updateClaim(this.clickCallback); // before drt_start: the C++ check stays off
    }

    safely(what, f) {
        try { return f(); } catch (e) { log.error(`update ${what} failed`, e); }
    }

    // After drt_start (the core knows its config folder).
    begin() {
        if (win.getEnv('DRTC_NO_UPDATE_CHECK')) return;
        const manifest = `${this.core.configDir()}\\..\\overlay-manifest.json`;
        try {
            this.installed = String(JSON.parse(File.readAllText(manifest)).version || '');
        } catch (e) {
            log.warn('no version information', manifest, e.message);
            return;
        }
        this.publish();
        this.startCheck();
    }

    available() { return this.latest !== null && !this.startedScript; }
    publish() { this.core.updateState(this.installed, this.available() ? 1 : 0); }

    startCheck() {
        if (this.check) return;
        const testApi = win.getEnv('DRTC_UPDATE_API');
        const out = `${win.tempDir()}drt-update-${win.currentPid()}.json`;
        win.remove(out);
        // the URL and output path go through the environment, not the command line
        win.setEnv('DRT_UPDATE_URL', testApi || API);
        win.setEnv('DRT_UPDATE_OUT', out);
        const script = "$ErrorActionPreference='Stop';" +
            '[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;' +
            "Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 -Uri $env:DRT_UPDATE_URL -OutFile $env:DRT_UPDATE_OUT " +
            "-Headers @{'Accept'='application/vnd.github+json';'User-Agent'='DeathRoadOnline-Updater'}";
        try {
            const child = win.spawn(win.powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script]);
            this.check = { child, out, testApi: !!testApi };
        } catch (e) {
            this.core.log('Update check: could not start PowerShell.');
            log.error(e);
            this.finishCheck();
        }
    }

    // every frame: is the check done?
    tick() {
        if (!this.check) return;
        const { child, out, testApi } = this.check;
        let code = child.poll();
        if (code === null) {
            if (Date.now() - child.started < CHECK_TIMEOUT_MS) return;
            child.kill();
            code = -1;
        }
        this.check = null;
        let json = null;
        if (code === 0) { try { json = File.readAllText(out); } catch (e) { json = null; } }
        win.remove(out);
        if (!json) {
            this.core.log('Update check: no answer from GitHub.');
        } else {
            const r = readRelease(json, testApi);
            if (r.problem) this.core.log(`Update check: ${r.problem}`);
            else if (compareVersions(r.tag, this.installed) <= 0) {
                this.core.log(`Update check: up to date (installed ${this.installed}, newest ${r.tag}).`);
            } else {
                this.latest = r;
                this.publish();
                this.core.log(`Update available: ${r.tag} (installed ${this.installed}).`);
            }
        }
        this.finishCheck();
    }

    finishCheck() {
        if (!this.asked) return;
        this.asked = false;
        this.core.setStatus(this.available()
            ? `New version ${this.latest.tag} found. Choose UPDATE in EXTRA (or on the title) to install it.`
            : `You have the newest version (${this.installed}).`);
        vm.evaluate('dr-online-status topmsg');
    }

    // NEW UPDATE on the title, or UPDATE TO ... in EXTRA
    clicked() {
        if (!this.available()) return;
        const root = win.fullPath(`${this.core.configDir()}\\..`);
        const script = `${root}\\Update Online.ps1`;
        if (!win.exists(script)) {
            this.core.setStatus('Update script missing. Download the newest release from GitHub.');
            return;
        }
        const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
            '-Url', this.latest.url, '-Sha256', this.latest.sha256, '-Version', this.latest.tag,
            '-WaitPid', String(win.currentPid())];
        if (win.getEnv('DRTC_UPDATE_NO_RESTART')) args.push('-NoRestart'); // (tests: no restart)
        try {
            // outlive the game: leave its job when allowed (a launcher may close the job with the game)
            win.spawn(win.powershellPath(), args, { cwd: root, flags: win.CREATE_BREAKAWAY_FROM_JOB, keepHandle: false });
        } catch (e) {
            log.error(e);
            this.core.setStatus('Could not start the updater.');
            return;
        }
        this.startedScript = true;
        this.publish();
        this.core.log('Updater started; it installs when the game closes.');
        this.core.setStatus('The update installs when you quit. The game restarts by itself.');
        // the game's own quit: SDL_QUIT, which shows its QUIT? prompt
        const push = new NativeFunction(Process.getModuleByName('SDL2.dll').getExportByName('SDL_PushEvent'), 'int', ['pointer'], 'mscdecl');
        const event = Memory.alloc(56);
        event.writeU32(0x100);
        push(event);
    }

    menuLabel() {
        if (!this.available()) return 'CHECK FOR UPDATES';
        const tag = this.latest.tag;
        const i = tag.search(/\d/);
        return `UPDATE TO ${(i >= 0 ? tag.slice(i) : tag).slice(0, 24)}`.toUpperCase();
    }

    menuChoose() {
        if (this.available()) { this.clicked(); return; }
        if (!this.installed) {
            this.core.setStatus('This install has no version information.');
            vm.evaluate('dr-online-status topmsg');
            return;
        }
        this.asked = true;
        this.startCheck();
        this.core.setStatus('Checking GitHub for a new version...');
        vm.evaluate('dr-online-status topmsg');
    }

    // after every VM (re)build: the EXTRA menu's words
    bind() {
        vm.define('dr-update-label-native', p => this.safely('label', () => this.labelSlot.push(p, this.menuLabel())));
        vm.define('dr-update-now-native', () => this.safely('menu', () => this.menuChoose()));
        // (the check in JS: the script's `if` is compile-only, so "find if ... then" can't be evaluated)
        if (vm.find('dr-update-now') && vm.find('dr-update-label'))
            vm.evaluate("' dr-update-label-native to dr-update-label ' dr-update-now-native to dr-update-now");
    }
}

module.exports = { Update, compareVersions, readRelease };
