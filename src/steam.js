'use strict';
// The Steam layer (step 38; was src/online/online.cpp): Steam init, the lobby (create / join / poll / data),
// friends and invites, the connections with the session handshake, and the packets. The online core
// (native.js) calls it as `core.steam`; it answers through two JS functions (permit, packet).
// The game's steam_api.dll is an old SDK: the flat SteamAPI_* functions cover the user, friends, matchmaking
// and utils, but the networking interfaces (ISteamNetworkingSockets013 / Utils004) are C++ objects: their
// methods are called through the vtable (thiscall). Slots, offsets and constants below were taken from the
// Steamworks SDK headers (df2baabf) with the 32-bit layout Steam uses; the invite callback is a C++ object
// built here (MSVC vtable: Run(event, failed, call), Run(event), GetCallbackSizeBytes).

const log = require('./log');
const P = require('./protocol');

const ZERO = uint64(0);
const big = x => BigInt(x.toString());
const AppId = 252610;
const Current = 100; // k_ESteamNetworkingAvailability_Current
// ISteamNetworkingSockets013 / ISteamNetworkingUtils004 vtable slots
const SOCK = { listenP2P: 2, connectP2P: 3, accept: 4, close: 5, closeListen: 6, send: 11, receive: 14, info: 15, realTime: 16,
    identity: 21, initAuth: 22, authStatus: 23, runCallbacks: 41 };
const UTIL = { relayStatus: 1, checkPing: 7 };
// SteamNetConnectionInfo_t (696 bytes): identity 0, listen socket 144, state 176, end reason 180, flags 440
const INFO = { size: 696, listen: 144, state: 176, endReason: 180, flags: 440 };
// SteamNetworkingMessage_t: data 0, size 4, connection 8, peer identity 12, release 180
const MSG = { data: 0, size: 4, conn: 8, identity: 12, release: 180 };
const State = { Connecting: 1, Connected: 3, ClosedByPeer: 4, ProblemDetectedLocally: 5 };
const Unsafe = 1 | 2 | 4; // k_nSteamNetworkConnectionInfoFlags_Unauthenticated | Unencrypted | LoopbackBuffers
const SendReliable = 8, ResultOK = 1;
const MaxMessages = 96;
// what the guest takes as the host's world (its own allowance: 1536 a second)
const WORLD = new Set([P.Type.MissionFrame, P.Type.MissionTiles, P.Type.MissionActors, P.Type.VoteText, P.Type.CrewEntry, P.Type.Resident,
    P.Type.Appearance, P.Type.MenuState, P.Type.Sound, P.Type.Light, P.Type.Particles, P.Type.World]);

// SteamNetworkingIdentity's SteamID (0 unless it is one)
const identityId = p => (p.readS32() === 16 && p.add(4).readS32() === 8 ? p.add(8).readU64() : ZERO);

class SteamLayer {
    constructor() {
        // the state the core and the modules read (party.selfId points here): the C++ DrtSteam layout
        // self 0, lobby 8, host 16, hosting 24, available 25, busy 26, auth 28, relay 32, matchmaking / friends / utils 36 / 40 / 44, pongs 48
        this.st = Memory.alloc(56);
        this.peers = [0, 1, 2].map(i => this.freshPeer({ index: i }));
        this.dropList = []; this.result = null; this.pendingCall = ZERO; this.pendingKind = 0; this.listener = 0;
        this.queued = null; this.inviteRegistered = false; this.status = '';
        this.fingerprint = new Uint8Array(32); this.callbacks = { permit: () => false, packet: () => false };
        this.sendBuf = Memory.alloc(P.MaxPacketBytes); this.header = new Uint8Array(P.HeaderBytes);
        this.info = Memory.alloc(INFO.size); this.messages = Memory.alloc(4 * MaxMessages); this.flagOut = Memory.alloc(4);
        this.scratch = Memory.alloc(320); this.emptyStr = Memory.allocAnsiString('');
        this.releases = new Map();
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        const bcrypt = Process.findModuleByName("bcrypt.dll") || Module.load("bcrypt.dll");
        const gen = new NativeFunction(bcrypt.getExportByName("BCryptGenRandom"), "int32", ["pointer", "pointer", "uint32", "uint32"], "stdcall");
        const seed = Memory.alloc(16);
        // a nonce from the system RNG (BCRYPT_USE_SYSTEM_PREFERRED_RNG); null when it fails
        this.random16 = () => (gen(NULL, seed, 16, 2) < 0 ? null : new Uint8Array(seed.readByteArray(16)));
        // the world view's CModule sends and asks through these (as it called the DLL's exports)
        this.exports = {
            broadcast: new NativeCallback((type, body, size) => this.guard(() => this.broadcast(type, body, size), 0), 'int', ['int', 'pointer', 'int'], 'mscdecl'),
            pendingReliable: new NativeCallback(() => this.guard(() => this.pendingReliable(), 0), 'uint32', [], 'mscdecl'),
            readyGuests: new NativeCallback(() => this.guard(() => this.peers.filter(p => this.ready(p)).length, 0), 'int', [], 'mscdecl'),
        };
    }
    guard(f, fallback) { try { return f(); } catch (e) { log.error('steam layer call failed', e); return fallback; } }
    freshPeer(p) {
        return Object.assign(p, { connection: 0, peerId: ZERO, connectedAt: 0, lastMessage: 0, lastPing: 0, session: new P.Session(),
            rate: new P.Rate(), worldWindow: 0, worldPackets: 0, controlsWindow: 0, controlsPackets: 0 });
    }
    ready(p) { return p.connection !== 0 && p.session.phase === P.Phase.Ready; }

    // ---- state ----
    get selfId() { return this.st.readU64(); }
    get lobby() { return this.st.add(8).readU64(); }
    set lobby(v) { this.st.add(8).writeU64(v); }
    get host() { return this.st.add(16).readU64(); }
    set host(v) { this.st.add(16).writeU64(v); }
    get hosting() { return this.st.add(24).readU8() !== 0; }
    set hosting(v) { this.st.add(24).writeU8(v ? 1 : 0); }
    get available() { return this.st.add(25).readU8() !== 0; }
    set busy(v) { this.st.add(26).writeU8(v ? 1 : 0); }
    state() { return this.st; }

    // ---- init ----
    bind() {
        const api = Process.findModuleByName('steam_api.dll');
        if (!api) { this.status = 'Steam API is not loaded.'; return false; }
        const missing = [];
        const f = (name, ret, args) => {
            const at = api.findExportByName(name);
            if (!at) { missing.push(name); return null; }
            return new NativeFunction(at, ret, args, 'mscdecl');
        };
        this.api = {
            client: f('SteamClient', 'pointer', []), user: f('SteamAPI_GetHSteamUser', 'int', []), pipe: f('SteamAPI_GetHSteamPipe', 'int', []),
            runCallbacks: f('SteamAPI_RunCallbacks', 'void', []),
            getUser: f('SteamAPI_ISteamClient_GetISteamUser', 'pointer', ['pointer', 'int', 'int', 'pointer']),
            getFriends: f('SteamAPI_ISteamClient_GetISteamFriends', 'pointer', ['pointer', 'int', 'int', 'pointer']),
            getMatchmaking: f('SteamAPI_ISteamClient_GetISteamMatchmaking', 'pointer', ['pointer', 'int', 'int', 'pointer']),
            getUtils: f('SteamAPI_ISteamClient_GetISteamUtils', 'pointer', ['pointer', 'int', 'pointer']),
            getGeneric: f('SteamAPI_ISteamClient_GetISteamGenericInterface', 'pointer', ['pointer', 'int', 'int', 'pointer']),
            loggedOn: f('SteamAPI_ISteamUser_BLoggedOn', 'uint8', ['pointer']), steamId: f('SteamAPI_ISteamUser_GetSteamID', 'uint64', ['pointer']),
            appId: f('SteamAPI_ISteamUtils_GetAppID', 'uint32', ['pointer']),
            callDone: f('SteamAPI_ISteamUtils_IsAPICallCompleted', 'uint8', ['pointer', 'uint64', 'pointer']),
            callResult: f('SteamAPI_ISteamUtils_GetAPICallResult', 'uint8', ['pointer', 'uint64', 'pointer', 'int', 'int', 'pointer']),
            createLobby: f('SteamAPI_ISteamMatchmaking_CreateLobby', 'uint64', ['pointer', 'int', 'int']),
            joinLobby: f('SteamAPI_ISteamMatchmaking_JoinLobby', 'uint64', ['pointer', 'uint64']),
            leaveLobby: f('SteamAPI_ISteamMatchmaking_LeaveLobby', 'void', ['pointer', 'uint64']),
            owner: f('SteamAPI_ISteamMatchmaking_GetLobbyOwner', 'uint64', ['pointer', 'uint64']),
            memberLimit: f('SteamAPI_ISteamMatchmaking_GetLobbyMemberLimit', 'int', ['pointer', 'uint64']),
            members: f('SteamAPI_ISteamMatchmaking_GetNumLobbyMembers', 'int', ['pointer', 'uint64']),
            memberAt: f('SteamAPI_ISteamMatchmaking_GetLobbyMemberByIndex', 'uint64', ['pointer', 'uint64', 'int']),
            setData: f('SteamAPI_ISteamMatchmaking_SetLobbyData', 'uint8', ['pointer', 'uint64', 'pointer', 'pointer']),
            data: f('SteamAPI_ISteamMatchmaking_GetLobbyData', 'pointer', ['pointer', 'uint64', 'pointer']),
            setType: f('SteamAPI_ISteamMatchmaking_SetLobbyType', 'uint8', ['pointer', 'uint64', 'int']),
            setJoinable: f('SteamAPI_ISteamMatchmaking_SetLobbyJoinable', 'uint8', ['pointer', 'uint64', 'int']),
            invite: f('SteamAPI_ISteamMatchmaking_InviteUserToLobby', 'uint8', ['pointer', 'uint64', 'uint64']),
            friendName: f('SteamAPI_ISteamFriends_GetFriendPersonaName', 'pointer', ['pointer', 'uint64']),
            ownName: f('SteamAPI_ISteamFriends_GetPersonaName', 'pointer', ['pointer']),
            gamePlayed: f('SteamAPI_ISteamFriends_GetFriendGamePlayed', 'uint8', ['pointer', 'uint64', 'pointer']),
            friendCount: f('SteamAPI_ISteamFriends_GetFriendCount', 'int', ['pointer', 'int']),
            friendAt: f('SteamAPI_ISteamFriends_GetFriendByIndex', 'uint64', ['pointer', 'int', 'int']),
            relationship: f('SteamAPI_ISteamFriends_GetFriendRelationship', 'int', ['pointer', 'uint64']),
            register: f('SteamAPI_RegisterCallback', 'void', ['pointer', 'int']), unregister: f('SteamAPI_UnregisterCallback', 'void', ['pointer']),
        };
        if (missing.length) { this.status = `Steam API export unavailable: ${missing[0]}`; return false; }
        return true;
    }
    // the interface's method in vtable slot n (thiscall: the object first)
    method(object, slot, ret, args) {
        const f = new NativeFunction(object.readPointer().add(4 * slot).readPointer(), ret, ['pointer', ...args], 'thiscall');
        return (...a) => f(object, ...a);
    }
    initSteam() {
        if (!this.bind()) return false;
        const A = this.api, s = t => Memory.allocAnsiString(t);
        const huser = A.user(), pipe = A.pipe(), client = A.client();
        if (client.isNull() || !huser || !pipe) { this.status = 'Steam is not initialized. Keep Steam running and own DR2C.'; return false; }
        this.user = A.getUser(client, huser, pipe, s('SteamUser019'));
        this.friends = A.getFriends(client, huser, pipe, s('SteamFriends015'));
        this.matchmaking = A.getMatchmaking(client, huser, pipe, s('SteamMatchMaking009'));
        this.utils = A.getUtils(client, pipe, s('SteamUtils008'));
        if (this.user.isNull() || this.friends.isNull() || this.matchmaking.isNull() || this.utils.isNull() || !A.loggedOn(this.user) || A.appId(this.utils) !== AppId) {
            this.status = 'Steam account/AppID validation failed.'; return false;
        }
        const self = A.steamId(this.user);
        if (!P.individualSteamId(big(self))) { this.status = 'No authenticated individual Steam identity.'; return false; }
        this.st.writeU64(self);
        const sockets = A.getGeneric(client, huser, pipe, s('SteamNetworkingSockets013'));
        const netutils = A.getGeneric(client, huser, pipe, s('SteamNetworkingUtils004'));
        if (sockets.isNull() || netutils.isNull()) { this.status = 'Modern Steam networking interface is unavailable with this Steam integration.'; return false; }
        const m = (slot, ret, args) => this.method(sockets, slot, ret, args);
        this.sock = {
            listenP2P: m(SOCK.listenP2P, 'uint32', ['int', 'int', 'pointer']), connectP2P: m(SOCK.connectP2P, 'uint32', ['pointer', 'int', 'int', 'pointer']),
            accept: m(SOCK.accept, 'int', ['uint32']), close: m(SOCK.close, 'uint8', ['uint32', 'int', 'pointer', 'int']),
            closeListen: m(SOCK.closeListen, 'uint8', ['uint32']), send: m(SOCK.send, 'int', ['uint32', 'pointer', 'uint32', 'int', 'pointer']),
            receive: m(SOCK.receive, 'int', ['uint32', 'pointer', 'int']), info: m(SOCK.info, 'uint8', ['uint32', 'pointer']),
            realTime: m(SOCK.realTime, 'int', ['uint32', 'pointer', 'int', 'pointer']), identity: m(SOCK.identity, 'uint8', ['pointer']),
            initAuth: m(SOCK.initAuth, 'int', []), authStatus: m(SOCK.authStatus, 'int', ['pointer']), runCallbacks: m(SOCK.runCallbacks, 'void', []),
        };
        this.net = { relayStatus: this.method(netutils, UTIL.relayStatus, 'int', ['pointer']), checkPing: this.method(netutils, UTIL.checkPing, 'uint8', ['float']) };
        const identity = this.scratch;
        identity.writeByteArray(new Uint8Array(136).buffer);
        if (!this.sock.identity(identity) || !identityId(identity).equals(self)) { this.status = 'Steam networking identity mismatch.'; return false; }
        this.net.checkPing(1e10); // InitRelayNetworkAccess
        this.sock.initAuth();
        this.st.add(36).writePointer(this.matchmaking); this.st.add(40).writePointer(this.friends); this.st.add(44).writePointer(this.utils);
        // the connection status callback (Steam calls it from RunCallbacks) and the two options every connection gets
        this.onConnection = new NativeCallback(ev => this.guard(() => this.connectionChanged(ev)), 'void', ['pointer'], 'mscdecl');
        this.options = Memory.alloc(32);
        this.options.writeS32(201); this.options.add(4).writeS32(5); this.options.add(8).writePointer(this.onConnection); // Callback_ConnectionStatusChanged, Ptr
        this.options.add(16).writeS32(104); this.options.add(20).writeS32(1); this.options.add(24).writeS32(0); // P2P_Transport_ICE_Enable = 0: SDR only
        this.status = 'Steam ready. Invite a friend or open the lobby.';
        return true;
    }
    // start: the pack's fingerprint (32 bytes), the core's answers ({permit(id, connecting), packet(peer, type, body, size)}),
    // and whether to take Steam's invites; the answer is the status line (st.available: whether Steam is up)
    init(fingerprint, callbacks, invites) {
        this.mainThread = Process.getCurrentThreadId();
        if (callbacks) this.callbacks = callbacks;
        if (fingerprint) this.fingerprint.set(new Uint8Array(fingerprint.readByteArray(32)));
        if (!this.available) {
            const ok = this.initSteam();
            this.st.add(25).writeU8(ok ? 1 : 0);
            if (ok && invites && !this.inviteRegistered) { this.registerInvites(); this.inviteRegistered = true; }
        }
        return this.status;
    }
    // Steam's lobby invites (accepted in the overlay, or +connect_lobby): a C++ callback object, MSVC layout
    registerInvites() {
        const run = event => this.guard(() => { if (!event.isNull()) this.queueInvite(event.readU64(), event.add(8).readU64()); });
        this.inviteVtable = [
            new NativeCallback((self, event, failed) => { if (!(failed & 0xff)) run(event); }, 'void', ['pointer', 'pointer', 'int', 'uint64'], 'thiscall'),
            new NativeCallback((self, event) => run(event), 'void', ['pointer', 'pointer'], 'thiscall'),
            new NativeCallback(() => 16, 'int', ['pointer'], 'thiscall'),
        ];
        const vt = Memory.alloc(12);
        this.inviteVtable.forEach((c, i) => vt.add(4 * i).writePointer(c));
        this.inviteObject = Memory.alloc(12);
        this.inviteObject.writePointer(vt); this.inviteVt = vt;
        this.api.register(this.inviteObject, 333); // GameLobbyJoinRequested_t
    }
    queueInvite(lobby, sender) {
        const l = big(lobby), s = big(sender);
        if (!P.steamIdValid(l) || !P.steamIdLobby(l) || (s !== 0n && !P.individualSteamId(s))) return;
        this.queued = { lobby: uint64(l.toString()), sender: uint64(s.toString()), deadline: this.now() + 120000 };
    }
    takeInvite(out) {
        const i = this.queued; this.queued = null;
        out.writeU64(i ? i.lobby : ZERO); out.add(8).writeU64(i ? i.sender : ZERO); out.add(16).writeU64(i ? i.deadline : 0);
        return i ? 1 : 0;
    }

    // ---- once a frame ----
    // Steam's callbacks, the lobby call, the relay's state
    run() {
        if (!this.available || Process.getCurrentThreadId() !== this.mainThread) return;
        this.api.runCallbacks(); this.sock.runCallbacks(); this.pollLobby();
        this.st.add(28).writeS32(this.sock.authStatus(this.scratch));
        this.st.add(32).writeS32(this.net.relayStatus(this.scratch));
    }
    // the connections: handshakes, heartbeats and the packets (the core's packet answer)
    pollPeers() {
        if (!this.available || Process.getCurrentThreadId() !== this.mainThread) return;
        const now = this.now();
        for (const p of this.peers) this.pollMessages(p, now);
    }
    // the closes made here, for the core (out: {peer, code, reason} int32 triples)
    drops(out, cap) {
        const n = Math.min(cap, this.dropList.length);
        for (let k = 0; k < n; k++) { const d = this.dropList[k]; out.add(12 * k).writeS32(d.peer); out.add(12 * k + 4).writeS32(d.code); out.add(12 * k + 8).writeS32(d.reason); }
        this.dropList = [];
        return n;
    }
    // the lobby call's answer (out: kind, code, lobby): kind 1 created / 2 entered; code 0 ok, -2 the call failed,
    // else (created) -1 or (entered) Steam's EChatRoomEnterResponse (-1: no answer)
    take(out) {
        const r = this.result || { kind: 0, code: 0, lobby: ZERO }; this.result = null;
        out.writeS32(r.kind); out.add(4).writeS32(r.code); out.add(8).writeU64(r.lobby);
        return r.kind;
    }
    pollLobby() {
        if (this.pendingCall.equals(ZERO)) return;
        const A = this.api, failed = this.flagOut;
        failed.writeU32(0);
        if (!A.callDone(this.utils, this.pendingCall, failed)) return;
        const call = this.pendingCall, kind = this.pendingKind;
        this.pendingCall = ZERO; this.pendingKind = 0; this.busy = false;
        if (failed.readU8()) { this.result = { kind, code: -2, lobby: ZERO }; return; }
        const r = this.scratch;
        r.writeByteArray(new Uint8Array(24).buffer); failed.writeU32(0);
        if (kind === 1) {
            if (!A.callResult(this.utils, call, r, 16, 513, failed) || failed.readU8() || r.readS32() !== ResultOK) { this.result = { kind: 1, code: -1, lobby: ZERO }; return; }
            this.lobby = r.add(8).readU64(); this.host = this.selfId; this.hosting = true;
            this.result = { kind: 1, code: 0, lobby: this.lobby };
        } else {
            const got = A.callResult(this.utils, call, r, 24, 504, failed), bad = !got || failed.readU8() !== 0, response = r.add(16).readU32();
            if (bad || response !== 1) { this.result = { kind: 2, code: failed.readU8() ? -1 : response, lobby: ZERO }; return; }
            this.lobby = r.readU64(); this.hosting = false; this.host = A.owner(this.matchmaking, this.lobby);
            this.result = { kind: 2, code: 0, lobby: this.lobby };
        }
    }

    // ---- who may connect ----
    isMember(id) {
        const lobby = this.lobby;
        if (lobby.equals(ZERO) || id.equals(ZERO)) return false;
        const n = this.api.members(this.matchmaking, lobby);
        if (n < 1 || n > 4) return false;
        for (let i = 0; i < n; i++) if (this.api.memberAt(this.matchmaking, lobby, i).equals(id)) return true;
        return false;
    }
    // Steam's part; the core's (permit) is the allowlist, friends and codes
    allowed(id, authenticated, connecting) {
        return authenticated && P.individualSteamId(big(id)) && !id.equals(this.selfId) && this.isMember(id) && !!this.callbacks.permit(id, connecting);
    }
    authorized(info) {
        const id = identityId(info), authenticated = (info.add(INFO.flags).readS32() & Unsafe) === 0;
        return this.allowed(id, authenticated, false) && (this.hosting || id.equals(this.host));
    }
    closeConnection(p, why, reason = 4001, code = -1, endReason = 0) {
        const c = p.connection;
        if (c && this.sock) this.sock.close(c, reason, Memory.allocAnsiString(why), reason === 4003 ? 1 : 0);
        if (c && code >= 0 && this.dropList.length < 16) this.dropList.push({ peer: p.index, code, reason: endReason });
        this.freshPeer(p);
    }
    // a packet to one peer (body: a pointer or a Uint8Array of the type's size)
    sendPacket(p, type, body, size) {
        if (!p.connection || p.session.tx === 0xffffffff) return false;
        const seq = ++p.session.tx;
        if (!P.encodeHeader(this.header, type, seq, p.session.nonce, size)) return false;
        const b = this.sendBuf;
        b.writeByteArray(this.header.buffer);
        if (body instanceof NativePointer) Memory.copy(b.add(P.HeaderBytes), body, size);
        else b.add(P.HeaderBytes).writeByteArray(body.buffer.slice(body.byteOffset, body.byteOffset + size));
        return this.sock.send(p.connection, b, P.HeaderBytes + size, SendReliable, NULL) === ResultOK;
    }
    connectionChanged(event) {
        if (Process.getCurrentThreadId() !== this.mainThread) return;
        const handle = event.readU32(), info = event.add(8), id = identityId(info), state = info.add(INFO.state).readS32();
        let p = handle ? this.peers.find(x => x.connection === handle) : undefined;
        const refuse = why => this.sock.close(handle, 4002, Memory.allocAnsiString(why), 0);
        if (state === State.Connecting) {
            if (!this.hosting) { if (!p || !id.equals(this.host)) refuse('Unexpected peer'); return; }
            if (info.add(INFO.listen).readU32() !== this.listener || this.peers.some(x => x.connection && x.peerId.equals(id)) || !this.allowed(id, true, true) ||
                !(p = this.peers.find(x => !x.connection))) { refuse('Peer not permitted'); return; }
            p.connection = handle; p.peerId = id; p.connectedAt = this.now();
            if (this.sock.accept(handle) !== ResultOK) this.closeConnection(p, 'Accept failed', 4001, 0);
        } else if (state === State.Connected) {
            if (!p || !this.authorized(info) || !p.peerId.equals(id)) {
                if (p) this.closeConnection(p, 'Authenticated peer not permitted', 4001, 0); else refuse('Unexpected peer');
                return;
            }
            p.lastMessage = p.connectedAt = this.now();
            const seed = this.hosting ? this.random16() : new Uint8Array(16);
            if (!seed) { this.closeConnection(p, "Nonce generation failed", 4001, 0); return; }
            p.session.begin(this.hosting, this.fingerprint, seed);
            if (this.hosting && !this.sendPacket(p, P.Type.Challenge, this.fingerprint, 32)) this.closeConnection(p, 'Challenge failed', 4001, 0);
        } else if (state === State.ClosedByPeer || state === State.ProblemDetectedLocally) {
            if (p) this.closeConnection(p, 'Peer disconnected', 4001, 5, info.add(INFO.endReason).readS32());
            else this.sock.close(handle, 4001, Memory.allocAnsiString('Closed'), 0);
        }
    }
    release(message) {
        const at = message.add(MSG.release).readPointer(), key = at.toString();
        let f = this.releases.get(key);
        if (!f) { f = new NativeFunction(at, 'void', ['pointer'], 'mscdecl'); this.releases.set(key, f); }
        f(message);
    }
    pollMessages(p, now) {
        if (!p.connection) return;
        const session = p.session;
        if (p.connectedAt && now - p.connectedAt > 15000 && session.phase !== P.Phase.Ready) { this.closeConnection(p, 'Handshake timeout', 4001, 1); return; }
        const info = this.info;
        if (!this.sock.info(p.connection, info)) return;
        if (info.add(INFO.state).readS32() !== State.Connected) return;
        if (!this.authorized(info) || !identityId(info).equals(p.peerId)) { this.closeConnection(p, 'Permission revoked', 4001, 2); return; }
        const connection = p.connection;
        const count = this.sock.receive(connection, this.messages, this.hosting ? 8 : MaxMessages);
        for (let i = 0; i < count; i++) {
            const message = this.messages.add(4 * i).readPointer();
            // a rejected packet closes the peer (and the core may leave inside a packet): release the rest of the
            // batch without letting an already-queued packet act on the cleared peer
            if (p.connection !== connection) { this.release(message); continue; }
            const data = message.add(MSG.data).readPointer(), size = message.add(MSG.size).readS32();
            let packet = null;
            let valid = message.add(MSG.conn).readU32() === connection && identityId(message.add(MSG.identity)).equals(p.peerId) &&
                size >= P.HeaderBytes && size <= P.MaxPacketBytes && !!(packet = P.decode(new Uint8Array(data.readByteArray(size)))) && session.accept(packet);
            if (valid) {
                const t = packet.type;
                if (!this.hosting && WORLD.has(t)) {
                    if (now - p.worldWindow >= 1000) { p.worldWindow = now; p.worldPackets = 0; }
                    valid = ++p.worldPackets <= 1536; // ten full 63-row scenes plus actor batches a second, and roster updates
                } else if (this.hosting && t === P.Type.MissionInput) {
                    if (now - p.controlsWindow >= 1000) { p.controlsWindow = now; p.controlsPackets = 0; }
                    valid = ++p.controlsPackets <= 90; // a guest's controls, every frame
                } else valid = p.rate.take(now);
            }
            if (valid) {
                const t = packet.type;
                p.lastMessage = now;
                if (t === P.Type.Challenge) valid = this.sendPacket(p, P.Type.Hello, this.fingerprint, 32);
                else if (t === P.Type.Hello) valid = this.sendPacket(p, P.Type.Ready, this.fingerprint, 32);
                else if (t === P.Type.Ping) valid = this.sendPacket(p, P.Type.Pong, packet.body, 8);
                else if (t === P.Type.Pong) this.st.add(48).writeU32(this.st.add(48).readU32() + 1);
                if (valid && t !== P.Type.Challenge && t !== P.Type.Ping && t !== P.Type.Pong)
                    valid = !!this.callbacks.packet(p.index, t, data.add(P.HeaderBytes), packet.size);
            }
            this.release(message);
            if (!valid && p.connection === connection) this.closeConnection(p, 'Invalid protocol message', 4001, 3);
        }
        if (p.connection === connection && session.phase === P.Phase.Ready) {
            if (now - p.lastMessage > 15000) { this.closeConnection(p, 'Heartbeat timeout', 4001, 4); return; }
            if (now - p.lastPing >= 1000) {
                const t = new Uint8Array(8); let v = BigInt(now);
                for (let k = 0; k < 8; k++) { t[k] = Number(v & 0xffn); v >>= 8n; }
                if (!this.sendPacket(p, P.Type.Ping, t, 8)) this.closeConnection(p, 'Send failed', 4001, 0);
                p.lastPing = now;
            }
        }
    }

    // ---- the lobby ----
    leaveLobby() {
        for (const p of this.peers) this.closeConnection(p, 'Session closed');
        this.dropList = [];
        if (this.listener) { this.sock.closeListen(this.listener); this.listener = 0; }
        if (!this.lobby.equals(ZERO) && this.matchmaking) this.api.leaveLobby(this.matchmaking, this.lobby);
        this.lobby = ZERO; this.host = ZERO; this.hosting = false;
    }
    stop() {
        if (!this.available) return;
        if (this.inviteRegistered) this.api.unregister(this.inviteObject);
        this.inviteRegistered = false;
        this.leaveLobby();
    }
    create(open) {
        if (!this.available || !this.lobby.equals(ZERO) || !this.pendingCall.equals(ZERO)) return 0;
        this.pendingKind = 1; this.pendingCall = this.api.createLobby(this.matchmaking, open ? 1 : 0, 4); // FriendsOnly : Private
        this.busy = !this.pendingCall.equals(ZERO); return this.pendingCall.equals(ZERO) ? 0 : 1;
    }
    join(id) {
        if (!this.available || id.equals(ZERO) || !this.lobby.equals(ZERO) || !this.pendingCall.equals(ZERO)) return 0;
        this.pendingKind = 2; this.pendingCall = this.api.joinLobby(this.matchmaking, id);
        this.busy = !this.pendingCall.equals(ZERO); return this.pendingCall.equals(ZERO) ? 0 : 1;
    }
    listen() {
        if (!this.hosting || this.listener) return this.listener ? 1 : 0;
        this.listener = this.sock.listenP2P(17, 2, this.options);
        return this.listener ? 1 : 0;
    }
    connect() {
        if (this.lobby.equals(ZERO) || this.hosting || this.peers[0].connection) return 0;
        const identity = this.scratch;
        identity.writeByteArray(new Uint8Array(136).buffer);
        identity.writeS32(16); identity.add(4).writeS32(8); identity.add(8).writeU64(this.host);
        const p = this.freshPeer(this.peers[0]);
        p.peerId = this.host; p.connection = this.sock.connectP2P(identity, 17, 2, this.options); p.connectedAt = this.now();
        if (!p.connection) this.freshPeer(p);
        return p.connection ? 1 : 0;
    }
    leave() { if (this.available) this.leaveLobby(); }
    owner() { return this.lobby.equals(ZERO) ? ZERO : this.api.owner(this.matchmaking, this.lobby); }
    member(id) { return this.available && this.isMember(id) ? 1 : 0; }
    memberLimit() { return this.lobby.equals(ZERO) ? 0 : this.api.memberLimit(this.matchmaking, this.lobby); }
    data(lobby, key) {
        const v = this.available && !lobby.equals(ZERO) && !key.isNull() ? this.api.data(this.matchmaking, lobby, key) : NULL;
        return v.isNull() ? this.emptyStr : v;
    }
    setData(key, value) { return !this.lobby.equals(ZERO) && this.api.setData(this.matchmaking, this.lobby, key, value) ? 1 : 0; }
    setType(type) { return !this.lobby.equals(ZERO) && this.api.setType(this.matchmaking, this.lobby, type) ? 1 : 0; }
    joinable(value) { return !this.lobby.equals(ZERO) && this.api.setJoinable(this.matchmaking, this.lobby, value ? 1 : 0) ? 1 : 0; }
    invite(id) { return !this.lobby.equals(ZERO) && !id.equals(ZERO) && this.api.invite(this.matchmaking, this.lobby, id) ? 1 : 0; }
    loggedOn() { return this.available && this.api.loggedOn(this.user) ? 1 : 0; }

    // ---- friends ----
    persona(id) {
        if (!this.available || id.equals(ZERO)) return this.emptyStr;
        const v = id.equals(this.selfId) ? this.api.ownName(this.friends) : this.api.friendName(this.friends, id);
        return v.isNull() ? this.emptyStr : this.testPersona(v);
    }
    // test: DRTC_TEST_PERSONAS="Tester 2=%E7%8E%A9%E5%AE%B6,..." shows a Steam name (the fake Steam's) as another
    // (percent-encoded UTF-8), for non-ASCII names on the bench
    testPersona(v) {
        if (this.personas === undefined) {
            this.personas = null;
            const spec = require('./win32').getEnv('DRTC_TEST_PERSONAS');
            if (spec) {
                this.personas = new Map();
                for (const item of spec.split(',')) {
                    const at = item.indexOf('=');
                    if (at > 0) this.personas.set(decodeURIComponent(item.slice(0, at)), Memory.allocUtf8String(decodeURIComponent(item.slice(at + 1))));
                }
                log.info(`test: ${this.personas.size} Steam names shown as others`);
            }
        }
        return this.personas && this.personas.get(v.readUtf8String()) || v;
    }
    isFriend(id) { return this.available && !id.equals(ZERO) && this.api.relationship(this.friends, id) === 3 ? 1 : 0; }
    friendCount() { return this.available ? this.api.friendCount(this.friends, 4) : 0; } // k_EFriendFlagImmediate
    friendAt(i) { return this.available ? this.api.friendAt(this.friends, i, 4) : ZERO; }
    // the Death Road lobby a friend is in (0: none we can see); FriendGameInfo_t: game id 0, lobby 16
    friendLobby(id) {
        if (!this.available || id.equals(ZERO)) return ZERO;
        const g = this.scratch;
        g.writeByteArray(new Uint8Array(24).buffer);
        if (!this.api.gamePlayed(this.friends, id, g)) return ZERO;
        const game = big(g.readU64()), lobby = big(g.add(16).readU64());
        const type = Number((game >> 24n) & 0xffn), app = type === 2 ? Number(game >> 32n) : Number(game & 0xffffffn);
        return app === AppId && P.steamIdValid(lobby) && P.steamIdLobby(lobby) ? g.add(16).readU64() : ZERO;
    }

    // ---- the connections (peer 0-2: the guests as host; peer 0: the host as guest) ----
    peerId(i) { const p = this.peers[i]; return p && p.connection ? p.peerId : ZERO; }
    peerConnected(i) { const p = this.peers[i]; return p && p.connection ? 1 : 0; }
    peerReady(i) { const p = this.peers[i]; return p && this.ready(p) ? 1 : 0; }
    send(i, type, body, size) {
        const p = this.peers[i];
        if (!p || !P.typeValid(type) || size !== P.bodyBytes(type)) return 0;
        return this.sendPacket(p, type, body, size) ? 1 : 0;
    }
    // to every guest: a failed send closes that guest
    broadcast(type, body, size) {
        if (!this.hosting || !P.typeValid(type) || size !== P.bodyBytes(type)) return 0;
        for (const p of this.peers) if (this.ready(p) && !this.sendPacket(p, type, body, size)) this.closeConnection(p, 'Party message failed', 4001, 0);
        return 1;
    }
    close(i, why, reason) {
        const p = this.peers[i];
        if (p) this.closeConnection(p, why && !why.isNull() ? why.readCString() : 'Closed', reason || 4001);
    }
    // the most bytes waiting to go reliably to one guest (SteamNetConnectionRealTimeStatus_t.m_cbPendingReliable at 40)
    pendingReliable() {
        let most = 0;
        for (const p of this.peers) {
            if (!this.ready(p)) continue;
            const s = this.scratch;
            if (this.sock.realTime(p.connection, s, 0, NULL) === ResultOK) { const n = s.add(40).readS32(); if (n > most) most = n; }
        }
        return most;
    }
}

module.exports = { SteamLayer, Current };
