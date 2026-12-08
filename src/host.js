'use strict';
// Drives the online core (native.js, with Steam in steam.js) from the game, the job the feature pack's closed
// bridge (dr_rare_unlocks.dll) used to do:
//   start  on the first frame (game folder, save folder, register the script words),
//   tick   once per frame, at the start of the frame function the main loop calls,
//   key    for every SDL event; an event the core takes is not passed on to the game,
//   stop   when the game shuts SDL down.
// Modules ported to JS (src/modules/) are created before start (they claim their part of the core),
// begin after it, tick after the core each frame, and bind their script words with the core's.

const log = require('./log');
const win = require('./win32');
const { Address, checkExecutable } = require('./game');
const { OnlineCore, dirname } = require('./native');
const { InviteCode } = require('./modules/invite-code');
const { ReadyUp } = require('./modules/ready-up');
const { VoteArt } = require('./modules/vote-art');
const { VoteFlow } = require('./modules/vote-flow');
const { LobbyRules } = require('./modules/lobby-rules');
const { TitleLayout } = require('./modules/title-layout');
const { RunUi } = require('./modules/run-ui');
const { MissionPanel } = require('./modules/mission-panel');
const { VoteUi } = require('./modules/vote-ui');
const { TextSize } = require('./modules/text-size');
const { UnicodeText } = require('./modules/unicode-text');
const { I18n } = require('./modules/i18n');
const { Sync } = require('./modules/sync');
const { Characters } = require('./modules/characters');
const { PartyWords } = require('./modules/party-words');
const { Picker } = require('./modules/picker');
const { LobbyFrame } = require('./modules/lobby-frame');
const { QaTitle } = require('./modules/qa-title');
const { Progression } = require('./modules/progression');
const { Crew } = require('./modules/crew');
const { RareLibrary } = require('./modules/rare-library');
const { RareCollection } = require('./modules/rare-collection');
const { Recruit } = require('./modules/recruit');
const { RareWords } = require('./modules/rare-words');
const { CheatWords } = require('./modules/cheat-words');
const { QaWords } = require('./modules/qa-words');
const { NoDll } = require('./modules/no-dll');
const { MainMenu } = require('./modules/main-menu');
const { RareRewards } = require('./modules/rare-rewards');
const { Cheats } = require('./modules/cheats');
const { GridScreen } = require('./modules/grid-screen');
const { MissionSend } = require('./modules/mission-send');
const { MissionReceive } = require('./modules/mission-receive');
const { MissionTick } = require('./modules/mission-tick');
const { MissionHooks } = require('./modules/mission-hooks');
const { Mouse } = require('./modules/mouse');
const { WorldView } = require('./modules/world-view');

function makeProfile() {
    const k32 = Process.getModuleByName('kernel32.dll');
    const qpc = new NativeFunction(k32.getExportByName('QueryPerformanceCounter'), 'int', ['pointer'], 'stdcall');
    const qpf = new NativeFunction(k32.getExportByName('QueryPerformanceFrequency'), 'int', ['pointer'], 'stdcall');
    const mem = Memory.alloc(8);
    qpf(mem); const perMs = mem.readU64().toNumber() / 1000;
    let frames = 0, total = 0, worst = 0, since = Date.now();
    return {
        clock() { qpc(mem); return mem.readU64().toNumber() / perMs; },
        add(ms) {
            frames++; total += ms; if (ms > worst) worst = ms;
            if (Date.now() - since >= 10000) {
                log.info(`profile: online work ${(total / frames).toFixed(3)} ms a frame on average, ${worst.toFixed(2)} ms at worst (${frames} frames)`);
                frames = 0; total = 0; worst = 0; since = Date.now();
            }
        },
    };
}

// Every NativeCallback native code keeps a pointer to must stay referenced from JS.
const keepAlive = [];

function install() {
    // one JS host a process: the dev runner (utils/run.js) on a game folder that also has the Gadget as
    // dr_online.dll would otherwise start a second one when the bridge loads it. (The process id: children
    // inherit the variable, and the updater relaunches the game.)
    if (win.getEnv('DRT_JS_HOST') === String(Process.id)) return null;
    win.setEnv('DRT_JS_HOST', String(Process.id));
    checkExecutable();
    const gameDir = dirname(Process.mainModule.path);
    const appData = win.getEnv('APPDATA');
    if (!appData) throw new Error('APPDATA is not set');
    const saveDir = `${appData}\\.madgarden\\DR2C`;
    log.openLogFile(`${saveDir}\\online-js.log`);
    log.info(`Death Road Together JS ${globalThis.drtVersion || '?'}: game ${gameDir}, saves ${saveDir}`);

    const core = new OnlineCore(gameDir);
    core.saveDir = saveDir; core.gameDir = gameDir;

    // DRT_NATIVE_MODULES=Crew,Sync: those modules aren't made (so they claim nothing): the core keeps its native
    // code for them (for comparing; only modules no other module uses)
    const leftOut = (win.getEnv('DRT_NATIVE_MODULES') || '').split(',').map(x => x.trim()).filter(Boolean);
    const classes = [InviteCode, ReadyUp, VoteArt, VoteFlow, LobbyRules, TitleLayout, RunUi, MissionPanel, VoteUi, TextSize, UnicodeText, I18n, Sync, RareCollection, Recruit, RareWords, CheatWords, QaWords, NoDll, MainMenu, RareRewards, Cheats, GridScreen, Characters, PartyWords, Picker, LobbyFrame, QaTitle, Progression, Crew, RareLibrary, MissionSend, MissionReceive, MissionTick, MissionHooks, Mouse, WorldView];
    const modules = classes.filter(C => !leftOut.includes(C.name)).map(C => new C(core));
    if (leftOut.length) log.info(`left native: ${leftOut.join(', ')}`);
    // modules that drive others find them by name (vote-ui runs the vote's steps each tick)
    core.modules = Object.fromEntries(modules.map(m => [m.constructor.name, m]));
    core.afterBoot = () => { if (core.modules.NoDll) core.modules.NoDll.afterBoot(); };
    core.onBind(() => {
        log.info('core bound its script words; binding JS modules');
        for (const m of modules) {
            try { m.bind(); log.info(`${m.constructor.name}: words bound`); } catch (e) { log.error(`${m.constructor.name}: binding script words failed`, e); }
        }
    });

    // DRT_PROFILE=1: how long the online work (the core's tick, and every JS module in it or after it) takes
    // per frame, logged every 10 s
    const profile = win.getEnv('DRT_PROFILE') ? makeProfile() : null;
    let started = false;
    let failed = false;
    const start = when => {
        started = true;
        core.startedAt = when;
        log.info(`starting the core (${when})`);
        const ok = core.start(gameDir, saveDir);
        log.info(`core started (steam ${ok ? 'available' : core.steamWanted ? 'not initialized by the game yet' : 'unavailable'}): ${core.statusText()}`);
        for (const m of modules) { m.begin(); log.info(`${m.constructor.name}: begun`); }
    };
    // The bridge (the feature pack's dr_rare_unlocks.dll) loads <game>\dr_online.dll a moment after launch and
    // looks up its dr_online_start / tick / key / stop / weapon_aim. In production dr_online.dll is the Frida
    // Gadget itself, which has none of those: this answers the bridge's GetProcAddress for them. tick / key /
    // stop have nothing to do (this host drives the frame, the keys and the stop); weapon_aim is the mouse
    // CModule's. The Gadget runs this script on its own thread after the bridge's LoadLibrary returns, so the
    // bridge's first lookups usually come before these answers exist: it finds nothing, and the first frame
    // starts the core. The bridge looks again when a run starts (its VM rebuild); lookups that late find
    // nothing, as the first ones did: answering them (dr_online_start "yes" mid-run, and even "no" with the
    // other four answered) kept the host's road panel coming back (bench, step 38). When the answers are in time (the dev runner with a
    // dr_online.dll), the bridge's start starts the core right after its rare collection is ready, as before.
    // The core starts at the VM's first boot when this script is in time for it (the Gadget usually is): the
    // feature pack's scripts and its QA file then compile against our words, as with the old DLL. Otherwise
    // (or if that boot never comes) the first frame starts it.
    core.onFirstBoot = () => {
        if (started || failed) return;
        try { start('the VM boot'); } catch (e) { failed = true; log.error('starting the core failed; online is off for this session', e); }
    };
    if (!core.installBootHook()) log.info('VM boot hook unavailable: the core starts at the first frame');
    const bridgeStart = new NativeCallback(() => {
        if (started) { log.info("the bridge's dr_online_start came after the first frame: told it online isn't available (this host runs it)"); return 0; }
        if (!failed) {
            try { start("the bridge's call"); } catch (e) { failed = true; log.error('starting the core failed; online is off for this session', e); }
        }
        return core.available ? 1 : 0;
    }, 'int', ['pointer', 'pointer', 'int'], 'mscdecl');
    const noAim = new NativeCallback(() => 0, 'int', ['pointer'], 'mscdecl');
    const bridgeExports = {
        dr_online_start: bridgeStart,
        dr_online_tick: new NativeCallback(() => {}, 'void', [], 'mscdecl'),
        dr_online_key: new NativeCallback(() => 0, 'int', ['pointer'], 'mscdecl'),
        dr_online_stop: new NativeCallback(() => {}, 'void', [], 'mscdecl'),
        dr_online_weapon_aim: core.modules.Mouse ? core.modules.Mouse.cm.weapon_aim : noAim,
    };
    keepAlive.push(noAim, ...Object.values(bridgeExports)); // (the bridge keeps these pointers)
    // kernel32's GetProcAddress and kernelbase's (kernel32's doesn't always go through kernelbase's export)
    const lookupSites = new Set();
    for (const m of ['kernel32.dll', 'kernelbase.dll']) {
        const mod = Process.findModuleByName(m), at = mod && mod.findExportByName('GetProcAddress');
        if (at) lookupSites.add(at.toString());
    }
    let answered = 0;
    for (const at of lookupSites) {
        Interceptor.attach(ptr(at), {
            onEnter(args) {
                this.answer = null;
                const name = args[1];
                if (started || name.compare(ptr(0x10000)) < 0) return; // (too late: see above; an ordinal)
                const self = Process.findModuleByName('dr_online.dll');
                if (!self || !args[0].equals(self.base)) return;
                const s = name.readCString();
                if (s && Object.prototype.hasOwnProperty.call(bridgeExports, s)) this.answer = bridgeExports[s];
            },
            onLeave(result) {
                if (!this.answer) return;
                result.replace(this.answer);
                if (++answered === 5) log.info("answered the bridge's five dr_online_* lookups");
            },
        });
    }
    Interceptor.attach(Address.frameFunction, {
        onEnter() {
            if (failed) return;
            try {
                if (!started) start('first frame');
                const t0 = profile ? profile.clock() : 0;
                core.tick();
                for (const m of modules) {
                    if (m.tickFailed) continue;
                    // one module failing stops only that module (its native part keeps working)
                    try { m.tick(); } catch (e) { m.tickFailed = true; log.error(`${m.constructor.name}: tick failed; this module's per-frame work is off`, e); }
                }
                if (profile) profile.add(profile.clock() - t0);
            } catch (e) {
                failed = true; // one report, not one per frame
                log.error('frame hook failed; online is off for this session', e);
            }
        },
    });

    const sdl = Process.getModuleByName('SDL2.dll');
    const pollAddress = sdl.getExportByName('SDL_PollEvent');
    const poll = new NativeFunction(pollAddress, 'int', ['pointer'], 'mscdecl');
    const pollReplacement = new NativeCallback(event => {
        for (;;) {
            const got = poll(event);
            if (!got || event.isNull() || !started || failed) return got;
            let taken = 0;
            try {
                if (core.modules.Mouse) core.modules.Mouse.event(event); // (the mouse aiming sees every mouse / window event first)
                taken = core.key(event);
            } catch (e) { failed = true; log.error('key hook failed', e); }
            if (!taken) return got;
            // the core used this event: fetch the next one instead
        }
    }, 'int', ['pointer'], 'mscdecl');
    keepAlive.push(pollReplacement);
    Interceptor.replace(pollAddress, pollReplacement);

    Interceptor.attach(sdl.getExportByName('SDL_Quit'), {
        onEnter() {
            if (!started || failed) return;
            try { core.stop(); log.info('core stopped'); } catch (e) { log.error('stop failed', e); }
        },
    });

    log.info(`hooks installed: frame, SDL_PollEvent, SDL_Quit; JS modules: ${modules.map(m => m.constructor.name).join(', ')}`);
    return { core, modules };
}

module.exports = { install };
