'use strict';
// The feature pack's mouse aiming, ported from src/online/mouse_feature.c. The C runs here as a CModule (its
// hooks are called by the game for every survivor's aim and every frame's raid draw, and they call the game
// back several times each: native code, like the C it was). What's JS: finding and checking the five hook
// slots (the feature's dispatch table in the exe) and putting the CModule's functions in them, the options
// file (dr-mouse-options.v1.data: one byte of flags), the events from SDL_PollEvent, and the ops the mission
// tick asks (core.mouse). The host's answer for a guest's survivor (dr_remote_mouse_angle) is mission-hooks.js.
//  - Options > Controls: Manual Aim, Edge Scrolling (and Invert Weapon Wheel, Prev / Next Weapon bindings
//    when the exe has the weapon-wheel dispatch);
//  - in a raid: manual aim at the pointer, the camera panning at the screen's edges, the weapon wheel.

const log = require('../log');
const win = require('../win32');

const SOURCE = `
typedef unsigned char uint8_t; typedef unsigned short uint16_t; typedef unsigned int uint32_t; typedef int int32_t;
typedef long long int64_t; typedef unsigned int uintptr_t; typedef unsigned long DWORD;
#define NULL ((void*)0)
#define FN(a,r,...) ((r (*)(__VA_ARGS__))(uintptr_t)(a))
#define PTR(p,o) (*(void **)((uint8_t *)(p)+(o)))
#define U16(p,o) (*(uint16_t *)((uint8_t *)(p)+(o)))
extern DWORD GetTickCount(void);
extern double exp(double);
extern int options_save(int flags);
extern int remote_angle(uint8_t *actor, float *angle);
enum {H_MOUSE_OPTIONS_LAYOUT,H_MOUSE_FIND_TARGETS,H_MOUSE_HUMAN_AIMING,H_MOUSE_SHOOT_ANIM,H_MOUSE_RAID_RENDER,MouseHookCount};
typedef struct {float x,y;} MousePoint;
/* All mutable state lives in one block JS allocates (\`state\`): Frida's CModule on 32-bit leaves a module's own
   writable globals unmapped (any static that isn't const faults on first touch). */
typedef struct {
    void *original[MouseHookCount];
    int mouse_focused,mouse_aim_available,mouse_manual_aim,mouse_edge_scroll,mouse_aim_pointer,mouse_invert_weapon_wheel;
    int mouse_wheel_migration_done,weapon_wheel_available;
    MousePoint mouse_pan,mouse_rendered_pan;
    int mouse_pan_room;DWORD mouse_pan_time;float mouse_pan_width,mouse_pan_height;
    int weapon_steps,migrate_checked;
    uint8_t held[260],pressed[260];
} MouseState;
extern MouseState *statep; /* (a pointer cell: see world-view.js on TinyCC and float fields of an extern struct) */
#define state (*statep)
#define original state.original
#define mouse_focused state.mouse_focused
#define mouse_aim_available state.mouse_aim_available
#define mouse_manual_aim state.mouse_manual_aim
#define mouse_edge_scroll state.mouse_edge_scroll
#define mouse_aim_pointer state.mouse_aim_pointer
#define mouse_invert_weapon_wheel state.mouse_invert_weapon_wheel
#define mouse_wheel_migration_done state.mouse_wheel_migration_done
#define weapon_wheel_available state.weapon_wheel_available
#define mouse_pan state.mouse_pan
#define mouse_rendered_pan state.mouse_rendered_pan
#define mouse_pan_room state.mouse_pan_room
#define mouse_pan_time state.mouse_pan_time
#define mouse_pan_width state.mouse_pan_width
#define mouse_pan_height state.mouse_pan_height
#define weapon_steps state.weapon_steps
#define held state.held
#define pressed state.pressed
void mouse_defaults(void){mouse_focused=1;mouse_pan_room=-1;}
static float fminf_(float a,float b){return a<b?a:b;}
static float fmaxf_(float a,float b){return a>b?a:b;}
static float fabsf_(float a){return a<0?-a:a;}
static void zero(uint8_t *p,int n){for(int i=0;i<n;i++)p[i]=0;}

static int flags(void){return mouse_manual_aim|(mouse_edge_scroll<<1)|(mouse_invert_weapon_wheel<<2)|(mouse_wheel_migration_done<<3);}
static int mouse_options_save(void){return options_save(flags());}
/* (JS: the hook slots checked, the options read) */
void mouse_init(void **originals,int wheel,int bits){
    for(int i=0;i<MouseHookCount;i++)original[i]=originals[i];
    weapon_wheel_available=wheel;mouse_aim_available=1;
    if(bits>=0&&bits<=15){
        mouse_manual_aim=bits&1;mouse_edge_scroll=(bits>>1)&1;
        mouse_invert_weapon_wheel=(bits>>2)&1;mouse_wheel_migration_done=(bits>>3)&1;
    }
}

static int mouse_option_button(void *button,int event){
    int *value=PTR(button,0xe8);
    if(!value)return 0; /* button_ex initializes before returning the new widget */
    int before=*value;
    int result=FN(0x47b590,int,void*,int)(button,event);
    if(event==3&&*value!=before&&!mouse_options_save())*value=before;
    return result;
}

enum { WEAPON_PREVIOUS=11, WEAPON_NEXT=12 };
typedef void (__attribute__((regparm(2))) *Keymap)(const char*,int,float,float);
static void wheel_options_layout(void){
    uint8_t *deadzone=NULL,*up=NULL,*left=NULL;
    int first=-1;
    int count=FN(0x41d090,int,void)();
    for(int i=0;i<count;i++){
        uint8_t *button=FN(0x41c570,void*,int)(i);
        uintptr_t callback=(uintptr_t)PTR(button,0xe4);
        if(callback==0x47bca0)deadzone=button;
        if(callback==0x48bc60&&*(uint32_t*)(button+4)==0){
            if(*(uint32_t*)(button+0xfc)==1){up=button;first=i-1;}
            if(*(uint32_t*)(button+0xfc)==3)left=button;
        }
    }
    if(!deadzone||!up||!left||first<0)return;
    float columns=*(float *)0x6ca2dc,rows=*(float *)0x6ca2d8;
    float step=*(float *)(left+0x14)-*(float *)(up+0x14);
    if(step<=0.f)return;
    const float scale=9.f/11.f;
    float top=*(float *)(up+0x14)-step*.5f;
    for(int i=first;i<count;i++){
        uint8_t *button=FN(0x41c570,void*,int)(i);
        float row=(*(float *)(button+0x14)-top)/step-.5f;
        if(button==deadzone)row=8.f;
        else if(row>6.5f)row+=2.f;
        *(float *)(button+0x14)=top+(row+.5f)*step*scale;
        FN(0x41caf0,void,void*,float)(button,*(float *)(button+0x24)*scale);
    }
    FN(0x41c7f0,void,float,float)(6.f,11.f);
    ((Keymap)0x48b780)("Prev Weapon",WEAPON_PREVIOUS,0.f,5.f);
    ((Keymap)0x48b780)("Next Weapon",WEAPON_NEXT,3.f,5.f);
    FN(0x41c7f0,void,float,float)(2.f,11.f);
    const char *labels[3]={"Manual Aim","Edge Scrolling","Invert Weapon Wheel"};
    int *values[3]={&mouse_manual_aim,&mouse_edge_scroll,&mouse_invert_weapon_wheel};
    for(int i=0;i<3;i++){
        uint8_t *button=FN(0x41cb70,void*,float,float,int,const char*,void*)
            (i==2?.5f:(float)i,i==2?6.f:7.f,0,labels[i],(void*)mouse_option_button);
        if(!button)continue;
        PTR(button,0xe8)=values[i];
        FN(0x41cb30,void,void*)(button);
    }
    FN(0x41c7f0,void,float,float)(columns,rows);
}
void mouse_options_layout(void){
    FN(original[H_MOUSE_OPTIONS_LAYOUT],void,void)();
    if(!mouse_aim_available||*(int *)0x87b174!=0)return;
    if(weapon_wheel_available){wheel_options_layout();return;}
    uint8_t *deadzone=NULL;
    int count=FN(0x41d090,int,void)();
    for(int i=0;i<count;i++){
        uint8_t *button=FN(0x41c570,void*,int)(i);
        if((uintptr_t)PTR(button,0xe4)==0x47bca0){deadzone=button;break;}
    }
    if(!deadzone||count>297)return;
    float columns=*(float *)0x6ca2dc,rows=*(float *)0x6ca2d8;
    FN(0x41c7f0,void,float,float)(2.f,9.f);
    const char *labels[2]={"Manual Aim","Edge Scrolling"};
    int *values[2]={&mouse_manual_aim,&mouse_edge_scroll};
    for(int i=0;i<2;i++){
        uint8_t *button=FN(0x41cb70,void*,float,float,int,const char*,void*)((float)i,5.f,0,labels[i],(void*)mouse_option_button);
        PTR(button,0xe8)=values[i];FN(0x41cb30,void,void*)(button);
        if(!i)*(float*)(deadzone+20)+=*(float*)(deadzone+20)-*(float*)(button+20);
    }
    FN(0x41c7f0,void,float,float)(columns,rows);
}

typedef struct {float width,height,scale,x,y;} MouseViewport;
static void mouse_reset_pan(void){
    mouse_pan_room=-1;
    mouse_pan.x=mouse_pan.y=mouse_rendered_pan.x=mouse_rendered_pan.y=0;
}
static int mouse_raid_active(void){
    return mouse_aim_available&&mouse_focused&&
        FN(0x4069e0,void*,void)()==(void *)0x4d1400&&
        FN(0x4051b0,int,void)()&&!FN(0x477a30,int,void)()&&
        !*(int *)0x7cc308&&!*(int *)0x7cc304&&!*(int *)0x86ca68;
}
static MouseViewport mouse_viewport(void){
    /* _mouse_state is already transformed by the native window/letterbox mapping */
    MouseViewport v;
    v.width=FN(0x404e00,float,void)();v.height=FN(0x404e20,float,void)();v.scale=*(float *)0x4d14ac;
    v.x=(float)*(int *)0x9525a0;v.y=(float)*(int *)0x9525a4;
    return v;
}
static int mouse_pointer_in_view(const MouseViewport *view){
    return mouse_aim_pointer&&view->scale>0&&view->width>0&&view->height>0&&
        view->x>=0&&view->x<view->width&&view->y>=0&&view->y<view->height;
}
static int mouse_raid_pointer(const MouseViewport *view){
    return mouse_pointer_in_view(view)&&!FN(0x431460,void*,float,float)(view->x/view->scale,view->y/view->scale);
}
static int mouse_player_in_room(const uint8_t *actor,int room){
    return actor&&U16(actor,0)&&actor[2]&&actor[4]==room&&!U16(actor,0x54)&&
        FN(0x45c800,int,const void*)(actor)>0;
}
static int mouse_raid_angle(const uint8_t *actor,float *angle){
    if(!mouse_manual_aim||!mouse_aim_pointer||!actor||
       actor!=FN(0x45bdf0,void*,int)(0)||!mouse_raid_active()||
       !mouse_player_in_room(actor,*(int *)0x9d6294))return 0;
    MouseViewport view=mouse_viewport();
    if(!mouse_raid_pointer(&view))return 0;
    MousePoint camera=*(MousePoint *)0xa10340;
    if(mouse_pan_room==actor[4]&&mouse_pan_width==view.width&&mouse_pan_height==view.height){
        camera.x+=mouse_rendered_pan.x;
        camera.y+=mouse_rendered_pan.y;
    }
    const MousePoint *at=(const MousePoint *)(actor+0x2c);
    MousePoint delta;
    delta.x=camera.x-at->x+(view.x-view.width*.5f)/view.scale;
    delta.y=camera.y-at->y+(view.y-view.height*.5f)/view.scale;
    *angle=delta.x*delta.x+delta.y*delta.y>=4.f?
        FN(0x41d4e0,float,float,float)(delta.x,delta.y):*(const float *)(actor+0x164);
    return 1;
}
static void mouse_face(uint8_t *actor,float angle){
    int ranged=FN(0x460890,int,void*)(actor);
    float swing_angle=*(float *)(actor+0x15c);
    *(float *)(actor+0x158)=angle;
    *(float *)(actor+0x160)=angle;
    *(float *)(actor+0x164)=angle;
    *(float *)(actor+0x168)=angle;
    FN(0x461d40,void,void*)(actor);
    if(ranged)*(float *)(actor+0x15c)=angle;
    else if(U16(actor,0x258))*(float *)(actor+0x15c)=swing_angle;
}
static float mouse_clamp(float value,float low,float high){return fminf_(fmaxf_(value,low),high);}
float mouse_edge_amount(float position,float length){
    const float edge=length*.15f;
    return mouse_clamp((position-edge)/edge,-1.f,0.f)+mouse_clamp((position-(length-edge))/edge,0.f,1.f);
}
void mouse_raid_render(void){
    void (*stock_render)(void)=FN(original[H_MOUSE_RAID_RENDER],void,void);
    const uint8_t *actor=FN(0x45bdf0,void*,int)(0);
    int room=*(int *)0x9d6294;
    if(!mouse_edge_scroll||!mouse_raid_active()||!mouse_player_in_room(actor,room)){
        mouse_reset_pan();
        stock_render();
        return;
    }
    MouseViewport view=mouse_viewport();
    DWORD now=GetTickCount();
    if(mouse_pan_room!=room||mouse_pan_width!=view.width||mouse_pan_height!=view.height){
        mouse_pan.x=mouse_pan.y=0;
        mouse_pan_room=room;mouse_pan_time=now;
        mouse_pan_width=view.width;mouse_pan_height=view.height;
    }
    MousePoint goal;goal.x=goal.y=0;
    if(mouse_pointer_in_view(&view)){
        goal.x=32.f*mouse_edge_amount(view.x,view.width);
        goal.y=32.f*mouse_edge_amount(view.y,view.height);
    }
    float ease=1.f-(float)exp((double)(-fminf_((float)(now-mouse_pan_time),64.f)/85.f));
    mouse_pan_time=now;
    mouse_pan.x+=(goal.x-mouse_pan.x)*ease;
    mouse_pan.y+=(goal.y-mouse_pan.y)*ease;
    if(fabsf_(mouse_pan.x)<.05f)mouse_pan.x=0.f;
    if(fabsf_(mouse_pan.y)<.05f)mouse_pan.y=0.f;
    MousePoint *camera=(MousePoint *)0xa10340;
    MousePoint stock=*camera;
    mouse_rendered_pan=mouse_pan;
    camera->x+=mouse_rendered_pan.x;
    camera->y+=mouse_rendered_pan.y;
    stock_render();
    *camera=stock;
}

/* -1: the host's own pointer. 0: native auto-aim. 1: the direction for this exact survivor. */
static int online_angle(uint8_t *actor,float *angle){
    int remote=remote_angle(actor,angle);
    return remote<0?mouse_raid_angle(actor,angle):remote;
}
int weapon_aim(const uint8_t *actor){
    float angle;
    return mouse_aim_available&&online_angle((uint8_t *)actor,&angle)>0;
}
typedef int (__attribute__((regparm(1))) *MouseTargetSearch)(uint8_t *);
int __attribute__((regparm(1))) online_targets(uint8_t *actor){
    MouseTargetSearch search=(MouseTargetSearch)original[H_MOUSE_FIND_TARGETS];
    float angle;if(!online_angle(actor,&angle))return search(actor);
    U16(actor,0x1ec)=0;
    *(float *)(actor+0x158)=*(float *)(actor+0x168)=angle;
    int result=search(actor);
    U16(actor,0x1ec)=0;mouse_face(actor,angle);return result;
}
void online_aiming(uint8_t *actor){
    float angle;
    if(online_angle(actor,&angle))mouse_face(actor,angle);
    else FN(original[H_MOUSE_HUMAN_AIMING],void,void*)(actor);
}
int online_shoot(uint8_t *actor){
    float angle;
    if(online_angle(actor,&angle)){
        U16(actor,0x1ec)=0;
        *(float *)(actor+0x15c)=*(float *)(actor+0x164)=angle;
    }
    return FN(original[H_MOUSE_SHOOT_ANIM],int,void*)(actor);
}

typedef struct {int mode,key;} Binding;
static Binding *binding_for(int command){return (Binding*)(0xa103d0+command*32);}
int wheel_available(void){return weapon_wheel_available;}
void clear_mouse_buttons(void){zero(held,260);zero(pressed,260);weapon_steps=0;}
/* every inventory has one, two or three slots: six steps wrap each */
static void add_steps(int64_t count){weapon_steps=(int)((weapon_steps+count)%6);}
int take_weapon_steps(void){int steps=weapon_steps;weapon_steps=0;return steps;}
void migrate_weapon_bindings(void){
    if(state.migrate_checked||!weapon_wheel_available)return;
    state.migrate_checked=1;
    Binding *swap=binding_for(7),*prev=binding_for(WEAPON_PREVIOUS),*next=binding_for(WEAPON_NEXT);
    if(mouse_wheel_migration_done||swap[0].mode||swap[1].mode||
       !((swap[0].key==512&&swap[1].key==513)||(swap[0].key==513&&swap[1].key==512))||
       prev[0].key||prev[1].key||next[0].key||next[1].key)return;
    prev[0].mode=0;prev[0].key=512;next[0].mode=0;next[0].key=513;
    swap[0].mode=swap[0].key=swap[1].mode=swap[1].key=0;
    FN(0x474f20,void,void)();
    mouse_wheel_migration_done=1;mouse_options_save();
}
static int weapon_direction(int key){
    int dir=0;
    for(int command=WEAPON_PREVIOUS;command<=WEAPON_NEXT;command++){
        Binding *b=binding_for(command);
        if((!b[0].mode&&b[0].key==key)||(!b[1].mode&&b[1].key==key))
            dir+=command==WEAPON_NEXT?1:-1;
    }
    return dir;
}
typedef int (__attribute__((regparm(3))) *Controls)(int,int,int);
void poll_weapon_keys(void){
    if(!weapon_wheel_available||!mouse_focused)return;
    for(int cmd=WEAPON_PREVIOUS;cmd<=WEAPON_NEXT;cmd++){
        /* SDL mouse events were counted independently: poll the other bound inputs */
        Binding *b=binding_for(cmd);int keys[2];keys[0]=b[0].key;keys[1]=b[1].key;
        for(int i=0;i<2;i++)if(!b[i].mode&&keys[i]>=256&&keys[i]<516)b[i].key=0;
        int pressed_now=((Controls)0x430990)(0,cmd,1);
        b[0].key=keys[0];b[1].key=keys[1];
        if(pressed_now)add_steps(cmd==WEAPON_NEXT?1:-1);
    }
}
void mouse_event(const uint8_t *e,int replica,int local_raid){
    if(!mouse_aim_available)return;
    uint32_t type=*(const uint32_t*)e;
    if(type==0x200){
        if(e[12]==7||e[12]==11||e[12]==13){mouse_aim_pointer=0;clear_mouse_buttons();}
        if(e[12]==13||e[12]==7)mouse_focused=0;
        if(e[12]==12)mouse_focused=1;
    }
    if(type<0x400||type>0x403||*(const uint32_t*)(e+12)==0xffffffffu)return;
    if(type!=0x403)mouse_aim_pointer=1;
    if(type==0x402){held[e[16]]=0;return;}
    if(!mouse_focused)return;
    int playing=replica||(local_raid&&mouse_raid_active());
    if(type==0x401){
        if(playing&&weapon_wheel_available&&!held[e[16]])add_steps(weapon_direction(256+e[16]));
        if(playing)pressed[e[16]]=held[e[16]]=1;
    }
    if(type==0x403){
        int64_t x=*(const int32_t*)(e+16),y=*(const int32_t*)(e+20);
        if(*(const int*)(e+24)==1){x=-x;y=-y;}
        if(!x&&!y)return;
        int index=y>0?256:y<0?257:x<0?258:259;
        if(!playing){
            uint8_t *listener=*(uint8_t**)0x87b17c;
            if(weapon_wheel_available&&!mouse_wheel_migration_done&&y&&listener&&
               FN(0x4069e0,void*,void)()==(void*)0x4d153c&&*(int*)0x87b174==0&&*(int*)(listener+0xfc)==7){
                mouse_wheel_migration_done=1;mouse_options_save();
            }
            return;
        }
        if(replica)pressed[index]=1;
        if(weapon_wheel_available){
            int64_t count=y?(y<0?-y:y):1;
            if(y&&mouse_invert_weapon_wheel)count=-count;
            add_steps(count*weapon_direction(256+index));
        }
    }
}
int replica_mouse_buttons(void){
    int result=0;const int commands[3]={5,7,6};
    for(int i=0;i<3;i++)for(int slot=0;slot<2;slot++){
        const int *binding=(int*)(0xa103d0+commands[i]*32+slot*8);
        int key=binding[1]-256;
        if(!binding[0]&&key>0&&key<260&&(held[key]||pressed[key]))result|=1<<i;
    }
    zero(pressed,260);return result;
}
int local_mouse_raid(void){return mouse_raid_active();}
int mouse_enabled(void){return mouse_aim_available;}
int mouse_settings(void){return mouse_manual_aim|(mouse_edge_scroll<<1)|(weapon_wheel_available?mouse_invert_weapon_wheel<<2:0);}
int mouse_pointer(float *x,float *y){
    MouseViewport v=mouse_viewport();
    if(!mouse_aim_available||!mouse_focused||!mouse_aim_pointer||v.x<0||v.y<0||v.x>=v.width||v.y>=v.height)return 0;
    *x=v.x;*y=v.y;return 1;
}
`;

const SITES = [0x48b820, 0x462a30, 0x461e30, 0x4bf6a0, 0x44c041]; // options layout, find targets, aiming, shoot, raid render
const HOOKS = ['mouse_options_layout', 'online_targets', 'online_aiming', 'online_shoot', 'mouse_raid_render'];
const WHEEL_SITE = 0x4643b0; // r34: a separate weapon-use dispatch entry (the weapon wheel)
const Op = { wheel: 0, migrate: 1, localRaid: 2, pollKeys: 3, takeSteps: 4, clearButtons: 5, replicaButtons: 6 };

class Mouse {
    constructor(core) {
        this.core = core;
        const k32 = Process.getModuleByName('kernel32.dll'), k = (n, r, a) => new NativeFunction(k32.getExportByName(n), r, a, 'stdcall');
        this.k = { attributes: k('GetFileAttributesA', 'uint32', ['pointer']), move: k('MoveFileExA', 'int', ['pointer', 'pointer', 'uint32']), remove: k('DeleteFileA', 'int', ['pointer']) };
        this.saveCallback = new NativeCallback(flags => { try { return this.save(flags) ? 1 : 0; } catch (e) { log.error('mouse options save failed', e); return 0; } }, 'int', ['int'], 'mscdecl');
        this.angleCallback = new NativeCallback((actor, angle) => {
            try { const h = this.core.modules.MissionHooks; return h ? h.remoteMouseAngle(actor, angle) : -1; } catch (e) { this.fail(e); return -1; }
        }, 'int', ['pointer', 'pointer'], 'mscdecl');
        this.state = Memory.alloc(4096); // (MouseState, see SOURCE)
        this.stateCell = Memory.alloc(4); this.stateCell.writePointer(this.state);
        this.cm = new CModule(SOURCE, {
            GetTickCount: k32.getExportByName('GetTickCount'), exp: Process.getModuleByName('msvcrt.dll').getExportByName('exp'),
            options_save: this.saveCallback, remote_angle: this.angleCallback, statep: this.stateCell,
        });
        new NativeFunction(this.cm.mouse_defaults, 'void', [], 'mscdecl')();
        const f = (name, r, a) => new NativeFunction(this.cm[name], r, a, 'mscdecl');
        this.c = {
            init: f('mouse_init', 'void', ['pointer', 'int', 'int']), event: f('mouse_event', 'void', ['pointer', 'int', 'int']),
            wheel: f('wheel_available', 'int', []), migrate: f('migrate_weapon_bindings', 'void', []), localRaid: f('local_mouse_raid', 'int', []),
            pollKeys: f('poll_weapon_keys', 'void', []), takeSteps: f('take_weapon_steps', 'int', []), clear: f('clear_mouse_buttons', 'void', []),
            replicaButtons: f('replica_mouse_buttons', 'int', []), enabled: f('mouse_enabled', 'int', []),
        };
        this.keepFocus = !!win.getEnv('DRTC_TEST_KEEP_FOCUS');
        core.mouse = op => this.op(op);
        core.inputFeatures = () => (this.c.enabled() ? 1 : 0) | (this.c.wheel() ? 2 : 0);
    }

    fail(e) {
        if (this.failed) return;
        this.failed = true;
        log.error('mouse aiming failed', e);
    }
    // at each VM start: a Deathforth restart restores the feature's own dispatch
    bind() {
        const ok = this.install(this.core.gameDirectory, win.getEnv('APPDATA'));
        if (ok !== this.installed) log.info(`mouse aiming: ${ok ? `installed${this.wheel ? ' (with the weapon wheel)' : ''}` : 'not available (no mouse feature in this pack)'}`);
        this.installed = ok;
    }
    begin() {
        // the core's drawing (until step 35) asks the CModule directly; the bridge's dr_online_weapon_aim forwards to it
        this.core.mouseClaim(this.cm.mouse_settings, this.cm.mouse_pointer, this.cm.mouse_edge_amount, this.cm.clear_mouse_buttons, this.cm.weapon_aim);
    }
    tick() {}

    // dr_install_mouse: the feature's five adjacent dispatch slots (jmp [slot] behind each site) checked, the
    // options read, then the slots pointed at this module's functions
    install(game, profile) {
        if (!profile || !game) return false;
        const exists = p => this.k.attributes(Memory.allocAnsiString(p)) !== 0xffffffff;
        if (exists(`${game}\\deathforth\\mods\\modular.df`) && !exists(`${game}\\deathforth\\mods\\features\\mouse-bindings.df`)) return false;
        const exe = Process.enumerateModules()[0], base = exe.base, end = base.add(exe.size);
        const inImage = (p, room) => p.compare(base) >= 0 && p.compare(end.sub(room)) <= 0;
        const originals = Memory.alloc(4 * SITES.length), hooks = HOOKS.map(n => this.cm[n]);
        let first = null;
        for (let i = 0; i < SITES.length; i++) {
            const site = ptr(SITES[i]);
            if (site.readU8() !== (i === 4 ? 0xe8 : 0xe9)) return false;
            const jump = site.add(5).add(site.add(1).readS32());
            if (!inImage(jump, 6) || jump.readU8() !== 0xff || jump.add(1).readU8() !== 0x25) return false;
            const slot = jump.add(2).readPointer();
            if (!inImage(slot, 4) || (i && !slot.equals(first.add(4 * i)))) return false;
            if (!i) first = slot;
            const at = slot.readPointer();
            if (at.equals(hooks[i])) { originals.add(4 * i).writePointer(this.original[i]); continue; }
            if (!inImage(at, 1)) return false;
            originals.add(4 * i).writePointer(at);
        }
        this.original = [0, 1, 2, 3, 4].map(i => originals.add(4 * i).readPointer());
        const wheelSite = ptr(WHEEL_SITE);
        this.wheel = false;
        if (wheelSite.readU8() === 0xe9) {
            const jump = wheelSite.add(5).add(wheelSite.add(1).readS32());
            this.wheel = inImage(jump, 6) && jump.readU8() === 0xff && jump.add(1).readU8() === 0x25 && jump.add(2).readPointer().equals(first.add(32));
        }
        this.path = `${profile}\\.madgarden\\DR2C\\dr-mouse-options.v1.data`;
        this.c.init(originals, this.wheel ? 1 : 0, this.load());
        const range = Process.findRangeByAddress(first), was = range ? range.protection : 'rw-';
        if (!was.includes('w')) Memory.protect(first, 4 * hooks.length, 'rw-');
        hooks.forEach((h, i) => first.add(4 * i).writePointer(h));
        if (!was.includes('w')) Memory.protect(first, 4 * hooks.length, was);
        return true;
    }
    // the options file: one byte, the four flags (-1: none yet)
    load() {
        try {
            const b = new Uint8Array(File.readAllBytes(this.path));
            return b.length === 1 && b[0] <= 15 ? b[0] : -1;
        } catch (e) { return -1; }
    }
    save(flags) {
        if (!this.path) return false;
        const temp = `${this.path}.tmp`;
        try { const f = new File(temp, 'wb'); f.write(new Uint8Array([flags & 15]).buffer); f.flush(); f.close(); } catch (e) { return false; }
        if (this.k.move(Memory.allocAnsiString(temp), Memory.allocAnsiString(this.path), 1 | 8)) return true;
        this.k.remove(Memory.allocAnsiString(temp));
        return false;
    }

    // every SDL event, before the core sees it (a focus loss hidden by DRTC_TEST_KEEP_FOCUS isn't one)
    event(e) {
        const type = e.readU32();
        if (type < 0x200 || type > 0x403) return;
        if (this.keepFocus && type === 0x200 && e.add(12).readU8() === 13) return;
        const control = this.core.missionControl();
        this.c.event(e, control & 1, (control & 2) ? 1 : 0);
    }
    op(op) {
        const c = this.c;
        switch (op) {
        case Op.wheel: return c.wheel();
        case Op.migrate: c.migrate(); return 0;
        case Op.localRaid: return c.localRaid();
        case Op.pollKeys: c.pollKeys(); return 0;
        case Op.takeSteps: return c.takeSteps();
        case Op.clearButtons: c.clear(); return 0;
        case Op.replicaButtons: return c.replicaButtons();
        default: return 0;
        }
    }
}

module.exports = { Mouse };
