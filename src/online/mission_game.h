// Built for the verified 32-bit UVULA executable. Only the host runs the
// mission. The guest state has no save, AI, RNG, region scripts or map loader.
#include <cmath>
namespace mission {
using namespace drmission;
static bool installed,active;
static bool switch_requested;
static Character appearance[4];
struct Resident {uint32_t epoch,generation;Character look;};
static Resident residents[Capacity+1];
static bool pet_valid(unsigned bank,unsigned body){
    return bank>=1&&bank<=2&&body<unsigned(FN(0x489bb0,int,int)(bank));
}
static uint32_t epoch,frame,life[Capacity+1];
static int character[4];
static bool roster_started;
static int remote_living=-1;
static uint8_t *survivor[4];
namespace panel {
static bool opened;
static MenuState view{};
static void reset();
static bool freeze();
static void refresh();
static bool native_menu();
static void refresh_menu();
static bool background;
static bool in_mission(){return state()==0x4d1400||native_menu();}
static bool receive(Peer&,const drnet::Packet&);
static bool key(int);
}
static uint64_t sent_at,input_at;
static Receiver replica;
static int sprites(){return FN(0x406960,int,void)();}
static uint8_t *thing(int id){return (uint8_t*)0x9632e0+id*0x304;}
static int seat_of(uint8_t *t){
    for(int i=0;i<4;i++)if(survivor[i]==t)return i;
    return -1;
}
static int vote_buttons(int);
// Run game script with "player" being another survivor (a guest's): the script word reads the followed
// player slot, 0x9e20e8[0x9e223c]; it's swapped for the one call and put back.
static uint16_t mission_car; // the location's vehicle (a survivor's .inside_id at the start)
// Each player has their own car menu (the game's is the host's own). Its items, as the game builds them
// (car-logic.df car-menu-setup): LET'S BOOGIE (get out) while the car has just arrived (.anim.state -2),
// START THE CAR (state 0) or FLOOR IT!, HONK, GET OUT. Like the game's, it only works while the car is
// slow (|vel.x| <= 1): not while it drives in.
// host: a guest's pick, run as that guest (GET OUT gets only that guest out; bots following it go too)
// players' own survivors don't copy their leader in and out of the car (the follower logic, 0x4694a0:
// a follower gets in when its leader is in, out when it's out): only the bots do
static unsigned follow_skips;
static bool alive_on_team(int id);
// Store the chosen player identity against the campaign character, so changing
// seats or switching controlled bodies cannot transfer another NPC's orders.
static uint64_t follow_player[256];
static void clear_followers(){memset(follow_player,0,sizeof(follow_player));}
static bool field_npc(int id){
    return alive_on_team(id)&&std::find(character,character+4,id)==character+4;
}
static int follow_seat(int id){
    int first=-1;
    for(int i=0;i<4;i++){
        if(!seats[i].id||!survivor[i]||(i&&peers[i-1].session.phase!=drnet::Phase::Ready))continue;
        if(first<0)first=i;
        if(seats[i].id==follow_player[id])return i;
    }
    return first;
}
// A native CYOA choice executes after the interaction returns. Keep its
// initiating survivor for the lifetime of this dialogue, including result pages.
static int dialogue_seat=-1; // (mission-hooks.js: the seat whose dialogue is open)
// The engine dispatches expired thing timers separately from actor updates.
static int road_team[8];
static CrewEntry crew[8];
static uint64_t next_crew;
static bool crew_dirty,road_names_dirty;
static uint8_t *crew_body(int id);
static void read_team(){
    memcpy(road_team,(void*)0x9e2250,4*sizeof(int));
    eval_local("dr-online-riders");
    for(int i=7;i>=4;i--)road_team[i]=FN(0x425560,int,void*)((void*)0xa3fb20);
}
static bool alive_on_team(int id){
    auto team=road_team;
    return id>0&&id<=255&&std::find(team,team+8,id)!=team+8&&
        (!active||std::find(team,team+4,id)!=team+4||(FN(0x428ae0,uint8_t*,int)(id)[16]==1&&crew_body(id)))&&
        *(int*)(FN(0x428ae0,uint8_t*,int)(id)+320)>0;
}
#include "crew_game.h"
static void find_survivors(){
    memset(survivor,0,sizeof(survivor));
    for(int id=1;id<=Capacity;id++){
        auto t=thing(id);
        if(field(t,0)!=id||t[2]!=1)continue;
        int ch=*(int*)(t+0x148);
        for(int i=0;i<4;i++)if(ch&&ch==character[i]&&seats[i].id&&alive_on_team(ch))survivor[i]=t;
    }
}
static void assign_living(){
    auto team=road_team;
    for(int i=0;i<4;i++)if(!seats[i].id||!alive_on_team(character[i])){
        if(i&&character[i]){peers[i-1].input={};peers[i-1].input_at=0;}
        character[i]=0;
    }
    // Reserve all surviving owners before assigning any vacant seat.
    for(int i=0;i<4;i++)if(!character[i]&&seats[i].id){
        for(int k=0;k<8;k++){
            int id=team[(i+k)%8];
            if(alive_on_team(id)&&std::find(character,character+4,id)==character+4){
                character[i]=id;roster_started=true;break;
            }
        }
    }
}
static void reconcile_team(bool entering){
    assign_living();find_survivors();
    for(int id=1;id<256;id++)if(follow_player[id]&&!field_npc(id))follow_player[id]=0;
    if(entering)roster_started=true;
    auto &local=*(uint8_t**)0x9e20e8;
    if(!survivor[0]){
        for(int i=1;i<4;i++)if(survivor[i]){
            auto watch=survivor[i];local=watch;*(int*)0x9e2238=character[i];
            if(*(int*)0x9d6294!=watch[4])FN(0x4548f0,void,int)(watch[4]);
            memcpy((void*)0xa10340,watch+0x2c,8);break;
        }
        return;
    }
    if(local==survivor[0])return;
    if(!local||local[2]!=1||seat_of(local)>0||!alive_on_team(*(int*)(local+0x148))){
        // A native pause-menu selection cannot take another connected seat.
        local=survivor[0];*(int*)0x9e2238=character[0];
        FN(0x4548f0,void,int)(local[4]);memcpy((void*)0xa10340,local+0x2c,8);
    }else if(seat_of(local)<0){
        int id=*(int*)(local+0x148);
        character[0]=id;survivor[0]=local;
    }
}
// The host's 10 Hz send is frida/src/modules/mission-send.js (drt_mission_send_claim).
static struct{void(__cdecl *send)();}js_send;
static bool end_view(Peer &p){
    if(!p.has_view)return true;
    p.has_view=false;p.input={};p.input_at=0;
    return send_packet(p,Type::MissionEnd,&p.mission_epoch,sizeof(p.mission_epoch));
}
// The view seat gets (its own survivor's, else the first one's): the frame header and every tile row,
// nothing kept. Returns the seat watched, or -1 (no view).
static void set_position(double x,double y,double scale){
    FN(0x409ca0,void,double,double)(x,y);FN(0x409ce0,void,double)(scale);
    FN(0x409c60,void,double)(0);FN(0x409d20,void,float,float,float,float)(1,1,1,1);
}
static void draw_sprite(int id,int flip){
    if(id<=0||id>=sprites())return;
    auto sprite=*(uint8_t**)0x86ca3c+32*id;
    if(*(void**)(sprite+0x1c))FN(0x47c460,void,void*,int,int)(sprite,flip,0);
}
static unsigned rendered_frames,rendered_tiles,rendered_zombies;
static void spectator_hud(bool paused){
    const float w=FN(0x404e00,float,void)();
    const float native=*(float*)0x4d14ac,ui=native*text_size::scales[text_size::level];
    set_position(w*.5f-30.f*ui,16.f*ui,native);
    FN(0x474b80,void,const char*,int)("SPECTATING",0);
    if(paused){
        set_position(w*.5f-33.f*ui,27.f*ui,native);
        float red=.75f+.25f*std::cos(float(GetTickCount64()%1200)*.005236f);
        FN(0x409d20,void,float,float,float,float)(red,.09f,.09f,1.f);
        FN(0x474b80,void,const char*,int)("GAME PAUSED",0);
    }
}
// The replica projects increasing world Y down the screen. Pan is expressed
// in that projection, so a downward screen delta aims toward increasing world Y.
static float pan_x,pan_y;
static int pan_room=-1;
static uint32_t pan_epoch;
static uint64_t pan_time;
static float replica_scale(float w,float h){
    // The native mission renderer reads global_scale after adjusting the local window layout.
    return std::max(*(float*)0x4d14ac,std::max(w/((Columns-2)*16),h/((Rows-2)*16)));
}
static float replica_bound_pan(float target,float actor,float half,int start,int tiles,int room){
    // Only clip where the snapshot ends before the actual map does.
    // Beyond a real map boundary the renderer can show its black background.
    float low=start>0?std::min(0.f,start*16.f+half-actor):-32.f;
    float high=start+tiles<room?std::max(0.f,(start+tiles)*16.f-half-actor):32.f;
    return std::clamp(target,low,high);
}
static void replica_pan(const Actor &hero,float w,float h,float scale){
    const auto &frame=replica.shown.header;
    uint64_t now=GetTickCount64();
    if(pan_room!=hero.room||pan_epoch!=frame.epoch||frame.spectator||!(dr_mouse_settings()&2)){
        pan_room=hero.room;pan_epoch=frame.epoch;pan_time=now;pan_x=pan_y=0;
    }
    float x,y,gx=0,gy=0;
    if(!frame.spectator&&(dr_mouse_settings()&2)&&dr_pointer(&x,&y)){
        gx=32.f*dr_mouse_edge(x,w);gy=32.f*dr_mouse_edge(y,h);
    }
    float ease=1.f-std::exp(-float(std::min<uint64_t>(now-pan_time,64))/85.f);pan_time=now;
    pan_x=replica_bound_pan(pan_x+(gx-pan_x)*ease,hero.x*.25f,w*.5f/scale,frame.left,Columns,frame.room_columns);
    pan_y=replica_bound_pan(pan_y+(gy-pan_y)*ease,hero.y*.25f,h*.5f/scale,frame.top,Rows,frame.room_rows);
}
static uint16_t pointer_angle(){
    float x,y;
    if(!(dr_mouse_settings()&1)||!dr_pointer(&x,&y))return 0;
    float w=FN(0x404e00,float,void)(),h=FN(0x404e20,float,void)(),scale=replica_scale(w,h);
    float dx=(x-w*.5f)/scale+pan_x,dy=(y-h*.5f)/scale+pan_y;
    if(dx*dx+dy*dy<4.f)return 0;
    int tenths=int(std::lround(FN(0x41d4e0,float,float,float)(dx,dy)*10));
    return uint16_t(1+(tenths+3600)%3600);
}
// a guest's own car menu (drawn by native_view; input in mission_tick)
static struct {int shown,sel;int word[4];const char *label[4];int8_t y;uint8_t buttons;uint32_t epoch;bool arriving;} car_menu;
static void draw_car_menu(float w,float h){
    if(!car_menu.shown)return;
    const float native=*(float*)0x4d14ac;
    char text[64];snprintf(text,sizeof(text),"\x8e %s \x8b",car_menu.label[car_menu.sel]);
    uint8_t keep[96];memcpy(keep,(void*)0x4d10c0,sizeof(keep));
    set_position(w*.5f,h-20.f*native,native);
    FN(0x474b80,void,const char*,int)(text,1);
    memcpy((void*)0x4d10c0,keep,sizeof(keep));
}
// The mission clock, top left, as the game draws it (0x44c020): the host's time of day (0x9e20fc, seconds)
// as h:mm with A/P, minutes in fives, and " L<day>" (the leaf) when 0x9d62b8 is set.
static void guest_clock(){
    int secs=*(int*)0x9e20fc;if(secs<=0||*(int*)0xa1164c||*(int*)0x9d6394)return;
    int hours=secs/3600,h24=hours%24,h12=hours%12;if(!h12)h12=12;int minute=(secs/60)%60/5*5;
    char text[32];int n=snprintf(text,sizeof(text),"%d:%02d%s",h12,minute,h24>11?"P":"A");
    if(int day=*(int*)0x9d62b8)snprintf(text+n,sizeof(text)-n," L%d",day);
    // the clock's own glyphs: digits shifted into the digital set, A/P, the leaf (L), a blank, the colon
    const uint8_t colon=(*(int*)0x7cba40&0x40)?0xc1:0xcd;
    for(char *c=text;*c;c++){uint8_t v=uint8_t(*c);
        *c=char(v==' '?0xc1:v=='A'?0xce:v=='P'?0xcf:v=='L'?0xd6:v==':'?colon:uint8_t(v-0x6d));}
    const float native=*(float*)0x4d14ac;
    uint8_t keep[96];memcpy(keep,(void*)0x4d10c0,sizeof(keep));
    set_position(0,0,native);
    float width=FN(0x4039f0,float,void*,const char*)((void*)0xa3fb04,text);
    FN(0x409c70,void,double,double)(int(width)/native*.5+8.,11.);
    FN(0x409d20,void,float,float,float,float)(.6f,.2f,.2f,1.f);
    FN(0x474b80,void,const char*,int)(text,1);
    // the glow: two additive passes, a little smaller and then a little larger, dimmed (flickering)
    int mode=*(int*)0x86db24;FN(0x474a70,void,int)(1);
    float k=.25f+.05f*std::sin(float(GetTickCount64()%1000)*.00628f);
    FN(0x409d20,void,float,float,float,float)(.6f*k,.2f*k,.2f*k,1.f);
    *(double*)0x4d10d8*=.9;*(double*)0x4d10e0*=.9;
    FN(0x474b80,void,const char*,int)(text,1);
    *(double*)0x4d10d8/=.8571428344363258;*(double*)0x4d10e0/=.8571428344363258;
    FN(0x474b80,void,const char*,int)(text,1);
    FN(0x474a70,void,int)(mode);
    memcpy((void*)0x4d10c0,keep,sizeof(keep));
}
// The host's world, drawn by the game's own mission renderer (world_mirror.h), camera on our survivor.
static bool native_view(const Actor &hero,float w,float h){
    float x,y;int map;
    if(!world::survivor(hero.id,x,y,map))return false; // (until the world arrives: the sketch below)
    world::write();
    world::smooth();
    // the camera on our survivor as it's shown (glided), not where the newest update put it
    if(hero.id>0&&hero.id<world::ThingCount){
        auto ht=(uint8_t*)(world::Things+size_t(hero.id)*world::ThingBytes);
        float sx,sy;memcpy(&sx,ht+0x2c,4);memcpy(&sy,ht+0x30,4);
        if(*(uint16_t*)ht&&std::isfinite(sx)&&std::isfinite(sy)&&(sx!=0||sy!=0)){x=sx;y=sy;}
        // in the car (arriving, waiting): what the host's camera shows, not the car
        if(*(uint16_t*)(ht+0x54)&&(world::guest.host_camera[0]||world::guest.host_camera[1])){x=world::guest.host_camera[0];y=world::guest.host_camera[1];}
    }
    if(static const bool sl=getenv("DRTC_TEST_SMOOTH_LOG")!=nullptr;sl){ // tests: how often the shown position moves
        static float lx,ly;static unsigned frames,moved;static uint64_t at;
        ++frames;if(x!=lx||y!=ly)++moved;lx=x;ly=y;
        if(GetTickCount64()-at>5000){at=GetTickCount64();char m_[96];snprintf(m_,sizeof(m_),"smooth: %u of %u frames moved",moved,frames);log_line(m_);frames=moved=0;}
    }
    world::particles_frame();
    world::fade();
    uint8_t turtle[96];memcpy(turtle,(void*)0x4d10c0,96);
    const float scale=*(float*)0x4d14ac;
    replica_pan(hero,w,h,scale);
    light::apply(x,y);
    *(int*)0x9d6294=map;
    *(float*)0xa10340=x+pan_x;*(float*)0xa10344=y+pan_y;
    // the followed player is our own survivor while drawing (the exit hint and the like are drawn for it)
    int keep_follow=*(int*)0x9e223c;uintptr_t keep_slot=*(uintptr_t*)0x9e20e8;
    if(hero.id>0&&hero.id<world::ThingCount){*(int*)0x9e223c=0;*(uintptr_t*)0x9e20e8=world::Things+size_t(hero.id)*world::ThingBytes;}
    // drawn as the mission screen (the world draw puts particle layer -1 at the camera only then)
    int keep_state=*(int*)0x4d1038;*(int*)0x4d1038=0x4d1400;
    FN(0x44bc20,void,void)();
    *(int*)0x4d1038=keep_state;
    *(int*)0x9e223c=keep_follow;*(uintptr_t*)0x9e20e8=keep_slot;
    guest_clock();
    draw_car_menu(w,h);
    const float ox=w*.5f-(x+pan_x)*scale,oy=h*.5f-(y+pan_y)*scale;
    if(replica.shown.header.spectator)spectator_hud(panel::freeze()||vote_showing());
    memcpy((void*)0x4d10c0,turtle,96);
    FN(0x47c7d0,void,void)();++rendered_frames;
    static uint64_t said;if(GetTickCount64()-said>10000){said=GetTickCount64();
        char t[160];snprintf(t,sizeof(t),"world: drawing the host's world natively (map %d at %.0f,%.0f), %u particles",map,x,y,world::guest.particles);log_line(t);}
    return true;
}
static void render(){
    // A native mission updates global_scale through main_update_with_buttons.
    // The guest owns a separate state and must service live window resizes too.
    FN(0x472330,int,void)();
    // A replica owns its entire viewport, including the space outside the room.
    // The previous native state may have left dialogue buttons in either buffer.
    glPushAttrib(GL_COLOR_BUFFER_BIT|GL_SCISSOR_BIT);
    glDisable(GL_SCISSOR_TEST);glClearColor(0,0,0,1);glClear(GL_COLOR_BUFFER_BIT);
    glPopAttrib();
    const auto &s=replica.shown;if(!s.header.number)return;
    const Actor *hero=nullptr;
    for(int i=0;i<s.header.count;i++)if(s.actors[i].kind==1&&s.actors[i].seat==s.header.seat)hero=&s.actors[i];
    if(!hero)return;
    const float w=FN(0x404e00,float,void)(),h=FN(0x404e20,float,void)();
    if(native_view(*hero,w,h))return;
    const float scale=replica_scale(w,h);
    replica_pan(*hero,w,h,scale);
    const float ox=w*.5f-(hero->x*.25f+pan_x)*scale,oy=h*.5f-(hero->y*.25f+pan_y)*scale;
    uint8_t turtle[96];memcpy(turtle,(void*)0x4d10c0,96);
    // Submit only visible terrain plus a margin for tile artwork at the edge.
    const float span=16.f*scale;
    const int x0=std::clamp(int(std::floor(-ox/span))-s.header.left-2,0,Columns);
    const int x1=std::clamp(int(std::ceil((w-ox)/span))-s.header.left+2,0,Columns);
    const int y0=std::clamp(int(std::floor(-oy/span))-s.header.top-2,0,Rows);
    const int y1=std::clamp(int(std::ceil((h-oy)/span))-s.header.top+2,0,Rows);
    unsigned tiles=0,zombies=0;
    // the host's lighting, centred on our own survivor (light_sync.h)
    const bool lit=light::apply(hero->x*.25f,hero->y*.25f);
    static uint64_t near_log;if(getenv("DRTC_TEST_NEAR_LOG")&&GetTickCount64()-near_log>5000){near_log=GetTickCount64();
        char t[900];int n=snprintf(t,sizeof(t),"near hero:");
        for(int i=0;i<s.header.count&&n<850;i++){auto &a=s.actors[i];float dx=(a.x-hero->x)*.25f,dy=(a.y-hero->y)*.25f;
            if(dx*dx+dy*dy<40*40)n+=snprintf(t+n,sizeof(t)-n," [id%d k%d vis%x up%d st%d po%d z%d d%.0f,%.0f]",a.id,a.kind,a.visual,a.upper,a.step,a.pose,a.z,dx,dy);}
        log_line(t);}
    static uint64_t light_log;if(getenv("DRTC_TEST_LIGHT_LOG")&&GetTickCount64()-light_log>5000){light_log=GetTickCount64();
        set_position(0,0,1);light::tile(hero->x*.25f+64,hero->y*.25f);float*c=(float*)0x4d1110;int mode=*(int*)0x9d62cc;
        char t[160];snprintf(t,sizeof(t),"light: have %d mode %d lit %d gloom %.2f size %d colour %.2f %.2f %.2f",light::have,mode,lit,*(float*)0x9d62c0,*(int*)0x9d62c8,c[0],c[1],c[2]);log_line(t);}
    static const unsigned skip_layers=getenv("DRTC_TEST_SKIP_LAYERS")?unsigned(atoi(getenv("DRTC_TEST_SKIP_LAYERS"))):0u; // tests
    for(int layer=0;layer<5;layer++){
        for(int y=y0;y<y1;y++)for(int x=x0;x<x1;x++)if(auto id=s.tiles[y].sprite[x][layer])if(!(skip_layers>>layer&1)){
            // Whole-pixel tile edges: at a fractional scale, independently rounded tiles leave hairline
            // gaps between rows. Each tile fills exactly from its edge to its neighbour's.
            float l=std::round(ox+(x+s.header.left)*16*scale),r=std::round(ox+(x+s.header.left+1)*16*scale);
            float t=std::round(oy+(y+s.header.top)*16*scale),b=std::round(oy+(y+s.header.top+1)*16*scale);
            set_position((l+r)*.5f,(t+b)*.5f,scale);
            FN(0x409d00,void,double)((r-l)/16.);FN(0x409d10,void,double)((b-t)/16.);
            if(lit)light::tile(float((x+s.header.left)*16+8),float((y+s.header.top)*16+8));
            draw_sprite(id,0);++tiles;
        }
        if(layer!=3)continue;
        for(int i=0;i<s.header.count;i++){
            const auto &a=s.actors[i];if(a.room!=hero->room)continue;
            set_position(ox+a.x*.25f*scale,oy+(a.y-a.z)*.25f*scale,scale);
            if(a.kind==3){if(lit)light::tile(a.x*.25f,a.y*.25f);draw_sprite(a.visual,a.facing);continue;}
            // Construct only local renderer inputs. Never deserialize native structures.
            alignas(4) uint8_t model[0x304]{};
            field(model,0)=601;model[8]=a.facing;model[0x152]=a.step;
            if(a.kind==2){
                field(model,0x14c)=a.visual;model[0x14e]=a.upper;model[0x153]=a.step;
                model[0x23a]=a.pose;FN(0x4c17f0,void,void*,int)(model,0);++zombies;
            }else{
                // an NPC whose look hasn't arrived would draw as a blank (a white blob): skip it until it does
                if(a.kind==4&&!a.upper){auto &r=residents[a.id];if(r.epoch!=s.header.epoch||r.generation!=a.generation){
                    static uint64_t said;if(GetTickCount64()-said>10000){said=GetTickCount64();log_line("guest: an NPC's look hasn't arrived; not drawing it yet");}
                    continue;}}
                auto ch=FN(0x428ae0,uint8_t*,int)(255);
                uint8_t original[0x2e0];memcpy(original,ch,sizeof(original));memset(ch,0,sizeof(original));
                if(a.upper){field(ch,0x96)=a.upper;field(ch,0xbc)=a.visual;}
                else if(a.kind==4){auto &r=residents[a.id];if(r.epoch==s.header.epoch&&r.generation==a.generation)apply_character(ch,r.look,false);}
                else apply_character(ch,appearance[a.seat].name[0]?appearance[a.seat]:seats[a.seat].character,false);
                for(int off=268;off<=280;off+=4)*(float*)(ch+off)=1;
                *(int*)(model+0x148)=255;model[0x23a]=11;
                FN(0x461a10,void,void*,int)(model,0);memcpy(ch,original,sizeof(original));
            }
        }
    }
    if(s.header.spectator)spectator_hud(panel::freeze()||vote_showing());
    memcpy((void*)0x4d10c0,turtle,96);
    FN(0x47c7d0,void,void)();++rendered_frames;rendered_tiles=tiles;rendered_zombies=zombies;

}
static void (*guest_state[])()={nullptr,nullptr,render,nullptr};
static bool replica_control(){
    return !hosting&&party_active&&replica.shown.header.number&&!replica.shown.header.spectator&&
           !panel::opened&&!vote_showing()&&state()==(int)(uintptr_t)guest_state;
}
static bool local_weapon_control(){
    return (!lobby_id||(hosting&&active&&survivor[0]&&!panel::opened&&!vote_showing()&&!run_ending))&&
           state()==0x4d1400;
}
static void clear_view(){
    pan_x=pan_y=0;pan_room=-1;dr_clear_mouse_buttons();
    bool exit_replica=game_mode&&!hosting&&
        (state()==(int)(uintptr_t)guest_state||panel::native_menu());
    panel::reset();
    if(exit_replica){FN(0x474760,void,void)();FN(0x474780,void,int)(0x4d147c);}
    memset(&replica,0,sizeof(replica));
    world::reset();
}
}
static const char *road_crew_name(int i){return i>=0&&i<8&&mission::crew[i].id?(const char*)mission::crew[i].look:"";}
static unsigned living_seats(){
    using namespace mission;
    if(!roster_started)return 15;
    unsigned mask=0;
    for(int i=0;i<4;i++)if(seats[i].id&&alive_on_team(character[i]))mask|=1u<<i;
    return mask;
}
// Frida port: frida/src/modules/mission-receive.js answers mission_receive and runs seat_tick once claimed
// (drt_mission_receive_claim).
static struct{int(__cdecl *receive)(int,int,const uint8_t*,int);void(__cdecl *seat_tick)();}js_receive;
static void seat_tick(){if(js_receive.seat_tick)js_receive.seat_tick();}
static bool mission_install(){return mission::installed;} // (mission-hooks.js installs the hooks)
static void mission_character(int seat,int id){
    if(seat>=0&&seat<4)mission::character[seat]=id;
}
static bool mission_owned(int id){
    if(!hosting||!mission::active||!id)return false;
    for(int i=1;i<4;i++)if(peers[i-1].connection&&mission::character[i]==id)return true;
    return false;
}
static void mission_reset(){
    mission::active=false;mission::clear_view();
    memset(mission::crew,0,sizeof(mission::crew));mission::next_crew=0;
    for(auto &p:peers)memset(p.last_crew,0,sizeof(p.last_crew));
    memset(mission::character,0,sizeof(mission::character));
    memset(mission::survivor,0,sizeof(mission::survivor));
    memset(mission::appearance,0,sizeof(mission::appearance));
    memset(mission::residents,0,sizeof(mission::residents));
    mission::switch_requested=false;mission::roster_started=false;mission::remote_living=-1;
}
static void cycle_survivor(int seat){
    using namespace mission;
    auto team=road_team;int start=0;
    for(int i=0;i<8;i++)if(team[i]==character[seat])start=i;
    for(int step=1;step<=8;step++){
        int id=team[(start+step)%8];if(!id)continue;
        bool taken=false;for(int i=0;i<4;i++)if(seats[i].id&&character[i]==id)taken=true;
        if(taken)continue;
        for(int n=1;n<=Capacity;n++){
            auto t=thing(n);
            if(field(t,0)!=n||t[2]!=1||*(int*)(t+0x148)!=id)continue;
            auto ch=FN(0x428ae0,uint8_t*,int)(id);
            if(*(int*)(ch+320)<=0)continue;
            if(!pet_valid(field(ch,0x96),field(ch,0xbc))){
                auto look=describe(ch);if(!look.name[0]||!engine_valid(look))continue;
            }
            character[seat]=id;find_survivors();
            if(!seat){
                *(uint8_t**)0x9e20e8=t;*(int*)0x9e2238=id;
                FN(0x4548f0,void,int)(t[4]);
                memcpy((void*)0xa10340,t+0x2c,2*sizeof(float));
            }
            return;
        }
    }
}
static bool mission_cycle_key(){
    using namespace mission;
    if(vote_showing()||!lobby_id)return false;
    if(hosting&&active&&state()==0x4d1400){if(survivor[0])cycle_survivor(0);return true;}
    if(!hosting&&state()==(int)(uintptr_t)guest_state){switch_requested=true;return true;}
    return false;
}
template<typename T> static T mission_value(const drnet::Packet &p){T v;memcpy(&v,p.body,sizeof(v));return v;}
static bool mission_receive(Peer &p,const drnet::Packet &packet){
    return js_receive.receive&&js_receive.receive(int(&p-peers),int(packet.type),packet.body,int(packet.size))!=0;
}
// The host's send every 100 ms (mission-send.js when claimed): the looks, then each guest's frame.
// Frida port: frida/src/modules/mission-tick.js runs this once claimed (drt_mission_tick_claim).
static void(__cdecl *js_mission_tick)();
static void mission_tick(){if(js_mission_tick)js_mission_tick();}
extern "C" int dr_remote_mouse_angle(uint8_t *actor,float *angle){
    using namespace mission;
    if(!active||!hosting)return -1;
    if(!actor||!actor[2]||field(actor,0x54)||vote_showing())return 0;
    int seat=seat_of(actor);
    if(seat<0||(panel::view.opened&(1u<<seat)))return 0;
    if(!seat)return panel::opened?0:-1;
    const auto &p=peers[seat-1];
    if(!p.connection||!p.has_view||p.input.epoch!=epoch||!p.input.aim||
       GetTickCount64()-p.input_at>=350)return 0;
    *angle=(p.input.aim-1)*.1f;
    if(*angle>180.f)*angle-=360.f;
    return 1;
}
