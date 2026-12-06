'use strict';
// The C++ core (dr_online.dll) seen from JavaScript. Modules ported to JS one by one claim their part
// (the core then leaves it alone) and use the core's services: status line, online.log, config folder.

const log = require('./log');

// a packet body for writeByteArray: a typed array's own bytes (one copy, no per-byte array), else as given
function packetBytes(b) { return b instanceof Uint8Array ? b.buffer.slice(b.byteOffset, b.byteOffset + b.length) : b; }

function dirname(path) {
    const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
    return i > 0 ? path.slice(0, i) : path;
}

class OnlineCore {
    constructor(gameDir) {
        const path = `${gameDir}\\dr_online.dll`;
        // Module.load returns the module already in the process if the bridge loaded it first.
        this.module = Process.findModuleByName('dr_online.dll') || Module.load(path);
        const fn = (name, ret, args) => {
            const at = this.module.findExportByName(name);
            if (!at) throw new Error(`dr_online.dll has no ${name}: rebuild it (tools/build_dll.sh) and reinstall`);
            return new NativeFunction(at, ret, args, 'mscdecl');
        };
        this.claimHost = fn('drt_claim_host', 'void', []);
        this.start = fn('drt_start', 'int', ['pointer', 'pointer', 'int']);
        this.tick = fn('drt_tick', 'void', []);
        this.key = fn('drt_key', 'int', ['pointer']);
        this.stop = fn('drt_stop', 'void', []);
        this._status = fn('drt_status', 'pointer', []);
        this._setStatus = fn('drt_set_status', 'void', ['pointer']);
        this._log = fn('drt_log', 'void', ['pointer']);
        this._configDir = fn('drt_config_dir', 'pointer', []);
        this.onBind = fn('drt_on_bind', 'void', ['pointer']);
        this.updateClaim = fn('drt_update_claim', 'void', ['pointer']);
        this._updateState = fn('drt_update_state', 'void', ['pointer', 'int']);
        this.inviteClaim = fn('drt_invite_claim', 'void', ['pointer', 'pointer', 'pointer', 'pointer', 'pointer', 'pointer']);
        this._inviteJoin = fn('drt_invite_join', 'int', ['uint64', 'pointer']);
        this._lobby = fn('drt_lobby', 'void', ['pointer']);
        this.lobbyBuffer = Memory.alloc(32);
        this.readyClaim = fn('drt_ready_claim', 'void', Array(7).fill('pointer'));
        this._seats = fn('drt_seats', 'void', ['pointer']);
        this.seatsBuffer = Memory.alloc(12);
        this._sendHost = fn('drt_send_host', 'int', ['int', 'pointer', 'int']);
        this._broadcast = fn('drt_broadcast', 'int', ['int', 'pointer', 'int']);
        this.startSelectedRun = fn('drt_start_selected_run', 'void', []);
        this.packetBuffer = Memory.alloc(704);
        this.voteArtClaim = fn('drt_vote_art_claim', 'void', ['pointer', 'pointer']);
        // squares: 8 doubles each (centre x, y, scale x, y, r, g, b, a), drawn with the solid tile `sprite`
        this.drawSquares = fn('drt_draw_squares', 'void', ['pointer', 'int', 'int']);
        this.voteClaim = fn('drt_vote_claim', 'void', ['pointer', 'pointer', 'pointer']);
        this._voteHost = fn('drt_vote_host', 'void', ['pointer']);
        this.livingSeats = fn('drt_living_seats', 'uint32', []);
        this.diceStart = fn('drt_dice_start', 'void', ['pointer']);
        this._diceRolling = fn('drt_dice_rolling', 'int', ['uint32']);
        this._marksLanding = fn('drt_vote_marks_landing', 'int', ['int']);
        this.voteResolve = fn('drt_vote_resolve', 'void', ['int']);
        this.voteClaimMore = fn('drt_vote_claim_more', 'void', Array(5).fill('pointer'));
        this._voteGuest = fn('drt_vote_guest', 'void', ['pointer']);
        this.voteMembers = fn('drt_vote_members', 'uint32', []);
        this._voteSettings = fn('drt_vote_settings', 'void', ['pointer', 'pointer']);
        this.voteClearPrompt = fn('drt_vote_clear_prompt', 'void', []);
        this.loadPaint = fn('drt_vote_load_paint', 'void', []);
        this._voteModal = fn('drt_vote_modal', 'int', []);
        this._voteSettingsPage = fn('drt_vote_settings_page', 'pointer', []);
        this.localSlot = fn('drt_local_slot', 'int', []);
        this.rulesClaim = fn('drt_rules_claim', 'void', Array(6).fill('pointer'));
        this._peerReady = fn('drt_peer_ready', 'int', ['int']);
        this.peerRules = fn('drt_peer_rules', 'pointer', ['int']);
        this._sendPeer = fn('drt_send_peer', 'int', ['int', 'int', 'pointer', 'int']);
        this._closePeer = fn('drt_close_peer', 'void', ['int', 'pointer']);
        this.voteLocalMenu = fn('drt_vote_local_menu', 'pointer', []);
        this.rulesSettings = null; // set by lobby-rules.js: the vote settings when JS owns them
        this._titleRefs = fn('drt_title_refs', 'void', ['pointer']);
        this.titleClaim = fn('drt_title_claim', 'void', ['pointer']);
        this.titleLayoutNative = fn('drt_title_layout_native', 'void', []);
        this.readyLabel = fn('drt_ready_label', 'pointer', []);
        this._updateAvailable = fn('drt_update_available', 'int', []);
        this.seatId = fn('drt_seat_id', 'uint64', ['int']);
        this.kick = fn('drt_kick', 'void', ['int', 'uint64']);
        this.runClaim = fn('drt_run_claim', 'void', Array(5).fill('pointer'));
        this._runState = fn('drt_run_state', 'void', ['pointer']);
        this._voteShowing = fn('drt_vote_showing', 'int', []);
        this.leave = fn('drt_leave', 'void', []);
        this.missionClearView = fn('drt_mission_clear_view', 'void', []);
        this.missionReset = fn('drt_mission_reset', 'void', []);
        this.resetRunNavigation = fn('drt_reset_run_navigation', 'void', []);
        this.voteCloseHost = fn('drt_vote_close_host', 'void', []);
        this.missionEnd = fn('drt_mission_end', 'void', []);
        this.restartRunPtr = fn('drt_restart_run', 'pointer', []);
        this.dismissLocalPanelPtr = fn('drt_dismiss_local_panel', 'pointer', []);
        this.panelClaim = fn('drt_panel_claim', 'void', ['pointer', 'pointer', 'pointer']);
        this._panel = fn('drt_panel', 'void', ['pointer']);
        this.panelSample = fn('drt_panel_sample', 'void', []);
        this.panelAdvance = fn('drt_panel_advance', 'void', []);
        this._fieldNpc = fn('drt_field_npc', 'int', ['int']);
        this.crewBody = fn('drt_crew_body', 'pointer', ['int']);
        this.carMenuPick = fn('drt_car_menu_pick', 'void', ['int', 'int']);
        this._inMission = fn('drt_in_mission', 'int', []);
        this._peerHasView = fn('drt_peer_has_view', 'int', ['int']);
        this.peerMissionEpoch = fn('drt_peer_mission_epoch', 'uint32', ['int']);
        this.peerClearInput = fn('drt_peer_clear_input', 'void', ['int']);
        this.panelGuestOut = fn('drt_panel_guest_out', 'void', []);
        this.panelProject = fn('drt_panel_project', 'void', []);
        this.panelClaimMore = fn('drt_panel_claim_more', 'void', ['pointer']);
        this._panelMore = fn('drt_panel_more', 'void', ['pointer']);
        this.applyCrewLook = fn('drt_apply_crew_look', 'void', ['pointer', 'int']);
        this.publishCrew = fn('drt_publish_crew', 'void', []);
        this.wrapHostLayouts = fn('drt_wrap_host_layouts', 'void', []);
        this.followSeat = fn('drt_follow_seat', 'int', ['int']);
        this.playerName = fn('drt_player_name', 'pointer', ['int']);
        this._peerConnected = fn('drt_peer_connected', 'int', ['int']);
        this.panelSampleNative = fn('drt_panel_sample_native', 'void', []);
        this.crewStatsOffset = fn('drt_crew_stats_offset', 'int', []);
        this.panelProjectNative = fn('drt_panel_project_native', 'void', []);
        this.voteClaimUi = fn('drt_vote_claim_ui', 'void', Array(4).fill('pointer'));
        this._diceState = fn('drt_dice_state', 'void', ['pointer']);
        this.diceDraw = fn('drt_dice_draw', 'void', ['int', 'float', 'float', 'float']);
        this.voteParticles = fn('drt_vote_particles', 'int', []);
        this.paintTag = fn('drt_paint_tag', 'void', ['int', 'int', 'float', 'float', 'float', 'uint64']);
        this.drawSprite = fn('drt_draw_sprite', 'void', ['int', 'int']);
        this.dialogueSeat = fn('drt_dialogue_seat', 'pointer', []);
        this.textClaim = fn('drt_text_claim', 'void', ['pointer', 'pointer', 'pointer']);
        this.textLevel = fn('drt_text_level', 'pointer', []);
        this.textOptionsNative = fn('drt_text_options_native', 'void', []);
        this.menuGapsNative = fn('drt_menu_gaps_native', 'void', []);
        this.menuSliderNative = fn('drt_menu_slider_native', 'pointer', []);
        this.syncClaim = fn('drt_sync_claim', 'void', Array(6).fill('pointer'));
        this._syncState = fn('drt_sync', 'void', ['pointer']);
        this.characterClaim = fn('drt_character_claim', 'void', ['pointer', 'pointer', 'pointer']);
        this._characters = fn('drt_characters', 'void', ['pointer']);
        this.partyClaim = fn('drt_party_claim', 'void', ['pointer', 'pointer']);
        this.partyNumberNative = fn('drt_party_number_native', 'int', ['int', 'int']);
        this.partyLabelNative = fn('drt_party_label_native', 'pointer', ['int', 'int']);
        this.persona = fn('drt_persona', 'pointer', ['uint64']);
        this._party = fn('drt_party', 'void', ['pointer']);
        this.pickClaim = fn('drt_pick_claim', 'void', ['pointer']);
        this._pick = fn('drt_pick', 'void', ['pointer']);
        this.pushRoster = fn('drt_push_roster', 'void', []);
        this.joinable = fn('drt_joinable', 'int', ['int']);
        this.missionCharacter = fn('drt_mission_character', 'void', ['int', 'int']);
        this.mayCopyPick = fn('drt_may_copy_pick', 'int', ['pointer']);
        this.hasRunDraftNative = fn('drt_has_run_draft_native', 'int', ['int']);
        this.startingSlotNative = fn('drt_starting_slot_native', 'int', ['int']);
        this.frameClaim = fn('drt_frame_claim', 'void', ['pointer', 'pointer', 'pointer']);
        this._frame = fn('drt_frame', 'void', ['pointer']);
        this.qaTownCheck = fn('drt_qa_town_check', 'void', []);
        this.titleCheck = fn('drt_title_check', 'void', []);
        this.titleLayout = fn('drt_title_layout', 'void', []);
        this.lobbyTag = fn('drt_lobby_tag', 'void', ['pointer', 'int']);
        this.titleLabelsNative = fn('drt_title_labels_native', 'void', []);
        this.progressClaim = fn('drt_progress_claim', 'void', ['pointer']);
        this._progress = fn('drt_progress', 'void', ['pointer']);
        this.startJoin = fn('drt_start_join', 'int', ['uint64']);
        this._showInviteStatus = fn('drt_show_invite_status', 'void', ['pointer']);
        this.receiveRare = fn('drt_receive_rare', 'int', ['pointer']);
        this.crewClaim = fn('drt_crew_claim', 'void', ['pointer', 'pointer', 'pointer']);
        this._crew = fn('drt_crew', 'void', ['pointer']);
        this.peerLastCrew = fn('drt_peer_last_crew', 'pointer', ['int']);
        this.readCrewNative = fn('drt_read_crew_native', 'void', ['int', 'pointer']);
        this.rareClaim = fn('drt_rare_claim', 'void', ['pointer']);
        this.librarySizeNative = fn('drt_library_size_native', 'int', []);
        this.libraryCharacterNative = fn('drt_library_character_native', 'void', ['int', 'pointer']);
        this.mayCopyPickNative = fn('drt_may_copy_pick_native', 'int', ['pointer']);
        this.missionSendClaim = fn('drt_mission_send_claim', 'void', ['pointer']);
        this.missionReceiveClaim = fn('drt_mission_receive_claim', 'void', ['pointer', 'pointer']);
        this.missionTickClaim = fn('drt_mission_tick_claim', 'void', ['pointer']);
        // (optional: a core older than the Gadget loader has neither)
        const opt = (name, ret, args) => (this.module.findExportByName(name) ? fn(name, ret, args) : null);
        this.gadgetPending = opt('drt_gadget_pending', 'int', []);
        this.setJsStart = opt('drt_set_js_start', 'void', ['pointer']);
        this.mouse = fn('drt_mouse', 'int', ['int']);
        this.missionControl = fn('drt_mission_control', 'int', []);
        this.cycleWeaponActor = fn('drt_cycle_weapon_actor', 'void', ['pointer', 'int']);
        this.panelOp = fn('drt_panel_op', 'int', ['int']);
        this.worldHost = fn('drt_world_host', 'void', ['uint32']);
        this.worldGuestThings = fn('drt_world_guest_things', 'pointer', []);
        this.reconcileTeam = fn('drt_reconcile_team', 'void', ['int']);
        this.pointerAngle = fn('drt_pointer_angle', 'int', []);
        this.replicaHero = fn('drt_replica_hero', 'int', []);
        this.missionSendNow = fn('drt_mission_send', 'void', []);
        this.missionEndView = fn('drt_mission_end_view', 'int', ['int']);
        this._missionTickState = fn('drt_mission_tick_state', 'void', ['pointer']);
        this._missionMore = fn('drt_mission_more', 'void', ['pointer']);
        this.replica = fn('drt_replica', 'int', ['int', 'pointer']);
        this.replicaHeader = fn('drt_replica_header', 'void', ['pointer']);
        this.refreshRoadRoster = fn('drt_refresh_road_roster', 'void', ['int']);
        this.cycleSurvivor = fn('drt_mission_cycle_survivor', 'void', ['int']);
        this.cycleWeapon = fn('drt_mission_cycle_weapon', 'void', ['int', 'int']);
        this.aliveOnTeam = fn('drt_alive_on_team', 'int', ['int']);
        this.readTeam = fn('drt_mission_read_team', 'void', []);
        this.assignLiving = fn('drt_mission_assign_living', 'void', []);
        this.panelReceive = fn('drt_panel_receive', 'int', ['int', 'int', 'pointer', 'int']);
        this.panelState = fn('drt_panel_state', 'int', []);
        this.inputFeatures = fn('drt_input_features', 'int', []);
        this.peerSetInput = fn('drt_peer_set_input', 'void', ['int', 'pointer']);
        this.peerLastLiving = fn('drt_peer_last_living', 'pointer', ['int']);
        this.validInputNative = fn('drt_valid_input', 'int', ['pointer']);
        this.receiveCrewNative = fn('drt_receive_crew', 'int', ['pointer']);
        this._mission = fn('drt_mission', 'void', ['pointer']);
        this._missionPeer = fn('drt_mission_peer', 'void', ['int', 'pointer']);
        this.missionCollectNative = fn('drt_mission_collect_native', 'int', ['pointer']);
        this.missionFrameNative = fn('drt_mission_frame_native', 'int', ['int', 'int', 'pointer', 'pointer']);
        log.info(`dr_online.dll at ${this.module.base} (${this.module.path})`);
    }

    statusText() { return this._status().readCString(); }
    setStatus(text) { this._setStatus(Memory.allocAnsiString(text)); }
    // a line in online.log (and in online-js.log)
    log(text) { this._log(Memory.allocAnsiString(text)); log.info(text); }
    configDir() { return this._configDir().readCString(); }
    updateState(installed, ready) { this._updateState(Memory.allocAnsiString(installed), ready); }
    // the lobby as the core sees it (struct DrtLobby in online.cpp)
    lobby() {
        const b = this.lobbyBuffer;
        this._lobby(b);
        return {
            lobby: b.readU64(), hosting: b.add(8).readS32() !== 0, openLobby: b.add(12).readS32() !== 0,
            busy: b.add(16).readS32() !== 0, matchmaking: b.add(20).readPointer(), friends: b.add(24).readPointer(),
            utils: b.add(28).readPointer(),
        };
    }
    // the seats (struct DrtSeats): occupied bit mask, our seat as a guest (0 host / no lobby, -1 unseated)
    seats() {
        const b = this.seatsBuffer;
        this._seats(b);
        return { occupied: b.readS32(), self: b.add(4).readS32(), partyActive: b.add(8).readS32() !== 0 };
    }
    // a packet to the host / to every guest (the core checks the type and size)
    sendHost(type, bytes) { this.packetBuffer.writeByteArray(packetBytes(bytes)); return this._sendHost(type, this.packetBuffer, bytes.length) !== 0; }
    broadcast(type, bytes) { this.packetBuffer.writeByteArray(packetBytes(bytes)); return this._broadcast(type, this.packetBuffer, bytes.length) !== 0; }
    // where the host's vote state lives in the core (struct DrtVoteHost): the ballot and three flags
    voteHost() {
        const b = Memory.alloc(16);
        this._voteHost(b);
        return { ballot: b.readPointer(), pending: b.add(4).readPointer(), sequence: b.add(8).readPointer(), resolving: b.add(12).readPointer() };
    }
    // the guest-side vote state and the marks (struct DrtVoteGuest: 10 pointers)
    voteGuest() {
        const b = Memory.alloc(40);
        this._voteGuest(b);
        const at = i => b.add(4 * i).readPointer();
        return { prompt: at(0), marks: at(1), launched: at(2), sounded: at(3), body: at(4), labels: at(5),
            receivedParts: at(6), displayed: at(7), lastRemote: at(8), administrative: at(9) };
    }
    // the title's native actions and labels (struct DrtTitleRefs: 14 pointers)
    titleRefs() {
        const b = Memory.alloc(56);
        this._titleRefs(b);
        const at = i => b.add(4 * i).readPointer();
        return { card: at(0), invite: at(1), toggle: at(2), leaveLobby: at(3), openExtra: at(4), enterRun: at(5), enterTown: at(6),
            readyToggle: at(7), updateClicked: at(8), kickNative: at(9), characterLabels: at(10), nameLabels: at(11), mouseX: at(12), mouseY: at(13) };
    }
    updateAvailable() { return this._updateAvailable() !== 0; }
    // the shared run's state in the core (struct DrtRunState: 9 pointers)
    runState() {
        const b = Memory.alloc(36);
        this._runState(b);
        const at = i => b.add(4 * i).readPointer();
        return { roadState: at(0), runEnding: at(1), shownEnding: at(2), returnRequested: at(3), quitRequested: at(4),
            partyActive: at(5), guestOnRoad: at(6), townSession: at(7), inSharedRun: at(8) };
    }
    voteShowing() { return this._voteShowing() !== 0; }
    // the mission panel's state in the core (struct DrtPanel: 14 fields)
    panel() {
        const b = Memory.alloc(56);
        this._panel(b);
        const at = i => b.add(4 * i).readPointer();
        return { view: at(0), previous: at(1), inventoryBytes: b.add(8).readS32(), crew: at(3), crewBytes: b.add(16).readS32(),
            epoch: at(5), opened: at(6), projected: at(7), page: at(8), pageCount: at(9), survivor: at(10), roadTeam: at(11),
            weaponLimit: at(12), active: at(13) };
    }
    // more of the mission's state for the panel (struct DrtPanelMore: 9 fields)
    panelMore() {
        const b = Memory.alloc(36);
        this._panelMore(b);
        const at = i => b.add(4 * i).readPointer();
        return { character: at(0), followPlayer: at(1), crewDirty: at(2), background: at(3), installed: at(4), guestState: at(5),
            shownSlots: at(6), shownIds: at(7), lastTab: at(8) };
    }
    peerConnected(i) { return this._peerConnected(i) !== 0; }
    // what describe / apply need (struct DrtCharacters: 6 fields)
    // the party's state in the core (struct DrtParty): the seats, the selected / draft seat, a picked game
    // mode's start time, the award counters, our Steam ID
    party() {
        const b = Memory.alloc(32);
        this._party(b);
        const at = i => b.add(4 * i).readPointer();
        return { seats: at(0), seatBytes: b.add(4).readS32(), characterOffset: b.add(8).readS32(), selectedSeat: at(3), draftSeat: at(4),
            modeStartAt: at(5), progressBaseline: at(6), selfId: at(7) };
    }
    // the picker's state in the core (struct DrtPick): the run setup (and its field offsets), the seat being
    // edited and its character, whether the lobby's picker is open
    // the title frame's state in the core (struct DrtFrame: 7 pointers)
    // the crew roster's layout and flags in the core (struct DrtCrew)
    crew() {
        const b = Memory.alloc(32);
        this._crew(b);
        const int = i => b.add(4 * i).readS32();
        return { nextCrew: b.readPointer(), roadNamesDirty: b.add(4).readPointer(), entryBytes: int(2), look: int(3), stats: int(4),
            weapons: int(5), stacks: int(6), carried: int(7) };
    }
    showInviteStatus(text) { this._showInviteStatus(Memory.allocAnsiString(text)); }
    // progression.h's outside state (struct DrtProgress): the mission's characters / epoch / active flag, our
    // protocol version and mod pack fingerprint
    progress() {
        const b = Memory.alloc(20);
        this._progress(b);
        const at = i => b.add(4 * i).readPointer();
        return { missionCharacter: at(0), missionEpoch: at(1), missionActive: at(2), version: at(3), pack: at(4) };
    }
    frameRefs() {
        const b = Memory.alloc(28);
        this._frame(b);
        const at = i => b.add(4 * i).readPointer();
        return { pickerPending: at(0), restartStartAt: at(1), restartAt: at(2), restartRequested: at(3), leftTitle: at(4),
            checkPortraitDraws: at(5), drawnPortraits: at(6) };
    }
    pick() {
        const b = Memory.alloc(36);
        this._pick(b);
        const at = i => b.add(4 * i).readPointer(), int = i => b.add(4 * i).readS32();
        return { runSetup: at(0), prepared: int(1), lobby: int(2), players: int(3), oldSolo: int(4), oldDrafts: int(5),
            editPending: at(6), editSource: at(7), inLobbyPicker: at(8) };
    }
    characters() {
        const b = Memory.alloc(24);
        this._characters(b);
        const at = i => b.add(4 * i).readPointer();
        return { rareEvents: at(0), weaponLimit: at(1), gameMode: at(2), resolveAppearance: at(3), restoreRare: at(4) };
    }
    // the sound counters and the guest's kept lighting (struct DrtSync: 5 pointers)
    syncState() {
        const b = Memory.alloc(20);
        this._syncState(b);
        const at = i => b.add(4 * i).readPointer();
        return { soundSent: at(0), soundReceived: at(1), soundPlayed: at(2), lightReceived: at(3), lightHave: at(4) };
    }
    // the d20 roll on screen (struct DrtDice: the roll, when it started, the DRTC_TEST_DICE switch)
    diceState() {
        const b = Memory.alloc(12);
        this._diceState(b);
        return { roll: b.readPointer(), started: b.add(4).readPointer(), test: b.add(8).readS32() !== 0 };
    }
    fieldNpc(id) { return this._fieldNpc(id) !== 0; }
    inMission() { return this._inMission() !== 0; }
    // mission_game.h's send state (struct DrtMission)
    mission() {
        const b = Memory.alloc(64); this._mission(b);
        const p = k => b.add(4 * k).readPointer(), n = k => b.add(4 * k).readS32();
        return { epoch: p(0), frame: p(1), life: p(2), survivor: p(3), character: p(4), residents: p(5), residentBytes: n(6), lookOffset: n(7),
            appearance: p(8), frameBytes: n(9), rowBytes: n(10), actorBytes: n(11), actorsBytes: n(12), capacity: n(13) };
    }
    // more of mission_game.h's state (struct DrtMissionMore)
    missionMore() {
        const b = Memory.alloc(32); this._missionMore(b);
        const p = k => b.add(4 * k).readPointer();
        return { switchRequested: p(0), rosterStarted: p(1), active: p(2), remoteLiving: p(3), panelViewOpened: p(4), panelOpened: p(5),
            inputBytes: b.add(24).readS32(), residentBytes: b.add(28).readS32() };
    }
    // the guest's car menu (shared with the native drawing) and more of the tick's state (struct DrtMissionTick)
    missionTickState() {
        const b = Memory.alloc(48); this._missionTickState(b);
        const n = k => b.add(4 * k).readS32(), p = k => b.add(4 * k).readPointer();
        return { carMenu: p(0), carMenuBytes: n(1), word: n(2), label: n(3), y: n(4), buttons: n(5), epoch: n(6), arriving: n(7),
            missionCar: p(8), followSkips: p(9), guestState: p(10), thingWords: n(11) };
    }
    // a peer's view of the mission (struct DrtMissionPeer)
    missionPeer(i) { const b = Memory.alloc(8); this._missionPeer(i, b); return { hasView: b.readPointer(), missionEpoch: b.add(4).readPointer() }; }
    peerHasView(i) { return this._peerHasView(i) !== 0; }
    peerReady(i) { return this._peerReady(i) !== 0; }
    sendPeer(i, type, bytes) { this.packetBuffer.writeByteArray(packetBytes(bytes)); return this._sendPeer(i, type, this.packetBuffer, bytes.length) !== 0; }
    closePeer(i, why) { this._closePeer(i, Memory.allocAnsiString(why)); }
    voteSettings() {
        if (this.rulesSettings) return this.rulesSettings();
        const m = Memory.alloc(8);
        this._voteSettings(m, m.add(4));
        return { mode: m.readS32(), seconds: m.add(4).readS32() };
    }
    voteModal() { return this._voteModal() !== 0; }
    voteSettingsPage() { return this._voteSettingsPage().readCString() || ''; }
    diceRolling(id) { return this._diceRolling(id) !== 0; }
    marksLanding(winner) { return this._marksLanding(winner) !== 0; }
    // join a lobby with a checked friend code (the core's lobby side of JOIN WITH FRIEND CODE)
    inviteJoin(lobby, secret) { return this._inviteJoin(lobby, Memory.allocAnsiString(secret)) !== 0; }
}

module.exports = { OnlineCore, dirname };
