// UVULA adapter, called only by the isolated game on its main thread.
#include <algorithm>
using drnet::Character;
static void eval_local(const char *word){FN(0x48fb60,void,const char*)(word);}
static void open_friend_picker(){eval_local("dr-invite-friends");}
static int state(){return FN(0x4069e0,int,void)();}
static bool at_title(){int s=state();return s==0x4d147c||s==0x4d145c;}
static void portable_text(char *out,size_t n,const char *src){
    memset(out,0,n);
    if(src)for(size_t i=0;i+1<n&&src[i];i++){unsigned char c=src[i];out[i]=(c>=32&&c<=126&&c!=34&&c!=92&&c!=36)?c:'?';}
}
static uint16_t &field(uint8_t *p,int off){return *reinterpret_cast<uint16_t*>(p+off);}
static uint8_t *custom(int i){return FN(0x428bd0,uint8_t*,int)(i);}
static const int parts[]={0xbe,0xc6,0xc8,0xca,0xc4,0xc0,0xc2};
static int (*rare_count)();
static const uint8_t *(*rare_at)(int);
static void (*resolve_appearance)(uint8_t*);
static void (*collect_rare)(uint8_t*);
static void *rare_events[512];
static int weapon_limit;
static int progress_action(int,int);
static const char *warning_label();
static int (*restore_rare)(uint8_t*,int,int,const char*);
static int local_slot(){
    if(!lobby_id)return 0;
    for(int i=0;i<4;i++)if(seats[i].id==self_id)return i;
    return -1;
}
static bool occupied(int i){return i>=0&&i<4&&(seats[i].id||(!lobby_id&&i==0));}
// A bot: a buddy seat (2-4) with a character but no player. It joins the run as an AI party member.
static bool is_bot(int i){return i>=1&&i<4&&!seats[i].id&&seats[i].character.name[0];}
static Character roll();static void push_roster();
// The Frida host (frida/src/modules/lobby-frame.js) can own the cards, the bots and the title's frame.
static struct {int (__cdecl *card)(void *button,int event);void (__cdecl *frame)();void (__cdecl *toggle_bot)(int i);} js_frame;
// an empty buddy seat: a bot joins (a random character); clicking the bot again takes it away
static void toggle_bot(int i){if(js_frame.toggle_bot)js_frame.toggle_bot(i);}
static bool is_bot(int i);
// a seat its player can change; a bot's, the host's (or a solo player's)
static bool editable(int i){return !party_active&&((occupied(i)&&(hosting||i==local_slot()))||(is_bot(i)&&(!lobby_id||hosting)));}
// The Frida host (frida/src/modules/characters.js) can own these three (and the cosmetics catalog they use).
static struct {
    int (__cdecl *valid)(const Character *c);void (__cdecl *describe)(const uint8_t *src,int rare,Character *out);
    void (__cdecl *apply)(uint8_t *dest,const Character *c,int full);
} js_character;
// The Frida host (frida/src/modules/picker.js) can own the picker and the run's setup below.
static struct {
    void (__cdecl *roll)(Character *out);int (__cdecl *select)(const Character *c);int (__cdecl *freeze)();
    void (__cdecl *prepare)();void (__cdecl *restore)();int (__cdecl *has_draft)(int i);int (__cdecl *starting_slot)(int i);
    int (__cdecl *create_start)(int i);
} js_pick;
static bool engine_valid(const Character &c){return js_character.valid&&js_character.valid(&c)!=0;}
static Character unavailable_character(){Character c{};c.female=2;return c;}
static Character describe(const uint8_t *src,bool rare=false){Character out{};if(js_character.describe)js_character.describe(src,rare,&out);return out;}
static void apply_character(uint8_t *dest,const Character &c,bool full){if(js_character.apply)js_character.apply(dest,&c,full);}
#include "rare_library.h"
static bool receive_rare(const Character &c){return js_rare.receive&&js_rare.receive(&c)!=0;}
static Character roll(){Character c{};if(js_pick.roll)js_pick.roll(&c);return c;}
// The run's setup (picker.js prepare / restore: the Leader and Buddy tabs' preview slots 255 / 254): its state.
static struct {
    bool prepared;
    uint64_t lobby;
    uint64_t players[2];
    int old_solo;
    uint8_t old_drafts[2][0x2e0];
} run_setup;

static void restore_run_setup(){if(js_pick.restore)js_pick.restore();}
static void broadcast(Type type,const uint8_t *data,size_t size){
    for(auto &p:peers)if(p.session.phase==drnet::Phase::Ready&&!send_packet(p,type,data,size))close_connection(p,"Party message failed");
}
static bool freeze_party(){return js_pick.freeze&&js_pick.freeze()!=0;}
static int edit_pending=-1, draft_seat=-1, picker_pending=-1;
static uint64_t mode_start_at; // host: a game mode was picked: start the run (a moment later, after the panel closes)
static Character edit_source;
static bool in_lobby_picker;
static void clean_title_history(){
    if(!at_title())return;
    FN(0x474760,void,void)();
    if(!at_title())FN(0x474780,void,int)(0x4d147c);
}
static void enter_town(){
    if(lobby_id&&!hosting)return;
    if(!freeze_party())return;
    clean_title_history();
    uint8_t mode=1;if(hosting)broadcast(Type::Activity,&mode,1);
    town_session=true;FN(0x472010,void,void)();
}
// START GAME: pick a game mode (the characters are the lobby's), then the run starts in that mode.
static void enter_run(){
    if(lobby_id&&!hosting)return;
    eval_local("dr-mode-screen");
}
static void enter_run_native();
static uint64_t restart_start_at;
static void start_selected_run(){
    if(lobby_id&&!hosting)return;
    if(!at_title())eval_local("dr-close");
    // the game's own start screens (New Game, slot, setup with the picked mode selected, START). A scripted
    // start (cyoa{ start-the-actual-game-here }) made the invite screen's buttons fire over and over.
    enter_run_native();
}
static void enter_run_native(){
    if(lobby_id&&!hosting)return;
    clean_title_history();
    FN(0x471fe0,void,void)();
}
static void restart_run(){
    if(!hosting||!lobby_id||!party_active)return;
    restart_requested=true;restart_at=0;return_requested=true;log_line("RESTART RUN: back to the lobby, then a new run.");
}
static int progress_baseline[128];
static void received_award(unsigned key,unsigned amount){
    if(!game_mode)return;
    // Only bounded integer arguments enter this fixed local vocabulary.
    char cmd[72];snprintf(cmd,sizeof(cmd),"%u %u dr-party-award",key,amount);eval_local(cmd);
}
static void earned(int key,int amount){
    if(!hosting||!party_active||key<0||key>=128||amount<1||amount>99)return;
    uint8_t body[]={uint8_t(key),uint8_t(amount)};broadcast(Type::Award,body,2);
}
static bool invite_registered;
extern "C" void *dr_make_invite_callback();
static_assert(sizeof(GameLobbyJoinRequested_t)==16,"Steam invite payload");
struct LobbyInvite { uint64_t lobby, sender, deadline; };
static SRWLOCK invite_lock=SRWLOCK_INIT;
static LobbyInvite queued_invite{};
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
static void show_invite_status(const char *message){
    set_status(message);invite_notice=game_mode;
}
static void pump_invite(){
    if(invite_notice&&at_title()){invite_notice=false;eval_local("dr-online-status topmsg");}
    if(command||(!at_title()&&!in_lobby_picker))return;
    AcquireSRWLockExclusive(&invite_lock);
    auto invite=queued_invite;queued_invite={};
    ReleaseSRWLockExclusive(&invite_lock);
    if(!invite.lobby)return;
    // in your own lobby with nobody else: leave it for the friend's (with others there, say so)
    if(lobby_id&&!pending_call&&!party_active&&invite.deadline>=GetTickCount64()){
        bool alone=hosting;for(int i=1;i<4;i++)if(seats[i].id)alone=false;
        if(!alone){show_invite_status("A friend invited you, but you're in a lobby with others. Leave it to join them.");return;}
        log_line("Invite accepted: leaving our own empty lobby for the friend's.");leave();
    }
    if(invite.deadline<GetTickCount64()||lobby_id||pending_call||preview_busy()){
        log_line("Steam invite expired or another lobby action is active.");
        show_invite_status("Couldn't accept the Steam invite (it expired or another lobby action was busy). Ask for a new one.");return;
    }
    if(invite.sender&&!friend_and_allowed(invite.sender)){show_invite_status("The inviting player is not a Steam friend.");return;}
    approved_host=invite.sender;accepted_lobby=owner_from_invite=invite.lobby;command=2;
    set_status("Accepted Steam invite. Checking the lobby...");
}
static CCallbackBase *on_invite;
static void register_invites(){
    char startup[24]{};
    DWORD size=GetEnvironmentVariableA("DRTC_CONNECT_LOBBY",startup,sizeof(startup));
    if(size&&size<=20&&strspn(startup,"0123456789")==size){
        char *end=nullptr;uint64_t id=strtoull(startup,&end,10);
        if(*end==0&&id!=UINT64_MAX)queue_invite(CSteamID(id),0);
    }
    on_invite=static_cast<CCallbackBase*>(dr_make_invite_callback());
    p_SteamAPI_RegisterCallback(on_invite,GameLobbyJoinRequested_t::k_iCallback);invite_registered=true;
}
static void unregister_invites(){if(invite_registered)p_SteamAPI_UnregisterCallback(on_invite);invite_registered=false;}

static uint64_t friend_page_ids[5];
static int friend_page;
// What the party's words still ask of Steam here (party-words.js answers the rest): inviting a friend from the
// friends page (16), the page (17), joining a friend's lobby (24), and the invite screen (70-73: Steam's
// overlay, copy / refresh the friend code, join with a code). The friend page's names: steam_party_label 4.
static int steam_party_number(int op,int arg){
    int result=0;
    if(op>=70&&op<=73)return op==70?invite_code::overlay():op==71?invite_code::copy(false):op==72?invite_code::copy(true):invite_code::join();
    switch(op){
    case 16: if(hosting&&arg>=0&&arg<5){auto id=friend_page_ids[arg];bool was_granted=granted(id);if(id&&friend_and_allowed(id)&&grant(id)){
        result=p_SteamAPI_ISteamMatchmaking_InviteUserToLobby(matchmaking,lobby_id,id);if(result)removed_guests.erase(std::remove(removed_guests.begin(),removed_guests.end(),id),removed_guests.end());if(!result&&!was_granted)for(auto &g:guests)if(g==id)g=0;set_status(result?"Steam invitation sent.":"Steam could not send the invitation.");}}break;
    case 17: if(available){int n=p_SteamAPI_ISteamFriends_GetFriendCount(friends_api,k_EFriendFlagImmediate);
        friend_page=std::clamp(arg,0,std::max(0,(n-1)/5));for(int i=0;i<5;i++){int offset=5*friend_page+i;friend_page_ids[i]=offset<n?p_SteamAPI_ISteamFriends_GetFriendByIndex(friends_api,offset,k_EFriendFlagImmediate):0;}result=n;}break;
    case 24: if(available&&!lobby_id&&!pending_call&&arg>=0&&arg<5){
        uint64_t id=friend_page_ids[arg];FriendGameInfo_t game{};
        if(id&&friend_and_allowed(id)&&p_SteamAPI_ISteamFriends_GetFriendGamePlayed(friends_api,id,&game)
              &&game.m_gameID.AppID()==252610&&game.m_steamIDLobby.IsValid()&&game.m_steamIDLobby.IsLobby()){
            owner_from_invite=0;approved_host=id;accepted_lobby=game.m_steamIDLobby.ConvertToUint64();command=2;result=1;
        }else set_status("This friend has no visible Death Road lobby.");
    }break;
    }
    return result;
}
// The two words are frida/src/modules/party-words.js (it calls steam_party_number / label for the Steam ops).
static struct {int (__cdecl *number)(int op,int arg);const char *(__cdecl *label)(int op,int i);} js_party;
static void party_number(void *vm){
    int op=FN(0x425560,int,void*)(vm),arg=FN(0x425560,int,void*)(vm);
    FN(0x424b00,void,void*,int)(vm,js_party.number?js_party.number(op,arg):0);
}
static const char *persona(uint64_t id){return available&&id?(id==self_id?p_SteamAPI_ISteamFriends_GetPersonaName(friends_api):p_SteamAPI_ISteamFriends_GetFriendPersonaName(friends_api,id)):"You";}
static const char *steam_party_label(int op,int i){return op==4&&i>=0&&i<5&&friend_page_ids[i]?persona(friend_page_ids[i]):"";}
static void party_label(void *vm){
    int op=FN(0x425560,int,void*)(vm),i=FN(0x425560,int,void*)(vm);
    const char *s=js_party.label?js_party.label(op,i):"";
    char safe[64];portable_text(safe,sizeof(safe),s?s:"");FN(0x424b80,void,void*,const char*)(vm,safe);
}
static void event_entry(void *vm){
    int id=FN(0x425560,int,void*)(vm);void *w=FN(0x425370,void*,void*)(vm);if(id>0&&id<512)rare_events[id]=w;
}
static void bind_party(){
    memset(rare_events,0,sizeof(rare_events));
    HMODULE mod=GetModuleHandleA("dr_rare_unlocks.dll");
    collect_rare=resolve<decltype(collect_rare)>(mod,"dr_party_collect");
    rare_count=resolve<decltype(rare_count)>(mod,"dr_party_rare_count");rare_at=resolve<decltype(rare_at)>(mod,"dr_party_rare");
    restore_rare=resolve<decltype(restore_rare)>(mod,"dr_party_restore_rare");resolve_appearance=resolve<decltype(resolve_appearance)>(mod,"dr_party_appearance");
    void *vm=(void*)0xa3fb20;
    FN(0x4242a0,void*,void*,const char*,void*,int)(vm,"dr-party-action-native",(void*)party_number,0);
    FN(0x4242a0,void*,void*,const char*,void*,int)(vm,"dr-party-label-native",(void*)party_label,0);
    FN(0x4242a0,void*,void*,const char*,void*,int)(vm,"dr-party-import-event",(void*)event_entry,0);
    eval_local("' dr-party-action-native to dr-party-action ' dr-party-label-native to dr-party-label");
    eval_local("weapondef{ WEAPON_COUNT } 23 dr-party-action drop ' dr-party-import-event dr-install-event-refs");
}
static uint8_t *btn(int i){return (uint8_t*)0x6ca300+0x150*i;}
static void position(uint8_t *b,float x,float y,float w,float h){
    float sw=FN(0x404e00,float,void)(),sh=FN(0x404e20,float,void)();
    *(float*)(b+16)=sw*x;*(float*)(b+20)=sh*y;
    FN(0x41ca70,void,void*,float)(b,sw*w);FN(0x41caf0,void,void*,float)(b,sh*h);
}
static char name_labels[4][48],character_labels[4][32];
static bool check_portrait_draws;
static unsigned drawn_portraits;
static int card(void *button,int event){return js_frame.card?js_frame.card(button,event):FN(0x47acf0,int,void*,int)(button,event);}
static void test_seat_click(int i){if(i<0||i>3)return;if(editable(i))picker_pending=i;else toggle_bot(i);}
static void leave_lobby(){if(lobby_id&&!pending_call)leave();}
static void open_extra(){eval_local("dr-extra");}
static void invite(){if(guest_on_road&&!hosting){road_pause_key();return;}command=3;}
static void toggle(){if(guest_on_road&&!hosting)eval_local("dr-road-roster");else command=6;}
static uint8_t *title_control(void *callback,int tag=-1){
    for(int i=0;i<*(int*)0x6ca2e0;i++){
        auto b=btn(i);
        if(*(void**)(b+0xe4)==callback&&(tag<0||*(int*)(b+4)==tag))return b;
        if(*(uintptr_t*)(b+0xe4)==0x47b960&&*(void**)(b+0xe8)==callback)return b;
    }
    return nullptr;
}
static void kick_selected();
#include "lobby_ui.h"
// Use the feature pack's left column only when its three original rows and
// the destination are intact. Other title layouts keep EXTRA in a separate free area.
// The Frida host (frida/src/modules/title-layout.js) can lay the title out instead (drt_title_claim).
static void (__cdecl *js_title_layout)();
static void title_layout(){if(js_title_layout)js_title_layout();}
static void party_frame(){if(js_frame.frame)js_frame.frame();}
