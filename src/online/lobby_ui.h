constexpr float lobby_column_width=.21f,lobby_column_pitch=.23f;
static float lobby_column_center(int index,int count){
    return .5f+(index-(count-1)*.5f)*lobby_column_pitch;
}

// Keep the action inside the occupied name strip so other title controls keep their space.
static uint64_t kick_id;
static int kick_seat=-1;
static int lobby_mouse_x=-1,lobby_mouse_y=-1;
static void kick_selected(){
    int seat=kick_seat;auto id=kick_id;kick_id=0;kick_seat=-1;
    if(!hosting||!lobby_id||party_active||seat<1||seat>3||!id||id==self_id||seats[seat].id!=id)return;
    auto &p=peers[seat-1];if(!p.connection||p.peer_id!=id||p.session.phase!=drnet::Phase::Ready)return;
    if(!removed(id))removed_guests.push_back(id);
    for(auto &invitee:guests)if(invitee==id)invitee=0;
    uint8_t reason=5;send_packet(p,Type::Activity,&reason,1);
    close_connection(p,"Removed by the lobby host",4003);push_roster();
    set_status("Player removed from the lobby.");
}
static uint8_t *action_button(const char *label,void (*action)()){
    if(*(int*)0x6ca2e0>=299)return nullptr;
    auto b=FN(0x41cb70,uint8_t*,float,float,int,const char*,void*)(0,0,0,label,(void*)0x47b960);
    *(void**)(b+0xe8)=(void*)action;*(int*)(b+8)=128;return b;
}
static void layout_kick(bool full,float offset){
    auto button=title_control((void*)kick_selected);
    auto hover=FN(0x431460,uint8_t*,float,float)(float(lobby_mouse_x),float(lobby_mouse_y));
    int slot=-1;
    if(hosting&&full&&!party_active){
        for(int i=1;i<4;i++)if(hover&&hover==title_control((void*)card,4+i))slot=i;
        if(button&&hover==button&&!button[0xbd]&&kick_seat>0&&seats[kick_seat].id==kick_id)slot=kick_seat;
    }
    kick_seat=slot;kick_id=slot>0?seats[slot].id:0;
    if(!kick_id){
        if(button){button[0xbd]=1;*(float*)(button+24)=-4.f*FN(0x404e00,float,void)();}
        return;
    }
    if(!button)button=action_button("KICK",kick_selected);
    if(!button)return;
    constexpr float kick_width=.06f,name_width=lobby_column_width-kick_width;
    float x=lobby_column_center(slot,4),y=.102f+offset;
    position(title_control((void*)card,4+slot),x-kick_width*.5f,y,name_width,.044f);
    position(button,x+name_width*.5f,y,kick_width,.044f);*(float*)(button+24)=0;button[0xbd]=0;
}

namespace text_size {
// frida/src/modules/text-size.js owns the preference, the Options page's slider, the button gaps and the
// scaling of each text draw; the frame calls it through these. The level stays here for the spectator HUD.
static struct {void (__cdecl *load)();void (__cdecl *options)();void (__cdecl *gaps)();} js;
static int menu_scale_level=2;
static int &level=menu_scale_level;
static const float scales[]={.7f,.8f,.9f,1.f,1.1f,1.2f,1.3f};
static void load(){if(js.load)js.load();}
static void options(){if(js.options)js.options();}
static void menu_button_gaps(){if(js.gaps)js.gaps();}
}
