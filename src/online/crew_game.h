// Included in the mission namespace. Road position, player seat and native
// character ID can each change independently during a campaign.
static Character crew_look(const CrewEntry &entry){
    Character look{};memcpy(&look,entry.look,sizeof(entry.look));return look;
}
static uint8_t *crew_body(int id){
    if(id<=0||id>255)return nullptr;
    auto c=FN(0x428ae0,uint8_t*,int)(id);
    int n=field(c,4);
    if(!n||n>Capacity)return nullptr;
    auto t=thing(n);
    return field(t,0)==n&&t[2]==1&&*(int*)(t+0x148)==id?t:nullptr;
}
// The crew is frida/src/modules/crew.js (read / publish / receive); these forward. crew_body stays until step 36.
static struct {void (__cdecl *read)(int slot,CrewEntry *out);void (__cdecl *publish)();int (__cdecl *receive)(const CrewEntry *v);} js_crew;
static CrewEntry read_crew(int slot){
    CrewEntry e{};e.slot=uint8_t(slot);if(js_crew.read)js_crew.read(slot,&e);return e;
}
static void publish_crew(){if(js_crew.publish)js_crew.publish();}
static bool receive_crew(const CrewEntry &v){return js_crew.receive&&js_crew.receive(&v)!=0;}
