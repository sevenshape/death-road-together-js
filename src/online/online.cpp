/* Death Road Together's Steam layer (step 37): Steam init, the lobby (create / join / poll / data), friends and
   invites, the connections, the session handshake and the packets. Everything else (the party, the run, the
   game, the allowlist, the script words, the keys) is the JS core (frida/src/native.js) and its modules; it
   drives this layer through the drt_* exports below and answers two callbacks (permit, packet).
   The feature pack's bridge (dr_rare_unlocks.dll) still calls dr_online_start / tick / key / stop and looks up
   dr_online_weapon_aim: dr_online_start loads the Frida Gadget (the JS host) and hands it the start. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <bcrypt.h>
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stddef.h>
#include "steam_api_common.h"
#include "isteamnetworkingsockets.h"
#include "isteamnetworkingutils.h"
#include "isteammatchmaking.h"
#include "isteamfriends.h"
#include "protocol.h"

using drnet::Type;
static HMODULE api;
static void *client,*user,*matchmaking,*friends_api,*utils;
static ISteamNetworkingSockets *sockets;
static ISteamNetworkingUtils *netutils;
static DWORD main_thread;
static HSteamListenSocket listener;
static uint8_t fingerprint[drnet::FingerprintBytes];
static char save_dir[MAX_PATH];

// The layer's state, read by the JS core straight from memory (drt_steam_state).
struct DrtSteam {
    uint64_t self_id,lobby_id,host_id;
    uint8_t hosting,available,busy,pad;
    int32_t auth_status,relay_status;
    void *matchmaking,*friends,*utils;
    uint32_t pings_received;
};
static_assert(offsetof(DrtSteam,lobby_id)==8&&offsetof(DrtSteam,hosting)==24&&offsetof(DrtSteam,auth_status)==28&&
              offsetof(DrtSteam,matchmaking)==36&&offsetof(DrtSteam,pings_received)==48,"native.js reads this layout");
static DrtSteam st;
static uint64_t &self_id=st.self_id;

// JS answers who may connect (the allowlist, friends, codes; the Steam checks are here) and takes every packet
// past the handshake (its return: valid; an invalid packet closes the peer).
struct DrtSteamCallbacks {
    int (__cdecl *permit)(uint64_t id,int connecting);
    int (__cdecl *packet)(int peer,int type,const uint8_t *body,int size);
};
static DrtSteamCallbacks js;

struct Peer {
    HSteamNetConnection connection{};
    uint64_t peer_id{},connected_at{},last_message{},last_ping{};
    drnet::Session session{};
    drnet::Rate rate{};
    uint64_t world_window{},controls_window{};
    unsigned world_packets{},controls_packets{};
};
static Peer peers[3];
static Peer *by_handle(HSteamNetConnection h){for(auto &p:peers)if(h&&p.connection==h)return &p;return nullptr;}
static Peer *by_id(uint64_t id){for(auto &p:peers)if(id&&p.peer_id==id)return &p;return nullptr;}
static Peer *unused(){for(auto &p:peers)if(!p.connection)return &p;return nullptr;}
static SteamAPICall_t pending_call;
static int pending_kind;

// Connections this layer closed by itself (JS handles them after the poll: the seat, the roster, leaving).
// code: 0 closed (a send or accept failed), 1 handshake timeout, 2 permission revoked, 3 invalid message,
// 4 heartbeat timeout, 5 closed by the peer or the network (reason: Steam's end reason)
struct DrtDrop {int32_t peer,code,reason;};
static DrtDrop drops[16];
static int drop_count;

template<class T> static T resolve(HMODULE module,const char *name){
    FARPROC symbol=GetProcAddress(module,name);T result;
    static_assert(sizeof(result)==sizeof(symbol),"Function pointer size");
    memcpy(&result,&symbol,sizeof(result));return result;
}
// The steam_api.dll flat C entry points (no CSteamID-by-value C++ ABI differences with a MinGW-built DLL).
#define API(ret,name,...) static ret (__cdecl *p_##name)(__VA_ARGS__)
API(void*,SteamClient);
API(int,SteamAPI_GetHSteamUser);API(int,SteamAPI_GetHSteamPipe);
API(void,SteamAPI_RunCallbacks);
API(void*,SteamAPI_ISteamClient_GetISteamUser,void*,int,int,const char*);
API(void*,SteamAPI_ISteamClient_GetISteamFriends,void*,int,int,const char*);
API(void*,SteamAPI_ISteamClient_GetISteamMatchmaking,void*,int,int,const char*);
API(void*,SteamAPI_ISteamClient_GetISteamUtils,void*,int,const char*);
API(void*,SteamAPI_ISteamClient_GetISteamGenericInterface,void*,int,int,const char*);
API(bool,SteamAPI_ISteamUser_BLoggedOn,void*);
API(uint64_t,SteamAPI_ISteamUser_GetSteamID,void*);
API(uint32_t,SteamAPI_ISteamUtils_GetAppID,void*);
API(bool,SteamAPI_ISteamUtils_IsAPICallCompleted,void*,uint64_t,bool*);
API(bool,SteamAPI_ISteamUtils_GetAPICallResult,void*,uint64_t,void*,int,int,bool*);
API(uint64_t,SteamAPI_ISteamMatchmaking_CreateLobby,void*,int,int);
API(uint64_t,SteamAPI_ISteamMatchmaking_JoinLobby,void*,uint64_t);
API(void,SteamAPI_ISteamMatchmaking_LeaveLobby,void*,uint64_t);
API(uint64_t,SteamAPI_ISteamMatchmaking_GetLobbyOwner,void*,uint64_t);
API(int,SteamAPI_ISteamMatchmaking_GetLobbyMemberLimit,void*,uint64_t);
API(int,SteamAPI_ISteamMatchmaking_GetNumLobbyMembers,void*,uint64_t);
API(uint64_t,SteamAPI_ISteamMatchmaking_GetLobbyMemberByIndex,void*,uint64_t,int);
API(bool,SteamAPI_ISteamMatchmaking_SetLobbyData,void*,uint64_t,const char*,const char*);
API(const char*,SteamAPI_ISteamMatchmaking_GetLobbyData,void*,uint64_t,const char*);
API(bool,SteamAPI_ISteamMatchmaking_SetLobbyType,void*,uint64_t,int);
API(bool,SteamAPI_ISteamMatchmaking_SetLobbyJoinable,void*,uint64_t,bool);
API(bool,SteamAPI_ISteamMatchmaking_InviteUserToLobby,void*,uint64_t,uint64_t);
API(const char*,SteamAPI_ISteamFriends_GetFriendPersonaName,void*,uint64_t);
API(const char*,SteamAPI_ISteamFriends_GetPersonaName,void*);
API(bool,SteamAPI_ISteamFriends_GetFriendGamePlayed,void*,uint64_t,FriendGameInfo_t*);
API(int,SteamAPI_ISteamFriends_GetFriendCount,void*,int);
API(uint64_t,SteamAPI_ISteamFriends_GetFriendByIndex,void*,int,int);
API(int,SteamAPI_ISteamFriends_GetFriendRelationship,void*,uint64_t);
API(void,SteamAPI_RegisterCallback,CCallbackBase*,int);
API(void,SteamAPI_UnregisterCallback,CCallbackBase*);

static void log_line(const char *text){
    if(!save_dir[0])return;
    char path[MAX_PATH];snprintf(path,sizeof(path),"%s\\online.log",save_dir);
    FILE *f=fopen(path,"a");if(f){fprintf(f,"%llu %s\n",(unsigned long long)GetTickCount64(),text);fclose(f);}
}
static const char *init_error;
static bool init_steam(){
    api=GetModuleHandleA("steam_api.dll");if(!api){init_error="Steam API is not loaded.";return false;}
#define BIND(name) p_##name=resolve<decltype(p_##name)>(api,#name);if(!p_##name){init_error="Steam API export unavailable: " #name;return false;}
    BIND(SteamClient);BIND(SteamAPI_GetHSteamUser);BIND(SteamAPI_GetHSteamPipe);BIND(SteamAPI_RunCallbacks);
    BIND(SteamAPI_ISteamClient_GetISteamUser);BIND(SteamAPI_ISteamClient_GetISteamFriends);BIND(SteamAPI_ISteamClient_GetISteamMatchmaking);
    BIND(SteamAPI_ISteamClient_GetISteamUtils);BIND(SteamAPI_ISteamClient_GetISteamGenericInterface);
    BIND(SteamAPI_ISteamUser_BLoggedOn);BIND(SteamAPI_ISteamUser_GetSteamID);BIND(SteamAPI_ISteamUtils_GetAppID);
    BIND(SteamAPI_ISteamUtils_IsAPICallCompleted);BIND(SteamAPI_ISteamUtils_GetAPICallResult);
    BIND(SteamAPI_ISteamMatchmaking_CreateLobby);BIND(SteamAPI_ISteamMatchmaking_JoinLobby);BIND(SteamAPI_ISteamMatchmaking_LeaveLobby);
    BIND(SteamAPI_ISteamMatchmaking_GetLobbyOwner);BIND(SteamAPI_ISteamMatchmaking_GetLobbyMemberLimit);
    BIND(SteamAPI_ISteamMatchmaking_GetNumLobbyMembers);BIND(SteamAPI_ISteamMatchmaking_GetLobbyMemberByIndex);
    BIND(SteamAPI_ISteamMatchmaking_SetLobbyData);BIND(SteamAPI_ISteamMatchmaking_GetLobbyData);BIND(SteamAPI_ISteamMatchmaking_SetLobbyType);
    BIND(SteamAPI_ISteamMatchmaking_SetLobbyJoinable);BIND(SteamAPI_ISteamMatchmaking_InviteUserToLobby);
    BIND(SteamAPI_ISteamFriends_GetFriendPersonaName);BIND(SteamAPI_ISteamFriends_GetPersonaName);BIND(SteamAPI_ISteamFriends_GetFriendGamePlayed);
    BIND(SteamAPI_ISteamFriends_GetFriendCount);BIND(SteamAPI_ISteamFriends_GetFriendByIndex);BIND(SteamAPI_ISteamFriends_GetFriendRelationship);
    BIND(SteamAPI_RegisterCallback);BIND(SteamAPI_UnregisterCallback);
#undef BIND
    int huser=p_SteamAPI_GetHSteamUser(),pipe=p_SteamAPI_GetHSteamPipe();client=p_SteamClient();
    if(!client||!huser||!pipe){init_error="Steam is not initialized. Keep Steam running and own DR2C.";return false;}
    user=p_SteamAPI_ISteamClient_GetISteamUser(client,huser,pipe,"SteamUser019");
    friends_api=p_SteamAPI_ISteamClient_GetISteamFriends(client,huser,pipe,"SteamFriends015");
    matchmaking=p_SteamAPI_ISteamClient_GetISteamMatchmaking(client,huser,pipe,"SteamMatchMaking009");
    utils=p_SteamAPI_ISteamClient_GetISteamUtils(client,pipe,"SteamUtils008");
    if(!user||!friends_api||!matchmaking||!utils||!p_SteamAPI_ISteamUser_BLoggedOn(user)||p_SteamAPI_ISteamUtils_GetAppID(utils)!=252610){init_error="Steam account/AppID validation failed.";return false;}
    self_id=p_SteamAPI_ISteamUser_GetSteamID(user);if(!drnet::individual_steam_id(self_id)){init_error="No authenticated individual Steam identity.";return false;}
    sockets=(ISteamNetworkingSockets*)p_SteamAPI_ISteamClient_GetISteamGenericInterface(client,huser,pipe,STEAMNETWORKINGSOCKETS_INTERFACE_VERSION);
    netutils=(ISteamNetworkingUtils*)p_SteamAPI_ISteamClient_GetISteamGenericInterface(client,huser,pipe,STEAMNETWORKINGUTILS_INTERFACE_VERSION);
    if(!sockets||!netutils){init_error="Modern Steam networking interface is unavailable with this Steam integration.";return false;}
    SteamNetworkingIdentity identity{};
    if(!sockets->GetIdentity(&identity)||identity.GetSteamID64()!=self_id){init_error="Steam networking identity mismatch.";return false;}
    netutils->InitRelayNetworkAccess();sockets->InitAuthentication();
    st.matchmaking=matchmaking;st.friends=friends_api;st.utils=utils;
    init_error="Steam ready. Invite a friend or open the lobby.";return true;
}

static bool member(uint64_t id){
    if(!st.lobby_id||!id)return false;
    int n=p_SteamAPI_ISteamMatchmaking_GetNumLobbyMembers(matchmaking,st.lobby_id);
    if(n<1||n>4)return false;
    for(int i=0;i<n;i++)if(p_SteamAPI_ISteamMatchmaking_GetLobbyMemberByIndex(matchmaking,st.lobby_id,i)==id)return true;
    return false;
}
// Steam's part of "may this player connect"; JS's part (permit) is the allowlist, friends and codes.
static bool allowed(uint64_t id,bool authenticated,bool connecting){
    return authenticated&&drnet::individual_steam_id(id)&&id!=self_id&&member(id)&&js.permit&&js.permit(id,connecting)!=0;
}
static void close_connection(Peer &peer,const char *why,int reason=4001,int code=-1,int end_reason=0){
    auto connection=peer.connection;
    if(connection&&sockets)sockets->CloseConnection(connection,reason,why,reason==4003);
    if(connection&&code>=0&&drop_count<16)drops[drop_count++]={int32_t(&peer-peers),code,end_reason};
    peer=Peer{};
}
static bool connection_authorized(const SteamNetConnectionInfo_t &info){
    uint64_t id=info.m_identityRemote.GetSteamID64();
    bool authenticated=!(info.m_nFlags&(k_nSteamNetworkConnectionInfoFlags_Unauthenticated|k_nSteamNetworkConnectionInfoFlags_Unencrypted|k_nSteamNetworkConnectionInfoFlags_LoopbackBuffers));
    return allowed(id,authenticated,false)&&(st.hosting||id==st.host_id);
}
static bool send_packet(Peer &peer,Type type,const void *body,size_t size){
    auto connection=peer.connection;auto &session=peer.session;
    if(!connection||session.tx==UINT32_MAX)return false;
    uint8_t data[drnet::MaxPacketBytes];size_t n=drnet::encode(data,type,++session.tx,session.nonce,body,size);
    if(!n)return false;
    return sockets->SendMessageToConnection(connection,data,uint32_t(n),k_nSteamNetworkingSend_Reliable,nullptr)==k_EResultOK;
}
static void on_connection(SteamNetConnectionStatusChangedCallback_t *event){
    if(GetCurrentThreadId()!=main_thread)return;
    auto &info=event->m_info;auto handle=event->m_hConn;uint64_t id=info.m_identityRemote.GetSteamID64();
    Peer *p=by_handle(handle);
    if(info.m_eState==k_ESteamNetworkingConnectionState_Connecting){
        if(!st.hosting){if(!p||id!=st.host_id)sockets->CloseConnection(handle,4002,"Unexpected peer",false);return;}
        if(info.m_hListenSocket!=listener||by_id(id)||!allowed(id,true,true)||!(p=unused())){
            sockets->CloseConnection(handle,4002,"Peer not permitted",false);return;
        }
        p->connection=handle;p->peer_id=id;p->connected_at=GetTickCount64();
        if(sockets->AcceptConnection(handle)!=k_EResultOK)close_connection(*p,"Accept failed",4001,0);
    }else if(info.m_eState==k_ESteamNetworkingConnectionState_Connected){
        if(!p||!connection_authorized(info)||p->peer_id!=id){
            if(p)close_connection(*p,"Authenticated peer not permitted",4001,0);
            else sockets->CloseConnection(handle,4002,"Unexpected peer",false);
            return;
        }
        p->last_message=p->connected_at=GetTickCount64();uint8_t seed[16]={};
        if(st.hosting&&BCryptGenRandom(nullptr,seed,sizeof(seed),BCRYPT_USE_SYSTEM_PREFERRED_RNG)<0){close_connection(*p,"Nonce generation failed",4001,0);return;}
        p->session.begin(st.hosting,fingerprint,seed);
        if(st.hosting&&!send_packet(*p,Type::Challenge,fingerprint,32))close_connection(*p,"Challenge failed",4001,0);
    }else if(info.m_eState==k_ESteamNetworkingConnectionState_ClosedByPeer||info.m_eState==k_ESteamNetworkingConnectionState_ProblemDetectedLocally){
        if(p)close_connection(*p,"Peer disconnected",4001,5,info.m_eEndReason);
        else sockets->CloseConnection(handle,4001,"Closed",false);
    }
}
static HSteamListenSocket listen_private(){
    SteamNetworkingConfigValue_t opts[2];
    opts[0].SetPtr(k_ESteamNetworkingConfig_Callback_ConnectionStatusChanged,(void*)on_connection);
    opts[1].SetInt32(k_ESteamNetworkingConfig_P2P_Transport_ICE_Enable,0); // SDR only; no direct-IP route
    return sockets->CreateListenSocketP2P(17,2,opts);
}

// The lobby call's answer, for JS: kind 1 created / 2 entered; code 0 ok, -2 the call failed, else (created) -1
// or (entered) Steam's EChatRoomEnterResponse (-1: no answer). On success the lobby is set here.
struct DrtLobbyResult {int32_t kind,code;uint64_t lobby;};
static DrtLobbyResult lobby_result;
static void poll_lobby(){
    if(!pending_call)return;bool failed=false;
    if(!p_SteamAPI_ISteamUtils_IsAPICallCompleted(utils,pending_call,&failed))return;
    uint64_t call=pending_call;int kind=pending_kind;pending_call=0;pending_kind=0;st.busy=0;
    if(failed){lobby_result={kind,-2,0};return;}
    if(kind==1){
        LobbyCreated_t r{};
        if(!p_SteamAPI_ISteamUtils_GetAPICallResult(utils,call,&r,sizeof(r),LobbyCreated_t::k_iCallback,&failed)||failed||r.m_eResult!=k_EResultOK){lobby_result={1,-1,0};return;}
        st.lobby_id=r.m_ulSteamIDLobby;st.host_id=self_id;st.hosting=1;lobby_result={1,0,st.lobby_id};
    }else{
        LobbyEnter_t r{};
        if(!p_SteamAPI_ISteamUtils_GetAPICallResult(utils,call,&r,sizeof(r),LobbyEnter_t::k_iCallback,&failed)||failed||r.m_EChatRoomEnterResponse!=k_EChatRoomEnterResponseSuccess){
            lobby_result={2,failed?-1:int32_t(r.m_EChatRoomEnterResponse),0};return;}
        st.lobby_id=r.m_ulSteamIDLobby;st.hosting=0;st.host_id=p_SteamAPI_ISteamMatchmaking_GetLobbyOwner(matchmaking,st.lobby_id);
        lobby_result={2,0,st.lobby_id};
    }
}
static void poll_messages(Peer &peer,uint64_t now){
    auto &connection=peer.connection;auto &session=peer.session;
    if(!connection)return;
    if(peer.connected_at&&now-peer.connected_at>15000&&session.phase!=drnet::Phase::Ready){close_connection(peer,"Handshake timeout",4001,1);return;}
    SteamNetConnectionInfo_t info{};
    if(!sockets->GetConnectionInfo(connection,&info))return;
    if(info.m_eState!=k_ESteamNetworkingConnectionState_Connected)return;
    if(!connection_authorized(info)||info.m_identityRemote.GetSteamID64()!=peer.peer_id){close_connection(peer,"Permission revoked",4001,2);return;}
    SteamNetworkingMessage_t *messages[96];int count=sockets->ReceiveMessagesOnConnection(connection,messages,st.hosting?8:96);
    for(int i=0;i<count;i++){
        auto message=messages[i];drnet::Packet packet{};
        // A rejected packet closes the peer (and JS may leave inside a packet): release the rest of the batch
        // without letting an already-queued packet act on the cleared peer.
        if(!connection){message->Release();continue;}
        bool valid=message->m_conn==connection&&message->m_identityPeer.GetSteamID64()==peer.peer_id&&
                   message->m_cbSize>=0&&drnet::decode(message->m_pData,size_t(message->m_cbSize),packet)&&session.accept(packet);
        if(valid){
            if(!st.hosting&&((packet.type>=Type::MissionFrame&&packet.type<=Type::MissionActors)||packet.type==Type::VoteText||
                         packet.type==Type::CrewEntry||packet.type==Type::Resident||packet.type==Type::Appearance||packet.type==Type::MenuState||
                         packet.type==Type::Sound||packet.type==Type::Light||packet.type==Type::Particles||packet.type==Type::World)){
                if(now-peer.world_window>=1000){peer.world_window=now;peer.world_packets=0;}
                // Ten full 63-row scenes plus actor batches per second, with room for roster updates.
                valid=++peer.world_packets<=1536;
            }else if(st.hosting&&packet.type==Type::MissionInput){
                // a guest's controls, every frame: their own allowance (90 a second)
                if(now-peer.controls_window>=1000){peer.controls_window=now;peer.controls_packets=0;}
                valid=++peer.controls_packets<=90;
            }else valid=peer.rate.take(now);
        }
        if(valid){
            peer.last_message=now;
            if(packet.type==Type::Challenge)valid=send_packet(peer,Type::Hello,fingerprint,32);
            else if(packet.type==Type::Hello)valid=send_packet(peer,Type::Ready,fingerprint,32);
            else if(packet.type==Type::Ping)valid=send_packet(peer,Type::Pong,packet.body,8);
            else if(packet.type==Type::Pong)st.pings_received++;
            if(valid&&packet.type!=Type::Challenge&&packet.type!=Type::Ping&&packet.type!=Type::Pong)
                valid=js.packet&&js.packet(int(&peer-peers),int(packet.type),packet.body,int(packet.size))!=0;
        }
        message->Release();
        if(!valid&&connection)close_connection(peer,"Invalid protocol message",4001,3);
    }
    if(connection&&session.phase==drnet::Phase::Ready){
        if(now-peer.last_message>15000){close_connection(peer,"Heartbeat timeout",4001,4);return;}
        if(now-peer.last_ping>=1000){uint8_t t[8];memcpy(t,&now,8);if(!send_packet(peer,Type::Ping,t,8))close_connection(peer,"Send failed",4001,0);peer.last_ping=now;}
    }
}

// Steam's lobby invites (accepted in the overlay, or a +connect_lobby start): queued for JS.
extern "C" void *dr_make_invite_callback();
static_assert(sizeof(GameLobbyJoinRequested_t)==16,"Steam invite payload");
struct LobbyInvite {uint64_t lobby,sender,deadline;};
static SRWLOCK invite_lock=SRWLOCK_INIT;
static LobbyInvite queued_invite{};
static bool invite_registered;
static CCallbackBase *on_invite;
static void queue_invite(CSteamID lobby,uint64_t sender){
    if(!lobby.IsValid()||!lobby.IsLobby()||(sender&&!drnet::individual_steam_id(sender)))return;
    AcquireSRWLockExclusive(&invite_lock);
    queued_invite={lobby.ConvertToUint64(),sender,GetTickCount64()+120000};
    ReleaseSRWLockExclusive(&invite_lock);
}
extern "C" void dr_on_steam_invite(void *v){
    if(!v)return;
    auto &e=*static_cast<GameLobbyJoinRequested_t*>(v);
    queue_invite(e.m_steamIDLobby,e.m_steamIDFriend.ConvertToUint64());
}

static void leave_lobby(){
    for(auto &p:peers)close_connection(p,"Session closed");
    drop_count=0;
    if(listener){sockets->CloseListenSocket(listener);listener=0;}
    if(st.lobby_id&&matchmaking)p_SteamAPI_ISteamMatchmaking_LeaveLobby(matchmaking,st.lobby_id);
    st.lobby_id=st.host_id=0;st.hosting=0;
}

#define EXPORT extern "C" __declspec(dllexport)
// ---- for the JS core ----
// start: the mod pack's fingerprint (the handshake's), the callbacks, and whether to take Steam's invites;
// the answer is the status line (st.available says whether Steam is up)
EXPORT const char *__cdecl drt_steam_init(const uint8_t *pack,const DrtSteamCallbacks *callbacks,int invites){
    main_thread=GetCurrentThreadId();
    if(callbacks)js=*callbacks;
    if(pack)memcpy(fingerprint,pack,sizeof(fingerprint));
    if(!st.available){
        st.available=init_steam();
        if(st.available&&invites&&!invite_registered){
            on_invite=static_cast<CCallbackBase*>(dr_make_invite_callback());
            p_SteamAPI_RegisterCallback(on_invite,GameLobbyJoinRequested_t::k_iCallback);invite_registered=true;
        }
    }
    return init_error?init_error:"";
}
EXPORT DrtSteam *__cdecl drt_steam_state(){return &st;}
// once a frame, before the lobby's checks: Steam's callbacks, the lobby call, the relay's state
EXPORT void __cdecl drt_steam_run(){
    if(!st.available||GetCurrentThreadId()!=main_thread)return;
    p_SteamAPI_RunCallbacks();sockets->RunCallbacks();poll_lobby();
    SteamNetAuthenticationStatus_t auth{};SteamRelayNetworkStatus_t relay{};
    st.auth_status=sockets->GetAuthenticationStatus(&auth);st.relay_status=netutils->GetRelayNetworkStatus(&relay);
}
// then the connections: handshakes, heartbeats and the packets (JS's packet callback)
EXPORT void __cdecl drt_steam_poll_peers(){
    if(!st.available||GetCurrentThreadId()!=main_thread)return;
    uint64_t now=GetTickCount64();
    for(auto &p:peers)poll_messages(p,now);
}
EXPORT int __cdecl drt_drops(DrtDrop *out,int cap){
    int n=drop_count<cap?drop_count:cap;memcpy(out,drops,sizeof(DrtDrop)*size_t(n));drop_count=0;return n;
}
EXPORT int __cdecl drt_lobby_take(DrtLobbyResult *out){int kind=lobby_result.kind;*out=lobby_result;lobby_result={};return kind;}
EXPORT void __cdecl drt_steam_stop(){
    if(!st.available)return;
    if(invite_registered)p_SteamAPI_UnregisterCallback(on_invite);invite_registered=false;
    leave_lobby();
}
// the lobby
EXPORT int __cdecl drt_lobby_create(int open){
    if(!st.available||st.lobby_id||pending_call)return 0;
    pending_kind=1;pending_call=p_SteamAPI_ISteamMatchmaking_CreateLobby(matchmaking,open?k_ELobbyTypeFriendsOnly:k_ELobbyTypePrivate,4);
    st.busy=pending_call!=0;return st.busy;
}
EXPORT int __cdecl drt_lobby_join(uint64_t id){
    if(!st.available||!id||st.lobby_id||pending_call)return 0;
    pending_kind=2;pending_call=p_SteamAPI_ISteamMatchmaking_JoinLobby(matchmaking,id);
    st.busy=pending_call!=0;return st.busy;
}
EXPORT int __cdecl drt_lobby_listen(){if(!st.hosting||listener)return listener!=0;listener=listen_private();return listener!=0;}
EXPORT int __cdecl drt_lobby_connect(){
    if(!st.lobby_id||st.hosting||peers[0].connection)return 0;
    SteamNetworkingIdentity identity{};identity.SetSteamID64(st.host_id);
    SteamNetworkingConfigValue_t opts[2];opts[0].SetPtr(k_ESteamNetworkingConfig_Callback_ConnectionStatusChanged,(void*)on_connection);
    opts[1].SetInt32(k_ESteamNetworkingConfig_P2P_Transport_ICE_Enable,0);
    auto &p=peers[0];p=Peer{};p.peer_id=st.host_id;p.connection=sockets->ConnectP2P(identity,17,2,opts);p.connected_at=GetTickCount64();
    if(!p.connection)p=Peer{};
    return p.connection!=0;
}
EXPORT void __cdecl drt_lobby_leave(){if(st.available)leave_lobby();}
EXPORT uint64_t __cdecl drt_lobby_owner(){return st.lobby_id?p_SteamAPI_ISteamMatchmaking_GetLobbyOwner(matchmaking,st.lobby_id):0;}
EXPORT int __cdecl drt_lobby_member(uint64_t id){return st.available&&member(id);}
EXPORT int __cdecl drt_lobby_member_limit(){return st.lobby_id?p_SteamAPI_ISteamMatchmaking_GetLobbyMemberLimit(matchmaking,st.lobby_id):0;}
EXPORT const char *__cdecl drt_lobby_data(uint64_t lobby,const char *key){
    const char *v=st.available&&lobby&&key?p_SteamAPI_ISteamMatchmaking_GetLobbyData(matchmaking,lobby,key):nullptr;return v?v:"";
}
EXPORT int __cdecl drt_lobby_set_data(const char *key,const char *value){
    return st.lobby_id&&key&&value&&p_SteamAPI_ISteamMatchmaking_SetLobbyData(matchmaking,st.lobby_id,key,value);
}
EXPORT int __cdecl drt_lobby_set_type(int type){return st.lobby_id&&p_SteamAPI_ISteamMatchmaking_SetLobbyType(matchmaking,st.lobby_id,type);}
EXPORT int __cdecl drt_joinable(int value){return st.lobby_id&&p_SteamAPI_ISteamMatchmaking_SetLobbyJoinable(matchmaking,st.lobby_id,value!=0);}
EXPORT int __cdecl drt_lobby_invite(uint64_t id){return st.lobby_id&&id&&p_SteamAPI_ISteamMatchmaking_InviteUserToLobby(matchmaking,st.lobby_id,id);}
EXPORT int __cdecl drt_logged_on(){return st.available&&p_SteamAPI_ISteamUser_BLoggedOn(user);}
// friends
EXPORT const char *__cdecl drt_persona(uint64_t id){
    const char *v=!st.available||!id?nullptr:id==self_id?p_SteamAPI_ISteamFriends_GetPersonaName(friends_api):p_SteamAPI_ISteamFriends_GetFriendPersonaName(friends_api,id);
    return v?v:"";
}
EXPORT int __cdecl drt_is_friend(uint64_t id){return st.available&&id&&p_SteamAPI_ISteamFriends_GetFriendRelationship(friends_api,id)==k_EFriendRelationshipFriend;}
EXPORT int __cdecl drt_friend_count(){return st.available?p_SteamAPI_ISteamFriends_GetFriendCount(friends_api,k_EFriendFlagImmediate):0;}
EXPORT uint64_t __cdecl drt_friend_at(int i){return st.available?p_SteamAPI_ISteamFriends_GetFriendByIndex(friends_api,i,k_EFriendFlagImmediate):0;}
// the Death Road lobby a friend is in (0: none we can see)
EXPORT uint64_t __cdecl drt_friend_lobby(uint64_t id){
    FriendGameInfo_t game{};
    if(!st.available||!id||!p_SteamAPI_ISteamFriends_GetFriendGamePlayed(friends_api,id,&game))return 0;
    return game.m_gameID.AppID()==252610&&game.m_steamIDLobby.IsValid()&&game.m_steamIDLobby.IsLobby()?game.m_steamIDLobby.ConvertToUint64():0;
}
// invites: the one waiting (lobby, sender, deadline), taken; and one JS queues (DRTC_CONNECT_LOBBY)
EXPORT int __cdecl drt_take_invite(uint64_t *out){
    AcquireSRWLockExclusive(&invite_lock);auto invite=queued_invite;queued_invite={};ReleaseSRWLockExclusive(&invite_lock);
    out[0]=invite.lobby;out[1]=invite.sender;out[2]=invite.deadline;return invite.lobby!=0;
}
EXPORT void __cdecl drt_queue_invite(uint64_t lobby,uint64_t sender){queue_invite(CSteamID(lobby),sender);}
// the connections (peer 0-2: the guests as host; peer 0: the host as guest)
EXPORT uint64_t __cdecl drt_peer_id(int i){return i>=0&&i<3&&peers[i].connection?peers[i].peer_id:0;}
EXPORT int __cdecl drt_peer_connected(int i){return i>=0&&i<3&&peers[i].connection!=0;}
EXPORT int __cdecl drt_peer_ready(int i){return i>=0&&i<3&&peers[i].connection&&peers[i].session.phase==drnet::Phase::Ready;}
EXPORT int __cdecl drt_send_peer(int i,int type,const uint8_t *body,int size){
    if(i<0||i>=3||!drnet::type_valid(Type(type))||size!=int(drnet::body_bytes(Type(type))))return 0;
    return send_packet(peers[i],Type(type),body,size_t(size));
}
// to every guest (the world view's CModule calls this too): a failed send closes that guest
EXPORT int __cdecl drt_broadcast(int type,const uint8_t *body,int size){
    if(!st.hosting||!drnet::type_valid(Type(type))||size!=int(drnet::body_bytes(Type(type))))return 0;
    for(auto &p:peers)if(p.connection&&p.session.phase==drnet::Phase::Ready&&!send_packet(p,Type(type),body,size_t(size)))close_connection(p,"Party message failed",4001,0);
    return 1;
}
EXPORT void __cdecl drt_close_peer(int i,const char *why,int reason){if(i>=0&&i<3)close_connection(peers[i],why?why:"Closed",reason?reason:4001);}
EXPORT uint32_t __cdecl drt_pending_reliable(){
    uint32_t most=0;
    for(auto &p:peers)if(p.connection&&p.session.phase==drnet::Phase::Ready){
        SteamNetConnectionRealTimeStatus_t s{};
        if(sockets->GetConnectionRealTimeStatus(p.connection,&s,0,nullptr)==k_EResultOK&&s.m_cbPendingReliable>0&&uint32_t(s.m_cbPendingReliable)>most)most=uint32_t(s.m_cbPendingReliable);
    }
    return most;
}
EXPORT int __cdecl drt_ready_guests(){int n=0;for(auto &p:peers)if(p.connection&&p.session.phase==drnet::Phase::Ready)++n;return n;}

// ---- the feature pack's bridge ----
// The mouse aiming is frida/src/modules/mouse.js (a CModule); the bridge's mouse feature asks dr_online_weapon_aim.
static int (__cdecl *js_aim)(const uint8_t*);
EXPORT int __cdecl dr_online_weapon_aim(const uint8_t *actor){return js_aim?js_aim(actor):0;}
EXPORT void __cdecl drt_mouse_claim(void *,void *,void *,void *,void *aim){js_aim=(int(__cdecl*)(const uint8_t*))aim;}
// Production JS host: drt-gadget.dll (Frida Gadget, with drt-gadget.config naming drt-online.js) next to this DLL is
// loaded at the bridge's first dr_online_start, on the game's main thread outside the loader lock. The script
// hands over its start (drt_set_js_start); that is called here, on this thread, as the bridge's own start would
// be. DRT_NO_GADGET=1 skips it (the development runner injects the same script itself).
static void (__cdecl *js_start)();
static bool js_host,gadget_pending;
EXPORT void __cdecl drt_claim_host(){js_host=true;}
EXPORT int __cdecl drt_gadget_pending(){return gadget_pending;}
EXPORT void __cdecl drt_set_js_start(void (__cdecl *start)()){js_start=start;}
static void load_gadget(){
    static bool tried;if(tried||js_host)return;tried=true;
    if(getenv("DRT_NO_GADGET"))return;
    HMODULE self=nullptr;wchar_t path[MAX_PATH];
    if(!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS|GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,(LPCWSTR)(void*)&load_gadget,&self))return;
    DWORD n=GetModuleFileNameW(self,path,MAX_PATH);if(!n||n>=MAX_PATH)return;
    wchar_t *slash=wcsrchr(path,L'\\');if(!slash||size_t(slash-path)+20>=MAX_PATH)return;
    wcscpy(slash+1,L"drt-gadget.dll");
    if(GetFileAttributesW(path)==INVALID_FILE_ATTRIBUTES){log_line("JS host: no drt-gadget.dll next to dr_online.dll; online is off.");return;}
    gadget_pending=true;
    auto started=GetTickCount64();
    HMODULE gadget=LoadLibraryW(path);
    for(int i=0;gadget&&!js_start&&i<1000;i++)Sleep(10);
    gadget_pending=false;
    char line[160];
    if(!gadget)snprintf(line,sizeof(line),"JS host: could not load drt-gadget.dll (error %lu); online is off.",GetLastError());
    else if(!js_start)snprintf(line,sizeof(line),"JS host: loaded, but it did not start within 10 s%s.",js_host?" (it starts at the first frame)":"; online is off");
    else snprintf(line,sizeof(line),"JS host: Frida Gadget loaded and the script ready in %llu ms.",GetTickCount64()-started);
    log_line(line);
}
EXPORT int __cdecl dr_online_start(const char *,const char *save,int){
    if(save&&!save_dir[0])snprintf(save_dir,sizeof(save_dir),"%s",save);  // (the Gadget's line goes to the save folder)
    load_gadget();
    if(js_host&&js_start){auto start=js_start;js_start=nullptr;start();}
    return st.available;
}
// (the JS host drives everything; the bridge's per-frame calls have nothing left to do)
EXPORT void __cdecl dr_online_tick(){}
EXPORT int __cdecl dr_online_key(uint8_t *){return 0;}
EXPORT void __cdecl dr_online_stop(){}

#ifdef DRTC_PROBE
// The launcher's Steam probe (online-probe.exe --probe / --host-test, and the cloud profile's --cloud-*).
#include <vector>
#include "cloud_storage.h"
static bool load_fingerprint(){
    const char *value=getenv("DRTC_ONLINE_FINGERPRINT");
    if(!value||strlen(value)!=64)return false;
    for(size_t i=0;i<64;i++){
        const char *digits="0123456789abcdef",*digit=strchr(digits,value[i]);if(!digit||!*digit)return false;
        if(i%2)fingerprint[i/2]|=uint8_t(digit-digits);else fingerprint[i/2]=uint8_t((digit-digits)<<4);
    }
    return true;
}
static int permit_all(uint64_t,int){return 1;}
static int no_packets(int,int,const uint8_t*,int){return 0;}
int main(int argc,char **argv){
    char game[MAX_PATH];GetCurrentDirectoryA(sizeof(game),game);
    const char *config=getenv("DRTC_ONLINE_CONFIG");
    if(config)snprintf(save_dir,sizeof(save_dir),"%s\\..\\reports",config);
    else snprintf(save_dir,sizeof(save_dir),"%s\\..\\reports",game);
    api=LoadLibraryA("steam_api.dll");
    if(!api){fprintf(stderr,"Steam API DLL unavailable\n");return 2;}
    auto init=resolve<bool(__cdecl*)()>(api,"SteamAPI_Init");
    auto shutdown=resolve<void(__cdecl*)()>(api,"SteamAPI_Shutdown");
    bool started=init&&init();
    if(started&&argc>=2&&!strncmp(argv[1],"--cloud-",8)){int result=cloud_storage(argc,argv);if(shutdown)shutdown();return result;}
    bool host_test=argc>1&&!strcmp(argv[1],"--host-test"),created=false,listening=false;
    if(started&&load_fingerprint()){
        DrtSteamCallbacks callbacks{permit_all,no_packets};drt_steam_init(fingerprint,&callbacks,0);log_line(init_error?init_error:"");
    }else log_line(started?"Launch from the Online Mod folder to verify the installed mod pack.":"SteamAPI_Init failed in the standalone probe.");
    for(int i=0;st.available&&i<1000;i++){
        drt_steam_run();
        DrtLobbyResult r{};
        if(drt_lobby_take(&r)==1&&!r.code){created=true;listening=drt_lobby_listen();}
        if(host_test&&!st.lobby_id&&!st.busy&&i%25==0&&st.auth_status==k_ESteamNetworkingAvailability_Current&&st.relay_status==k_ESteamNetworkingAvailability_Current)drt_lobby_create(0);
        if(!host_test&&st.auth_status==k_ESteamNetworkingAvailability_Current&&st.relay_status==k_ESteamNetworkingAvailability_Current)break;
        if(host_test&&listening)break;
        Sleep(20);
    }
    bool passed=st.available&&st.auth_status==k_ESteamNetworkingAvailability_Current&&st.relay_status==k_ESteamNetworkingAvailability_Current&&
        (!host_test||(listening&&st.lobby_id&&drt_lobby_member_limit()==4));
    char path[MAX_PATH];snprintf(path,sizeof(path),"%s\\online-probe.json",save_dir);
    if(FILE *f=fopen(path,"w")){
        fprintf(f,"{\n \"interfaces_available\":%s,\n \"self_steam_id\":\"%llu\",\n \"auth_status\":%d,\n \"relay_status\":%d,\n \"private_lobby_created\":%s,\n \"private_listener_created\":%s,\n \"lobby_id\":\"%llu\",\n \"playable_online\":false\n}\n",
            st.available?"true":"false",(unsigned long long)self_id,st.auth_status,st.relay_status,created?"true":"false",listening?"true":"false",(unsigned long long)st.lobby_id);
        fclose(f);
    }
    drt_steam_stop();if(shutdown)shutdown();return passed?0:(st.available?4:3);
}
#endif
