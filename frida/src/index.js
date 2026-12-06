'use strict';
// Death Road Together, Frida host. Runs inside the game process, either
//  - injected by the dev runner (tools/spawn.py) at process start,
//  - in production, inside the Frida Gadget installed as dr_online.dll (dr_online.config runs drt-online.js),
//    which Online Mod\Start Game.ps1 loads into the game before its first instruction (step 39), or
//  - as a nested mod of dr2c-mod-loader (mods/death-road-together/index.js; the loader passes `mod`).

const log = require('./log');
const host = require('./host');

// Start Game.ps1 holds the game until this says the host is in (the event Local\drt-js-ready-<pid>)
function signalReady() {
    try {
        const k = Process.getModuleByName('kernel32.dll');
        const open = new NativeFunction(k.getExportByName('OpenEventW'), 'pointer', ['uint32', 'int', 'pointer'], 'stdcall');
        const set = new NativeFunction(k.getExportByName('SetEvent'), 'int', ['pointer'], 'stdcall');
        const close = new NativeFunction(k.getExportByName('CloseHandle'), 'int', ['pointer'], 'stdcall');
        const h = open(2, 0, Memory.allocUtf16String(`Local\\drt-js-ready-${Process.id}`)); // EVENT_MODIFY_STATE
        if (!h.isNull()) { set(h); close(h); }
    } catch (e) { log.error('could not tell the launcher the host is ready', e); }
}

try {
    globalThis.drtOnline = host.install(); // for the Frida REPL: drtOnline.core.statusText()
} catch (e) {
    log.error('Death Road Together did not start', e);
} finally {
    signalReady();
}
