// The shared run's UI is frida/src/modules/run-ui.js (drt_run_claim): the road pause, the run's end, the
// options tabs and the Activity / RoadPause / ReturnLobby packets. Here: the forwarders the packet loop and
// the key handler call, and (until the mission drawing moves) the spectator HUD on the game's own screens.
static struct {
    int (__cdecl *road_key)();int (__cdecl *receive_road)(int value);int (__cdecl *receive_return)(int action);
    int (__cdecl *receive_activity)(int activity);void (__cdecl *frame)();
} js_run;
static bool receive_road_pause(unsigned value){return js_run.receive_road&&js_run.receive_road(int(value))!=0;}
static bool road_pause_key(){return js_run.road_key&&js_run.road_key()!=0;}
static bool receive_return(unsigned action){return js_run.receive_return&&js_run.receive_return(int(action))!=0;}
static bool receive_activity(unsigned activity){return js_run.receive_activity&&js_run.receive_activity(int(activity))!=0;}
namespace native_spectator {
template<uintptr_t State> static void (*original)();
template<uintptr_t State> static void render(){
    original<State>();
    int seat=local_slot();if(!lobby_id||!party_active||run_ending||seat<0)return;
    int mask=hosting?int(living_seats()):mission::remote_living;
    if(mask<0||(mask&(1<<seat)))return;
    uint8_t saved[96];memcpy(saved,(void*)0x4d10c0,sizeof(saved));
    mission::spectator_hud(mission::panel::freeze()||vote_showing());
    memcpy((void*)0x4d10c0,saved,sizeof(saved));FN(0x47c7d0,void,void)();
}
template<uintptr_t State> static void install(){
    auto p=(void(**)())(State+8);if(!*p)return;
    DWORD old;if(!VirtualProtect(p,sizeof(*p),PAGE_READWRITE,&old))return;
    original<State> = *p;*p=render<State>;
    DWORD tmp;VirtualProtect(p,sizeof(*p),old,&tmp);
}
}
static void update_online_ui(){
    text_size::load();
    static bool hooked;
    if(!hooked){
        hooked=true;
        using namespace native_spectator;
        install<0x4d1400>();install<0x4d1364>();install<0x4d1374>();
        install<0x4d1354>();install<0x4d1344>();install<0x4d147c>();install<0x4d145c>();
    }
    if(state()==0x4d14bc)text_size::options();
    if(js_run.frame)js_run.frame();
}
