'use strict';
// The online core (steps 36-37): what dr_online.dll's C++ did besides Steam, in JavaScript. The frame (the
// lobby's checks, the commands, the packets' routing, every module's tick), the party and its seats, the
// allowlist, the content check and the pack fingerprint, the script words and the VM's boot hook, the keys,
// the test switches, and the state the modules share (blocks laid out as the C++ ones were, so the modules
// and their CModules read them as before). dr_online.dll is only Steam now: init, the lobby, friends and
// invites, the connections, the session handshake and the packets (src/online/online.cpp, drt_* exports).
// The modules (src/modules/) claim their parts with callbacks (NativeCallbacks), as they did with the C++.

const log = require('./log');
const vm = require('./vm');
const win = require('./win32');
const { Catalog, validCharacter } = require('./modules/characters');
const { isLobbyId } = require('./modules/invite-code');

const Version = '22'; // drnet::VersionText (src/online/protocol.h): the protocol the lobby advertises
const T = { Challenge: 1, Hello: 2, Ready: 3, Ping: 4, Pong: 5, Pick: 6, SeatUpdate: 7, Activity: 8, Award: 9, Collect: 10,
    MissionFrame: 11, MissionEnd: 15, VoteOpen: 21, VotePick: 23, LobbyRules: 26, StatGain: 27, LivingSeats: 28, ReturnLobby: 29,
    RoadPause: 30, Sound: 32, Light: 33, ReadyUp: 34, ReadyState: 35, Particles: 36, World: 37 };
const CHAR = 211, SEAT = 224, SEAT_CHAR = 8, CREW = 202, INPUT = 10, RESIDENT = 220, CAPACITY = 599, INVENTORY = 44;
const CREW_O = { look: 13, stats: 161, weapons: 174, stacks: 180, carried: 186 };
const Current = 100; // k_ESteamNetworkingAvailability_Current
const ZERO = uint64(0);

// a packet body for writeByteArray: a typed array's own bytes (one copy, no per-byte array), else as given
function packetBytes(b) { return b instanceof Uint8Array ? b.buffer.slice(b.byteOffset, b.byteOffset + b.length) : b; }
function dirname(path) {
    const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
    return i > 0 ? path.slice(0, i) : path;
}
const u64 = x => (x instanceof UInt64 ? x : uint64(String(x)));
const same = (a, b) => u64(a).equals(u64(b));
const isZero = x => u64(x).equals(ZERO);
function individual(id) {
    const v = u64(id), lo = v.and(0xffffffff).toNumber(), hi = v.shr(32).toNumber();
    return lo !== 0 && hi >>> 24 === 1 && ((hi >>> 20) & 15) === 1 && (hi & 0xfffff) === 1;
}
// drnet::Access::parse: up to 16 individual Steam IDs, comma separated (null: invalid)
function parseAccess(text) {
    const ids = [];
    const s = text.trim();
    if (!s) return ids;
    for (const part of s.split(',')) {
        const t = part.trim();
        if (!/^[0-9]+$/.test(t) || BigInt(t) >= 1n << 64n) return null;
        const id = uint64(t);
        if (!individual(id) || ids.some(x => x.equals(id)) || ids.length === 16) return null;
        ids.push(id);
    }
    return ids;
}

class OnlineCore {
    constructor(gameDir) {
        this.gameDirectory = gameDir;
        this.module = Process.findModuleByName('dr_online.dll') || Module.load(`${gameDir}\\dr_online.dll`);
        const fn = (name, ret, args) => {
            const at = this.module.findExportByName(name);
            if (!at) throw new Error(`dr_online.dll has no ${name}: rebuild it (tools/build_dll.sh) and reinstall`);
            return new NativeFunction(at, ret, args, 'mscdecl');
        };
        // the Steam layer
        this.steam = {
            init: fn('drt_steam_init', 'pointer', ['pointer', 'pointer', 'int']), state: fn('drt_steam_state', 'pointer', []),
            run: fn('drt_steam_run', 'void', []), pollPeers: fn('drt_steam_poll_peers', 'void', []), drops: fn('drt_drops', 'int', ['pointer', 'int']),
            take: fn('drt_lobby_take', 'int', ['pointer']), stop: fn('drt_steam_stop', 'void', []),
            create: fn('drt_lobby_create', 'int', ['int']), join: fn('drt_lobby_join', 'int', ['uint64']), listen: fn('drt_lobby_listen', 'int', []),
            connect: fn('drt_lobby_connect', 'int', []), leave: fn('drt_lobby_leave', 'void', []), owner: fn('drt_lobby_owner', 'uint64', []),
            member: fn('drt_lobby_member', 'int', ['uint64']), data: fn('drt_lobby_data', 'pointer', ['uint64', 'pointer']),
            setData: fn('drt_lobby_set_data', 'int', ['pointer', 'pointer']), setType: fn('drt_lobby_set_type', 'int', ['int']),
            joinable: fn('drt_joinable', 'int', ['int']), invite: fn('drt_lobby_invite', 'int', ['uint64']), loggedOn: fn('drt_logged_on', 'int', []),
            persona: fn('drt_persona', 'pointer', ['uint64']), isFriend: fn('drt_is_friend', 'int', ['uint64']),
            friendCount: fn('drt_friend_count', 'int', []), friendAt: fn('drt_friend_at', 'uint64', ['int']), friendLobby: fn('drt_friend_lobby', 'uint64', ['uint64']),
            takeInvite: fn('drt_take_invite', 'int', ['pointer']), queueInvite: fn('drt_queue_invite', 'void', ['uint64', 'uint64']),
            peerId: fn('drt_peer_id', 'uint64', ['int']), peerConnected: fn('drt_peer_connected', 'int', ['int']), peerReady: fn('drt_peer_ready', 'int', ['int']),
            send: fn('drt_send_peer', 'int', ['int', 'int', 'pointer', 'int']), broadcast: fn('drt_broadcast', 'int', ['int', 'pointer', 'int']),
            close: fn('drt_close_peer', 'void', ['int', 'pointer', 'int']),
        };
        this.claimHost = fn('drt_claim_host', 'void', []);
        this._mouseClaim = fn('drt_mouse_claim', 'void', ['pointer', 'pointer', 'pointer', 'pointer', 'pointer']);
        const opt = (name, ret, args) => (this.module.findExportByName(name) ? fn(name, ret, args) : null);
        this.gadgetPending = opt('drt_gadget_pending', 'int', []);
        this.setJsStart = opt('drt_set_js_start', 'void', ['pointer']);
        this.st = this.steam.state();
        this.packetBuffer = Memory.alloc(704);

        const k32 = Process.getModuleByName('kernel32.dll'), k = (n, r, a) => new NativeFunction(k32.getExportByName(n), r, a, 'stdcall');
        const ticks64 = k('GetTickCount64', 'uint64', []);
        this.ticks = () => ticks64().toNumber();
        this.iniString = k('GetPrivateProfileStringA', 'uint32', ['pointer', 'pointer', 'pointer', 'pointer', 'uint32', 'pointer']);
        this.iniInt = k('GetPrivateProfileIntA', 'uint32', ['pointer', 'pointer', 'int', 'pointer']);
        const g = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.game = {
            state: g(0x4069e0, 'int', []), close: g(0x4749f0, 'void', []), popState: g(0x474760, 'void', []), pushState: g(0x474780, 'void', ['int']),
            menu: g(0x48ae20, 'void', ['int']), enterRun: g(0x471fe0, 'void', []), enterTown: g(0x472010, 'void', []), card: g(0x47acf0, 'int', ['pointer', 'int']),
            character: g(0x428ae0, 'pointer', ['int']), petCount: g(0x489bb0, 'int', ['int']), follow: g(0x4548f0, 'void', ['int']),
            pop: g(0x425560, 'int', ['pointer']), popPointer: g(0x425370, 'pointer', ['pointer']), push: g(0x424b00, 'void', ['pointer', 'int']),
            boot: g(0x48fc20, 'int', ['pointer']),
        };

        this.makeState();
        this.claims();
        this.makeCallbacks();
        this.status = 'Not initialized';
        this.started = false; this.available = false; this.gameMode = true;
        this.command = 0; this.openLobby = false; this.wantOpen = false; this.inviteAfterCreate = false;
        this.accessValid = false; this.access = [];
        this.approvedHost = ZERO; this.acceptedLobby = ZERO; this.ownerFromInvite = ZERO;
        this.guests = []; this.removedGuests = []; this.friendPage = [ZERO, ZERO, ZERO, ZERO, ZERO];
        this.inviteNotice = false; this.lastPoll = 0; this.lastReport = 0; this.soundLogAt = 0;
        this.privateLobbyCreated = false; this.privateListenerCreated = false;
        this.guestDraft = null; this.kickSeat = -1; this.kickId = ZERO;
        this.joining = ''; this.connectAt = 0; this.overlayUsed = false;
        this.polling = false; this.droppedDuringPoll = 0;
        this.peerInputAt = [0, 0, 0];
        this.fingerprint = Memory.alloc(32); this.fingerprintHex = '';
        this.packStr = Memory.allocAnsiString(''.padEnd(64, ' ')); this.versionStr = Memory.allocAnsiString(Version);
        this.youStr = Memory.allocAnsiString('You'); this.emptyStr = Memory.allocAnsiString('');
        this.slots = { status: new vm.StringSlot(256), lobby: new vm.StringSlot(96), pack: new vm.StringSlot(96), label: new vm.StringSlot(64) };
        this.tests = { host: win.getEnv('DRTC_TEST_HOST') !== null, eval: win.getEnv('DRTC_TEST_EVAL'), autoplay: win.getEnv('DRTC_TEST_AUTOPLAY') !== null,
            keepFocus: win.getEnv('DRTC_TEST_KEEP_FOCUS') !== null };
        this.testState = { hostAt: 0, hostStage: 0, evalStart: 0, evalDone: 0, seenBallot: 0, ballotAt: 0, popupAt: 0, gearAt: 0, screenLog: 0 };
        this.bound = null;
        log.info(`dr_online.dll at ${this.module.base} (${this.module.path})`);
    }

    // ---- the shared state (the C++ layouts) ----
    makeState() {
        const keep = this.mem = [];
        const A = (n, init) => { const p = Memory.alloc(Math.max(n, 8)); keep.push(p); if (init) init(p); return p; };
        const minus1 = p => p.writeS32(-1);
        this.m = {
            seats: A(4 * SEAT), selectedSeat: A(4), draftSeat: A(4, minus1), modeStartAt: A(8), progressBaseline: A(128 * 4),
            roadState: A(1), runEnding: A(4), shownEnding: A(4), returnRequested: A(1), quitRequested: A(1), partyActive: A(1),
            guestOnRoad: A(1), townSession: A(1), inSharedRun: A(1),
            pickerPending: A(4, minus1), restartStartAt: A(8), restartAt: A(8), restartRequested: A(1), leftTitle: A(1), checkPortraitDraws: A(1),
            drawnPortraits: A(4), editPending: A(4, minus1), editSource: A(CHAR), inLobbyPicker: A(1), runSetup: A(1512),
            characterLabels: A(4 * 32), nameLabels: A(4 * 48), mouseX: A(4, minus1), mouseY: A(4, minus1),
            rareEvents: A(512 * 4), weaponLimit: A(4), gameMode: A(1, p => p.writeU8(1)), gameDir: Memory.allocAnsiString(this.gameDirectory),
            epoch: A(4), frame: A(4), life: A((CAPACITY + 1) * 4), survivor: A(16), character: A(16), residents: A((CAPACITY + 1) * RESIDENT),
            appearance: A(4 * CHAR), switchRequested: A(1), rosterStarted: A(1), active: A(1), remoteLiving: A(4, minus1), installed: A(1),
            roadTeam: A(8 * 4), crew: A(8 * CREW), nextCrew: A(8), crewDirty: A(1), roadNamesDirty: A(1), followPlayer: A(256 * 8),
            dialogueSeat: A(4, minus1), missionCar: A(2), followSkips: A(4), carMenu: A(52),
            panelView: A(208), panelPrevious: A(12 * INVENTORY), panelOpened: A(1), panelProjected: A(1), panelPage: A(4), panelPageCount: A(4),
            background: A(1), shownSlots: A(16), shownIds: A(16), lastTab: A(4, minus1),
            ballot: A(32, p => { p.add(19).writeByteArray([0xff, 0xff, 0xff, 0xff]); p.add(24).writeS32(-1); p.add(28).writeS32(-1); }),
            pendingChoice: A(4, minus1), sequence: A(4), resolving: A(1),
            prompt: A(49), marks: A(8), launched: A(4 * 8), sounded: A(4), body: A(5200), labels: A(8 * 80), receivedParts: A(4), displayed: A(1),
            lastRemote: A(4), administrative: A(1), localMenu: A(1), diceRoll: A(13), diceStarted: A(8), textLevel: A(4, p => p.writeS32(2)),
            soundSent: A(4), soundReceived: A(4), soundPlayed: A(4), noState: A(16),
        };
        keep.push(this.m.gameDir);
        this.guestState = this.m.noState;
        this.peers = [0, 1, 2].map(() => ({ hasView: A(1), missionEpoch: A(4), lastLiving: A(4, minus1), lastRules: A(38), lastCrew: A(8 * CREW), input: A(INPUT) }));
        this.shown = null; // the guest's shown frame header (world-view.js)
    }
    seatPtr(i) { return this.m.seats.add(SEAT * i); }
    seatIdOf(i) { return this.seatPtr(i).readU64(); }
    resetPeer(i) {
        const p = this.peers[i];
        p.hasView.writeU8(0); p.missionEpoch.writeU32(0); p.lastLiving.writeS32(-1);
        p.lastRules.writeByteArray(new Uint8Array(38).buffer); p.lastCrew.writeByteArray(new Uint8Array(8 * CREW).buffer);
        p.input.writeByteArray(new Uint8Array(INPUT).buffer); this.peerInputAt[i] = 0;
    }

    // ---- the modules' claims: their callbacks, called as functions here ----
    claims() {
        const wrap = (p, ret, args, dflt) => (p && !p.isNull() ? new NativeFunction(p, ret, args, 'mscdecl') : () => dflt);
        const none = () => undefined;
        this.js = {};
        const J = this.js;
        // defaults until a module claims
        Object.assign(J, {
            readyToggle: none, readyLabel: () => this.emptyStr, readyReceive: () => 0, readyTick: none, readyReset: none,
            inviteOverlay: () => 0, inviteCopy: () => 0, inviteJoin: () => 0, inviteHolds: () => 0, inviteAnnounce: none, inviteReset: none,
            votePick: () => 0, voteReceivePick: () => 0, voteReceive: () => 0, voteCapture: none, rulesReceive: () => 0,
            voteTick: none, voteClearPrompt: none, voteCloseHost: none, voteReset: none, titleLayout: none,
            roadKey: () => 0, receiveRoad: () => 0, receiveReturn: () => 0, receiveActivity: () => 0, runFrame: none,
            panelReceive: () => 0, panelReset: none, panelRefresh: none, panelNativeMenu: () => 0, panelRefreshMenu: none, panelKey: () => 0,
            textLoad: none, textOptions: none, textGaps: none, soundTick: none, soundReceive: () => 0, soundReset: none,
            lightTick: none, lightReceive: () => 0, lightReset: none, charValid: () => 0, charDescribe: none, charApply: none,
            partyNumber: () => 0, partyLabel: () => this.emptyStr, pickFreeze: () => 0, frameCard: null, frameFrame: none, toggleBot: none,
            progressBusy: () => 0, progressClear: none, previewJoin: none, previewTick: none, previewMatches: () => 0, finishJoin: none,
            publishShop: () => 0, progressTick: none, sharedProgress: () => 0, crewPublish: none, rareMayCopy: () => 0, rareReceive: () => 0,
            missionSend: none, missionReceive: () => 0, seatTick: none, missionTick: none, mouseClear: none, updateClick: none,
            viewReceive: () => 0, viewReset: none,
        });
        this.readyClaim = (toggle, label, receive, tick, reset, isReady, draw) => Object.assign(J, {
            readyToggle: wrap(toggle, 'void', []), readyLabel: wrap(label, 'pointer', [], this.emptyStr), readyReceive: wrap(receive, 'int', ['int', 'int', 'int', 'int'], 0),
            readyTick: wrap(tick, 'void', []), readyReset: wrap(reset, 'void', []) });
        this.inviteClaim = (overlay, copy, join, holds, announce, reset) => Object.assign(J, {
            inviteOverlay: wrap(overlay, 'int', [], 0), inviteCopy: wrap(copy, 'int', ['int'], 0), inviteJoin: wrap(join, 'int', [], 0),
            inviteHolds: wrap(holds, 'int', ['uint64'], 0), inviteAnnounce: wrap(announce, 'void', ['uint64', 'pointer']), inviteReset: wrap(reset, 'void', []) });
        this.voteClaim = (pick, receivePick, decide) => Object.assign(J, { votePick: wrap(pick, 'int', ['int', 'int'], 0), voteReceivePick: wrap(receivePick, 'int', ['int', 'uint32', 'int'], 0) });
        this.voteClaimMore = (openHost, receive, capture) => Object.assign(J, { voteReceive: wrap(receive, 'int', ['int', 'pointer', 'int'], 0), voteCapture: wrap(capture, 'void', []) });
        this.rulesClaim = (publish, receive) => Object.assign(J, { rulesReceive: wrap(receive, 'int', ['pointer', 'int'], 0) });
        this.rulesSettings = null; // set by lobby-rules.js: the vote settings when JS owns them
        this.voteClaimUi = (tick, clearPrompt, closeHost, reset) => Object.assign(J, { voteTick: wrap(tick, 'void', []), voteClearPrompt: wrap(clearPrompt, 'void', []),
            voteCloseHost: wrap(closeHost, 'void', []), voteReset: wrap(reset, 'void', []) });
        this.titleClaim = layout => { J.titleLayout = wrap(layout, 'void', []); };
        this.runClaim = (roadKey, receiveRoad, receiveReturn, receiveActivity, frame) => Object.assign(J, {
            roadKey: wrap(roadKey, 'int', [], 0), receiveRoad: wrap(receiveRoad, 'int', ['int'], 0), receiveReturn: wrap(receiveReturn, 'int', ['int'], 0),
            receiveActivity: wrap(receiveActivity, 'int', ['int'], 0), runFrame: wrap(frame, 'void', []) });
        this.panelClaim = receive => { J.panelReceive = wrap(receive, 'int', ['int', 'int', 'pointer', 'int'], 0); };
        this.panelClaimMore = table => {
            const at = i => table.add(4 * i).readPointer();
            Object.assign(J, { panelRefresh: wrap(at(1), 'void', []), panelReset: wrap(at(2), 'void', []), panelNativeMenu: wrap(at(5), 'int', [], 0),
                panelRefreshMenu: wrap(at(9), 'void', []), panelKey: wrap(at(10), 'int', ['int'], 0) });
        };
        this.textClaim = (load, options, gaps) => Object.assign(J, { textLoad: wrap(load, 'void', []), textOptions: wrap(options, 'void', []), textGaps: wrap(gaps, 'void', []) });
        this.syncClaim = (soundTick, soundReceive, soundReset, lightTick, lightReceive, lightReset) => Object.assign(J, {
            soundTick: wrap(soundTick, 'void', []), soundReceive: wrap(soundReceive, 'int', ['pointer', 'int'], 0), soundReset: wrap(soundReset, 'void', []),
            lightTick: wrap(lightTick, 'void', []), lightReceive: wrap(lightReceive, 'int', ['pointer', 'int'], 0), lightReset: wrap(lightReset, 'void', []) });
        this.characterClaim = (valid, describe, apply) => Object.assign(J, { charValid: wrap(valid, 'int', ['pointer'], 0),
            charDescribe: wrap(describe, 'void', ['pointer', 'int', 'pointer']), charApply: wrap(apply, 'void', ['pointer', 'pointer', 'int']) });
        this.partyClaim = (number, label) => Object.assign(J, { partyNumber: wrap(number, 'int', ['int', 'int'], 0), partyLabel: wrap(label, 'pointer', ['int', 'int'], this.emptyStr) });
        this.pickClaim = table => { J.pickFreeze = wrap(table.add(8).readPointer(), 'int', [], 0); };
        this.frameClaim = (card, frame, toggle) => Object.assign(J, { frameCard: card && !card.isNull() ? wrap(card, 'int', ['pointer', 'int'], 0) : null,
            frameFrame: wrap(frame, 'void', []), toggleBot: wrap(toggle, 'void', ['int']) });
        this.progressClaim = table => {
            const at = i => table.add(4 * i).readPointer();
            Object.assign(J, { progressBusy: wrap(at(0), 'int', [], 0), progressClear: wrap(at(1), 'void', []), previewJoin: wrap(at(2), 'void', ['uint64']),
                previewTick: wrap(at(3), 'void', []), previewMatches: wrap(at(4), 'int', ['uint64'], 0), finishJoin: wrap(at(5), 'void', []),
                publishShop: wrap(at(6), 'int', [], 0), progressTick: wrap(at(7), 'void', []), sharedProgress: wrap(at(8), 'int', ['pointer', 'int'], 0) });
        };
        this.crewClaim = (read, publish) => { J.crewPublish = wrap(publish, 'void', []); };
        this.rareClaim = table => Object.assign(J, { rareMayCopy: wrap(table.readPointer(), 'int', ['pointer'], 0), rareReceive: wrap(table.add(12).readPointer(), 'int', ['pointer'], 0) });
        this.missionSendClaim = send => { J.missionSend = wrap(send, 'void', []); };
        this.missionReceiveClaim = (receive, tick) => Object.assign(J, { missionReceive: wrap(receive, 'int', ['int', 'int', 'pointer', 'int'], 0), seatTick: wrap(tick, 'void', []) });
        this.missionTickClaim = tick => { J.missionTick = wrap(tick, 'void', []); };
        this.mouseClaim = (settings, pointer, edge, clear, aim) => { J.mouseClear = wrap(clear, 'void', []); this._mouseClaim(settings, pointer, edge, clear, aim); };
        this.updateClaim = click => { J.updateClick = wrap(click, 'void', []); };
        this.updateState = () => {};
        this.viewClaim = (stateTable, receive, reset, shown) => {
            this.guestState = stateTable; this.shown = shown;
            Object.assign(J, { viewReceive: wrap(receive, 'int', ['pointer'], 0), viewReset: wrap(reset, 'void', []) });
        };
        this.onBind = f => { this.bound = f; };
    }

    // ---- callbacks native code calls (Steam's permit / packet, the title's buttons, the script words) ----
    makeCallbacks() {
        const keep = this.callbacks = [];
        const cb = (f, ret, args, fallback) => {
            const c = new NativeCallback((...a) => { try { return f(...a); } catch (e) { log.error('core callback failed', e); return fallback; } }, ret, args, 'mscdecl');
            keep.push(c); return c;
        };
        this.steamCallbacks = Memory.alloc(8);
        this.steamCallbacks.writePointer(cb((id, connecting) => (this.permit(id, connecting !== 0) ? 1 : 0), 'int', ['uint64', 'int'], 0));
        this.steamCallbacks.add(4).writePointer(cb((i, type, body, size) => (this.receive(i, type, body, size) ? 1 : 0), 'int', ['int', 'int', 'pointer', 'int'], 0));
        const action = f => cb(f, 'void', [], undefined);
        this.actions = {
            card: cb((button, event) => (this.js.frameCard ? this.js.frameCard(button, event) : this.game.card(button, event)), 'int', ['pointer', 'int'], 0),
            invite: action(() => { if (this.flag('guestOnRoad') && !this.hosting()) { this.js.roadKey(); return; } this.command = 3; }),
            toggle: action(() => { if (this.flag('guestOnRoad') && !this.hosting()) vm.evaluate('dr-road-roster'); else this.command = 6; }),
            leaveLobby: action(() => { if (!this.lobbyId().equals(ZERO) && !this.busy()) this.leave(); }),
            openExtra: action(() => vm.evaluate('dr-extra')),
            enterRun: action(() => { if (!this.lobbyId().equals(ZERO) && !this.hosting()) return; vm.evaluate('dr-mode-screen'); }),
            enterTown: action(() => this.enterTown()),
            readyToggle: action(() => this.js.readyToggle()),
            updateClicked: action(() => this.js.updateClick()),
            kick: action(() => this.kickSelected()),
            restartRun: action(() => this.restartRun()),
            dismissLocalPanel: action(() => this.dismissLocalPanel()),
        };
        this.logCallback = cb(text => this.log(text.readCString()), 'void', ['pointer'], undefined);
        this.bootHook = cb(path => {
            const result = this.game.boot(path);
            // starting a run rebuilds the VM before posting its first game event
            if (vm.find('dr-party-action')) this.bindVm();
            return result;
        }, 'int', ['pointer'], 0);
    }

    // ---- small reads ----
    lobbyId() { return this.st.add(8).readU64(); }
    hostId() { return this.st.add(16).readU64(); }
    selfId() { return this.st.readU64(); }
    hosting() { return this.st.add(24).readU8() !== 0; }
    busy() { return this.st.add(26).readU8() !== 0; }
    flag(name) { return this.m[name].readU8() !== 0; }
    setFlag(name, v) { this.m[name].writeU8(v ? 1 : 0); }
    state() { return this.game.state() >>> 0; }
    atTitle() { const s = this.state(); return s === 0x4d147c || s === 0x4d145c; }
    partyActive() { return this.flag('partyActive'); }
    lobby() {
        const s = this.st;
        return { lobby: s.add(8).readU64(), hosting: s.add(24).readU8() !== 0, openLobby: this.openLobby, busy: s.add(26).readU8() !== 0,
            matchmaking: s.add(36).readPointer(), friends: s.add(40).readPointer(), utils: s.add(44).readPointer() };
    }
    hostingFlag() { return this.st.add(24); }

    // ---- status and logs ----
    statusText() { return this.status; }
    setStatus(text) { this.status = String(text).slice(0, 255); this.logLine(this.status); }
    logLine(text) {
        try {
            if (!this.onlineLog) this.onlineLog = new File(`${this.saveDir}\\online.log`, 'a');
            this.onlineLog.write(`${this.ticks()} ${text}\n`); this.onlineLog.flush();
        } catch (e) { /* (no log file: the JS log still has it) */ }
    }
    log(text) { this.logLine(text); log.info(text); }
    configDir() { return this.configDirectory; }
    showInviteStatus(text) { this.setStatus(text); this.inviteNotice = this.gameMode; }
    report() {
        const ready = [0, 1, 2].some(i => this.steam.peerReady(i));
        const text = `{\n "interfaces_available":${this.available},\n "self_steam_id":"${this.selfId()}",\n "auth_status":${this.st.add(28).readS32()},\n` +
            ` "relay_status":${this.st.add(32).readS32()},\n "private_lobby_created":${this.privateLobbyCreated},\n "private_listener_created":${this.privateListenerCreated},\n` +
            ` "lobby_id":"${this.lobbyId()}",\n "allowed_peers":${this.access.length},\n "transport_ready":${ready},\n "pongs_received":${this.st.add(48).readU32()},\n "playable_online":false\n}\n`;
        try { const f = new File(`${this.saveDir}\\online-probe.json`, 'w'); f.write(text); f.close(); } catch (e) { /* (optional) */ }
    }

    // ---- start, tick, keys, stop ----
    start(gameDir, saveDir) {
        if (this.started) return this.available;
        this.saveDir = saveDir;
        const installed = win.getEnv('DRTC_ONLINE_CONFIG');
        this.configDirectory = installed || `${gameDir}\\..\\config`;
        this.configPath = Memory.allocAnsiString(`${this.configDirectory}\\access.ini`);
        this.started = true;
        this.loadAccess();
        if (this.loadFingerprint() && this.loadCatalog(gameDir)) {
            const text = this.steam.init(this.fingerprint, this.steamCallbacks, 1).readCString();
            this.available = this.st.add(25).readU8() !== 0;
            this.setStatus(text);
            const lobby = win.getEnv('DRTC_CONNECT_LOBBY');
            if (this.available && lobby && /^[0-9]{1,20}$/.test(lobby) && BigInt(lobby) < (1n << 64n) - 1n) this.steam.queueInvite(uint64(lobby), ZERO);
        } else this.setStatus('Launch from the Online Mod folder to verify the installed mod pack and cosmetics.');
        this.clearParty();
        if (!this.installBootHook()) this.logLine('Online VM startup hook unavailable.');
        this.bindVm();
        this.report();
        return this.available;
    }
    loadFingerprint() {
        const v = win.getEnv('DRTC_ONLINE_FINGERPRINT');
        if (!v || !/^[0-9a-f]{64}$/.test(v)) return false;
        this.fingerprint.writeByteArray(v.match(/../g).map(h => parseInt(h, 16)));
        this.fingerprintHex = v; this.packStr.writeAnsiString(v);
        return true;
    }
    loadCatalog(gameDir) {
        try { const c = new Catalog(); c.load(new Uint8Array(File.readAllBytes(`${gameDir}\\online-content.dat`))); return !!c.ready; } catch (e) { return false; }
    }
    ini(section, key, size = 2048) {
        const out = Memory.alloc(size);
        const n = this.iniString(Memory.allocAnsiString(section), Memory.allocAnsiString(key), Memory.allocAnsiString(''), out, size, this.configPath);
        return { text: out.readCString(), full: n >= size - 1 };
    }
    loadAccess() {
        const { text, full } = this.ini('Access', 'AllowedSteamIDs');
        const ids = full ? null : parseAccess(text);
        if (!ids) { this.accessValid = false; this.access = []; this.setStatus('Invalid allowlist. Access denied to everyone.'); return false; }
        this.accessValid = true; this.access = ids; return true;
    }
    installBootHook() {
        const site = ptr(0x4901a1);
        const stock = [0xe8, 0x7a, 0xfa, 0xff, 0xff];
        const now = Array.from(new Uint8Array(site.readByteArray(5)));
        if (now.some((b, i) => b !== stock[i])) return false;
        const rel = this.bootHook.sub(site.add(5)).toInt32();
        Memory.patchCode(site, 5, code => { code.writeU8(0xe8); code.add(1).writeS32(rel); });
        return true;
    }
    // the core's script words (and the party's), then the modules' (host.js's bound)
    bindVm() {
        this.m.rareEvents.writeByteArray(new Uint8Array(512 * 4).buffer);
        const pop = v => this.game.pop(v);
        vm.define('dr-party-action-native', v => { const op = pop(v), arg = pop(v); this.game.push(v, this.js.partyNumber(op, arg) | 0); });
        vm.define('dr-party-label-native', v => {
            const op = pop(v), i = pop(v); const s = this.js.partyLabel(op, i);
            this.slots.label.push(v, s && !s.isNull() ? (s.readCString() || '') : '');
        });
        vm.define('dr-party-import-event', v => { const id = pop(v), w = this.game.popPointer(v); if (id > 0 && id < 512) this.m.rareEvents.add(4 * id).writePointer(w); });
        vm.evaluate("' dr-party-action-native to dr-party-action ' dr-party-label-native to dr-party-label");
        vm.evaluate("weapondef{ WEAPON_COUNT } 23 dr-party-action drop ' dr-party-import-event dr-install-event-refs");
        vm.define('dr-online-command-native', v => { const n = pop(v); if (n >= 1 && n <= 6) this.command = n; });
        vm.define('dr-online-status-native', v => this.slots.status.push(v, this.status));
        vm.define('dr-online-lobby-native', v => this.slots.lobby.push(v, `Lobby: ${this.lobbyId()} | Allowed peers: ${this.access.length}`));
        vm.define('dr-online-pack-native', v => this.slots.pack.push(v, `Mod pack ID: ${this.fingerprintHex || 'UNVERIFIED'}`));
        vm.evaluate("' dr-online-command-native to dr-online-command ' dr-online-status-native to dr-online-status ' dr-online-lobby-native to dr-online-lobby ' dr-online-pack-native to dr-online-pack");
        if (this.bound) this.bound();
    }

    tick() {
        if (!this.started) return;
        const now = this.ticks();
        if (this.available) {
            this.steam.run();
            this.lobbyAnswer();
            this.testHost();
            if (this.connectAt && now >= this.connectAt) {
                this.connectAt = 0;
                if (!this.lobbyId().equals(ZERO) && !this.hosting() && !this.steam.peerConnected(0)) this.connectHost();
            }
            if (this.gameMode) { this.pumpInvite(); this.js.previewTick(); }
            if (!this.lobbyId().equals(ZERO) && now - this.lastPoll > 1000) {
                this.loadAccess(); this.lastPoll = now;
                if (this.gameMode && this.hosting() && !this.partyActive()) this.js.publishShop();
                if (!this.steam.loggedOn() || !this.steam.owner().equals(this.hostId()) || !this.steam.member(this.selfId())) {
                    this.leave(); this.setStatus('Steam connection or lobby ownership changed.');
                } else if (!this.packMatches()) { this.leave(); this.setStatus('Mod pack ID or protocol changed. Lobby closed; no downloads allowed.'); }
            }
            this.polling = true; this.droppedDuringPoll = 0;
            try { this.steam.pollPeers(); } finally { this.polling = false; }
            this.handleDrops();
            this.runCommand();
        } else this.command = 0;
        this.testEval();
        this.testAutoplay();
        if (this.gameMode) {
            const J = this.js;
            J.textLoad(); if (this.state() === 0x4d14bc) J.textOptions(); J.runFrame(); // (update_online_ui)
            J.seatTick(); J.progressTick(); J.voteTick(); J.missionTick(); this.soundTick(); J.lightTick(); J.readyTick(); J.frameFrame(); J.textGaps();
        }
        if (now - this.lastReport > 1000) { this.report(); this.lastReport = now; }
    }
    soundTick() {
        this.js.soundTick();
        const now = this.ticks();
        if (this.partyActive() && now - this.soundLogAt > 10000) {
            this.soundLogAt = now;
            this.logLine(`sound: sent ${this.m.soundSent.readU32()}, received ${this.m.soundReceived.readU32()}, played ${this.m.soundPlayed.readU32()}`);
        }
    }
    packMatches() {
        const l = this.lobbyId();
        return this.lobbyData(l, 'drtc-online-protocol') === Version && this.lobbyData(l, 'drtc-online-pack') === this.fingerprintHex;
    }
    lobbyData(lobby, key) { return this.steam.data(u64(lobby), Memory.allocAnsiString(key)).readCString() || ''; }
    // the lobby call's answer (poll_lobby's game side)
    lobbyAnswer() {
        const r = Memory.alloc(16);
        const kind = this.steam.take(r);
        if (!kind) return;
        const code = r.add(4).readS32();
        if (code === -2) { this.js.progressClear(); this.approvedHost = this.acceptedLobby = ZERO; this.showInviteStatus('Steam lobby request failed.'); return; }
        if (kind === 1) {
            if (code !== 0) { this.setStatus('Private lobby creation failed.'); return; }
            if (!this.steam.owner().equals(this.selfId()) || !this.steam.member(this.selfId())) { this.leave(); this.setStatus('Lobby ownership check failed.'); return; }
            const set = (k, v) => this.steam.setData(Memory.allocAnsiString(k), Memory.allocAnsiString(v)) !== 0;
            if (!set('drtc-online-protocol', Version) || !set('drtc-online-pack', this.fingerprintHex)) { this.leave(); this.setStatus('Lobby metadata setup failed.'); return; }
            if (this.gameMode && !this.js.publishShop()) { this.leave(); this.setStatus('Could not publish Unlocks upgrades.'); return; }
            this.privateLobbyCreated = true; this.seatPtr(0).writeU64(this.selfId()); this.openLobby = this.wantOpen;
            if (!this.steam.listen()) { this.leave(); this.setStatus('Steam relay listener unavailable.'); return; }
            this.privateListenerCreated = true;
            this.setStatus(this.openLobby ? 'Lobby open to Steam friends.' : 'Private lobby ready.');
            if (this.inviteAfterCreate && this.gameMode) vm.evaluate('dr-invite-friends');
            return;
        }
        if (code !== 0) {
            const why = { 2: 'it no longer exists', 3: 'not allowed (needs an invite or friend)', 4: "it's full", 6: 'banned', 7: 'limited account', 8: 'clan disabled',
                9: 'community ban', 10: 'blocked you', 11: 'you blocked them', [-1]: 'no answer' }[code] || 'error';
            const t = `Couldn't join the lobby (Steam: ${why}). Ask your friend for a new invite or code.`;
            this.logLine(t); this.js.progressClear(); this.approvedHost = this.acceptedLobby = ZERO; this.showInviteStatus(t); return;
        }
        if (this.gameMode) this.dismissLocalPanel();
        const lobby = this.lobbyId(), host = this.hostId();
        if (this.gameMode && !this.js.previewMatches(lobby)) { this.leave(); this.showInviteStatus('The host upgrades changed. Join again to review them.'); return; }
        if (!this.packMatches()) { this.leave(); this.setStatus('Mod pack ID differs. Install the same mods and online version. No files will be downloaded.'); return; }
        if (same(this.ownerFromInvite, lobby) && isZero(this.approvedHost) && this.steam.isFriend(host)) this.approvedHost = host;
        if (this.joining && isZero(this.approvedHost)) this.approvedHost = host; // (joined with a friend code)
        this.ownerFromInvite = ZERO;
        if ((!isZero(this.approvedHost) && !same(host, this.approvedHost)) || !this.steam.member(this.selfId()) || !this.allowedFully(host)) {
            this.leave(); this.showInviteStatus('Host is not allowed.'); return;
        }
        // with a friend code: our secret goes into our lobby member data first, and we connect once the host can see it
        if (this.joining) { this.js.inviteAnnounce(lobby, Memory.allocAnsiString(this.joining)); this.connectAt = this.ticks() + 2000; this.setStatus('Joining with the friend code...'); return; }
        this.connectHost();
    }
    connectHost() {
        if (!this.steam.connect()) { this.leave(); this.setStatus('Steam relay connection failed.'); } else this.setStatus('Connecting to the authenticated lobby owner...');
    }
    runCommand() {
        if (!this.command) return;
        const action = this.command; this.command = 0;
        const lobby = this.lobbyId(), noLobby = lobby.equals(ZERO), busy = this.busy();
        if ((action === 1 || action === 3 || action === 6) && noLobby && !busy) {
            if (!this.loadAccess()) return;
            if (this.st.add(28).readS32() !== Current || this.st.add(32).readS32() !== Current) { this.setStatus('Steam authentication/relay is still unavailable. Refresh and retry.'); return; }
            this.wantOpen = action === 6; this.inviteAfterCreate = action === 3;
            this.steam.create(this.wantOpen ? 1 : 0); this.setStatus('Creating the four-player lobby...');
        } else if (action === 2 && noLobby && !busy) {
            if (!this.loadAccess()) return;
            const text = this.ini('Access', 'JoinLobby', 32).text;
            const fromAccepted = !isZero(this.acceptedLobby);
            let id = /^[0-9]{1,20}$/.test(text) && BigInt(text) < 1n << 64n ? BigInt(text) : 0n;
            if (fromAccepted) { id = BigInt(this.acceptedLobby.toString()); this.acceptedLobby = ZERO; }
            if (!id || !isLobbyId(id)) { this.setStatus('Set a valid JoinLobby ID in Online Mod/config/access.ini first.'); return; }
            const lobbyId = uint64(id.toString());
            if (!fromAccepted || !same(this.ownerFromInvite, lobbyId)) this.ownerFromInvite = ZERO;
            this.js.previewJoin(lobbyId);
        } else if (action === 6 && this.hosting() && !this.partyActive()) {
            if (this.steam.setType(this.openLobby ? 0 : 1)) {
                if (this.openLobby) for (let i = 0; i < 3; i++) if (this.steam.peerReady(i)) this.grant(this.steam.peerId(i));
                this.inviteAfterCreate = false; this.openLobby = !this.openLobby;
                this.setStatus(this.openLobby ? 'Lobby open to Steam friends.' : 'Lobby is invite only.');
            }
        } else if (action === 3 && !noLobby && this.hosting() && !this.partyActive()) { if (this.gameMode) vm.evaluate('dr-invite-friends'); }
        else if (action === 4 && !busy) this.leave();
        else if (action === 5) this.loadAccess();
    }
    key(event) {
        const type = event.readU32(), scan = event.add(16).readU32(), b12 = event.add(12).readU8(), b13 = event.add(13).readU8();
        // Tests (several copies side by side): DRTC_TEST_KEEP_FOCUS hides focus losses, which pause the game.
        if (this.tests.keepFocus && type === 0x200 && b12 === 13) return 1;
        if (type === 0x400 || type === 0x401 || type === 0x402) { this.m.mouseX.writeS32(event.add(20).readS32()); this.m.mouseY.writeS32(event.add(24).readS32()); }
        if (((type === 0x300 && !b13 && (scan === 41 || scan === 44)) || (type === 0x651 && b12 === 6)) && this.js.roadKey()) return 1;
        if (type === 0x651 && b12 === 6 && this.js.panelKey(41)) return 1;
        if (type !== 0x300 || b13) return 0;
        if (this.js.panelKey(scan)) return 1;
        if (scan === 43 && this.missionCycleKey()) return 1;
        if (scan !== 41) return 0;
        const current = this.state();
        if (current === 0x4d1364 || current === 0x4d1374 || current === 0x4d1400) { this.game.menu(current === 0x4d1400 ? 0x4b4640 : 0x4b4420); return 1; }
        if (current === 0x4d14ec) {
            const popup = ptr(0x87b164).readU32();
            if (popup === 0x4b4420 || popup === 0x4b4640 || popup === 0x4b4530) { this.game.close(); return 1; }
        }
        return 0;
    }
    stop() {
        if (!this.started) return;
        if (this.available) { this.leave(); this.steam.stop(); }
        this.report(); this.started = false;
    }

    // ---- who may connect, and the party ----
    removed(id) { return this.removedGuests.some(x => x.equals(u64(id))); }
    granted(id) { return this.guests.some(x => x.equals(u64(id))); }
    grant(id) { if (!this.granted(id)) { if (this.guests.length >= 16) return false; this.guests.push(u64(id)); } return true; }
    holdsCode(id) { return this.hosting() && !this.lobbyId().equals(ZERO) && this.js.inviteHolds(u64(id)) !== 0; }
    // JS's part of allowed() (Steam's: authenticated, an individual, not us, a lobby member)
    permit(id, connecting) {
        if (connecting && this.partyActive()) return false;
        const hosting = this.hosting(), approved = !isZero(this.approvedHost) && same(id, this.approvedHost);
        return !this.removed(id) && this.accessValid &&
            (this.steam.isFriend(id) !== 0 || this.holdsCode(id) || (!hosting && !!this.joining && approved)) &&
            (this.access.some(x => x.equals(u64(id))) || (hosting && (this.openLobby || this.granted(id) || this.holdsCode(id) || this.overlayUsed)) || (!hosting && approved));
    }
    allowedFully(id) { return individual(id) && !same(id, this.selfId()) && this.steam.member(u64(id)) !== 0 && this.permit(id, false); }
    clearParty() {
        this.m.seats.writeByteArray(new Uint8Array(4 * SEAT).buffer); this.seatPtr(0).writeU64(this.selfId());
        for (const f of ['guestOnRoad', 'inSharedRun', 'leftTitle', 'partyActive', 'townSession']) this.setFlag(f, false);
        this.guestDraft = null; this.m.selectedSeat.writeS32(0);
    }
    resetRunNavigation() {
        this.m.roadState.writeU8(0); this.m.followPlayer.writeByteArray(new Uint8Array(256 * 8).buffer);
        this.m.runEnding.writeU32(0); this.m.shownEnding.writeU32(0); this.setFlag('returnRequested', false); this.setFlag('quitRequested', false);
    }
    leave() {
        this.js.progressClear(); this.resetRunNavigation(); this.removedGuests = [];
        this.js.voteReset(); this.missionReset(); this.js.soundReset(); this.js.readyReset(); this.js.lightReset(); this.js.viewReset();
        this.steam.leave();
        for (let i = 0; i < 3; i++) this.resetPeer(i);
        this.guests = []; this.clearParty(); this.ownerFromInvite = ZERO; this.wantOpen = this.openLobby = this.inviteAfterCreate = false;
        this.approvedHost = this.acceptedLobby = ZERO;
        this.joining = ''; this.connectAt = 0; this.overlayUsed = false; this.js.inviteReset();
        this.setStatus('Lobby closed.');
    }
    // a peer closed here (or by Steam): its seat and its state
    closedPeer(i) { this.resetPeer(i); if (this.hosting()) this.seatPtr(i + 1).writeByteArray(new Uint8Array(SEAT).buffer); }
    closePeer(i, why, reason = 4001) {
        if (i < 0 || i > 2) return;
        const had = this.steam.peerConnected(i) !== 0;
        this.steam.close(i, Memory.allocAnsiString(why), reason);
        this.closedPeer(i);
        if (had && this.polling) this.droppedDuringPoll |= 1 << i;
    }
    _closePeer(i, why) { this.closePeer(i, why.readCString() || 'Closed'); }
    handleDrops() {
        const out = Memory.alloc(16 * 12);
        const n = this.steam.drops(out, 16);
        const messages = { 1: 'Transport handshake timed out.', 2: 'Peer permission revoked.', 3: 'Peer disconnected: invalid message or mismatched pack.', 4: 'Peer timed out.' };
        let dropped = this.droppedDuringPoll, removedUs = false;
        for (let k = 0; k < n; k++) {
            const i = out.add(12 * k).readS32(), code = out.add(12 * k + 4).readS32(), reason = out.add(12 * k + 8).readS32();
            this.closedPeer(i);
            if (messages[code]) this.setStatus(messages[code]);
            if (code === 5 && reason === 4003) removedUs = true;
            dropped |= 1 << i;
        }
        this.droppedDuringPoll = 0;
        if (!dropped) return;
        if (this.hosting()) this.pushRoster();
        else if (!this.lobbyId().equals(ZERO)) { this.leave(); if (removedUs) this.setStatus('The host removed you from the lobby.'); }
    }
    send(i, type, bytes) { this.packetBuffer.writeByteArray(packetBytes(bytes)); return this.steam.send(i, type, this.packetBuffer, bytes.length) !== 0; }
    pushRoster() {
        const wire = new Uint8Array(9 + CHAR);
        for (let p = 0; p < 3; p++) {
            if (!this.steam.peerReady(p)) continue;
            for (let i = 0; i < 4; i++) {
                const s = this.seatPtr(i);
                wire[0] = i; wire.set(new Uint8Array(s.readByteArray(8)), 1); wire.set(new Uint8Array(s.add(SEAT_CHAR).readByteArray(CHAR)), 9);
                if (!this.send(p, T.SeatUpdate, wire)) { this.closePeer(p, 'Roster send failed'); break; }
            }
        }
    }
    engineValid(bytes) { const p = Memory.alloc(CHAR); p.writeByteArray(packetBytes(bytes)); return this.js.charValid(p) !== 0; }
    // every packet past the handshake (the C++ checked its type, size, order and the rate)
    receive(i, type, body, size) {
        const J = this.js, hosting = this.hosting();
        switch (type) {
        case T.Hello: this.seatPtr(1 + i).writeU64(this.steam.peerId(i)); this.pushRoster(); return true;
        case T.Ready:
            if (this.gameMode && !J.previewMatches(this.lobbyId())) { this.leave(); this.setStatus('Host upgrades changed before joining. Review them again.'); return true; }
            this.guestDraft = new Uint8Array(this.seatPtr(0).add(SEAT_CHAR).readByteArray(CHAR));
            this.m.seats.writeByteArray(new Uint8Array(4 * SEAT).buffer);
            if (this.gameMode) J.finishJoin();
            this.setStatus('Joined the party.'); return true;
        case T.Pick: {
            const c = new Uint8Array(body.readByteArray(CHAR));
            const valid = validCharacter(c) && J.charValid(body) !== 0;
            if (valid && !this.partyActive()) { this.seatPtr(1 + i).add(SEAT_CHAR).writeByteArray(packetBytes(c)); this.pushRoster(); }
            return valid;
        }
        case T.SeatUpdate: {
            const seat = body.readU8(), id = body.add(1).readU64(), c = new Uint8Array(body.add(9).readByteArray(CHAR));
            if (seat >= 4 || !validCharacter(c) || !(!id.equals(ZERO) || !c[0] || seat >= 1) || !J.charValid(body.add(9))) return false;
            const host = this.hostId();
            const valid = seat === 0 ? id.equals(host) : (id.equals(ZERO) || (individual(id) && !id.equals(host)));
            if (!valid) return false;
            this.seatPtr(seat).writeU64(id); this.seatPtr(seat).add(SEAT_CHAR).writeByteArray(packetBytes(c));
            if (seat && id.equals(this.selfId()) && this.guestDraft && this.guestDraft[0]) {
                if (!c[0]) this.send(i, T.Pick, this.guestDraft);
                this.guestDraft = null;
            }
            return true;
        }
        case T.Collect: {
            const c = new Uint8Array(body.readByteArray(CHAR));
            let valid = J.charValid(body) !== 0 && c[148] && c[129] && c[0];
            if (valid && this.partyActive()) valid = J.rareReceive(body) !== 0;
            return !!valid;
        }
        case T.Activity: return J.receiveActivity(body.readU8()) !== 0;
        case T.RoadPause: return J.receiveRoad(body.readU8()) !== 0;
        case T.ReturnLobby: return J.receiveReturn(body.readU8()) !== 0;
        case T.Award: {
            const key = body.readU8(), amount = body.add(1).readU8();
            const valid = key <= 60 && amount > 0 && amount <= 99;
            if (valid && this.partyActive() && this.gameMode) vm.evaluate(`${key} ${amount} dr-party-award`);
            return valid;
        }
        case T.LivingSeats: return J.missionReceive(i, type, body, size) !== 0;
        case T.StatGain: return J.sharedProgress(body, size) !== 0;
        case T.Sound: return J.soundReceive(body, size) !== 0;
        case T.Light: return J.lightReceive(body, size) !== 0;
        case T.Particles: return true; // (the old sketch renderer's; ignored)
        case T.World: return J.viewReceive(body) !== 0;
        case T.ReadyUp: case T.ReadyState: return J.readyReceive(i, type, body.readU8(), size > 1 ? body.add(1).readU8() : 0) !== 0;
        default:
            if (type >= T.VoteOpen) return this.voteReceive(i, type, body, size);
            if (type >= T.MissionFrame) return J.missionReceive(i, type, body, size) !== 0;
            return true;
        }
    }
    voteReceive(i, type, body, size) {
        const J = this.js;
        if (type === T.LobbyRules) return J.rulesReceive(body, size) !== 0;
        if (!this.gameMode || !this.flag('installed')) return false;
        if (type === T.VotePick) return J.voteReceivePick(i, body.readU32(), body.add(4).readU8()) !== 0;
        if (this.hosting() || !this.partyActive() || (!this.flag('guestOnRoad') && !this.flag('townSession'))) return false;
        return J.voteReceive(type, body, size) !== 0;
    }
    // Steam's invites (the overlay's, or a +connect_lobby start), at the title
    pumpInvite() {
        if (this.inviteNotice && this.atTitle()) { this.inviteNotice = false; vm.evaluate('dr-online-status topmsg'); }
        if (this.command || (!this.atTitle() && !this.flag('inLobbyPicker'))) return;
        const out = Memory.alloc(24);
        if (!this.steam.takeInvite(out)) return;
        const lobby = out.readU64(), sender = out.add(8).readU64(), deadline = out.add(16).readU64().toNumber(), now = this.ticks();
        // in your own lobby with nobody else: leave it for the friend's (with others there, say so)
        if (!this.lobbyId().equals(ZERO) && !this.busy() && !this.partyActive() && deadline >= now) {
            if (!this.alone()) { this.showInviteStatus("A friend invited you, but you're in a lobby with others. Leave it to join them."); return; }
            this.logLine("Invite accepted: leaving our own empty lobby for the friend's."); this.leave();
        }
        if (deadline < now || !this.lobbyId().equals(ZERO) || this.busy() || this.js.progressBusy()) {
            this.logLine('Steam invite expired or another lobby action is active.');
            this.showInviteStatus("Couldn't accept the Steam invite (it expired or another lobby action was busy). Ask for a new one."); return;
        }
        if (!sender.equals(ZERO) && !this.steam.isFriend(sender)) { this.showInviteStatus('The inviting player is not a Steam friend.'); return; }
        this.approvedHost = sender; this.acceptedLobby = this.ownerFromInvite = lobby; this.command = 2;
        this.setStatus('Accepted Steam invite. Checking the lobby...');
    }
    alone() { if (!this.hosting()) return false; for (let i = 1; i < 4; i++) if (!this.seatIdOf(i).equals(ZERO)) return false; return true; }
    // joining with a checked friend code (invite-code.js)
    inviteJoin(lobby, code) {
        if (!code || code.length < 4 || code.length > 8) return false;
        if (this.busy()) { this.setStatus('Busy with another lobby action: try again in a moment.'); return false; }
        if (!this.lobbyId().equals(ZERO)) {
            if (!this.alone()) { this.setStatus('Leave the current lobby first.'); return false; }
            this.leave();
        }
        this.joining = code; this.ownerFromInvite = ZERO; this.approvedHost = ZERO; this.acceptedLobby = u64(lobby); this.command = 2;
        this.setStatus('Joining with the friend code...'); return true;
    }
    startJoin(id) { if (isZero(id) || !this.lobbyId().equals(ZERO) || this.busy()) return 0; return this.steam.join(u64(id)); }
    joinable(value) { return this.steam.joinable(value ? 1 : 0); }
    persona(id) { return !this.available || isZero(id) ? this.youStr : this.steam.persona(u64(id)); }
    playerName(seat) {
        if (seat < 0 || seat > 3) return this.emptyStr;
        return this.available ? this.persona(this.seatIdOf(seat)) : this.seatPtr(seat).add(SEAT_CHAR);
    }
    // the party words' Steam ops: invite from the friends page (16), the page (17), join a friend's lobby (24),
    // the invite screen (70 overlay, 71 / 72 copy / refresh the code, 73 join with a code)
    partySteamNumber(op, arg) {
        const hosting = this.hosting(), lobby = this.lobbyId();
        if (op >= 70 && op <= 73) {
            if (op === 73) return this.js.inviteJoin();
            if (!hosting || lobby.equals(ZERO)) return 0;
            if (op === 70) { if (!this.js.inviteOverlay()) return 0; this.overlayUsed = true; return 1; }
            return this.js.inviteCopy(op === 72 ? 1 : 0);
        }
        if (op === 16 && hosting && arg >= 0 && arg < 5) {
            const id = this.friendPage[arg], wasGranted = this.granted(id);
            if (!isZero(id) && this.steam.isFriend(id) && this.grant(id)) {
                const ok = this.steam.invite(id);
                if (ok) this.removedGuests = this.removedGuests.filter(x => !x.equals(id));
                if (!ok && !wasGranted) this.guests = this.guests.filter(x => !x.equals(id));
                this.setStatus(ok ? 'Steam invitation sent.' : 'Steam could not send the invitation.');
                return ok;
            }
            return 0;
        }
        if (op === 17 && this.available) {
            const n = this.steam.friendCount(), page = Math.min(Math.max(arg, 0), Math.max(0, Math.floor((n - 1) / 5)));
            for (let i = 0; i < 5; i++) { const at = 5 * page + i; this.friendPage[i] = at < n ? this.steam.friendAt(at) : ZERO; }
            return n;
        }
        if (op === 24 && this.available && lobby.equals(ZERO) && !this.busy() && arg >= 0 && arg < 5) {
            const id = this.friendPage[arg], theirs = isZero(id) ? ZERO : this.steam.friendLobby(id);
            if (!isZero(id) && this.steam.isFriend(id) && !theirs.equals(ZERO)) {
                this.ownerFromInvite = ZERO; this.approvedHost = id; this.acceptedLobby = theirs; this.command = 2; return 1;
            }
            this.setStatus('This friend has no visible Death Road lobby.');
        }
        return 0;
    }
    partySteamLabel(op, i) { return op === 4 && i >= 0 && i < 5 && !isZero(this.friendPage[i]) ? this.persona(this.friendPage[i]) : this.emptyStr; }
    localSlot() {
        if (this.lobbyId().equals(ZERO)) return 0;
        const self = this.selfId();
        for (let i = 0; i < 4; i++) if (this.seatIdOf(i).equals(self)) return i;
        return -1;
    }
    occupied(i) { return i >= 0 && i < 4 && (!this.seatIdOf(i).equals(ZERO) || (this.lobbyId().equals(ZERO) && i === 0)); }
    seats() {
        const lobby = !this.lobbyId().equals(ZERO), hosting = this.hosting(), self = this.selfId();
        let me = 0;
        if (lobby && !hosting) { me = -1; for (let i = 1; i < 4; i++) if (this.seatIdOf(i).equals(self)) me = i; }
        let here = 0; for (let i = 0; i < 4; i++) if (this.occupied(i)) here |= 1 << i;
        return { occupied: here, self: me, partyActive: this.partyActive() };
    }
    seatId(i) { return i >= 0 && i < 4 ? this.seatIdOf(i) : ZERO; }
    kick(seat, id) { this.kickSeat = seat; this.kickId = u64(id); this.kickSelected(); }
    kickSelected() {
        const seat = this.kickSeat, id = this.kickId; this.kickSeat = -1; this.kickId = ZERO;
        if (!this.hosting() || this.lobbyId().equals(ZERO) || this.partyActive() || seat < 1 || seat > 3 || id.equals(ZERO) || id.equals(this.selfId()) || !this.seatIdOf(seat).equals(id)) return;
        const p = seat - 1;
        if (!this.steam.peerConnected(p) || !this.steam.peerId(p).equals(id) || !this.steam.peerReady(p)) return;
        if (!this.removed(id)) this.removedGuests.push(id);
        this.guests = this.guests.filter(x => !x.equals(id));
        this.send(p, T.Activity, [5]);
        this.closePeer(p, 'Removed by the lobby host', 4003); this.pushRoster();
        this.setStatus('Player removed from the lobby.');
    }
    // the title's actions
    cleanTitleHistory() { if (!this.atTitle()) return; this.game.popState(); if (!this.atTitle()) this.game.pushState(0x4d147c); }
    enterTown() {
        if (!this.lobbyId().equals(ZERO) && !this.hosting()) return;
        if (!this.js.pickFreeze()) return;
        this.cleanTitleHistory();
        if (this.hosting()) this.broadcast(T.Activity, [1]);
        this.setFlag('townSession', true); this.game.enterTown();
    }
    // START GAME: the game's own start screens (New Game, slot, setup with the picked mode selected, START)
    startSelectedRun() {
        if (!this.lobbyId().equals(ZERO) && !this.hosting()) return;
        if (!this.atTitle()) vm.evaluate('dr-close');
        this.cleanTitleHistory(); this.game.enterRun();
    }
    restartRun() {
        if (!this.hosting() || this.lobbyId().equals(ZERO) || !this.partyActive()) return;
        this.setFlag('restartRequested', true); this.m.restartAt.writeU64(0); this.setFlag('returnRequested', true);
        this.logLine('RESTART RUN: back to the lobby, then a new run.');
    }
    restartRunPtr() { return this.actions.restartRun; }
    dismissLocalPanelPtr() { return this.actions.dismissLocalPanel; }
    titleRefs() {
        const a = this.actions;
        return { card: a.card, invite: a.invite, toggle: a.toggle, leaveLobby: a.leaveLobby, openExtra: a.openExtra, enterRun: a.enterRun, enterTown: a.enterTown,
            readyToggle: a.readyToggle, updateClicked: a.updateClicked, kickNative: a.kick, characterLabels: this.m.characterLabels, nameLabels: this.m.nameLabels,
            mouseX: this.m.mouseX, mouseY: this.m.mouseY };
    }
    titleLayout() { this.js.titleLayout(); }
    readyLabel() { return this.js.readyLabel(); }
    updateAvailable() { const u = this.modules && this.modules.Update; return u ? !!u.available() : false; }
    pushRosterNow() { this.pushRoster(); }

    // ---- packets for the modules ----
    sendHost(type, bytes) { return !this.hosting() && !this.lobbyId().equals(ZERO) && this.send(0, type, bytes); }
    broadcast(type, bytes) { this.packetBuffer.writeByteArray(packetBytes(bytes)); return this.steam.broadcast(type, this.packetBuffer, bytes.length) !== 0; }
    sendPeer(i, type, bytes) { return i >= 0 && i < 3 && this.hosting() && this.send(i, type, bytes); }
    peerReady(i) { return this.steam.peerReady(i) !== 0; }
    peerConnected(i) { return this.steam.peerConnected(i) !== 0; }
    peerRules(i) { return i >= 0 && i < 3 ? this.peers[i].lastRules : NULL; }
    peerLastCrew(i) { return i >= 0 && i < 3 ? this.peers[i].lastCrew : NULL; }
    peerLastLiving(i) { return i >= 0 && i < 3 ? this.peers[i].lastLiving : NULL; }
    peerHasView(i) { return i >= 0 && i < 3 && this.peers[i].hasView.readU8() !== 0; }
    peerMissionEpoch(i) { return i >= 0 && i < 3 ? this.peers[i].missionEpoch.readU32() : 0; }
    missionPeer(i) { return { hasView: this.peers[i].hasView, missionEpoch: this.peers[i].missionEpoch }; }
    peerFreshInput(i, epoch, out) {
        if (i < 0 || i > 2 || !this.steam.peerConnected(i)) return false;
        const p = this.peers[i];
        if (p.input.readU32() !== epoch >>> 0 || this.ticks() - this.peerInputAt[i] >= 350) return false;
        out.writeByteArray(p.input.readByteArray(INPUT)); return true;
    }
    peerSetInput(i, v) { if (i >= 0 && i < 3) { this.peers[i].input.writeByteArray(v.readByteArray(INPUT)); this.peerInputAt[i] = this.ticks(); } }
    peerClearInput(i) { if (i >= 0 && i < 3) { this.peers[i].input.writeByteArray(new Uint8Array(INPUT).buffer); this.peerInputAt[i] = 0; } }
    validInputNative(v) {
        const x = v.add(4).readS8(), y = v.add(5).readS8(), steps = v.add(9).readS8();
        return v.readU32() !== 0 && x !== -128 && y !== -128 && (v.add(6).readU8() & ~15) === 0 && v.add(7).readU16() <= 3600 && steps >= -5 && steps <= 5 ? 1 : 0;
    }

    // ---- the mission's shared state and helpers (mission_game.h) ----
    thing(id) { return ptr(0x9632e0 + id * 0x304); }
    characterId(i) { return this.m.character.add(4 * i).readS32(); }
    survivor(i) { return this.m.survivor.add(4 * i).readPointer(); }
    roadTeam() { const t = []; for (let i = 0; i < 8; i++) t.push(this.m.roadTeam.add(4 * i).readS32()); return t; }
    crewBody(id) {
        if (id <= 0 || id > 255) return NULL;
        const c = this.game.character(id), n = c.add(4).readU16();
        if (!n || n > CAPACITY) return NULL;
        const t = this.thing(n);
        return t.readU16() === n && t.add(2).readU8() === 1 && t.add(0x148).readS32() === id ? t : NULL;
    }
    aliveOnTeam(id) {
        if (id <= 0 || id > 255) return false;
        const team = this.roadTeam();
        if (!team.includes(id)) return false;
        const c = this.game.character(id);
        return (!this.flag('active') || team.slice(0, 4).includes(id) || (c.add(16).readU8() === 1 && !this.crewBody(id).isNull())) && c.add(320).readS32() > 0;
    }
    fieldNpc(id) { if (!this.aliveOnTeam(id)) return false; for (let i = 0; i < 4; i++) if (this.characterId(i) === id) return false; return true; }
    followSeat(id) {
        if (id <= 0 || id > 255) return -1;
        const want = this.m.followPlayer.add(8 * id).readU64();
        let first = -1;
        for (let i = 0; i < 4; i++) {
            if (this.seatIdOf(i).equals(ZERO) || this.survivor(i).isNull() || (i && !this.steam.peerReady(i - 1))) continue;
            if (first < 0) first = i;
            if (this.seatIdOf(i).equals(want)) return i;
        }
        return first;
    }
    readTeam() {
        this.m.roadTeam.writeByteArray(ptr(0x9e2250).readByteArray(16));
        vm.evaluate('dr-online-riders');
        for (let i = 7; i >= 4; i--) this.m.roadTeam.add(4 * i).writeS32(this.game.pop(ptr(0xa3fb20)));
    }
    findSurvivors() {
        this.m.survivor.writeByteArray(new Uint8Array(16).buffer);
        const chars = [0, 1, 2, 3].map(i => this.characterId(i));
        for (let id = 1; id <= CAPACITY; id++) {
            const t = this.thing(id);
            if (t.readU16() !== id || t.add(2).readU8() !== 1) continue;
            const ch = t.add(0x148).readS32();
            if (!ch) continue;
            for (let i = 0; i < 4; i++) if (ch === chars[i] && !this.seatIdOf(i).equals(ZERO) && this.aliveOnTeam(ch)) this.m.survivor.add(4 * i).writePointer(t);
        }
    }
    assignLiving() {
        const team = this.roadTeam();
        for (let i = 0; i < 4; i++) {
            if (this.seatIdOf(i).equals(ZERO) || !this.aliveOnTeam(this.characterId(i))) {
                if (i && this.characterId(i)) this.peerClearInput(i - 1);
                this.m.character.add(4 * i).writeS32(0);
            }
        }
        // reserve all surviving owners before assigning any vacant seat
        for (let i = 0; i < 4; i++) {
            if (this.characterId(i) || this.seatIdOf(i).equals(ZERO)) continue;
            for (let k = 0; k < 8; k++) {
                const id = team[(i + k) % 8];
                if (this.aliveOnTeam(id) && ![0, 1, 2, 3].some(s => this.characterId(s) === id)) { this.m.character.add(4 * i).writeS32(id); this.setFlag('rosterStarted', true); break; }
            }
        }
    }
    seatOf(t) { for (let i = 0; i < 4; i++) if (this.survivor(i).equals(t)) return i; return -1; }
    watch(t, id) {
        ptr(0x9e20e8).writePointer(t); ptr(0x9e2238).writeS32(id);
        return t;
    }
    reconcileTeam(entering) {
        this.assignLiving(); this.findSurvivors();
        for (let id = 1; id < 256; id++) if (!this.m.followPlayer.add(8 * id).readU64().equals(ZERO) && !this.fieldNpc(id)) this.m.followPlayer.add(8 * id).writeU64(0);
        if (entering) this.setFlag('rosterStarted', true);
        const local = ptr(0x9e20e8).readPointer();
        if (this.survivor(0).isNull()) {
            for (let i = 1; i < 4; i++) {
                const w = this.survivor(i);
                if (w.isNull()) continue;
                this.watch(w, this.characterId(i));
                if (ptr(0x9d6294).readS32() !== w.add(4).readU8()) this.game.follow(w.add(4).readU8());
                ptr(0xa10340).writeByteArray(w.add(0x2c).readByteArray(8));
                break;
            }
            return;
        }
        const s0 = this.survivor(0);
        if (local.equals(s0)) return;
        if (local.isNull() || local.add(2).readU8() !== 1 || this.seatOf(local) > 0 || !this.aliveOnTeam(local.add(0x148).readS32())) {
            // a native pause-menu selection cannot take another connected seat
            this.watch(s0, this.characterId(0)); this.game.follow(s0.add(4).readU8()); ptr(0xa10340).writeByteArray(s0.add(0x2c).readByteArray(8));
        } else if (this.seatOf(local) < 0) {
            this.m.character.writeS32(local.add(0x148).readS32()); this.m.survivor.writePointer(local);
        }
    }
    cycleSurvivor(seat) {
        if (seat < 0 || seat > 3) return;
        const team = this.roadTeam();
        let start = 0;
        for (let i = 0; i < 8; i++) if (team[i] === this.characterId(seat)) start = i;
        for (let step = 1; step <= 8; step++) {
            const id = team[(start + step) % 8];
            if (!id) continue;
            if ([0, 1, 2, 3].some(i => !this.seatIdOf(i).equals(ZERO) && this.characterId(i) === id)) continue;
            for (let n = 1; n <= CAPACITY; n++) {
                const t = this.thing(n);
                if (t.readU16() !== n || t.add(2).readU8() !== 1 || t.add(0x148).readS32() !== id) continue;
                const ch = this.game.character(id);
                if (ch.add(320).readS32() <= 0) continue;
                if (!this.petValid(ch.add(0x96).readU16(), ch.add(0xbc).readU16())) {
                    const look = Memory.alloc(CHAR);
                    this.js.charDescribe(ch, 0, look);
                    if (!look.readU8() || !this.js.charValid(look)) continue;
                }
                this.m.character.add(4 * seat).writeS32(id); this.findSurvivors();
                if (!seat) { this.watch(t, id); this.game.follow(t.add(4).readU8()); ptr(0xa10340).writeByteArray(t.add(0x2c).readByteArray(8)); }
                return;
            }
        }
    }
    petValid(bank, body) { return bank >= 1 && bank <= 2 && body < this.game.petCount(bank); }
    missionCycleKey() {
        if (this.voteShowing() || this.lobbyId().equals(ZERO)) return false;
        const s = this.state();
        if (this.hosting() && this.flag('active') && s === 0x4d1400) { if (!this.survivor(0).isNull()) this.cycleSurvivor(0); return true; }
        if (!this.hosting() && s === this.guestState.toUInt32()) { this.setFlag('switchRequested', true); return true; }
        return false;
    }
    missionCharacter(seat, id) { if (seat >= 0 && seat < 4) this.m.character.add(4 * seat).writeS32(id); }
    livingSeats() {
        if (!this.flag('rosterStarted')) return 15;
        let mask = 0;
        for (let i = 0; i < 4; i++) if (!this.seatIdOf(i).equals(ZERO) && this.aliveOnTeam(this.characterId(i))) mask |= 1 << i;
        return mask;
    }
    endView(i) {
        const p = this.peers[i];
        if (!p.hasView.readU8()) return true;
        p.hasView.writeU8(0); this.peerClearInput(i);
        return this.send(i, T.MissionEnd, new Uint8Array(p.missionEpoch.readByteArray(4)));
    }
    missionEndView(i) { return i >= 0 && i < 3 && this.endView(i) ? 1 : 0; }
    missionEnd() {
        for (let i = 0; i < 3; i++) if (this.steam.peerConnected(i)) this.endView(i);
        this.setFlag('active', false); this.js.panelReset();
    }
    panelOpened() { return this.flag('panelOpened'); }
    replicaControl() {
        const s = this.shown;
        return !this.hosting() && this.partyActive() && !!s && s.add(4).readU32() !== 0 && !s.add(16).readU8() &&
            !this.panelOpened() && !this.voteShowing() && this.state() === this.guestState.toUInt32();
    }
    localWeaponControl() {
        return (this.lobbyId().equals(ZERO) || (this.hosting() && this.flag('active') && !this.survivor(0).isNull() && !this.panelOpened() && !this.voteShowing() &&
            !this.m.runEnding.readU32())) && this.state() === 0x4d1400;
    }
    missionControl() { return (this.replicaControl() ? 1 : 0) | (this.localWeaponControl() ? 2 : 0); }
    missionClearView() {
        this.js.mouseClear();
        const exitReplica = this.gameMode && !this.hosting() && (this.state() === this.guestState.toUInt32() || this.js.panelNativeMenu() !== 0);
        this.js.panelReset();
        if (exitReplica) { this.game.popState(); this.game.pushState(0x4d147c); }
        this.js.viewReset();
    }
    missionReset() {
        this.setFlag('active', false); this.missionClearView();
        this.m.crew.writeByteArray(new Uint8Array(8 * CREW).buffer); this.m.nextCrew.writeU64(0);
        for (const p of this.peers) p.lastCrew.writeByteArray(new Uint8Array(8 * CREW).buffer);
        this.m.character.writeByteArray(new Uint8Array(16).buffer); this.m.survivor.writeByteArray(new Uint8Array(16).buffer);
        this.m.appearance.writeByteArray(new Uint8Array(4 * CHAR).buffer); this.m.residents.writeByteArray(new Uint8Array((CAPACITY + 1) * RESIDENT).buffer);
        this.setFlag('switchRequested', false); this.setFlag('rosterStarted', false); this.m.remoteLiving.writeS32(-1);
    }
    missionSendNow() { this.js.missionSend(); }
    applyCrewLook(record, slot) {
        if (slot < 0 || slot >= 8) return;
        const look = Memory.alloc(CHAR);
        look.writeByteArray(this.m.crew.add(CREW * slot + CREW_O.look).readByteArray(148));
        this.js.charApply(record, look, 0);
    }
    publishCrew() { this.js.crewPublish(); }
    crewStatsOffset() { return CREW_O.stats; }
    mayCopyPick(c) { return c && !c.isNull() ? this.js.rareMayCopy(c) : 0; }
    receiveRare(c) { return c && !c.isNull() ? this.js.rareReceive(c) : 0; }
    inMission() { return this.state() === 0x4d1400 || this.js.panelNativeMenu() !== 0; }
    panelFreeze() { const d = this.m.panelView.add(8).readU8(); return d !== 0 && this.m.panelView.add(9).readU8() === d; }
    panelState() { return (this.inMission() ? 1 : 0) | (this.panelFreeze() ? 2 : 0); }
    panelOp(op) {
        const J = this.js;
        if (op === 0) J.panelRefreshMenu(); else if (op === 1) J.panelReset(); else if (op === 2) J.panelRefresh(); else if (op === 3) return J.panelNativeMenu();
        return 0;
    }
    panelReceive(i, type, body, size) { return i >= 0 && i < 3 ? this.js.panelReceive(i, type, body, size) : 0; }
    refreshRoadRoster(close) { if (this.voteSettingsPage() === 'ROAD ROSTER') { if (close) this.dismissLocalPanel(); else vm.evaluate('dr-road-page'); } }

    // ---- the vote's shared state (vote_game.h) ----
    voteShowing() { return this.m.ballot.readU32() !== 0 || this.m.prompt.readU32() !== 0; }
    voteModal() { const s = this.state(); return s === 0x4d1354 || s === 0x4d1344; }
    voteSettingsPage() { return this.flag('localMenu') && this.voteModal() ? (ptr(0x433c82).readPointer().readCString() || '') : ''; }
    dismissLocalPanel() { if (this.flag('localMenu') && this.voteModal()) this.game.close(); }
    voteMembers() { let mask = 1; for (let i = 1; i < 4; i++) if (this.steam.peerReady(i - 1)) mask |= 1 << i; return mask; }
    voteSettings() {
        if (this.rulesSettings) return this.rulesSettings();
        const path = Memory.allocAnsiString(`${this.configDirectory}\\multiplayer.ini`), s = Memory.allocAnsiString('Events');
        const clamp = (v, lo, hi) => Math.min(Math.max(v | 0, lo), hi);
        return { mode: clamp(this.iniInt(s, Memory.allocAnsiString('Mode'), 0, path), 0, 2), seconds: clamp(this.iniInt(s, Memory.allocAnsiString('Seconds'), 15, path), 5, 60) };
    }
    voteClearPrompt() { this.js.voteClearPrompt(); }
    voteCloseHost() { this.js.voteCloseHost(); }
    voteLocalMenu() { return this.m.localMenu; }
    diceStart(roll) { this.m.diceRoll.writeByteArray(roll.readByteArray(13)); this.m.diceStarted.writeU64(this.ticks()); }
    diceRolling(id) { const r = this.m.diceRoll.readU32(); return r !== 0 && r === id >>> 0 && this.ticks() - this.m.diceStarted.readU64().toNumber() < 2170; }
    diceState() { return { roll: this.m.diceRoll, started: this.m.diceStarted, test: win.getEnv('DRTC_TEST_DICE') !== null }; }
    ballotPick(seat, choice) { // drvote::Ballot::pick on the host's ballot
        const b = this.m.ballot, members = b.add(17).readU8(), count = b.add(16).readU8(), mode = b.add(18).readU8();
        if (seat < 0 || seat >= 4 || !(members & (1 << seat)) || choice >= count || (mode === 1 && seat !== 0)) return false;
        b.add(19 + seat).writeS8(choice);
        if (b.add(24).readS32() < 0) { b.add(24).writeS32(choice); b.add(28).writeS32(seat); }
        return true;
    }

    // ---- the state blocks, as the modules read them ----
    runState() {
        const m = this.m;
        return { roadState: m.roadState, runEnding: m.runEnding, shownEnding: m.shownEnding, returnRequested: m.returnRequested, quitRequested: m.quitRequested,
            partyActive: m.partyActive, guestOnRoad: m.guestOnRoad, townSession: m.townSession, inSharedRun: m.inSharedRun };
    }
    panel() {
        const m = this.m;
        return { view: m.panelView, previous: m.panelPrevious, inventoryBytes: INVENTORY, crew: m.crew, crewBytes: CREW, epoch: m.epoch, opened: m.panelOpened,
            projected: m.panelProjected, page: m.panelPage, pageCount: m.panelPageCount, survivor: m.survivor, roadTeam: m.roadTeam, weaponLimit: m.weaponLimit, active: m.active };
    }
    panelMore() {
        const m = this.m;
        return { character: m.character, followPlayer: m.followPlayer, crewDirty: m.crewDirty, background: m.background, installed: m.installed,
            guestState: this.guestState, shownSlots: m.shownSlots, shownIds: m.shownIds, lastTab: m.lastTab };
    }
    party() {
        const m = this.m;
        return { seats: m.seats, seatBytes: SEAT, characterOffset: SEAT_CHAR, selectedSeat: m.selectedSeat, draftSeat: m.draftSeat, modeStartAt: m.modeStartAt,
            progressBaseline: m.progressBaseline, selfId: this.st };
    }
    pick() {
        const m = this.m;
        return { runSetup: m.runSetup, prepared: 0, lobby: 8, players: 16, oldSolo: 32, oldDrafts: 36, editPending: m.editPending, editSource: m.editSource, inLobbyPicker: m.inLobbyPicker };
    }
    frameRefs() {
        const m = this.m;
        return { pickerPending: m.pickerPending, restartStartAt: m.restartStartAt, restartAt: m.restartAt, restartRequested: m.restartRequested, leftTitle: m.leftTitle,
            checkPortraitDraws: m.checkPortraitDraws, drawnPortraits: m.drawnPortraits };
    }
    characters() {
        const bridge = Process.findModuleByName('dr_rare_unlocks.dll');
        const at = name => (bridge && bridge.findExportByName(name)) || NULL;
        return { rareEvents: this.m.rareEvents, weaponLimit: this.m.weaponLimit, gameMode: this.m.gameMode, resolveAppearance: at('dr_party_appearance'),
            restoreRare: at('dr_party_restore_rare') };
    }
    crew() {
        return { nextCrew: this.m.nextCrew, roadNamesDirty: this.m.roadNamesDirty, entryBytes: CREW, look: CREW_O.look, stats: CREW_O.stats, weapons: CREW_O.weapons,
            stacks: CREW_O.stacks, carried: CREW_O.carried };
    }
    progress() {
        return { missionCharacter: this.m.character, missionEpoch: this.m.epoch, missionActive: this.m.active, version: this.versionStr, pack: this.packStr };
    }
    syncState() { return { soundSent: this.m.soundSent, soundReceived: this.m.soundReceived, soundPlayed: this.m.soundPlayed }; }
    voteHost() { return { ballot: this.m.ballot, pending: this.m.pendingChoice, sequence: this.m.sequence, resolving: this.m.resolving }; }
    voteGuest() {
        const m = this.m;
        return { prompt: m.prompt, marks: m.marks, launched: m.launched, sounded: m.sounded, body: m.body, labels: m.labels, receivedParts: m.receivedParts,
            displayed: m.displayed, lastRemote: m.lastRemote, administrative: m.administrative };
    }
    mission() {
        const m = this.m;
        return { epoch: m.epoch, frame: m.frame, life: m.life, survivor: m.survivor, character: m.character, residents: m.residents, residentBytes: RESIDENT, lookOffset: 8,
            appearance: m.appearance, frameBytes: 29, rowBytes: 635, actorBytes: 21, actorsBytes: 215, capacity: CAPACITY };
    }
    missionMore() {
        const m = this.m;
        return { switchRequested: m.switchRequested, rosterStarted: m.rosterStarted, active: m.active, remoteLiving: m.remoteLiving, panelViewOpened: m.panelView.add(9),
            panelOpened: m.panelOpened, inputBytes: INPUT, residentBytes: RESIDENT };
    }
    missionTickState() {
        return { carMenu: this.m.carMenu, carMenuBytes: 52, word: 8, label: 24, y: 40, buttons: 41, epoch: 44, arriving: 48, missionCar: this.m.missionCar,
            followSkips: this.m.followSkips, guestState: this.guestState, thingWords: 0x304 / 4 };
    }
    dialogueSeat() { return this.m.dialogueSeat; }
    textLevel() { return this.m.textLevel; }

    // ---- test switches (two copies on one PC with tests/fake_steam) ----
    // DRTC_TEST_HOST=1: this copy creates a lobby 6 s after the first frame and invites every friend (the other testers)
    testHost() {
        const t = this.testState;
        if (!this.tests.host || !this.available || !this.gameMode) return;
        const now = this.ticks();
        if (!t.hostAt) t.hostAt = now + 6000;
        if (now < t.hostAt) return;
        if (t.hostStage === 0 && this.lobbyId().equals(ZERO) && !this.busy() && !this.command) { this.command = 1; t.hostStage = 1; this.logLine('test: creating a lobby'); }
        else if (t.hostStage === 1 && !this.lobbyId().equals(ZERO) && this.hosting() && this.privateListenerCreated) {
            const n = this.steam.friendCount();
            for (let i = 0; i < n; i++) {
                const id = this.steam.friendAt(i);
                if (!id.equals(ZERO) && this.grant(id) && this.steam.invite(id)) this.logLine('test: invited a friend');
            }
            t.hostStage = 2;
        }
    }
    // DRTC_TEST_EVAL="ms:words|ms:words": those script words that many ms after the first tick ("!road": the road
    // pause key; "!close": close the native popup; "!pick N": the host votes for N; "!update", "!ready", "!bot N",
    // "!seat N", "!start", "!lobby")
    testEval() {
        const spec = this.tests.eval, t = this.testState;
        if (!spec || !this.gameMode) return;
        const now = this.ticks();
        if (!t.evalStart) t.evalStart = now;
        const items = spec.split('|');
        for (let i = t.evalDone; i < items.length; i++) {
            const item = items[i], colon = item.indexOf(':');
            if (colon < 0) { t.evalDone = i + 1; continue; }
            if (now - t.evalStart < parseInt(item, 10)) return;
            t.evalDone = i + 1;
            const words = item.slice(colon + 1);
            this.logLine(`test: eval ${words}`);
            if (words === '!road') this.js.roadKey();
            else if (words === '!close') this.game.close();
            else if (words.startsWith('!pick ')) { const ok = this.hosting() && this.m.ballot.readU32() && this.ballotPick(0, parseInt(words.slice(6), 10)); this.logLine(ok ? 'test: the host voted' : "test: the host's vote was refused"); }
            else if (words === '!update') this.js.updateClick();
            else if (words === '!ready') this.js.readyToggle();
            else if (words.startsWith('!bot ')) this.js.toggleBot(parseInt(words.slice(5), 10));
            else if (words.startsWith('!seat ')) this.testSeatClick(parseInt(words.slice(6), 10));
            else if (words === '!start') vm.evaluate('dr-mode-screen');
            else if (words === '!lobby') { if (this.lobbyId().equals(ZERO) && !this.busy()) this.command = 1; }
            else vm.evaluate(words);
            return;
        }
    }
    testSeatClick(i) {
        if (i < 0 || i > 3) return;
        const isBot = i >= 1 && this.seatIdOf(i).equals(ZERO) && this.seatPtr(i).add(SEAT_CHAR).readU8() !== 0;
        const lobby = !this.lobbyId().equals(ZERO), hosting = this.hosting();
        const editable = !this.partyActive() && ((this.occupied(i) && (hosting || i === this.localSlot())) || (isBot && (!lobby || hosting)));
        if (editable) this.m.pickerPending.writeS32(i); else this.js.toggleBot(i);
    }
    // DRTC_TEST_AUTOPLAY=1 on the host: votes for the first choice of every event after 3 s, closes the road's pause,
    // status and gear panels after 3 s (what Esc does) and goes on from the pre-mission gear screen, so a run moves on
    testAutoplay() {
        if (!this.tests.autoplay || !this.hosting() || !this.gameMode) return;
        const t = this.testState, now = this.ticks(), b = this.m.ballot, id = b.readU32();
        if (id !== t.seenBallot) { t.seenBallot = id; t.ballotAt = now; }
        if (t.seenBallot && b.add(19).readS8() < 0 && now - t.ballotAt > 3000 && this.ballotPick(0, 0)) this.logLine('test: autoplay voted 1');
        const popup = ptr(0x87b164).readU32(), s = this.state();
        if (now - t.screenLog > 10000) { t.screenLog = now; this.logLine(`test: screen ${s.toString(16)} popup ${popup.toString(16)}`); }
        const closable = s === 0x4d14ec && (popup === 0x4b4420 || popup === 0x4b4640 || popup === 0x4b4530);
        if (!closable) t.popupAt = 0;
        else if (!t.popupAt) t.popupAt = now;
        else if (now - t.popupAt > 3000) { t.popupAt = 0; this.game.close(); this.logLine('test: autoplay closed a panel'); }
        // the pre-mission gear screen (0x4d14fc) goes on with its top-right button, clicked through the GUI widget table
        // (0x6ca300, 0x150 each, count at 0x6ca2e0; centre +0x10 / +0x14, handler +0xe4 called with event 3 = click)
        if (s !== 0x4d14fc) t.gearAt = 0;
        else if (!t.gearAt) t.gearAt = now;
        else if (now - t.gearAt > 3000) {
            t.gearAt = 0;
            let best = null, score = -1e9;
            const count = Math.min(ptr(0x6ca2e0).readS32(), 300);
            for (let i = 0; i < count; i++) {
                const w = ptr(0x6ca300 + i * 0x150);
                if (w.add(0xe4).readPointer().isNull()) continue;
                const v = w.add(0x10).readFloat() - w.add(0x14).readFloat();
                if (v > score) { score = v; best = w; }
            }
            if (best) { new NativeFunction(best.add(0xe4).readPointer(), 'int', ['pointer', 'int'], 'mscdecl')(best, 3); this.logLine('test: autoplay clicked the pre-mission go button'); }
        }
    }
}

module.exports = { OnlineCore, dirname };
