'use strict';
// Death Road Together, Frida host. Runs inside the game process, either
//  - injected by the dev runner (utils/spawn.py, `npm run dev`) at process start, or
//  - in production, inside the Frida Gadget installed as dr_online.dll (dr_online.config runs drt-online.js),
//    which Online Mod\Start Game.ps1 loads into the game before its first instruction (step 39).
// Built with frida-compile (`npm run build`: dist/main.js). That bundle is Frida's own package format, so
// dr2c-mod-loader can no longer run it as a nested mod (it evaluates a mod's index.js as a plain script).

globalThis.drtVersion = require('./package.json').version;
const log = require('./src/log');
const host = require('./src/host');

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

// the feature pack's .drmod on the stock exe (step 47): before anything is hooked, before the game runs
try {
    require('./src/drmod').install(name => require('./src/win32').getEnv(name));
} catch (e) {
    log.error('.drmod not put in: the game runs as its exe is', e);
}

try {
    globalThis.drtOnline = host.install(); // for the Frida REPL: drtOnline.core.statusText()
} catch (e) {
    log.error('Death Road Together did not start', e);
} finally {
    signalReady();
}
