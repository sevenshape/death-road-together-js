'use strict';
// GameCache\prog.exe started on its own (a double click, no launcher): what the launcher used to set for it, set
// here at process start. The saves are Online Mod\Profile (never the player's own %APPDATA%), the fingerprint is
// the one prepare.js left in GameCache's receipt, the config is Online Mod\config. prog.exe's entry point waits
// for this (prepare.js's gate()): release() lets it go. With DRTC_ONLINE_FINGERPRINT set already (the bench),
// the environment is left as it is.

const win = require('./win32');
const log = require('./log');

const call = (dll, name, ret, args, abi = 'stdcall') => {
    const m = Process.findModuleByName(dll), at = m && m.findExportByName(name);
    return at ? new NativeFunction(at, ret, args, abi) : null;
};

// Win32's environment and the C library's copy of it (the game reads %APPDATA% with msvcrt's getenv)
function setBoth(name, value) {
    win.setEnv(name, value);
    const put = call('msvcrt.dll', '_wputenv', 'int', ['pointer'], 'mscdecl');
    if (!put || put(Memory.allocUtf16String(`${name}=${value}`)) !== 0) throw new Error(`could not set ${name} for the game`);
}

// true: this is a GameCache started on its own, and it's set up now
function install() {
    if (win.getEnv('DRTC_ONLINE_FINGERPRINT')) return false;
    const exe = Process.mainModule.path, game = exe.slice(0, exe.lastIndexOf('\\'));
    const receipt = `${game}\\online-cache-receipt.json`;
    if (!win.exists(receipt)) return false;
    const { fingerprint } = JSON.parse(File.readAllText(receipt));
    if (!/^[0-9a-f]{64}$/.test(fingerprint || '')) throw new Error(`${receipt}: no fingerprint`);
    const mod = game.slice(0, game.lastIndexOf('\\')), profile = `${mod}\\Profile`;
    const mkdir = call('kernel32.dll', 'CreateDirectoryW', 'int', ['pointer', 'pointer']);
    for (const dir of [profile, `${profile}\\.madgarden`, `${profile}\\.madgarden\\DR2C`]) mkdir(Memory.allocUtf16String(dir), NULL);
    if (!win.exists(`${profile}\\.madgarden\\DR2C`)) throw new Error(`could not make ${profile}`);
    setBoth('APPDATA', profile);
    setBoth('DRTC_ONLINE_CONFIG', `${mod}\\config`);
    setBoth('DRTC_ONLINE_FINGERPRINT', fingerprint);
    setBoth('SteamAppId', '252610'); setBoth('SteamGameId', '252610');
    setBoth('SDL_VIDEO_MINIMIZE_ON_FOCUS_LOSS', '0');
    try { if (/^0 fullscreen/.test(File.readAllText(`${game}\\deathforth\\mods\\display.df`))) setBoth('DRTC_START_WINDOWED', '1'); } catch (e) { }
    call('kernel32.dll', 'SetCurrentDirectoryW', 'int', ['pointer'])(Memory.allocUtf16String(game));
    const dpi = call('user32.dll', 'SetProcessDPIAware', 'int', []);
    if (dpi) dpi();
    log.info(`started on its own: saves in ${profile}`);
    return true;
}

// the flag prog.exe's entry point waits for ("DRTG", the flag, the waiting code: prepare.js's gate()); false: no wait
function release() {
    const base = Process.mainModule.base;
    const entry = base.add(base.add(base.add(0x3c).readU32() + 24 + 16).readU32());
    if (entry.sub(8).readU32() !== 0x47545244) return false;
    entry.sub(4).writeU32(1);
    return true;
}

// the setup failed: the game must not start (it would use the player's real saves)
function refuse(e) {
    log.error('the online game is not set up', e);
    const u = Process.findModuleByName('user32.dll') || Module.load('user32.dll');
    new NativeFunction(u.getExportByName('MessageBoxW'), 'int', ['pointer', 'pointer', 'pointer', 'uint32'], 'stdcall')(
        NULL, Memory.allocUtf16String(`The online game could not be set up, so it was not started.\n\n${e && e.message || e}`),
        Memory.allocUtf16String('Death Road Together'), 0x10010); // MB_ICONERROR | MB_SETFOREGROUND
    call('kernel32.dll', 'ExitProcess', 'void', ['uint32'])(1);
}

module.exports = { install, release, refuse };
