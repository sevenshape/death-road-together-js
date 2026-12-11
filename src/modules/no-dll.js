'use strict';
// Step 46: the game with no dr_rare_unlocks.dll (the feature pack's, DRTC-UVULA). `.drmod` then finds no
// dr_rare_init and skips it (its LoadLibrary / GetProcAddress fail): nothing breaks, the scripts' own
// defaults stay in the words the DLL would have set (base.df and mods/cheats.df declare each one `defer`).
// Right after each VM boot, where `.drmod` would call dr_rare_init (the game's boot function has returned:
// the scripts are loaded), this does the DLL's part in JS:
//  - the features: their files (mods/features/<name>.df) only set dr-feature-<name> to 1, and their
//    handlers (main-menu.js, rare-rewards.js, cheats.js, grid-screen.js, ...) take over the DLL's, so they
//    need it. Without it every switch goes back to 0 and `.drmod`'s feature flags (0xa60080, 0x3ff until
//    written) to what the DLL writes with no feature files: 0x40000001, main-menu on (the alternate title
//    menu), with main-menu.js's handlers in its four dispatch slots (0 if they can't go in: the stock title).
//  - the words: the marker the word modules wait for (dr-rare-refresh-native, the DLL's), then their
//    wiring at once, before any script can call them (rare-collection.js reads the collection,
//    recruit.js, rare-words.js, cheat-words.js), qa-words.js's words and, on the first boot, the QA file;
//    the DLL's "Collection ready" log line.
// GameCache's SDL2.dll (the Frida Gadget) loads the JS, and prog.exe waits for it: with no DLL nothing else loads it.

const log = require('../log');
const win = () => require('../win32');
const vm = () => require('../vm');

const DLL = 'dr_rare_unlocks.dll';
const FLAGS = ptr(0xa60080);
// .drmod's feature bits, in its order (mods/modular.df's)
const FEATURES = ['main-menu', 'rare-rewards', 'cheats', 'vehicle-seats', 'rare-recruitment', 'mouse-bindings', 'mission-clock',
    'purrmz-cats', 'fullscreen', 'map-builder'];
const MARKER = 'dr-rare-refresh-native';
const MENU_FLAGS = 0x40000001; // what the DLL writes with no feature files (seen at dr_rare_init's return)

class NoDll {
    constructor(core) {
        this.core = core;
        this.boots = 0;
        this.dll = null; // decided at the first boot
    }
    bind() {}
    begin() {}
    tick() {}

    // the DLL is in this install: loaded, or there for .drmod to load (its first boot comes after ours)
    dllThere() {
        if (Process.findModuleByName(DLL)) return true;
        return !!this.core.gameDir && win().exists(`${this.core.gameDir}\\${DLL}`);
    }

    // the feature pack's exe side: a .drmod section (its flags at 0xa60080), in the pack's exe or put in by
    // drmod.js; the stock exe alone has none of it (nor the pack's scripts), and nothing of the DLL's to stand in for
    packExe() { return !!Process.findRangeByAddress(FLAGS); }

    // after each VM boot (native.js's boot hook)
    afterBoot() {
        if (this.dll === null) {
            this.dll = this.dllThere();
            if (!this.dll && !this.packExe()) { this.dll = true; log.info(`no ${DLL} and no .drmod (the stock exe): nothing of it to run`); }
        }
        if (this.dll) return;
        this.boots++;
        const v = vm(), M = this.core.modules || {};
        if (this.boots === 1) {
            const files = FEATURES.filter(f => win().exists(`${this.core.gameDir}\\deathforth\\mods\\features\\${f}.df`));
            log.info(`no ${DLL}: its part runs in JS${files.length ? `; feature files left off (their handlers need the DLL): ${files.join(', ')}` : ''}`);
        }
        const off = FEATURES.map(f => `dr-feature-${f}`).filter(w => v.find(w));
        if (off.length) v.evaluate(off.map(w => `0 to ${w}`).join(' '));
        // the alternate title menu, as with the DLL and no feature files: it writes 0x40000001 (main-menu's
        // bit, and 0x40000000) and leaves the switches at 0; main-menu.js's handlers take its slots
        let menu = false;
        if (M.MainMenu) {
            this.writeFlags(MENU_FLAGS);
            try { menu = M.MainMenu.withoutDll(); } catch (e) { log.error(`no ${DLL}: main menu failed`, e); }
        }
        if (!menu) this.writeFlags(0);
        v.define(MARKER, () => {});
        for (const name of ['RareCollection', 'Recruit', 'RareWords', 'CheatWords']) {
            const m = M[name];
            if (!m) continue;
            try { m.tick(); } catch (e) { log.error(`no ${DLL}: ${name} wiring failed`, e); }
        }
        if (M.QaWords) { try { M.QaWords.withoutDll(this.boots); } catch (e) { log.error(`no ${DLL}: QA words failed`, e); } }
        if (this.boots === 1) this.readyLine();
    }
    writeFlags(value) {
        try { FLAGS.writeU32(value); } catch (e) {
            const r = Process.findRangeByAddress(FLAGS), was = r ? r.protection : 'r--';
            Memory.protect(FLAGS, 4, 'rw-'); FLAGS.writeU32(value); Memory.protect(FLAGS, 4, was);
        }
    }
    // the DLL's line at startup in its log
    readyLine() {
        const M = this.core.modules, rc = M.RareCollection, r = M.Recruit;
        if (!rc || !r) return;
        const { readyLine, appendLog } = require('./qa-words');
        appendLog(this.core.saveDir, readyLine(rc.rareCount(), r.count(0), r.count(1)));
    }
}

module.exports = { NoDll, FEATURES };
