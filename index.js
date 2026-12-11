'use strict';
// Death Road Together, Frida host. Runs inside the game process, either
//  - injected by the dev runner (utils/run.js, `npm run dev`) at process start, or
//  - in production, inside the Frida Gadget that is GameCache's SDL2.dll (frida-gadget-sdl: SDL2 is in it too), so
//    starting prog.exe loads it; SDL2.config makes it run main.js, and prog.exe waits for that (src/standalone.js).
// Built with frida-compile (`npm run build`: dist/main.js). That bundle is Frida's own package format, so
// dr2c-mod-loader can no longer run it as a nested mod (it evaluates a mod's index.js as a plain script).

globalThis.drtVersion = require('./package.json').version;
const log = require('./src/log');
const host = require('./src/host');

// GameCache's prog.exe started on its own: its saves and settings, before the game reads them
const standalone = require('./src/standalone');
try {
    standalone.install();
} catch (e) {
    standalone.refuse(e);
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
    standalone.release();
}
