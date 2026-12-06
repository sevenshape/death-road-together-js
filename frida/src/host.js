'use strict';
// Drives the C++ core from the game, the job the feature pack's closed bridge (dr_rare_unlocks.dll)
// used to do:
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
const { Update } = require('./modules/update');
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
const { Sync } = require('./modules/sync');
const { Characters } = require('./modules/characters');
const { PartyWords } = require('./modules/party-words');
const { Picker } = require('./modules/picker');
const { LobbyFrame } = require('./modules/lobby-frame');
const { QaTitle } = require('./modules/qa-title');
const { Progression } = require('./modules/progression');
const { Crew } = require('./modules/crew');
const { RareLibrary } = require('./modules/rare-library');
const { MissionSend } = require('./modules/mission-send');
const { MissionReceive } = require('./modules/mission-receive');
const { MissionTick } = require('./modules/mission-tick');
const { MissionHooks } = require('./modules/mission-hooks');
const { Mouse } = require('./modules/mouse');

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
    checkExecutable();
    const gameDir = dirname(Process.mainModule.path);
    const appData = win.getEnv('APPDATA');
    if (!appData) throw new Error('APPDATA is not set');
    const saveDir = `${appData}\\.madgarden\\DR2C`;
    log.openLogFile(`${saveDir}\\online-js.log`);
    log.info(`Death Road Together JS ${globalThis.drtVersion || '?'}: game ${gameDir}, saves ${saveDir}`);

    const core = new OnlineCore(gameDir);
    core.saveDir = saveDir; core.gameDir = gameDir;
    core.claimHost(); // the bridge's dr_online_* calls do nothing from here on

    // DRT_NATIVE_MODULES=Crew,Sync: those modules aren't made (so they claim nothing): the core keeps its native
    // code for them (for comparing; only modules no other module uses)
    const leftOut = (win.getEnv('DRT_NATIVE_MODULES') || '').split(',').map(x => x.trim()).filter(Boolean);
    const classes = [Update, InviteCode, ReadyUp, VoteArt, VoteFlow, LobbyRules, TitleLayout, RunUi, MissionPanel, VoteUi, TextSize, Sync, Characters, PartyWords, Picker, LobbyFrame, QaTitle, Progression, Crew, RareLibrary, MissionSend, MissionReceive, MissionTick, MissionHooks, Mouse];
    const modules = classes.filter(C => !leftOut.includes(C.name)).map(C => new C(core));
    if (leftOut.length) log.info(`left native: ${leftOut.join(', ')}`);
    // modules that drive others find them by name (vote-ui runs the vote's steps each tick)
    core.modules = Object.fromEntries(modules.map(m => [m.constructor.name, m]));
    const bound = new NativeCallback(() => {
        log.info('core bound its script words; binding JS modules');
        for (const m of modules) {
            try { m.bind(); log.info(`${m.constructor.name}: words bound`); } catch (e) { log.error(`${m.constructor.name}: binding script words failed`, e); }
        }
    }, 'void', [], 'mscdecl');
    core.onBind(bound);
    keepAlive.push(bound); // C++ holds this pointer: a collected NativeCallback would crash the game

    // DRT_PROFILE=1: how long the online work (the core's tick, and every JS module in it or after it) takes
    // per frame, logged every 10 s
    const profile = win.getEnv('DRT_PROFILE') ? makeProfile() : null;
    let started = false;
    let failed = false;
    const start = when => {
        started = true;
        log.info(`starting the core (${when})`);
        const ok = core.start(Memory.allocAnsiString(gameDir), Memory.allocAnsiString(saveDir), 1);
        log.info(`core started (steam ${ok ? 'available' : 'unavailable'}): ${core.statusText()}`);
        for (const m of modules) { m.begin(); log.info(`${m.constructor.name}: begun`); }
    };
    // When the bridge starts the online core (right after its rare collection is ready) the core starts then,
    // as it did under the bridge: the developer's QA scripts run next and use the core's words. Its own
    // dr_online_start does nothing after the claim. Without the bridge's call, the first frame starts it.
    // Production: the core loaded this script through the Frida Gadget (drt-gadget.dll) from inside the
    // bridge's dr_online_start, which now waits for this start and runs it on the game's main thread.
    if (core.gadgetPending && core.gadgetPending()) {
        const gadgetStart = new NativeCallback(() => {
            if (started || failed) return;
            try { start("the bridge's call, through the Gadget"); } catch (e) { failed = true; log.error('starting the core failed; online is off for this session', e); }
        }, 'void', [], 'mscdecl');
        keepAlive.push(gadgetStart); // (the core keeps this pointer)
        core.setJsStart(gadgetStart);
        log.info("loaded by the Frida Gadget: the core starts this host at the bridge's call");
    }
    const bridgeStart = core.module.findExportByName('dr_online_start');
    if (bridgeStart) {
        Interceptor.attach(bridgeStart, {
            onEnter() {
                if (started || failed) return;
                try { start("the bridge's call"); } catch (e) { failed = true; log.error('starting the core failed; online is off for this session', e); }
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
