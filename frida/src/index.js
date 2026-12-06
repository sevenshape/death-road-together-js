'use strict';
// Death Road Together, Frida host. Runs inside the game process, either
//  - injected by the dev runner (tools/spawn.py) at process start,
//  - in production, inside the Frida Gadget installed as dr_online.dll (dr_online.config runs drt-online.js), or
//  - as a nested mod of dr2c-mod-loader (mods/death-road-together/index.js; the loader passes `mod`).

const log = require('./log');
const host = require('./host');

try {
    globalThis.drtOnline = host.install(); // for the Frida REPL: drtOnline.core.statusText()
} catch (e) {
    log.error('Death Road Together did not start', e);
}
