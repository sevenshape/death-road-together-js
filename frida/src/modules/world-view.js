'use strict';
// The host's world in the guest's game, and the guest's drawing of it. Ported from src/online/world_mirror.h,
// light_sync.h (apply / tile) and mission_game.h's drawing (render, native_view, the clock, the car menu, the
// spectator HUD, the pan and the mouse angle) and mission_wire.h's Receiver (the replica).
//
// World mirror: the guest's game doesn't run the mission. The host sends its real world, as word changes
// since the last send: the THING table (0x9632e0, 600 x 0x304), the characters ([0x4d1424], 255 x 0x2e0), the
// maps (0x86dbc0, 8 x 0x34 headers and their tiles, 0x110 each), the floating text ring (0x7ccd80) and new
// particles (the ring at 0x6e3de0). The host walks them with a byte budget per send (~30 a second); the
// guest's game draws them with its own mission renderer (0x44bc20), camera on the guest's own survivor.
// Safety as before: script handler fields cleared, a map's tileset pointer must be in the game's image, a
// thing of an unknown kind dropped, a character whose looks aren't valid here blanked, particles only with the
// game's own handlers.
//
// All of it is C in a CModule: the host's diff walks ~200,000 words a send and the drawing runs per tile (the
// rule from step 30: hot loops a CModule). Its state is one block JS allocates (a CModule's own writable
// globals are unmapped on 32-bit, step 34). JS fills the block's `env` (the core's flags and the other
// modules' functions) and answers the core's calls that used to be native (core.replica, core.worldHost, ...).

const log = require('../log');

const SOURCE = String.raw`
typedef unsigned char u8; typedef signed char i8; typedef unsigned short u16; typedef short i16;
typedef unsigned int u32; typedef int i32;
#define NULL ((void*)0)
#define FN(a,r,...) ((r (*)(__VA_ARGS__))(u32)(a))
#define U8(p,o) (*(u8*)((u8*)(p)+(o)))
#define U16(p,o) (*(u16*)((u8*)(p)+(o)))
#define I16(p,o) (*(i16*)((u8*)(p)+(o)))
#define U32(p,o) (*(u32*)((u8*)(p)+(o)))
#define I32(p,o) (*(i32*)((u8*)(p)+(o)))
#define F32(p,o) (*(float*)((u8*)(p)+(o)))
#define STDCALL __attribute__((stdcall))
extern void *mcpy(void*,const void*,u32);
extern void *mset(void*,int,u32);
extern int mcmp(const void*,const void*,u32);
extern int fmt(char*,u32,const char*,...);
extern double cos(double); extern double exp(double); extern double floor(double); extern double ceil(double);
extern u32 STDCALL GetTickCount(void);
extern void * STDCALL GetProcessHeap(void);
extern void * STDCALL HeapAlloc(void*,u32,u32);
extern int STDCALL HeapFree(void*,u32,void*);
extern void STDCALL glPushAttrib(u32); extern void STDCALL glPopAttrib(void); extern void STDCALL glDisable(u32);
extern void STDCALL glClearColor(float,float,float,float); extern void STDCALL glClear(u32);
extern int drt_broadcast(int,const void*,int);
extern void drt_log(const char*);
extern u32 drt_pending_reliable(void);
extern int drt_ready_guests(void);

#define TC 600
#define TB 0x304
#define TW (TB/4)
#define CC 255
#define CB 0x2e0
#define CW (CB/4)
#define MC 8
#define MB 0x34
#define HW (MB/4)
#define TLB 0x110
#define TLW (TLB/4)
#define MAXSIDE 1024
#define DB 660
#define PKB 668
#define THINGS 0x9632e0
#define MAPS 0x86dbc0
#define RING 0x6e3de0
#define PB 0xe8
#define PW (PB/4)
#define PC 1024
#define TEXTRING 0x7ccd80
#define TEXTB 0x2000
#define TCW 256
#define TCHUNKS (TEXTB/4/TCW)
#define WORLD_TYPE 37
#define COLS 63
#define ROWS 63
#define CAP 599
#define BATCH 10
#define FRAME_B 29
#define ROW_B 635
#define ACTOR_B 21
#define SCENE_TILES 29
#define SCENE_ACTORS (29+ROWS*ROW_B)
#define SCENE_B (SCENE_ACTORS+CAP*ACTOR_B)
#define CHAR_B 211
enum {T_THING=1,T_CHAR=2,T_HEADER=3,T_TILE=4,T_START=5,T_CYCLE=6,T_PART=7,T_TEXT=8,T_KILL=9,T_FADE=10};

/* what JS fills (frida/src/modules/world-view.js ENV) */
typedef struct {
    u8 *hosting; u8 *light; i32 *text_level;
    u8 *residents; i32 resident_bytes, look_offset; u8 *appearance; u8 *seats; i32 seat_bytes, character_offset;
    u8 *car_menu; i32 car_label;
    int (*m_settings)(void); int (*m_pointer)(float*,float*); float (*m_edge)(float,float);
    int (*c_valid)(const u8*); void (*c_describe)(const u8*,int,u8*); void (*c_apply)(u8*,const u8*,int);
    i32 seat, hud_paused, spectator_show, no_smooth;
} Env;
typedef struct {u32 key,frame;} LabelSent;
typedef struct {
    Env env;
    void *spect_orig[7];
    /* cleared by wv_reset from here */
    u32 h_things[TC*TW], h_chars[CC*CW], h_headers[MC*HW];
    u32 *h_tiles[MC]; u32 h_tilen[MC];
    u32 h_epoch,h_cursor,h_started,h_guests,h_cycles,h_frame_no,h_sent_at,h_bytes,h_since;
    u32 h_text[TEXTB/4];
    u32 h_born[PC][2];
    LabelSent h_label_sent[TC];
    u16 h_label_target[PC]; u8 h_label_sent_slot[PC];
    u32 h_new_count; u32 h_new[512][1+PW];
    u32 h_dead_count; u16 h_dead[2048];
    u8 pk[PKB]; u32 pk_epoch,out_bytes;
    u32 g_things[TC*TW], g_chars[CC*CW], g_headers[MC*HW];
    u32 *g_tiles[MC]; u32 g_tilen[MC];
    u32 g_epoch,g_started,g_ready,g_dirty,g_packets,g_particles,g_wrote,g_own_chars;
    i32 g_fade[2],g_clock[3]; float g_cam[2];
    u32 g_label[TC];
    float g_from[TC][3], g_to[TC][3];
    u32 g_arrived,g_update_at; float g_interval;
    u8 g_char_state[CC+1];
    u8 own_things[TC*TB], own_chars[CC*CB];
    u8 staging[SCENE_B+3], shown[SCENE_B+3];
    u32 r_lo,r_hi,r_count,r_seatmask,r_recipient,r_pending;
    float pan_x,pan_y; i32 pan_room; u32 pan_epoch,pan_time;
    u32 said_draw,said_npc,said_part,said_kind[32];
    u32 end;
} WV;
/* through a pointer cell, not "extern WV st": TinyCC (i386) miscompiles a float field of an extern
   struct used as an x87 memory operand (S.pan_x in an fsub read the import slot's address + offset) */
extern WV *stp;
#define S (*stp)

/* TinyCC turns some float-to-integer casts into these libgcc helpers, which Frida's CModule runtime lacks:
   decoded from the bits here (truncating toward zero, as a C cast does) */
typedef long long i64;
typedef union {struct {u32 lo,hi;} p; i64 v;} I64;
static i64 to_i64(u32 sign,int e,u32 mhi,u32 mlo,int mbits){ /* value = m * 2^(e-mbits), m < 2^(mbits+1) */
    I64 r;r.p.lo=0;r.p.hi=0;
    int s=e-mbits;
    if(e<0)return r.v;
    if(e>62){r.p.hi=0x80000000u;return r.v;}
    if(s<0){ /* shift right by -s */
        int k=-s;
        if(k>=32){r.p.lo=mhi>>(k-32);r.p.hi=0;}
        else{r.p.lo=(mlo>>k)|(k?mhi<<(32-k):0);r.p.hi=mhi>>k;}
    }else{
        if(s>=32){r.p.hi=mlo<<(s-32);r.p.lo=0;}
        else{r.p.hi=(mhi<<s)|(s?mlo>>(32-s):0);r.p.lo=mlo<<s;}
    }
    if(sign){r.p.lo=~r.p.lo;r.p.hi=~r.p.hi;if(!++r.p.lo)++r.p.hi;}
    return r.v;
}
i64 __fixsfdi(float f){u32 b;mcpy(&b,&f,4);return to_i64(b>>31,(int)((b>>23)&0xff)-127,0,(b&0x7fffff)|0x800000,23);}
i64 __fixdfdi(double d){u32 b[2];mcpy(b,&d,8);return to_i64(b[1]>>31,(int)((b[1]>>20)&0x7ff)-1023,(b[1]&0xfffff)|0x100000,b[0],52);}
i64 __fixunssfdi(float f){return __fixsfdi(f);}
i64 __fixunsdfdi(double d){return __fixdfdi(d);}
static u32 ms(void){return GetTickCount();}
static int finitef(float f){u32 b;mcpy(&b,&f,4);return (b&0x7f800000u)!=0x7f800000u;}
static float fabsf_(float a){return a<0?-a:a;}
static float fminf_(float a,float b){return a<b?a:b;}
static float fmaxf_(float a,float b){return a>b?a:b;}
static float clampf(float v,float lo,float hi){return v<lo?lo:v>hi?hi:v;}
static i32 clampi(i32 v,i32 lo,i32 hi){return v<lo?lo:v>hi?hi:v;}
static float rnd(float v){return v>=0?(float)floor(v+.5f):-(float)floor(-v+.5f);}
static u32 *zalloc(u32 words){return words?(u32*)HeapAlloc(GetProcessHeap(),8,words*4):NULL;}
static void zfree(u32 *p){if(p)HeapFree(GetProcessHeap(),0,p);}
static void tiles_size(u32 **t,u32 *len,u32 words){if(*len==words&&(*t||!words))return;zfree(*t);*t=zalloc(words);*len=*t?words:0;}
int wv_size(void){return (int)sizeof(WV);}
int wv_env_offset(void){return 0;}

static int dims(const u32 *h,i32 *w,i32 *hh){
    *w=(i32)h[2];*hh=(i32)h[3];
    if(!h[1]||*w<=0||*hh<=0||*w>MAXSIDE||*hh>MAXSIDE||*w * *hh>65535){*w=*hh=0;return 0;}
    return 1;
}
static u32 *map_header(int k){return (u32*)(MAPS+k*MB);}
static u8 *chars(void){return *(u8**)0x4d1424;}
static int hosting(void){return S.env.hosting&&*S.env.hosting;}
static const u32 update_ok_list[]={0x41ed20,0x41eec0,0x4352d0,0x435350,0x435510,0x445620,0x4464b0,0x446e00,0x446e50,0x447310,
    0x4473b0,0x44fbe0,0x44fdd0,0x45a140,0x45a240,0x45a720,0x46cd30,0x4727a0,0x4983e0,0x4a03d0,0x4a0640,0x4a3690,
    0x4bb950,0x4bd2e0,0x4bd340,0x4bd3a0,0x4c06a0,0x4c07b0,0x4c0e80};
static const u32 draw_ok_list[]={0,0x41eda0,0x41ede0,0x41f810,0x41f860,0x447fa0,0x44a180,0x44a2a0,0x44a410,0x44a470,0x44a520,
    0x45a000,0x45a110,0x45a5c0,0x45a5f0,0x45c750,0x47c510,0x4a0440,0x4a04e0,0x4c0780};
static int update_ok(u32 v){for(u32 i=0;i<sizeof(update_ok_list)/4;i++)if(update_ok_list[i]==v)return 1;return 0;}
static int draw_ok(u32 v){for(u32 i=0;i<sizeof(draw_ok_list)/4;i++)if(draw_ok_list[i]==v)return 1;return 0;}
static int pet_ok(u32 bank,u32 body){return bank>=1&&bank<=2&&body<(u32)FN(0x489bb0,int,int)((int)bank);}
static int game_pointer(u32 v){return v>=0x4d1000&&v<0xa42000&&!(v&3);}

/* ---- host ---- */
static void flush(void){
    if(!U16(S.pk,4))return;
    U32(S.pk,0)=S.pk_epoch;drt_broadcast(WORLD_TYPE,S.pk,PKB);S.out_bytes+=PKB+32;mset(S.pk,0,PKB);
}
static u8 *room(u32 n){
    u32 used=U16(S.pk,4);if(used+n>DB){flush();used=0;}
    u8 *r=S.pk+8+used;U16(S.pk,4)=(u16)(used+n);return r;
}
/* a unit's changed words, split over packets as needed; head: the record header (tag first), its last byte
   the count */
static void words(const u8 *head,u32 N,const u8 *idx,const u32 *val,u32 n){
    u32 i=0;
    do{
        u32 used=U16(S.pk,4);if(used+N+5>DB){flush();used=0;}
        u32 fit=n-i,cap=(DB-used-N)/5;if(fit>cap)fit=cap;
        u8 *r=room(N+fit*5);mcpy(r,head,N);r[N-1]=(u8)fit;
        for(u32 k=0;k<fit;k++){r[N+k*5]=idx[i+k];mcpy(r+N+k*5+1,&val[i+k],4);}
        i+=fit;
    }while(i<n);
}
/* kind 0 a thing (its .targetpos/.destpos, the AI's, never sent), 1 a character, 2 a tile (+0x84..+0xb0: the
   AI's decaying values, never sent). Words never sent are still taken into had, so an unchanged unit is one
   memcmp. */
static u32 diff(const u32 *now,u32 *had,u32 n,int kind,u8 *idx,u32 *val){
    if(!mcmp(now,had,n*4))return 0;
    u32 c=0;
    for(u32 w=0;w<n;w++)if(now[w]!=had[w]){
        had[w]=now[w];
        if(kind==2&&w>=0x84/4&&w<0xb4/4)continue;
        if(kind==0&&w>=0x1f0/4&&w<0x200/4)continue;
        idx[c]=(u8)w;val[c]=now[w];++c;
    }
    return c;
}
static void host_restart(void){
    mset(S.h_things,0,sizeof S.h_things);mset(S.h_chars,0,sizeof S.h_chars);mset(S.h_headers,0,sizeof S.h_headers);
    for(int k=0;k<MC;k++){zfree(S.h_tiles[k]);S.h_tiles[k]=NULL;S.h_tilen[k]=0;}
    S.h_cursor=0;S.h_started=0;S.h_new_count=0;S.h_dead_count=0;mset(S.h_text,0,sizeof S.h_text);
}
static u32 label_key(const u32 *p){
    u32 h=2166136261u;
#define MIX(v) h=(h^(u32)(v))*16777619u
    MIX(p[0xd8/4]);for(int w=0x84/4;w<=0x90/4;w++)MIX(p[w]);MIX(p[0x68/4]);
    u32 t=p[0xdc/4];
    if(t>=TEXTRING&&t<TEXTRING+TEXTB)for(const u8 *c=(const u8*)t;c<(const u8*)(TEXTRING+TEXTB)&&*c;c++)MIX(*c);
    return h;
}
/* every host frame in a location: the particles made since the last frame */
static void host_particles(void){
    if(!hosting()||!S.h_epoch)return;
    ++S.h_frame_no;
    u16 died[64];int nd=0;u8 relabelled[TC];mset(relabelled,0,TC);
    for(int i=0;i<PC;i++){
        const u32 *p=(const u32*)(RING+i*PB);
        if(!p[0xd4/4]){
            if(S.h_born[i][0]|S.h_born[i][1]){
                S.h_born[i][0]=S.h_born[i][1]=0;
                if(S.h_label_target[i]){if(nd<64)died[nd++]=(u16)i;continue;}
                /* born and gone before it was sent: it goes, but lives on the guest only ~3 frames */
                int unsent=0;
                for(u32 r=0;r<S.h_new_count;r++)if(S.h_new[r][0]==(u32)i){u32 *ticks=&S.h_new[r][1+0xbc/4];if(*ticks>3)*ticks=3;unsent=1;break;}
                if(!unsent&&S.h_dead_count<2048)S.h_dead[S.h_dead_count++]=(u16)i;
            }
            continue;
        }
        if(p[0]==S.h_born[i][0]&&p[1]==S.h_born[i][1])continue;
        S.h_born[i][0]=p[0];S.h_born[i][1]=p[1];S.h_label_target[i]=0;S.h_label_sent_slot[i]=0;
        if(p[0xd4/4]==0x446e50&&p[0x10/4]&&p[0x10/4]<TC){ /* a label following a thing: only changes, or every 8 frames */
            u32 tg=p[0x10/4];S.h_label_target[i]=(u16)tg;relabelled[tg]=1;
            u32 lk=label_key(p);LabelSent *ls=&S.h_label_sent[tg];
            if(ls->key==lk&&S.h_frame_no-ls->frame<8)continue;
            ls->key=lk;ls->frame=S.h_frame_no;S.h_label_sent_slot[i]=1;
        }
        if(S.h_new_count>=512)continue;
        u32 *rec=S.h_new[S.h_new_count++];rec[0]=(u32)i;mcpy(rec+1,p,PB);
    }
    for(int k=0;k<nd;k++){
        u16 i=died[k];u32 tg=S.h_label_target[i];int sent=S.h_label_sent_slot[i];
        S.h_label_target[i]=0;S.h_label_sent_slot[i]=0;
        if(relabelled[tg])continue; /* (replaced by this frame's label) */
        S.h_label_sent[tg].key=0;S.h_label_sent[tg].frame=0;
        int unsent=0;
        for(u32 r=0;r<S.h_new_count;r++)if(S.h_new[r][0]==i){
            for(u32 q=r+1;q<S.h_new_count;q++)mcpy(S.h_new[q-1],S.h_new[q],(1+PW)*4);
            S.h_new_count--;unsent=1;break;
        }
        if(sent&&!unsent&&S.h_dead_count<2048)S.h_dead[S.h_dead_count++]=i;
    }
}
/* every host frame in a location: a send at most every 33 ms, things, characters, then each map */
static void host_tick(u32 mission_epoch){
    if(!hosting()){S.h_epoch=0;return;}
    u32 guests=(u32)drt_ready_guests();
    if(!guests){S.h_epoch=0;return;}
    if(S.h_epoch!=mission_epoch||guests>S.h_guests){S.h_epoch=mission_epoch;host_restart();}
    S.h_guests=guests;
    u32 now=ms();if(now-S.h_sent_at<33)return;
    if(drt_pending_reliable()>48*1024)return; /* (don't outrun the connection) */
    S.h_sent_at=now;S.out_bytes=0;mset(S.pk,0,PKB);S.pk_epoch=S.h_epoch;
    if(!S.h_started){u8 *r=room(1);r[0]=T_START;S.h_started=1;}
    {u8 *r=room(29);r[0]=T_FADE;mcpy(r+1,(void*)0x9d629c,4);mcpy(r+5,(void*)0x9d62a4,4);
     mcpy(r+9,(void*)0x9e20fc,4);mcpy(r+13,(void*)0xa1164c,4);mcpy(r+17,(void*)0x9d6394,4);mcpy(r+21,(void*)0xa10340,8);}
    for(u32 k=0;k<S.h_dead_count;){
        u32 left=DB-U16(S.pk,4);if(left<4){flush();continue;}
        u32 n=S.h_dead_count-k,a=(left-2)/2;if(n>a)n=a;if(n>255)n=255;
        u8 *r=room(2+n*2);r[0]=T_KILL;r[1]=(u8)n;mcpy(r+2,&S.h_dead[k],n*2);k+=n;
    }
    S.h_dead_count=0;
    u8 idx[256];u32 val[256];u8 head[8];
    for(u32 c=0;c<TCHUNKS;c++){
        const u32 *nw=(const u32*)TEXTRING+c*TCW;u32 *had=S.h_text+c*TCW;u32 n=0;
        if(mcmp(nw,had,TCW*4))for(u32 w=0;w<TCW;w++)if(nw[w]!=had[w]){idx[n]=(u8)w;val[n]=nw[w];had[w]=nw[w];++n;}
        if(n){head[0]=T_TEXT;head[1]=(u8)c;head[2]=0;head[3]=0;words(head,4,idx,val,n);}
    }
    for(u32 r=0;r<S.h_new_count;r++){
        u32 *rec=S.h_new[r];u32 n=0;
        for(u32 w=0;w<PW;w++)if(rec[1+w]){idx[n]=(u8)w;val[n]=rec[1+w];++n;}
        if(!n)continue;
        head[0]=T_PART;head[1]=(u8)rec[0];head[2]=(u8)(rec[0]>>8);head[3]=0;head[4]=0;
        if(U16(S.pk,4)+5+n*5>DB)flush(); /* (one record each: the guest needs the whole particle at once) */
        words(head,5,idx,val,n);
    }
    S.h_new_count=0;
    i32 mw[MC],mh[MC];u32 mfirst[MC];u32 total=TC+CC;int resized=-1;
    for(int k=0;k<MC;k++){
        dims(map_header(k),&mw[k],&mh[k]);u32 n=(u32)(mw[k]*mh[k]);
        if(S.h_tilen[k]!=n*TLW){zfree(S.h_tiles[k]);S.h_tiles[k]=zalloc(n*TLW);S.h_tilen[k]=S.h_tiles[k]?n*TLW:0;if(resized<0&&n)resized=k;}
        mfirst[k]=total;total+=1+(n+63)/64;
    }
    /* a map changed size: its header goes first (the guest sizes its copy), then all its tiles */
    if(resized>=0){mset(&S.h_headers[resized*HW],0,MB);S.h_cursor=mfirst[resized];}
    if(S.h_cursor>=total)S.h_cursor=0;
    u8 *ch=chars();u32 visited=0;
    while(S.out_bytes+U16(S.pk,4)<8*1024&&visited<total){
        u32 u=S.h_cursor;S.h_cursor=(S.h_cursor+1)%total;++visited;
        if(u<TC){
            u32 c=diff((const u32*)(THINGS+u*TB),&S.h_things[u*TW],TW,0,idx,val);
            if(c){head[0]=T_THING;head[1]=(u8)u;head[2]=(u8)(u>>8);head[3]=0;head[4]=0;words(head,5,idx,val,c);}
        }else if(u<TC+CC){
            u32 k=u-TC;
            if(ch){u32 c=diff((const u32*)(ch+k*CB),&S.h_chars[k*CW],CW,1,idx,val);
                if(c){head[0]=T_CHAR;head[1]=(u8)k;head[2]=0;head[3]=0;words(head,4,idx,val,c);}}
        }else{
            int k=0;while(k+1<MC&&u>=mfirst[k+1])++k;
            u32 v=u-mfirst[k];u32 *h=map_header(k);
            if(v==0){
                if(mcmp(h,&S.h_headers[k*HW],MB)){mcpy(&S.h_headers[k*HW],h,MB);u8 *r=room(2+MB);r[0]=T_HEADER;r[1]=(u8)k;mcpy(r+2,h,MB);}
            }else{
                u32 n=(u32)(mw[k]*mh[k]);const u32 *tiles=(const u32*)h[1];
                if(tiles&&n&&S.h_tiles[k]){
                    u32 first=(v-1)*64,end=v*64;if(end>n)end=n;
                    if(mcmp(tiles+first*TLW,S.h_tiles[k]+first*TLW,(end-first)*TLB))
                        for(u32 t=first;t<end;t++){
                            u32 c=diff(tiles+t*TLW,&S.h_tiles[k][t*TLW],TLW,2,idx,val);
                            if(c){head[0]=T_TILE;head[1]=(u8)k;head[2]=(u8)t;head[3]=(u8)(t>>8);head[4]=0;head[5]=0;words(head,6,idx,val,c);}
                        }
                }
            }
        }
        if(S.h_cursor==0){u8 *r=room(5);r[0]=T_CYCLE;u32 c=++S.h_cycles;mcpy(r+1,&c,4);break;}
    }
    flush();
    S.h_bytes+=S.out_bytes;
    if(now-S.h_since>=5000){
        if(S.h_since){char t[96];fmt(t,96,"world: sent %u KB/s, cycle %u",S.h_bytes/1024/5,S.h_cycles);drt_log(t);}
        S.h_since=now;S.h_bytes=0;
    }
}
void wv_host(u32 epoch){host_tick(epoch);host_particles();}

/* ---- guest ---- */
static void guest_clear(void){
    mset(S.g_things,0,sizeof S.g_things);mset(S.g_chars,0,sizeof S.g_chars);mset(S.g_headers,0,sizeof S.g_headers);
    for(int k=0;k<MC;k++){zfree(S.g_tiles[k]);S.g_tiles[k]=NULL;S.g_tilen[k]=0;}
    mset(S.g_char_state,0,sizeof S.g_char_state);
    S.g_started=S.g_ready=0;S.g_dirty=1;
}
static int handler_word(int kind,u32 w){u32 o=w*4;
    if(kind==1)return o==0x8c||o==0x94||o==0x98||o==0x9c||o==0xa0; /* .fx .cyoa .events .action .user_word */
    if(kind==2)return o==0xec||o==0xf0;                            /* .tile_cyoa .tile_events */
    return 0;}
static int gwords(u32 *dst,u32 n,u32 hdr,const u8 *d,u32 *i,u32 used,int kind){
    const u8 *head=d+*i;u32 count=head[hdr-1];int full=head[hdr-2]&1;
    if(*i+hdr+count*5>used)return 0;
    if(full)mset(dst,0,n*4);
    for(u32 k=0;k<count;k++){u8 w=d[*i+hdr+k*5];if(w>=n)return 0;if(!handler_word(kind,w))mcpy(&dst[w],d+*i+hdr+k*5+1,4);}
    *i+=hdr+count*5;S.g_dirty=1;return 1;
}
int wv_receive(const u8 *body){
    if(hosting())return 0;
    u32 epoch=U32(body,0),used=U16(body,4);
    if(used>DB||!epoch)return 0;
    if(epoch!=S.g_epoch){S.g_epoch=epoch;guest_clear();}
    ++S.g_packets;
    const u8 *d=body+8;u32 i=0;
    while(i<used){
        u8 tag=d[i];
        if(tag==T_START){guest_clear();S.g_started=1;i+=1;continue;}
        if(tag==T_CYCLE){if(i+5>used)return 0;if(S.g_started&&!S.g_ready){S.g_ready=1;drt_log("world: the host's world has arrived");}i+=5;continue;}
        if(tag==T_THING){
            if(i+5>used)return 0;u32 id=d[i+1]|d[i+2]<<8;if(id>=TC)return 0;
            if(!gwords(&S.g_things[id*TW],TW,5,d,&i,used,1))return 0;continue;
        }
        if(tag==T_CHAR){
            if(i+4>used)return 0;u32 c=d[i+1];if(c>=CC)return 0;S.g_char_state[c]=0;
            if(!gwords(&S.g_chars[c*CW],CW,4,d,&i,used,0))return 0;continue;
        }
        if(tag==T_FADE){
            if(i+29>used)return 0;i32 a=I32(d,i+1),b=I32(d,i+5);float c0=F32(d,i+21),c1=F32(d,i+25);
            if(finitef(c0)&&finitef(c1)&&fabsf_(c0)<1e6f&&fabsf_(c1)<1e6f){S.g_cam[0]=c0;S.g_cam[1]=c1;}
            S.g_clock[0]=I32(d,i+9);S.g_clock[1]=I32(d,i+13);S.g_clock[2]=I32(d,i+17);
            {u32 now=ms();if(S.g_update_at){float gap=(float)(now-S.g_update_at);S.g_interval=clampf(S.g_interval*.8f+gap*.2f,16.f,120.f);}S.g_update_at=now;}
            S.g_fade[0]=clampi(a,0,100000);S.g_fade[1]=clampi(b,0,100000);i+=29;continue; /* (clamped, never refused) */
        }
        if(tag==T_KILL){
            if(i+2>used)return 0;u32 n=d[i+1];if(i+2+n*2>used)return 0;
            for(u32 k=0;k<n;k++){u32 slot=U16(d,i+2+k*2);if(slot>=PC)return 0;if(S.g_ready)FN(0x41f0e0,void,void*)((void*)(RING+slot*PB));}
            i+=2+n*2;continue;
        }
        if(tag==T_TEXT){
            if(i+4>used)return 0;u32 c=d[i+1],count=d[i+3];
            if(c>=TCHUNKS||i+4+count*5>used)return 0;
            u32 *dst=(u32*)TEXTRING+c*TCW;
            for(u32 k=0;k<count;k++)mcpy(&dst[d[i+4+k*5]],d+i+4+k*5+1,4); /* (word < 256 = the chunk) */
            i+=4+count*5;continue;
        }
        if(tag==T_PART){
            if(i+5>used)return 0;u32 slot=d[i+1]|d[i+2]<<8,count=d[i+4];
            if(slot>=PC||i+5+count*5>used)return 0;
            u32 rec[PW];mset(rec,0,PB);
            for(u32 k=0;k<count;k++){u8 w=d[i+5+k*5];if(w>=PW)return 0;mcpy(&rec[w],d+i+5+k*5+1,4);}
            i+=5+count*5;
            if(!update_ok(rec[0xd4/4])||!draw_ok(rec[0xd8/4])||rec[0xb4/4]||rec[0xd0/4]||
               (rec[0xd8/4]==0x44a520&&(rec[0xdc/4]<TEXTRING||rec[0xdc/4]>=TEXTRING+TEXTB))){
                u32 now=ms();if(now-S.said_part>5000){S.said_part=now;char t[96];fmt(t,96,"world: dropped a particle (handlers 0x%x 0x%x)",rec[0xd4/4],rec[0xd8/4]);drt_log(t);}
                continue;
            }
            if(!S.g_ready)continue;
            rec[0]=slot;rec[2]=0; /* (its own slot; not drawn yet this frame) */
            if(!U32(0x6e3dc8,0))FN(0x41ef40,void,void)(); /* (the ring set up) */
            mcpy((void*)(RING+slot*PB),rec,PB);
            /* a label that follows a thing: that thing's current one now */
            if(rec[0xd4/4]==0x446e50&&rec[0x10/4]&&rec[0x10/4]<TC){
                u32 *cur=&S.g_label[rec[0x10/4]],nw=RING+slot*PB;
                if(*cur&&*cur!=nw&&U32(*cur,0xd4))FN(0x41f0e0,void,void*)((void*)*cur);
                *cur=nw;
            }
            ++S.g_particles;continue;
        }
        if(tag==T_HEADER){
            if(i+2+MB>used)return 0;u32 k=d[i+1];if(k>=MC)return 0;
            u32 h[HW];mcpy(h,d+i+2,MB);i+=2+MB;
            if(h[0]&&!game_pointer(h[0]))return 0;
            i32 w,hh;dims(h,&w,&hh);
            mcpy(&S.g_headers[k*HW],h,MB);S.g_dirty=1;
            u32 n=(u32)(w*hh)*TLW;if(S.g_tilen[k]!=n){zfree(S.g_tiles[k]);S.g_tiles[k]=zalloc(n);S.g_tilen[k]=S.g_tiles[k]?n:0;}
            continue;
        }
        if(tag==T_TILE){
            if(i+6>used)return 0;u32 k=d[i+1],t=d[i+2]|d[i+3]<<8;if(k>=MC)return 0;
            if((t+1)*TLW>S.g_tilen[k]){u32 count=d[i+5];if(i+6+count*5>used)return 0;i+=6+count*5;continue;} /* (a tile of a resized map) */
            if(!gwords(&S.g_tiles[k][t*TLW],TLW,6,d,&i,used,2))return 0;continue;
        }
        return 0;
    }
    return 1;
}
static int ready(void){return !hosting()&&S.g_ready;}
void *wv_guest_things(void){return ready()?(void*)S.g_things:NULL;}
/* a character record valid here (its looks), remembered until the host changes it */
static int char_ok(int c,const u8 *rec){
    if(S.g_char_state[c])return S.g_char_state[c]==1;
    if(!S.env.c_describe||!S.env.c_valid)return 0;
    u8 look[256];mset(look,0,sizeof look);S.env.c_describe(rec,0,look);
    int ok=S.env.c_valid(look)!=0;S.g_char_state[c]=ok?1:2;return ok;
}
/* guest, before drawing: the host's world over ours */
static void gwrite(void){
    if(!ready()||!S.g_dirty)return;
    S.g_dirty=0;
    for(int id=0;id<TC;id++)mcpy(S.g_from[id],(void*)(THINGS+id*TB+0x2c),12);
    S.g_arrived=ms();if(!S.g_arrived)S.g_arrived=1;
    u8 *ch=chars();
    if(!S.g_wrote){mcpy(S.own_things,(void*)THINGS,TC*TB);if(ch){mcpy(S.own_chars,ch,CC*CB);S.g_own_chars=1;}S.g_wrote=1;}
    for(int id=0;id<TC;id++){
        u32 *dst=(u32*)(THINGS+id*TB);const u32 *src=&S.g_things[id*TW];
        u32 kind=(src[0]>>16)&0xff; /* a kind the game has a handler for (0x7ccd48: 12 bytes a kind), or a free slot */
        if(kind&&(kind>=32||!U32(0x7ccd48+kind*12,0))){
            mset(dst,0,TB);
            if(kind<32&&!S.said_kind[kind]++){char t[96];fmt(t,96,"world: a thing of kind %u isn't known here (dropped)",kind);drt_log(t);}
            continue;
        }
        mcpy(dst,src,TB);
        mcpy(S.g_to[id],(void*)(THINGS+id*TB+0x2c),12);
        float dx=S.g_to[id][0]-S.g_from[id][0],dy=S.g_to[id][1]-S.g_from[id][1];
        if(!(dx*dx+dy*dy<48.f*48.f))mcpy(S.g_from[id],S.g_to[id],12); /* (new here, or a jump: no glide) */
        mcpy((void*)(THINGS+id*TB+0x2c),S.g_from[id],12);
    }
    if(ch)for(int c=0;c<CC;c++){
        u8 *dst=ch+c*CB;mcpy(dst,&S.g_chars[c*CW],CB);
        if(U16(dst,0x96)){if(!pet_ok(U16(dst,0x96),U16(dst,0xbc)))mset(dst,0,CB);}
        else if(dst[0x1c]&&!char_ok(c,dst))mset(dst,0,CB);
    }
    for(int k=0;k<MC;k++){
        const u32 *h=&S.g_headers[k*HW];i32 w,hh;
        if(!dims(h,&w,&hh)||S.g_tilen[k]!=(u32)(w*hh)*TLW)continue;
        u32 *ours=map_header(k);
        if(!ours[1]||(i32)ours[2]!=w||(i32)ours[3]!=hh){
            int before=FN(0x47d2e0,int,int)(k);int r=FN(0x47d380,int,int,int)(w,hh);FN(0x47d2e0,int,int)(before);
            char t[96];fmt(t,96,"world: map %d sized %dx%d (%d)",k,w,hh,r);drt_log(t);
            if(r!=1||!ours[1]||(i32)ours[2]!=w||(i32)ours[3]!=hh)continue;
        }
        mcpy((void*)ours[1],S.g_tiles[k],S.g_tilen[k]*4);
        for(u32 x=0;x<HW;x++)if(x!=1)ours[x]=h[x];
    }
}
/* each thing part of the way along its glide (updates ~30 a second, the screen 60) */
static void smooth(void){
    if(!ready()||!S.g_arrived)return;
    float t=1.f;
    if(!S.env.no_smooth){t=(float)(ms()-S.g_arrived)/S.g_interval;if(t>1.f)t=1.f;}
    for(int id=1;id<TC;id++){
        float *pos=(float*)(THINGS+id*TB+0x2c);
        if(U16(THINGS+id*TB,0)!=(u32)id)continue;
        for(int k=0;k<3;k++)pos[k]=S.g_from[id][k]+(S.g_to[id][k]-S.g_from[id][k])*t;
    }
}
static void fade(void){I32(0x9d629c,0)=S.g_fade[0];I32(0x9d62a4,0)=S.g_fade[1];
    I32(0x9e20fc,0)=S.g_clock[0];I32(0xa1164c,0)=S.g_clock[1];I32(0x9d6394,0)=S.g_clock[2];}
static void particles_frame(void){
    if(!ready())return;
    for(int id=1;id<TC;id++){
        u32 *t=(u32*)(THINGS+id*TB);u32 l=S.g_label[id];
        if(l&&!U32(l,0xd4))l=S.g_label[id]=0;
        t[0x88/4]=l;
    }
    FN(0x41f140,void,void)();
}
static int survivor(int id,float *x,float *y,int *map){
    if(id<=0||id>=TC||!ready())return 0;
    const u8 *t=(const u8*)&S.g_things[id*TW];
    if(U16(t,0)!=(u32)id)return 0;
    *x=F32(t,0x2c);*y=F32(t,0x30);*map=t[4];
    /* inside a vehicle: the vehicle's map; a place of 0,0 is the vehicle's too */
    u32 v=U16(t,0x54);
    if(v&&v<TC){const u8 *car=(const u8*)&S.g_things[v*TW];
        if(U16(car,0)==v){*map=car[4];if(*x==0&&*y==0){*x=F32(car,0x2c);*y=F32(car,0x30);}}}
    return finitef(*x)&&finitef(*y)&&*map<MC;
}
/* the run is over (or we left): the guest's own tables back, everything forgotten */
void wv_reset(void){
    if(S.g_wrote){mcpy((void*)THINGS,S.own_things,TC*TB);u8 *ch=chars();if(ch&&S.g_own_chars)mcpy(ch,S.own_chars,CC*CB);}
    if(S.g_particles)FN(0x41ef40,void,void)();
    for(int k=0;k<MC;k++){zfree(S.h_tiles[k]);zfree(S.g_tiles[k]);}
    mset(S.h_things,0,(u32)((u8*)&S.end-(u8*)S.h_things));
    S.g_interval=33.f;S.pan_room=-1;
}

/* ---- the replica (mission_wire.h Receiver): what the drawing's hero and the sketch come from ---- */
int wv_replica_begin(const u8 *f,u32 seat){
    const u8 *sh=S.shown;
    u32 epoch=U32(f,0),number=U32(f,4),count=U16(f,12),room=f[14],fseat=f[15],spect=f[16],rc=U16(f,17),rr=U16(f,19);
    i32 left=I16(f,8),top=I16(f,10);u32 lo=U32(f,21),hi=U32(f,25);
    if(S.r_pending||!epoch||!number||number<=U32(sh,4)||fseat>3||spect>1||((fseat!=seat)!=(spect!=0))||
       !seat||seat>3||!rc||!rr||rc>512||rr>512||room>=200||!count||count>CAP||left< -COLS||top< -ROWS||left>512||top>512)return 0;
    int new_room=!U32(sh,4)||U32(sh,0)!=epoch||sh[14]!=room;
    if((hi&0x80000000u)||(new_room&&(lo!=0xffffffffu||hi!=0x7fffffffu)))return 0;
    /* staging still holds the last committed rows; unchanged rows stay */
    S.r_recipient=seat;mcpy(S.staging,f,FRAME_B);S.r_lo=lo;S.r_hi=hi;S.r_count=S.r_seatmask=0;S.r_pending=1;return 1;
}
int wv_replica_tile(const u8 *r,int sprites){
    u32 row=r[4];
    if(!S.r_pending||U32(r,0)!=U32(S.staging,4)||row>=ROWS)return 0;
    u32 bl=0,bh=0,below_l,below_h;
    if(row<32){bl=1u<<row;below_l=bl-1;below_h=0;}else{bh=1u<<(row-32);below_l=0xffffffffu;below_h=bh-1;}
    if(!((S.r_lo&bl)|(S.r_hi&bh))||(S.r_lo&below_l)||(S.r_hi&below_h))return 0;
    for(int k=0;k<COLS*5;k++)if((i32)U16(r,5+k*2)>=sprites)return 0;
    mcpy(S.staging+SCENE_TILES+row*ROW_B,r,ROW_B);S.r_lo&=~bl;S.r_hi&=~bh;return 1;
}
int wv_replica_actors(const u8 *a,int sprites){
    u8 *sg=S.staging;u32 cnt=a[4],hcount=U16(sg,12),hseat=sg[15],hroom=sg[14],hspect=sg[16];
    if(!S.r_pending||S.r_lo||S.r_hi||U32(a,0)!=U32(sg,4)||!cnt||cnt>BATCH||S.r_count+cnt>hcount)return 0;
    for(u32 i=0;i<cnt;i++){
        const u8 *v=a+5+i*ACTOR_B;
        u32 id=U16(v,0),gen=U32(v,2),room=v[12],kind=v[13],seat=v[14],facing=v[15],visual=U16(v,16),upper=v[18],step=v[19],pose=v[20];
        if(!id||id>CAP||!gen||(S.r_count&&id<=U16(sg+SCENE_ACTORS+(S.r_count-1)*ACTOR_B,0))||room>=200||!kind||kind>4||facing>1)return 0;
        if(kind==1){
            if(seat>3||(S.r_seatmask&(1u<<seat))||step>2)return 0;
            S.r_seatmask|=1u<<seat;
            if(seat==hseat&&room!=hroom)return 0;
        }else if(kind==2){if(step>1||pose>3)return 0;}
        else if(kind==3&&(!visual||(i32)visual>=sprites))return 0;
        if((kind==1||kind==4)&&(upper>2||step>2))return 0;
        mcpy(sg+SCENE_ACTORS+(S.r_count++)*ACTOR_B,v,ACTOR_B);
    }
    if(S.r_count==hcount){
        if((hspect&&(S.r_seatmask&(1u<<S.r_recipient)))||!(S.r_seatmask&(1u<<hseat)))return 0;
        mcpy(S.shown,S.staging,SCENE_B);S.r_pending=0;
    }
    return 1;
}
void *wv_shown(void){return S.shown;}
/* the shown frame's survivor of our seat, 0 if none */
int wv_hero(void){
    const u8 *s=S.shown;u32 n=U16(s,12),hid=0;
    for(u32 i=0;i<n;i++){const u8 *a=s+SCENE_ACTORS+i*ACTOR_B;if(a[13]==1&&a[14]==s[15])hid=U16(a,0);}
    return (int)hid;
}

/* ---- the guest's drawing ---- */
static void set_position(double x,double y,double scale){
    FN(0x409ca0,void,double,double)(x,y);FN(0x409ce0,void,double)(scale);
    FN(0x409c60,void,double)(0);FN(0x409d20,void,float,float,float,float)(1,1,1,1);
}
static void draw_sprite(int id,int flip){
    if(id<=0||id>=FN(0x406960,int,void)())return;
    u8 *sp=*(u8**)0x86ca3c+32*id;
    if(*(void**)(sp+0x1c))FN(0x47c460,void,void*,int,int)(sp,flip,0);
}
static float native_scale(void){return F32(0x4d14ac,0);}
static float screen_w(void){return FN(0x404e00,float,void)();}
static float screen_h(void){return FN(0x404e20,float,void)();}
static float text_scale(void){
    static const float sc[7]={.7f,.8f,.9f,1.f,1.1f,1.2f,1.3f};
    i32 l=S.env.text_level?*S.env.text_level:2;return sc[clampi(l,0,6)];
}
static void text(const char *s,int centred){FN(0x474b80,void,const char*,int)(s,centred);}
static void spectator_hud(int paused){
    float w=screen_w(),native=native_scale(),ui=native*text_scale();
    set_position(w*.5f-30.f*ui,16.f*ui,native);text("SPECTATING",0);
    if(paused){
        set_position(w*.5f-33.f*ui,27.f*ui,native);
        float red=.75f+.25f*(float)cos((float)(ms()%1200)*.005236f);
        FN(0x409d20,void,float,float,float,float)(red,.09f,.09f,1.f);text("GAME PAUSED",0);
    }
}
/* the native screens (mission, road, menus, title): the spectator HUD over them when JS says so */
static void spect(int n){
    FN(S.spect_orig[n],void,void)();
    if(!S.env.spectator_show)return;
    u8 saved[96];mcpy(saved,(void*)0x4d10c0,96);
    spectator_hud(S.env.hud_paused);
    mcpy((void*)0x4d10c0,saved,96);FN(0x47c7d0,void,void)();
}
void wv_spect0(void){spect(0);} void wv_spect1(void){spect(1);} void wv_spect2(void){spect(2);} void wv_spect3(void){spect(3);}
void wv_spect4(void){spect(4);} void wv_spect5(void){spect(5);} void wv_spect6(void){spect(6);}
static int msettings(void){return S.env.m_settings?S.env.m_settings():0;}
static float replica_scale(float w,float h){
    /* the native mission renderer reads global_scale after adjusting the window layout */
    return fmaxf_(native_scale(),fmaxf_(w/((COLS-2)*16),h/((ROWS-2)*16)));
}
/* only clip where the snapshot ends before the actual map does */
static float bound_pan(float target,float actor,float half,int start,int tiles,int room){
    float low=start>0?fminf_(0.f,start*16.f+half-actor):-32.f;
    float high=start+tiles<room?fmaxf_(0.f,(start+tiles)*16.f-half-actor):32.f;
    return target<low?low:target>high?high:target;
}
static void replica_pan(const u8 *hero,float w,float h,float scale){
    const u8 *f=S.shown;u32 now=ms();i32 room=hero[12];
    if(S.pan_room!=room||S.pan_epoch!=U32(f,0)||f[16]||!(msettings()&2)){S.pan_room=room;S.pan_epoch=U32(f,0);S.pan_time=now;S.pan_x=S.pan_y=0;}
    float x,y,gx=0,gy=0;
    if(!f[16]&&(msettings()&2)&&S.env.m_pointer&&S.env.m_pointer(&x,&y)){gx=32.f*S.env.m_edge(x,w);gy=32.f*S.env.m_edge(y,h);}
    u32 dt=now-S.pan_time;if(dt>64)dt=64;
    float ease=1.f-(float)exp(-(double)dt/85.0);S.pan_time=now;
    S.pan_x=bound_pan(S.pan_x+(gx-S.pan_x)*ease,I16(hero,6)*.25f,w*.5f/scale,I16(f,8),COLS,U16(f,17));
    S.pan_y=bound_pan(S.pan_y+(gy-S.pan_y)*ease,I16(hero,8)*.25f,h*.5f/scale,I16(f,10),ROWS,U16(f,19));
}
int wv_pointer_angle(void){
    float x,y;
    if(!(msettings()&1)||!S.env.m_pointer||!S.env.m_pointer(&x,&y))return 0;
    float w=screen_w(),h=screen_h(),scale=replica_scale(w,h);
    float dx=(x-w*.5f)/scale+S.pan_x,dy=(y-h*.5f)/scale+S.pan_y;
    if(dx*dx+dy*dy<4.f)return 0;
    int tenths=(int)rnd(FN(0x41d4e0,float,float,float)(dx,dy)*10.f);
    return 1+((tenths%3600)+3600)%3600;
}
/* a guest's own car menu (mission-tick.js fills it) */
static void draw_car_menu(float w,float h){
    u8 *m=S.env.car_menu;if(!m||!I32(m,0))return;
    i32 sel=I32(m,4);if(sel<0||sel>3)return;
    const char *label=*(const char**)(m+S.env.car_label+4*sel);if(!label)return;
    char t[64];int n=0;t[n++]=(char)0x8e;t[n++]=' ';for(const char *c=label;*c&&n<58;c++)t[n++]=*c;t[n++]=' ';t[n++]=(char)0x8b;t[n]=0;
    float native=native_scale();u8 keep[96];mcpy(keep,(void*)0x4d10c0,96);
    set_position(w*.5f,h-20.f*native,native);text(t,1);
    mcpy((void*)0x4d10c0,keep,96);
}
/* the mission clock, top left, as the game draws it (0x44c020): h:mm A/P, minutes in fives, " L<day>" */
static void guest_clock(void){
    i32 secs=I32(0x9e20fc,0);if(secs<=0||I32(0xa1164c,0)||I32(0x9d6394,0))return;
    i32 hours=secs/3600,h24=hours%24,h12=hours%12;if(!h12)h12=12;i32 minute=(secs/60)%60/5*5;
    char t[32];int n=fmt(t,32,"%d:%02d%s",h12,minute,h24>11?"P":"A");
    i32 day=I32(0x9d62b8,0);if(day&&n>0&&n<24)fmt(t+n,32-n," L%d",day);
    u8 colon=(I32(0x7cba40,0)&0x40)?0xc1:0xcd;
    for(char *c=t;*c;c++){u8 v=(u8)*c;*c=(char)(v==' '?0xc1:v=='A'?0xce:v=='P'?0xcf:v=='L'?0xd6:v==':'?colon:(u8)(v-0x6d));}
    float native=native_scale();u8 keep[96];mcpy(keep,(void*)0x4d10c0,96);
    set_position(0,0,native);
    float width=FN(0x4039f0,float,void*,const char*)((void*)0xa3fb04,t);
    FN(0x409c70,void,double,double)((double)((float)(int)width/native)*.5+8.,11.);
    FN(0x409d20,void,float,float,float,float)(.6f,.2f,.2f,1.f);text(t,1);
    /* the glow: two additive passes, a little smaller and then larger, dimmed (flickering) */
    i32 mode=I32(0x86db24,0);FN(0x474a70,void,int)(1);
    float k=.25f+.05f*(float)cos((float)(ms()%1000)*.00628f-1.5707963f);
    FN(0x409d20,void,float,float,float,float)(.6f*k,.2f*k,.2f*k,1.f);
    *(double*)0x4d10d8*=.9;*(double*)0x4d10e0*=.9;text(t,1);
    *(double*)0x4d10d8/=.8571428344363258;*(double*)0x4d10e0/=.8571428344363258;text(t,1);
    FN(0x474a70,void,int)(mode);
    mcpy((void*)0x4d10c0,keep,96);
}
static int light_apply(float x,float y){
    u8 *l=S.env.light;if(!l||!l[0xb0])return 0;
    mcpy((void*)0x9d62b0,l,0xb0);F32(0xa10340,0)=x;F32(0xa10344,0)=y;return 1;
}
static void light_tile(float x,float y){FN(0x44acb0,void,float,float)(x,y);FN(0x449c70,void,void)();}
/* the host's world, drawn by the game's own mission renderer, camera on our survivor */
static int native_view(const u8 *hero,float w,float h){
    float x,y;int map;int hid=U16(hero,0);
    if(!survivor(hid,&x,&y,&map))return 0; /* (until the world arrives: the sketch) */
    gwrite();smooth();
    if(hid>0&&hid<TC){
        u8 *ht=(u8*)(THINGS+hid*TB);float sx=F32(ht,0x2c),sy=F32(ht,0x30);
        if(U16(ht,0)&&finitef(sx)&&finitef(sy)&&(sx!=0||sy!=0)){x=sx;y=sy;}
        if(U16(ht,0x54)&&(S.g_cam[0]!=0||S.g_cam[1]!=0)){x=S.g_cam[0];y=S.g_cam[1];} /* (in the car: the host's camera) */
    }
    particles_frame();fade();
    u8 turtle[96];mcpy(turtle,(void*)0x4d10c0,96);
    float scale=native_scale();
    replica_pan(hero,w,h,scale);
    light_apply(x,y);
    I32(0x9d6294,0)=map;F32(0xa10340,0)=x+S.pan_x;F32(0xa10344,0)=y+S.pan_y;
    i32 keep_follow=I32(0x9e223c,0);u32 keep_slot=U32(0x9e20e8,0);
    if(hid>0&&hid<TC){I32(0x9e223c,0)=0;U32(0x9e20e8,0)=THINGS+hid*TB;}
    i32 keep_state=I32(0x4d1038,0);I32(0x4d1038,0)=0x4d1400;
    FN(0x44bc20,void,void)();
    I32(0x4d1038,0)=keep_state;I32(0x9e223c,0)=keep_follow;U32(0x9e20e8,0)=keep_slot;
    guest_clock();draw_car_menu(w,h);
    if(S.shown[16])spectator_hud(S.env.hud_paused);
    mcpy((void*)0x4d10c0,turtle,96);FN(0x47c7d0,void,void)();
    u32 now=ms();
    if(now-S.said_draw>10000){S.said_draw=now;char t[160];
        fmt(t,160,"world: drawing the host's world natively (map %d at %d,%d), %u particles",map,(int)x,(int)y,S.g_particles);drt_log(t);}
    return 1;
}
/* before the world arrives: the replica's tiles and actors */
static void sketch(const u8 *s,const u8 *hero,float w,float h){
    float scale=replica_scale(w,h);
    replica_pan(hero,w,h,scale);
    i32 left=I16(s,8),top=I16(s,10);
    float hx=I16(hero,6)*.25f,hy=I16(hero,8)*.25f;
    float ox=w*.5f-(hx+S.pan_x)*scale,oy=h*.5f-(hy+S.pan_y)*scale;
    u8 turtle[96];mcpy(turtle,(void*)0x4d10c0,96);
    float span=16.f*scale;
    i32 x0=clampi((i32)floor(-ox/span)-left-2,0,COLS),x1=clampi((i32)ceil((w-ox)/span)-left+2,0,COLS);
    i32 y0=clampi((i32)floor(-oy/span)-top-2,0,ROWS),y1=clampi((i32)ceil((h-oy)/span)-top+2,0,ROWS);
    int lit=light_apply(hx,hy);
    u32 count=U16(s,12),epoch=U32(s,0);
    for(int layer=0;layer<5;layer++){
        for(i32 y=y0;y<y1;y++)for(i32 x=x0;x<x1;x++){
            u32 id=U16(s+SCENE_TILES+y*ROW_B,5+(x*5+layer)*2);if(!id)continue;
            /* whole-pixel tile edges: each tile fills exactly from its edge to its neighbour's */
            float l=rnd(ox+(x+left)*16*scale),r=rnd(ox+(x+left+1)*16*scale);
            float t=rnd(oy+(y+top)*16*scale),b=rnd(oy+(y+top+1)*16*scale);
            set_position((l+r)*.5f,(t+b)*.5f,scale);
            FN(0x409d00,void,double)((r-l)/16.);FN(0x409d10,void,double)((b-t)/16.);
            if(lit)light_tile((float)((x+left)*16+8),(float)((y+top)*16+8));
            draw_sprite((int)id,0);
        }
        if(layer!=3)continue;
        for(u32 i=0;i<count;i++){
            const u8 *a=s+SCENE_ACTORS+i*ACTOR_B;if(a[12]!=hero[12])continue;
            float ax=I16(a,6)*.25f,ay=I16(a,8)*.25f,az=I16(a,10)*.25f;u32 aid=U16(a,0),kind=a[13],seat=a[14];
            set_position(ox+ax*scale,oy+(ay-az)*scale,scale);
            if(kind==3){if(lit)light_tile(ax,ay);draw_sprite(U16(a,16),a[15]);continue;}
            /* only local renderer inputs: never the host's native structures */
            u8 model[0x304];mset(model,0,sizeof model);
            U16(model,0)=601;model[8]=a[15];model[0x152]=a[19];
            if(kind==2){
                U16(model,0x14c)=U16(a,16);model[0x14e]=a[18];model[0x153]=a[19];
                model[0x23a]=a[20];FN(0x4c17f0,void,void*,int)(model,0);
            }else{
                const u8 *res=S.env.residents?S.env.residents+aid*S.env.resident_bytes:NULL;
                int res_ok=res&&U32(res,0)==epoch&&U32(res,4)==U32(a,2);
                if(kind==4&&!a[18]&&!res_ok){ /* an NPC whose look hasn't arrived would draw as a blank */
                    u32 now=ms();if(now-S.said_npc>10000){S.said_npc=now;drt_log("guest: an NPC's look hasn't arrived; not drawing it yet");}
                    continue;
                }
                u8 *ch=FN(0x428ae0,u8*,int)(255);
                u8 original[0x2e0];mcpy(original,ch,0x2e0);mset(ch,0,0x2e0);
                if(a[18]){U16(ch,0x96)=a[18];U16(ch,0xbc)=U16(a,16);}
                else if(S.env.c_apply){
                    if(kind==4){if(res_ok)S.env.c_apply(ch,res+S.env.look_offset,0);}
                    else if(seat<4){
                        const u8 *look=S.env.appearance?S.env.appearance+seat*CHAR_B:NULL;
                        if(!look||!look[0])look=S.env.seats?S.env.seats+seat*S.env.seat_bytes+S.env.character_offset:NULL;
                        if(look)S.env.c_apply(ch,look,0);
                    }
                }
                for(int off=268;off<=280;off+=4)F32(ch,off)=1;
                I32(model,0x148)=255;model[0x23a]=11;
                FN(0x461a10,void,void*,int)(model,0);mcpy(ch,original,0x2e0);
            }
        }
    }
    if(s[16])spectator_hud(S.env.hud_paused);
    mcpy((void*)0x4d10c0,turtle,96);FN(0x47c7d0,void,void)();
}
/* the guest's game state's draw (the state table JS made: +8) */
void wv_render(void){
    /* a native mission updates global_scale through main_update_with_buttons; the guest's own state must
       service live window resizes too */
    FN(0x472330,int,void)();
    /* the replica owns its whole viewport */
    glPushAttrib(0x4000|0x80000);glDisable(0x0c11);glClearColor(0,0,0,1);glClear(0x4000);glPopAttrib();
    const u8 *s=S.shown;if(!U32(s,4))return;
    const u8 *hero=NULL;u32 n=U16(s,12);
    for(u32 i=0;i<n;i++){const u8 *a=s+SCENE_ACTORS+i*ACTOR_B;if(a[13]==1&&a[14]==s[15])hero=a;}
    if(!hero)return;
    float w=screen_w(),h=screen_h();
    if(native_view(hero,w,h))return;
    sketch(s,hero,w,h);
}
`;

// the Env fields in order (SOURCE typedef Env), each 4 bytes
const ENV = ['hosting', 'light', 'textLevel', 'residents', 'residentBytes', 'lookOffset', 'appearance', 'seats', 'seatBytes',
    'characterOffset', 'carMenu', 'carLabel', 'mSettings', 'mPointer', 'mEdge', 'cValid', 'cDescribe', 'cApply',
    'seat', 'hudPaused', 'spectatorShow', 'noSmooth'];
const ENV_BYTES = 4 * ENV.length, SPECT_ORIG = ENV_BYTES;
// the native screens whose draw gets the spectator HUD (their state record's +8)
const SPECTATOR_SCREENS = [0x4d1400, 0x4d1364, 0x4d1374, 0x4d1354, 0x4d1344, 0x4d147c, 0x4d145c];
const STATE_BYTES = 6 * 1024 * 1024; // (WV is ~3.3 MB; checked against wv_size)

class WorldView {
    constructor(core) {
        this.core = core;
        const k32 = Process.getModuleByName('kernel32.dll'), crt = Process.getModuleByName('msvcrt.dll'), gl = Process.getModuleByName('opengl32.dll');
        const steam = core.steam.exports; // the Steam layer's sends and questions (steam.js), as NativeCallbacks
        this.state = Memory.alloc(STATE_BYTES);
        this.stateCell = Memory.alloc(4); this.stateCell.writePointer(this.state);
        this.cm = new CModule(SOURCE, {
            mcpy: crt.getExportByName('memcpy'), mset: crt.getExportByName('memset'), mcmp: crt.getExportByName('memcmp'),
            fmt: crt.getExportByName('_snprintf'), cos: crt.getExportByName('cos'), exp: crt.getExportByName('exp'),
            floor: crt.getExportByName('floor'), ceil: crt.getExportByName('ceil'),
            GetTickCount: k32.getExportByName('GetTickCount'), GetProcessHeap: k32.getExportByName('GetProcessHeap'),
            HeapAlloc: k32.getExportByName('HeapAlloc'), HeapFree: k32.getExportByName('HeapFree'),
            glPushAttrib: gl.getExportByName('glPushAttrib'), glPopAttrib: gl.getExportByName('glPopAttrib'),
            glDisable: gl.getExportByName('glDisable'), glClearColor: gl.getExportByName('glClearColor'), glClear: gl.getExportByName('glClear'),
            drt_broadcast: steam.broadcast, drt_log: core.logCallback,
            drt_pending_reliable: steam.pendingReliable, drt_ready_guests: steam.readyGuests,
            stp: this.stateCell,
        });
        const f = (name, r, a) => new NativeFunction(this.cm[name], r, a, 'mscdecl');
        const size = f('wv_size', 'int', [])();
        if (size > STATE_BYTES) throw new Error(`world view state is ${size} bytes, more than the ${STATE_BYTES} allocated`);
        this.c = {
            host: f('wv_host', 'void', ['uint32']), reset: f('wv_reset', 'void', []), receive: f('wv_receive', 'int', ['pointer']),
            begin: f('wv_replica_begin', 'int', ['pointer', 'uint32']), tile: f('wv_replica_tile', 'int', ['pointer', 'int']),
            actors: f('wv_replica_actors', 'int', ['pointer', 'int']), hero: f('wv_hero', 'int', []), things: f('wv_guest_things', 'pointer', []),
            angle: f('wv_pointer_angle', 'int', []), shown: f('wv_shown', 'pointer', []),
        };
        this.sprites = new NativeFunction(ptr(0x406960), 'int', [], 'mscdecl');
        this.c.reset(); // (the defaults: glide interval, no pan room)
        log.info(`world view: state ${this.state} (${size} of ${STATE_BYTES} bytes), code ${this.cm.wv_receive}, render ${this.cm.wv_render}`);
        this.shownPtr = this.c.shown();
        // the guest's game state: four slots, the game calls +8 to draw it
        this.guestState = Memory.alloc(16);
        this.guestState.add(8).writePointer(this.cm.wv_render);
        // the core: the guest state, World packets and clearing the view go straight to the C here
        core.viewClaim(this.guestState, this.cm.wv_receive, this.cm.wv_reset, this.shownPtr);
        // what the core used to answer natively (the replica, the world, the mouse angle)
        core.replica = (op, body) => (op === 0 ? this.c.begin(body, this.seatUnsigned()) : op === 1 ? this.c.tile(body, this.sprites()) : op === 2 ? this.c.actors(body, this.sprites()) : 0);
        core.replicaHeader = out => out.writeByteArray(this.shownPtr.readByteArray(29));
        core.replicaHero = () => this.c.hero();
        core.worldHost = epoch => this.c.host(epoch);
        core.worldGuestThings = () => this.c.things();
        core.pointerAngle = () => this.c.angle();
        this.env = name => this.state.add(4 * ENV.indexOf(name));
    }

    fail(e) {
        if (this.failed) return;
        this.failed = true;
        log.error('world view failed', e);
    }
    seatUnsigned() { return this.core.localSlot() >>> 0; }
    bind() {}
    begin() {
        const core = this.core, env = this.env, M = core.mission(), P = core.party(), T = core.missionTickState();
        env('hosting').writePointer(core.hostingFlag());
        env('light').writePointer(core.modules.Sync ? core.modules.Sync.lightBlock : NULL);
        env('textLevel').writePointer(core.textLevel());
        env('residents').writePointer(M.residents); env('residentBytes').writeS32(M.residentBytes); env('lookOffset').writeS32(M.lookOffset);
        env('appearance').writePointer(M.appearance);
        env('seats').writePointer(P.seats); env('seatBytes').writeS32(P.seatBytes); env('characterOffset').writeS32(P.characterOffset);
        env('carMenu').writePointer(T.carMenu); env('carLabel').writeS32(T.label);
        const mouse = core.modules.Mouse && core.modules.Mouse.cm;
        if (mouse) { env('mSettings').writePointer(mouse.mouse_settings); env('mPointer').writePointer(mouse.mouse_pointer); env('mEdge').writePointer(mouse.mouse_edge_amount); }
        const chars = core.modules.Characters;
        if (chars) { env('cValid').writePointer(chars.callbacks[0]); env('cDescribe').writePointer(chars.callbacks[1]); env('cApply').writePointer(chars.callbacks[2]); }
        env('noSmooth').writeS32(require('../win32').getEnv('DRTC_TEST_NO_SMOOTH') ? 1 : 0);
        this.run = core.runState(); this.more = core.missionMore(); this.panelView = core.panel().view;
        this.installSpectator();
    }
    // the spectator HUD over the game's own screens: their draw slots point at the C wrappers
    installSpectator() {
        const orig = this.state.add(SPECT_ORIG);
        SPECTATOR_SCREENS.forEach((screen, i) => {
            const slot = ptr(screen + 8), original = slot.readPointer();
            orig.add(4 * i).writePointer(original);
            if (original.isNull()) return;
            const range = Process.findRangeByAddress(slot), was = range ? range.protection : 'rw-';
            Memory.protect(slot, 4, 'rw-');
            slot.writePointer(this.cm[`wv_spect${i}`]);
            Memory.protect(slot, 4, was); // (as it was: step 33)
        });
    }
    // every frame: what the drawing needs to know about the run
    tick() {
        const core = this.core, env = this.env;
        const seat = core.localSlot(), lobby = core.lobby(), runEnding = this.run.runEnding.readU32();
        env('seat').writeS32(seat);
        // the mission panel frozen (MenuState deployed == opened) or a vote on screen
        const deployed = this.panelView.add(8).readU8(), opened = this.panelView.add(9).readU8();
        env('hudPaused').writeS32((deployed !== 0 && opened === deployed) || core.voteShowing() ? 1 : 0);
        let show = 0;
        if (!lobby.lobby.equals(0) && this.run.partyActive.readU8() && !runEnding && seat >= 0) {
            const mask = lobby.hosting ? core.livingSeats() : this.more.remoteLiving.readS32();
            show = mask >= 0 && !(mask & (1 << seat)) ? 1 : 0;
        }
        env('spectatorShow').writeS32(show);
    }
}

module.exports = { WorldView };
