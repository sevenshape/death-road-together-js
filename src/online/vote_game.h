namespace eventvote {
using namespace drvote;
// The event vote is frida/src/modules/vote-flow.js, vote-ui.js, lobby-rules.js and vote-art.js. What stays
// here until the core's frame moves to JS: the state they work on (this memory: drt_vote_host /
// drt_vote_guest / drt_dice_state), the calls into them from the packet loop, the frame and the hooks, and
// the members (who is connected) and settings file helpers.
static Ballot ballot;
static uint32_t sequence,last_remote;
static Open prompt{};
static Marks marks{};
static int pending_choice=-1;
static constexpr unsigned flight_ms=110,impact_ms=85;
static uint64_t launched[4]; // when each seat's mark was thrown (vote-ui.js draws its flight)
static bool sounded[4];
static bool js_owned;
static struct {
    int (__cdecl *pick)(int seat,int choice);int (__cdecl *receive_pick)(int peer,uint32_t id,int choice);void (__cdecl *decide)();
    void (__cdecl *open_host)();int (__cdecl *receive)(int type,const uint8_t *body,int size);void (__cdecl *capture)();
    void (__cdecl *publish_marks)();void (__cdecl *guest_tick)();
    void (__cdecl *publish_rules)();int (__cdecl *receive_rules)(const uint8_t *body,int size);void (__cdecl *reset_rules)();
    int (__cdecl *setting)(int op,int arg);const char *(__cdecl *setting_text)();int (__cdecl *guest_rule)(int field);
    void (__cdecl *tick)();void (__cdecl *clear_prompt)();void (__cdecl *close_host)();void (__cdecl *reset)();
} js;
#include "vote_dice.h"
static char body[5200],labels[8][80];
static unsigned receivedParts;
static bool displayed,resolving,local_menu,administrative;
static int mode,seconds=drvote::DefaultSeconds;
static char config[MAX_PATH];
// The main mod moves CYOA storage in some builds. Read the game's local
// title destination, then use offsets within that same native structure.
static uint8_t *data(){uint8_t *base;memcpy(&base,(void*)0x433c82,4);return base;}
static int &num(int offset){return *(int*)(data()+offset);}
static bool modal(){return state()==0x4d1354||state()==0x4d1344;}
static void settings(){
    if(config[0])return;
    snprintf(config,sizeof(config),"%s\\multiplayer.ini",config_dir);
    mode=std::clamp<int>(GetPrivateProfileIntA("Events","Mode",0,config),0,2);
    seconds=std::clamp<int>(GetPrivateProfileIntA("Events","Seconds",drvote::DefaultSeconds,config),5,60);
}
static const char *settings_page(){
    return local_menu&&modal()?(const char*)data():"";
}
static void clear_prompt(){if(js.clear_prompt)js.clear_prompt();}
static void close_host(){if(js.close_host)js.close_host();}
static unsigned members(){
    unsigned mask=1;
    for(int i=1;i<4;i++)if(peers[i-1].connection&&peers[i-1].session.phase==drnet::Phase::Ready)mask|=1u<<i;
    return mask;
}
static void capture(){if(js.capture)js.capture();}
}
static int mission::vote_buttons(int mode){
    int result=FN(0x4794d0,int,int)(mode);eventvote::capture();return result;
}
static bool vote_showing(){return eventvote::ballot.id||eventvote::prompt.id;}
static void dismiss_local_panel(){
    if(eventvote::local_menu&&eventvote::modal())FN(0x4749f0,void,void)();
}
static void refresh_road_roster(bool close){
    if(!strcmp(eventvote::settings_page(),"ROAD ROSTER")){
        if(close)dismiss_local_panel();else eval_local("dr-road-page");
    }
}
static void vote_reset(){if(eventvote::js.reset)eventvote::js.reset();}
static int vote_setting(int op,int arg){return eventvote::js.setting?eventvote::js.setting(op,arg):0;}
static const char *vote_setting_text(){return eventvote::js.setting_text?eventvote::js.setting_text():"";}
static int guest_rule(int field){return eventvote::js.guest_rule?eventvote::js.guest_rule(field):0;}
static bool vote_receive(Peer &peer,const drnet::Packet &p){
    using namespace eventvote;
    if(p.type==Type::LobbyRules)return js.receive_rules&&js.receive_rules(p.body,int(p.size))!=0;
    if(!game_mode||!mission::installed)return false;
    if(p.type==Type::VotePick){auto v=mission_value<Pick>(p);return js.receive_pick&&js.receive_pick(int(&peer-peers),v.id,v.choice)!=0;}
    if(hosting||!party_active||(!guest_on_road&&!town_session))return false;
    return js.receive&&js.receive(int(p.type),p.body,int(p.size))!=0;
}
static void vote_tick(){if(eventvote::js.tick)eventvote::js.tick();}
