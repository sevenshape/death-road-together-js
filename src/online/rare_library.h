// The rare library (the collection plus online-rares-v1.dat) is frida/src/modules/rare-library.js; these forward.
static struct{
    int(__cdecl *may_copy)(const Character*);int(__cdecl *size)();void(__cdecl *character)(int,Character*);
    int(__cdecl *receive)(const Character*);
}js_rare;
static bool may_copy_pick(const Character &look){return js_rare.may_copy&&js_rare.may_copy(&look)!=0;}
static int library_size(){return js_rare.size?js_rare.size():0;}
static Character library_character(int index){
    Character c{};if(js_rare.character)js_rare.character(index,&c);return c;
}
