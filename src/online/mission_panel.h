// The mission panel is frida/src/modules/mission-panel.js and mission-panel-rest.js (the MenuCommand /
// MenuState rules, sampling, the guest's projected roster, opening and closing, crew pages, FOLLOWS Pn, gear
// swaps, the host's tab builders). What stays here until the core's frame moves to JS: the state they work
// on (drt_panel / drt_panel_more) and the core's calls into them. The game's hooks are mission-hooks.js's.
namespace mission::panel {
static bool projected;
static int page,page_count,shown_slots[4],shown_ids[4],last_tab=-1;
static struct {
    int (__cdecl *receive)(int peer,int type,const uint8_t *body,int size);
    void (__cdecl *command)(int action,int dest,int from,int to);void (__cdecl *page_layout)(int tab,int *slots);
    void (__cdecl *sample)();void (__cdecl *refresh)();void (__cdecl *reset)();void (__cdecl *project)();void (__cdecl *restore)();
    int (__cdecl *native_menu)();int (__cdecl *shared)();void (__cdecl *refresh_menu)();int (__cdecl *key)(int scan);
} js;
struct Inventory {
    int character_id;
    uint8_t slots,records[3][12];
};
static Inventory previous[12]; // (mission-panel-rest.js sample: the inventories at the last revision)
static void reset(){if(js.reset)js.reset();}
static bool freeze(){return view.deployed!=0&&view.opened==view.deployed;}
static void refresh(){if(js.refresh)js.refresh();}
static bool receive(Peer &p,const drnet::Packet &packet){
    return js.receive&&js.receive(int(&p-peers),int(packet.type),packet.body,int(packet.size))!=0;
}
static bool native_menu(){return js.native_menu&&js.native_menu()!=0;}
static void refresh_menu(){if(js.refresh_menu)js.refresh_menu();}
static bool key(int scan){return js.key&&js.key(scan)!=0;}
}
