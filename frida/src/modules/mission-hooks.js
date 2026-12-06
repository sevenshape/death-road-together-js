'use strict';
// The game's call sites the online mission takes over, ported from src/online/mission_game.h hook_sites and
// mission_panel.h install. This module patches them itself (each a 5-byte call or jump, checked first):
//  - host, in a location: whatever a guest's survivor does runs "as that guest" (with_owner: the followed
//    player, its pad, its room and the camera on it for the one call): its timers, its events, its pad
//    (input_poll: the guest's last input), its human update (read_human_input: stick, buttons, the vehicle,
//    talking to someone, doors and room links), the links it follows, a dialogue it chose; NPCs following a
//    guest and zombies in a guest's room too;
//  - players' own survivors don't copy their leader in and out of the car (the follower logic): only bots;
//  - every new actor bumps its life counter (the guests tell a reused id from the old actor);
//  - the mission panel's hooks (mission-panel-rest.js): the world's buttons / start / keys while the panel
//    runs the world in the background, the options' return, gear swaps, focus, pop-ups, the world update;
//  - the event vote's click capture (vote-flow.js).
// Also here: a weapon change as a player (cycle_weapon) and a guest's car menu pick run as that guest.
// The state (survivors, epoch, life counters, the peers' inputs) stays in the core until step 36.
// DRT_PROFILE logs how many hooked calls a second and the time in them.

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');

const CAR_WORDS = ['car-get-out', 'car-start', 'car-go', 'car-honk'];
const LEADERS = ptr(0x9e20e8), FOLLOWED = ptr(0x9e223c), VIEW = ptr(0x9d6294), CAMERA = ptr(0xa10340), FRAME = ptr(0x530320);
const WORLD_UPDATE = ptr(0x4d1404), STOCK_WORLD_UPDATE = 0x457500;
const INPUT_BYTES = 10;

class MissionHooks {
    constructor(core) {
        this.core = core;
        const fn = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = {
            thingTimer: fn(0x4525f0, 'int', ['pointer', 'pointer', 'int', 'pointer', 'int']),
            actorEvent: fn(0x4468a0, 'int', ['pointer', 'int', 'pointer']),
            poll: fn(0x44c9e0, 'int', ['int', 'int', 'pointer']),
            humanInput: fn(0x45ea80, 'void', ['pointer']),
            link: fn(0x454b20, 'int', ['pointer', 'pointer', 'int', 'int']),
            runChoice: fn(0x48fa50, 'void', ['pointer']),
            newActor: fn(0x452710, 'pointer', ['int']),
            talk: fn(0x4555a0, 'void', ['pointer', 'pointer']),
            room: fn(0x47d2e0, 'int', ['int']),
            nearest: fn(0x45b9b0, 'pointer', ['pointer', 'int']),
            canReach: fn(0x45b800, 'int', ['pointer', 'pointer', 'int', 'int']),
            angle: fn(0x41d4e0, 'float', ['float', 'float']),
            use: fn(0x45e770, 'int', ['pointer', 'int', 'int']),
            door: fn(0x4683e0, 'int', ['pointer', 'pointer', 'int', 'int']),
            mapWidth: fn(0x47d580, 'int', []), mapHeight: fn(0x47d590, 'int', []), tile: fn(0x47d730, 'pointer', ['int', 'int']),
            worldButtons: fn(0x4794d0, 'int', ['int']), worldStart: fn(0x4751a0, 'int', ['int']), worldKey: fn(0x477a90, 'int', ['int']),
            health: fn(0x45c800, 'int', ['pointer']), characterOf: fn(0x45c500, 'pointer', ['pointer']),
            slotCount: fn(0x429b50, 'int', ['pointer']), slotWeapon: fn(0x429b80, 'int', ['pointer', 'int']),
            wield: fn(0x463440, 'void', ['pointer', 'int']), say: fn(0x44f9a0, 'void', ['pointer', 'pointer', 'int']),
        };
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.pollingSeat = 0;
        this.dialogue = { seat: -1, epoch: 0, character: 0 };
        this.input = Memory.alloc(INPUT_BYTES); this.camera = Memory.alloc(36); this.label = Memory.alloc(32);
        this.profile = win.getEnv('DRT_PROFILE') ? { calls: 0, slow: 0, ms: 0, at: 0 } : null;
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback(...a); }
        }, ret, args, 'mscdecl');
        const g = this.g;
        this.callbacks = {
            thingTimer: cb('thing timer', (t, o, e, h, fl) => this.thingTimer(t, o, e, h, fl), 'int', ['pointer', 'pointer', 'int', 'pointer', 'int'], (t, o, e, h, fl) => g.thingTimer(t, o, e, h, fl)),
            actorEvent: cb('actor event', (t, e, o) => this.actorEvent(t, e, o), 'int', ['pointer', 'int', 'pointer'], (t, e, o) => g.actorEvent(t, e, o)),
            inputPoll: cb('input poll', (pad, mode, axes) => this.inputPoll(pad, mode, axes), 'int', ['int', 'int', 'pointer'], (pad, mode, axes) => g.poll(pad, mode, axes)),
            humanInput: cb('human input', t => this.readHumanInput(t), 'void', ['pointer'], t => g.humanInput(t)),
            followLink: cb('follow link', (t, tile, x, y) => this.withOwner(t, () => g.link(t, tile, x, y)), 'int', ['pointer', 'pointer', 'int', 'int'], (t, tile, x, y) => g.link(t, tile, x, y)),
            dialogueChoice: cb('dialogue choice', h => this.dialogueChoice(h), 'void', ['pointer'], h => g.runChoice(h)),
            newActor: cb('new actor', kind => this.newActor(kind), 'pointer', ['int'], kind => g.newActor(kind)),
            playerSurvivor: cb('car follow', t => this.playerSurvivor(t), 'int', ['pointer'], () => 0),
            worldButtons: cb('world buttons', mode => (this.background() ? 0 : g.worldButtons(mode)), 'int', ['int'], mode => g.worldButtons(mode)),
            worldStart: cb('world start', who => (this.background() ? 0 : g.worldStart(who)), 'int', ['int'], who => g.worldStart(who)),
            worldKey: cb('world key', key => (this.background() ? 0 : g.worldKey(key)), 'int', ['int'], key => g.worldKey(key)),
            voteButtons: cb('vote buttons', mode => { const r = g.worldButtons(mode); this.voteCapture(); return r; }, 'int', ['int'], mode => g.worldButtons(mode)),
        };
        this.followCarStub = this.makeFollowCarStub();
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`mission hook (${what}) failed: the game's own call runs`, e);
    }
    bind() {}
    begin() {
        this.ms = this.core.mission(); this.mm = this.core.missionMore(); this.ts = this.core.missionTickState();
        this.hostingFlag = this.core.hostingFlag();
        this.installed = this.core.modules.MissionPanel.m.installed;
        const ok = this.install();
        this.installed.writeU8(ok ? 1 : 0);
        if (!ok) log.warn('Mission adapter unavailable for this executable.');
    }
    tick() {
        const p = this.profile;
        if (!p) return;
        const now = this.now();
        if (!p.at) p.at = now;
        if (now - p.at >= 5000) {
            log.info(`mission hooks: ${p.calls} calls, ${p.slow} as a guest, ${p.ms.toFixed(1)} ms in 5 s`);
            p.calls = 0; p.slow = 0; p.ms = 0; p.at = now;
        }
    }

    // --- install: every site checked before any is patched ---
    sites() {
        const c = this.callbacks, panel = this.core.modules.MissionPanel.hookTargets();
        return [
            [0x4571eb, 0x4525f0, c.thingTimer],
            [0x456bda, 0x4468a0, c.actorEvent], [0x456da6, 0x4468a0, c.actorEvent],
            [0x45ed74, 0x44c9e0, c.inputPoll],
            [0x46b63f, 0x4694a0, this.followCarStub], [0x46be44, 0x4694a0, this.followCarStub],
            [0x46716a, 0x45ea80, c.humanInput],
            [0x457518, 0x4794d0, c.worldButtons], [0x457543, 0x4751a0, c.worldStart],
            [0x4b032f, 0x478490, panel.optionsReturn],
            [0x457553, 0x477a90, c.worldKey], [0x4b0b57, 0x4b0350, panel.swapButtons],
            [0x4575b0, 0x4051b0, panel.focus], [0x457563, 0x48ae20, panel.popup],
            [0x4b8457, 0x454b20, c.followLink, 0xe9], [0x45519d, 0x454b20, c.followLink],
            [0x4339a2, 0x48fa50, c.dialogueChoice],
            [0x4338b9, 0x4794d0, c.voteButtons], [0x433903, 0x4794d0, c.voteButtons],
            [0x45c48b, 0x452710, c.newActor], [0x4c35f8, 0x452710, c.newActor],
        ];
    }
    install() {
        const sites = this.sites();
        for (const [at, original, , op = 0xe8] of sites) {
            const site = ptr(at);
            if (site.readU8() !== op || site.add(5).add(site.add(1).readS32()).toUInt32() !== original) return false;
        }
        if (WORLD_UPDATE.readU32() !== STOCK_WORLD_UPDATE) return false;
        for (const [at, , to, op = 0xe8] of sites) {
            const site = ptr(at);
            Memory.patchCode(site, 5, code => { code.writeU8(op); code.add(1).writeS32(to.sub(site.add(5)).toInt32()); });
        }
        // (the screen table shares its page with the game's data: put its own protection back after)
        const was = Process.findRangeByAddress(WORLD_UPDATE).protection;
        if (!was.includes('w')) Memory.protect(WORLD_UPDATE, 4, 'rw-');
        WORLD_UPDATE.writePointer(this.core.modules.MissionPanel.hookTargets().updateWorld);
        if (!was.includes('w')) Memory.protect(WORLD_UPDATE, 4, was);
        log.info(`mission hooks: ${sites.length} calls and the world update installed`);
        return true;
    }
    // the follower logic's call (0x4694a0) skipped for a player's own survivor; the caller passes the actor in edx
    makeFollowCarStub() {
        const stub = Memory.alloc(Process.pageSize), check = this.callbacks.playerSurvivor;
        Memory.protect(stub, Process.pageSize, 'rwx');
        {
            const w = new X86Writer(stub);
            w.putPushReg('eax'); w.putPushReg('ecx'); w.putPushReg('edx');
            w.putPushReg('edx'); w.putCallAddress(check); w.putAddRegImm('esp', 4);
            w.putTestRegReg('eax', 'eax');
            w.putPopReg('edx'); w.putPopReg('ecx'); w.putPopReg('eax');
            w.putJccShortLabel('jne', 'skip', 'no-hint');
            w.putPushU32(0x4694a0); w.putRet();
            w.putLabel('skip'); w.putRet();
            w.flush();
        }
        return stub;
    }

    // --- the core's state ---
    hosting() { return this.hostingFlag.readU8() !== 0; }
    activeHost() { return this.mm.active.readU8() !== 0 && this.hostingFlag.readU8() !== 0; }
    survivor(i) { return this.ms.survivor.add(4 * i).readPointer(); }
    seatOf(t) { for (let i = 0; i < 4; i++) if (this.survivor(i).equals(t)) return i; return -1; }
    epoch() { return this.ms.epoch.readU32(); }
    background() { return this.core.modules.MissionPanel.m.background.readU8() !== 0; }
    voteCapture() { const flow = this.core.modules.VoteFlow; if (flow) flow.capture(); }
    // a guest's input if it's fresh (this location, under 350 ms old), else null
    guestInput(seat) {
        if (!this.core.peerFreshInput(seat - 1, this.epoch(), this.input)) return null;
        const b = this.input;
        return { x: b.add(4).readS8(), y: b.add(5).readS8(), buttons: b.add(6).readU8() };
    }

    // --- with_owner: run action() as the guest whose survivor (or follower, or room) this is ---
    withOwner(t, action) {
        const prof = this.profile, t0 = prof ? Date.now() : 0;
        if (prof) prof.calls++;
        if (t.isNull() || !this.activeHost()) return action();
        let seat = this.seatOf(t);
        const kind = t.add(2).readU8();
        if (seat < 0 && kind === 1) {
            const id = t.add(0x148).readS32();
            if (this.core.fieldNpc(id)) {
                seat = this.core.followSeat(id);
                if (seat >= 0) t.add(0x2d4).writeU16(this.survivor(seat).readU16()); // native .ai.followid
            }
        }
        // off-camera zombies must see the survivor in their own room
        if (kind === 2) {
            const s0 = this.survivor(0), room = t.add(4).readU8();
            if (!s0.isNull() && s0.add(4).readU8() !== room) {
                for (let i = 1; i < 4; i++) { const s = this.survivor(i); if (!s.isNull() && s.add(4).readU8() === room) { seat = i; break; } }
            }
        }
        if (seat < 1 || !this.core.peerConnected(seat - 1) || this.survivor(seat).isNull()) return action();
        if (prof) prof.slow++;
        const owner = this.survivor(seat);
        const oldLeader = LEADERS.readPointer(), oldView = VIEW.readS32(), oldPad = FOLLOWED.readS32();
        Memory.copy(this.camera, CAMERA, 36);
        LEADERS.writePointer(owner); FOLLOWED.writeS32(0); VIEW.writeS32(owner.add(4).readU8());
        Memory.copy(CAMERA, owner.add(0x2c), 8);
        const previousSeat = this.pollingSeat;
        this.pollingSeat = seat;
        try { return action(); } finally {
            this.pollingSeat = previousSeat;
            LEADERS.writePointer(oldLeader); VIEW.writeS32(oldView); FOLLOWED.writeS32(oldPad);
            Memory.copy(CAMERA, this.camera, 36);
            if (prof) prof.ms += Date.now() - t0;
        }
    }
    // run script as "player" = another survivor: the followed slot swapped for the one call
    asPlayer(who, script) {
        let idx = FOLLOWED.readS32(); if (idx < 0 || idx > 3) idx = 0;
        const slot = LEADERS.add(4 * idx), keep = slot.readPointer();
        slot.writePointer(who);
        try { vm.evaluate(script); } finally { slot.writePointer(keep); }
    }

    // --- the hooks ---
    thingTimer(t, other, event, handler, flags) {
        const run = () => this.g.thingTimer(t, other, event, handler, flags);
        if (t.isNull() || t.add(2).readU8() !== 2) return run();
        return this.withOwner(t, run);
    }
    actorEvent(t, event, other) { return this.withOwner(t, () => this.g.actorEvent(t, event, other)); }
    inputPoll(pad, mode, axes) {
        if (!this.pollingSeat) {
            if (this.activeHost() && (this.mm.panelOpened.readU8() || this.survivor(0).isNull())) { axes.writeFloat(0); axes.add(4).writeFloat(0); return 0; }
            return this.g.poll(pad, mode, axes);
        }
        const v = this.core.peerConnected(this.pollingSeat - 1) ? this.guestInput(this.pollingSeat) : null;
        axes.writeFloat(v ? v.x / 127 : 0); axes.add(4).writeFloat(v ? v.y / 127 : 0);
        return v ? v.buttons : 0;
    }
    newActor(kind) {
        const t = this.g.newActor(kind);
        if (!t.isNull()) {
            const id = t.readU16();
            if (id && id <= this.ms.capacity) { const at = this.ms.life.add(4 * id); let n = (at.readU32() + 1) >>> 0; if (!n) n = 1; at.writeU32(n); }
        }
        return t;
    }
    playerSurvivor(t) {
        const p = this.mm.active.readU8() && this.hosting() && !t.isNull() && this.seatOf(t) >= 0;
        if (p) this.ts.followSkips.writeU32(this.ts.followSkips.readU32() + 1);
        return p ? 1 : 0;
    }
    // a CYOA choice runs after the dialogue returns: as the survivor who opened it, for its result pages too
    openDialogue(target, hero) {
        this.withOwner(hero, () => { this.g.talk(target, hero); return 0; });
        this.dialogue = { seat: this.seatOf(hero), epoch: this.epoch(), character: hero.add(0x148).readS32() };
        this.core.dialogueSeat().writeS32(this.dialogue.seat);
    }
    dialogueChoice(handler) {
        const run = () => { this.g.runChoice(handler); return 0; };
        const seat = this.core.dialogueSeat().readS32();
        if (!this.hosting() || !this.mm.active.readU8() || this.dialogue.epoch !== this.epoch() || seat < 1 || seat >= 4) { run(); return; }
        const hero = this.survivor(seat);
        if (hero.isNull() || !this.core.peerConnected(seat - 1) || hero.add(0x148).readS32() !== this.dialogue.character) return;
        const previous = this.g.room(hero.add(4).readU8());
        this.withOwner(hero, run);
        this.g.room(previous);
    }
    // whom a guest's survivor talks to: the game's own pick, else the nearest resident it can reach
    dialogueTarget(hero) {
        let target = this.g.nearest(hero, 8);
        const room = hero.add(4).readU8();
        if (!target.isNull() && target.add(4).readU8() === room) return target;
        const hx = hero.add(0x2c).readFloat(), hy = hero.add(0x30).readFloat();
        let nearest = 16 * 16; target = null;
        for (let id = 1; id <= this.ms.capacity; id++) {
            const npc = ptr(0x9632e0).add(id * 0x304);
            if (npc.readU16() !== id || npc.add(2).readU8() !== 1 || npc.add(4).readU8() !== room || this.seatOf(npc) >= 0 || npc.add(0x94).readPointer().isNull()) continue;
            const nx = npc.add(0x2c).readFloat(), ny = npc.add(0x30).readFloat();
            const dx = Math.fround(nx - hx), dy = Math.fround(ny - hy), distance = Math.fround(Math.fround(dx * dx) + Math.fround(dy * dy));
            const touching = distance <= 100 && Math.trunc(nx / 16) === Math.trunc(hx / 16) && Math.trunc(ny / 16) === Math.trunc(hy / 16);
            if (distance <= nearest && (touching || this.g.canReach(hero, npc, 8, 0))) { target = npc; nearest = distance; }
        }
        return target;
    }
    // host: a guest's survivor's human update, from the guest's last input
    readHumanInput(t) {
        const seat = this.activeHost() ? this.seatOf(t) : -1;
        if (seat < 1 || !this.core.peerConnected(seat - 1)) { this.g.humanInput(t); return; }
        const fresh = !(this.mm.panelViewOpened.readU8() & (1 << seat)) ? this.guestInput(seat) : null;
        const v = fresh || { x: 0, y: 0, buttons: 0 };
        Memory.copy(t.add(0x174), t.add(0x16c), 8); Memory.copy(t.add(0x264), t.add(0x260), 4);
        const before = t.add(0x264).readU32();
        t.add(0x260).writeU32(v.buttons);
        let x = Math.fround(v.x / 127), y = Math.fround(v.y / 127);
        const mag = Math.fround(Math.sqrt(Math.fround(Math.fround(x * x) + Math.fround(y * y))));
        if (mag > 1) { x = Math.fround(x / mag); y = Math.fround(y / mag); }
        t.add(0x16c).writeFloat(x); t.add(0x170).writeFloat(y); t.add(0x90).writeU8(0);
        if (x || y) t.add(0x158).writeFloat(this.g.angle(x, y));
        // native Use is bit 4: the current target adds its flags during human_update; one item is used
        const pressed = (v.buttons & ~before) >>> 0, interact = (pressed & 4) !== 0;
        const car = this.ts.missionCar.readU16();
        if (interact && !t.add(0x54).readU16() && car) {
            const c = ptr(0x9632e0).add(car * 0x304);
            const dx = Math.fround(c.add(0x2c).readFloat() - t.add(0x2c).readFloat()), dy = Math.fround(c.add(0x30).readFloat() - t.add(0x30).readFloat());
            if (c.readU16() === car && c.add(4).readU8() === t.add(4).readU8() && Math.fround(Math.fround(dx * dx) + Math.fround(dy * dy)) < 40 * 40) {
                this.asPlayer(t, 'mission.vehicle@ cyoa-car');
                this.core.log(`P${seat + 1} got in the vehicle`);
                return;
            }
        }
        if (interact) {
            t.add(0x270).writeU32(0x8000a1fe); t.add(0x274).writeU32(FRAME.readU32());
            const target = this.dialogueTarget(t);
            if (target) { t.add(0x270).writeU32(0); this.openDialogue(target, t); return; }
        }
        if (pressed & 2) { const flag = t.add(0x200).readU16() ? 0x4000 : 1; this.g.use(t, flag, 0); t.add(0x270).writeS32(flag); }
        if ((x || y) && !t.add(0x64).readU8()) {
            // only the tile in touching distance in the direction of travel; the host resolves its link
            const tx = Math.floor(Math.fround(t.add(0x2c).readFloat() + Math.fround(x * 10)) / 16), ty = Math.floor(Math.fround(t.add(0x30).readFloat() + Math.fround(y * 10)) / 16);
            const old = this.g.room(t.add(4).readU8());
            if (tx >= 0 && ty >= 0 && tx < this.g.mapWidth() && ty < this.g.mapHeight()) {
                const tile = this.g.tile(tx, ty), type = tile.readU8();
                if (type === 15 || type === 16) {
                    const dir = ptr(0x4d6e60).add(8 * (tile.add(0xfb).readU8() & 3));
                    if (Math.fround(Math.fround(dir.readFloat() * x) + Math.fround(dir.add(4).readFloat() * y)) > 0.5) {
                        const state = tile.add(0xe8).readS8();
                        if (type === 16 && state === 1) { if (interact) { t.add(0x270).writeU32(0); this.g.door(t, tile, tx, ty); } }
                        else if (type === 15 || state <= 0) this.withOwner(t, () => this.g.link(t, tile, tx, ty));
                    }
                }
            }
            this.g.room(old);
        }
    }

    // the mouse aim (mouse.js) for a survivor on the host: -1 the host's own pointer, 0 the game's auto-aim,
    // 1 the guest's own aim (its last fresh input), written to angle (dr_remote_mouse_angle)
    remoteMouseAngle(actor, angle) {
        if (!this.ms || !this.activeHost()) return -1;
        if (actor.isNull() || !actor.add(2).readU8() || actor.add(0x54).readU16() || this.core.voteShowing()) return 0;
        const seat = this.seatOf(actor);
        if (seat < 0 || (this.mm.panelViewOpened.readU8() & (1 << seat))) return 0;
        if (!seat) return this.mm.panelOpened.readU8() ? 0 : -1;
        const peer = this.peerViews || (this.peerViews = [0, 1, 2].map(i => this.core.missionPeer(i)));
        if (!peer[seat - 1].hasView.readU8() || !this.core.peerFreshInput(seat - 1, this.epoch(), this.input)) return 0;
        const aim = this.input.add(7).readU16();
        if (!aim) return 0;
        let a = Math.fround((aim - 1) * Math.fround(0.1));
        if (a > 180) a = Math.fround(a - 360);
        angle.writeFloat(a);
        return 1;
    }

    // --- run as a player ---
    // a weapon change by the wheel or a guest's steps (the game's own empty-slot line when it's empty)
    cycleWeapon(actor, steps) {
        if (actor.isNull() || !steps || !actor.add(2).readU8() || actor.add(0x54).readU16() || this.g.health(actor) <= 0) return;
        const ch = this.g.characterOf(actor), slots = ch.isNull() ? 0 : this.g.slotCount(ch), current = actor.add(0x1a0).readU8();
        if (slots < 2 || slots > 3 || current >= slots) return;
        const target = (current + (steps % slots) + slots) % slots;
        if (target === current) return;
        const previous = this.g.room(actor.add(4).readU8());
        this.withOwner(actor, () => {
            this.g.wield(actor, target);
            if (!this.g.slotWeapon(ch, target)) { this.label.writeAnsiString(`Empty slot ${target + 1}/${slots}`); this.g.say(actor, this.label, 0); }
            return 0;
        });
        this.g.room(previous);
    }
    // host: a guest's car menu pick, run as that guest (GET OUT gets only that guest out; bots following go too)
    carMenuPick(seat, word) {
        if (seat < 1 || seat > 3 || word < 0 || word > 3) return;
        const t = this.survivor(seat); if (t.isNull()) return;
        const v = t.add(0x54).readU16(); if (!v || v >= 600) return;
        const car = ptr(0x9632e0).add(v * 0x304), vx = car.add(0x38).readFloat();
        if (car.readU16() !== v || !Number.isFinite(vx) || Math.abs(vx) > 1) return;
        this.asPlayer(t, CAR_WORDS[word]);
        this.core.log(`P${seat + 1} car menu: ${CAR_WORDS[word]}`);
    }
}

module.exports = { MissionHooks };
