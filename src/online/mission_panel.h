// The mission panel is frida/src/modules/mission-panel.js and mission-panel-rest.js (the MenuCommand /
// MenuState rules, sampling, the guest's projected roster, opening and closing, crew pages, FOLLOWS Pn, gear
// swaps, the host's tab builders). What stays here until the core's frame moves to JS: the state they work
// on (drt_panel / drt_panel_more), and the game's hooks, which forward to them (no JS: the stock behaviour).
namespace mission::panel {
static bool projected;
static int page,page_count,shown_slots[4],shown_ids[4],last_tab=-1;
static struct {
    int (__cdecl *receive)(int peer,int type,const uint8_t *body,int size);
    void (__cdecl *command)(int action,int dest,int from,int to);void (__cdecl *page_layout)(int tab,int *slots);
    void (__cdecl *sample)();void (__cdecl *refresh)();void (__cdecl *reset)();void (__cdecl *project)();void (__cdecl *restore)();
    int (__cdecl *native_menu)();int (__cdecl *shared)();void (__cdecl *open_menu)(int layout);void (__cdecl *options_return)(int original);
    void (__cdecl *refresh_menu)();int (__cdecl *key)(int scan);void (__cdecl *swap_buttons)(void *first,void *second);
    int (__cdecl *focus)();void (__cdecl *popup)(int layout);void (__cdecl *update_world)();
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
static void options_return(int original){if(js.options_return)js.options_return(original);else FN(0x478490,void,int)(original);}
static void refresh_menu(){if(js.refresh_menu)js.refresh_menu();}
static bool key(int scan){return js.key&&js.key(scan)!=0;}
static void swap_buttons(void *first,void *second){if(js.swap_buttons)js.swap_buttons(first,second);else FN(0x4b0350,void,void*,void*)(first,second);}
static int focus(){return js.focus?js.focus():FN(0x4051b0,int,void)();}
static void popup(int layout){if(js.popup)js.popup(layout);else FN(0x48ae20,void,int)(layout);}
static void update_world(){if(js.update_world)js.update_world();else FN(0x457500,void,void)();}
static bool install(){
    auto entry=(uintptr_t*)0x4d1404;
    if(*entry!=0x457500)return false;
    DWORD old;if(!VirtualProtect(entry,4,PAGE_READWRITE,&old))return false;
    *entry=(uintptr_t)update_world;
    DWORD tmp;VirtualProtect(entry,4,old,&tmp);return true;
}
}
