'use strict';
// Fixed addresses in the game executable (32-bit, image base 0x400000). They hold for the stock
// prog.exe the mod supports (sha256 aba4ff1b..., Steam build 26825145/26930053) and for the feature
// pack's patched copy (drtc-game.exe), which keeps the stock layout and only adds a .drmod section.
// See NEXT.md ("Frida host") for how each was found.

const log = require('./log');

const Address = {
    // Main loop: `call 0x404010` once per frame, right after the frame counters at 0x530320/0x530360.
    frameCallSite: ptr(0x404f89),
    frameFunction: ptr(0x404010),
    // dr_online.dll redirects this call (the script VM's boot) to rebind its words after a reboot.
    vmBootCallSite: ptr(0x4901a1),
};

// Bytes that must be at those sites before anything is hooked: a different executable means
// different addresses, and hooking it would crash the game.
const Expected = [
    { at: Address.frameCallSite, bytes: [0xe8, 0x82, 0xf0, 0xff, 0xff], what: 'per-frame call' },
];

function checkExecutable() {
    const main = Process.mainModule;
    if (main.base.compare(ptr(0x400000)) !== 0) {
        throw new Error(`unexpected image base ${main.base} for ${main.name}`);
    }
    for (const e of Expected) {
        const actual = Array.from(new Uint8Array(e.at.readByteArray(e.bytes.length)));
        if (actual.some((b, i) => b !== e.bytes[i])) {
            const hex = actual.map(b => b.toString(16).padStart(2, '0')).join(' ');
            throw new Error(`${main.name}: ${e.what} at ${e.at} is ${hex}; this game build is not supported`);
        }
    }
    log.info(`executable ${main.name} matches the supported build`);
}

module.exports = { Address, checkExecutable };
