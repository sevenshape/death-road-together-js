'use strict';
// UTF-8 text on screen (Chinese, Japanese, Cyrillic, accented Latin: the Basic Multilingual Plane), ported from
// dr2c-mod-loader (https://github.com/sevenshape/dr2c-mod-loader, index.js at e476cad, the UTF-8 code merged in
// 7833407: its Windows path, the "native Unicode remap", its font atlas and its wrap_text_ex / text_w handling;
// the font: Fusion Pixel Font by TakWolf, https://github.com/TakWolf/fusion-pixel-font). The game's font has only
// single-byte glyphs; this draws the others from a second font:
//  - the font: overlay\unicode-font.png beside the game copy (Online Mod\overlay; Fusion Pixel Font 12 px,
//    SIL OFL 1.1, unicode-font.LICENSE.txt), 256 x 256 cells of 14 px (12 px glyphs with a 1 px edge), code point
//    cp at cell (cp & 255, cp >> 8). It goes in atlas 15 (the game uses 0-14 at most) as one sprite, loaded
//    right after the game's first atlas upload in load_gfx (the GL context is current there);
//  - the drawing (glyphs_batch_plot_ex, every string the game draws, in C): for a string with multi-byte
//    characters, each distinct one borrows a single-byte glyph the string doesn't use (A-Z, a-z, 0-9, then
//    the other printable ones), whose 32-byte sprite record is pointed at the character's cell in the font
//    for this one call; the string is drawn with those bytes, and the records are put back. Borrowed glyphs
//    are drawn at 2/3 (12 px cells as 8 px: sprite_batch_plot, in C) and advance 8, or 5 for the half-width
//    ones (below U+1100, and the halfwidth katakana: the mod loader used 8 for all, which spaced Latin and
//    Cyrillic out). Both atlases are drawn right after the string, so later panels still cover it. 4-byte characters
//    (outside the plane, e.g. emoji) are drawn as '?'. The private-use characters (the game's colour, flash
//    and bounce codes) pass through as they are.
//  - the widths, so text is centred and wrapped by what is drawn: text_w (the game's main font), the width of
//    a string in a given font (0x4039f0, scaled) and wrap_text_ex (one line of wrapped text: breaks at spaces
//    and before any multi-byte character, never inside one) count a multi-byte character by its advance, as
//    drawn (the mod loader measured them by two stand-in glyphs).
//    Strings without multi-byte characters go to the game's own functions unchanged.
//  - a count that ends inside a character (a caller that counts each byte, as the feature pack's button
//    labels did) is drawn up to that character; main-menu.js measures a character by its advance
//    (utf8.js: font.ready, advance, charAt), so a label is cut, and scrolls, between characters.
// Off: DRT_NATIVE_MODULES=UnicodeText. A missing font leaves the game's drawing as it is (logged).

const log = require('../log');
const utf8 = require('../utf8');
const win = () => require('../win32');

const A = {
    glyphsPlot: 0x403630, spritePlot: 0x406460, spriteDraw: 0x406690, spriteGet: 0x406930, spriteCount: 0x406960,
    atlasGet: 0x401480, atlasUpload: 0x401540, atlasTexture: 0x4018a0, atlasFreeImage: 0x402790, atlasLoadSheet: 0x402610,
    loadGfx: 0x472bf0, wrapText: 0x4762c0, textW: 0x47a6b0, textWidth: 0x4039f0, turtle: 0x4d10c0, mainFont: 0xa3fb04,
};
// the first bytes of each function this replaces (the stock exe; drmod.js's jmp at glyphs_batch_plot_ex)
const EXPECT = { spritePlot: '5557b918000000', wrapText: '5557565383ec4c', textW: '5383ec288b5c24', textWidth: '57565383ec208b' };
const FONT_ATLAS = 15, CELL = 12, PAD = 1, STRIDE = CELL + 2 * PAD, SHEET = STRIDE * 256, FULL = utf8.advance(0x4e00), HALF = utf8.advance(0x41);

const C_SOURCE = `
typedef int (*glyphs_plot_t)(void *, const unsigned char *, int, int, int);
typedef void (*sprite_plot_t)(void *, int, int);
typedef int (*text_w_t)(const unsigned char *);
typedef float (*text_width_t)(void *, const unsigned char *);
typedef unsigned char *(*wrap_t)(unsigned char **, void *, int, int);
extern void *original_glyphs;
extern void *original_sprite;
extern void *original_text_w;
extern void *original_text_width;
extern void *original_wrap;
extern void *unifont;
extern int unifont_x;
extern int unifont_y;
extern void *main_atlas;
extern void *font_atlas;
extern void *active_base;
extern int active_count;
extern int in_glyph_call;
extern unsigned char active_slots[];
extern unsigned char output[];
extern unsigned char saved[];
extern int saved_slots[];
extern unsigned char wrap_buf[];
extern unsigned char main_font[];
extern char turtle[];
extern void sprite_batch_draw(void *);
extern void *sprite_get(short);

#define CELL ${CELL}
#define PAD ${PAD}
#define STRIDE ${STRIDE}
#define FULL ${FULL}
#define HALF ${HALF}

/* a character's advance: half-width ones (below U+1100: Latin, Greek, Cyrillic...; the halfwidth katakana) take
   the left of their cell */
static int advance_of(unsigned int cp) { return cp < 0x1100 || (cp >= 0xff61 && cp <= 0xffdc) ? HALF : FULL; }
#define SPRITE 32
#define WRAP_SIZE 256
#define BIG 0x7fffffff

/* one character at text[at]: its length; *kind 0 = bytes the game draws as they are (one byte, an invalid
   sequence's first byte, or a private-use code), 1 = a character of the plane (*cp), 2 = beyond it ('?') */
static int utf8_char(const unsigned char *t, int len, int at, unsigned int *cp, int *kind) {
    unsigned char b0 = t[at];
    *cp = b0; *kind = 0;
    if (b0 >= 0xc2 && b0 < 0xe0 && at + 1 < len) {
        unsigned char b1 = t[at + 1];
        if ((b1 & 0xc0) == 0x80) { *cp = ((unsigned int)(b0 & 0x1f) << 6) | (b1 & 0x3f); *kind = 1; return 2; }
    } else if (b0 >= 0xe0 && b0 < 0xf0 && at + 2 < len) {
        unsigned char b1 = t[at + 1], b2 = t[at + 2];
        if ((b1 & 0xc0) == 0x80 && (b2 & 0xc0) == 0x80 && !(b0 == 0xe0 && b1 < 0xa0) && !(b0 == 0xed && b1 >= 0xa0)) {
            *cp = ((unsigned int)(b0 & 0x0f) << 12) | ((unsigned int)(b1 & 0x3f) << 6) | (b2 & 0x3f);
            *kind = (*cp >= 0xe000 && *cp <= 0xf8ff) ? 0 : 1;
            return 3;
        }
    } else if (b0 >= 0xf0 && b0 < 0xf5 && at + 3 < len) {
        unsigned char b1 = t[at + 1], b2 = t[at + 2], b3 = t[at + 3];
        if ((b1 & 0xc0) == 0x80 && (b2 & 0xc0) == 0x80 && (b3 & 0xc0) == 0x80 &&
            !(b0 == 0xf0 && b1 < 0x90) && !(b0 == 0xf4 && b1 >= 0x90)) { *kind = 2; return 4; }
    }
    return 1;
}

/* len cut inside a character (a caller that counts each byte's width, as the feature pack's button labels):
   the count before that character, else len */
static int whole_chars(const unsigned char *t, int len) {
    unsigned int cp; int kind, end, n, lead = len - 1;
    while (lead > 0 && lead > len - 3 && (t[lead] & 0xc0) == 0x80) lead--;
    if (lead < 0 || t[lead] < 0xc2) return len;
    for (end = len; end < lead + 4 && t[end]; end++) {}
    n = utf8_char(t, end, lead, &cp, &kind);
    return (n > 1 && lead + n > len) ? lead : len;
}

/* a single byte's width in a font (glyph_w, unscaled) */
static int byte_width(void *glyphs, void *font, unsigned char b) {
    int index = (int)b - *(int *)((char *)glyphs + 4);
    if (font == 0 || index < 0 || index >= *(int *)((char *)glyphs + 8)) return 0;
    return *(short *)((char *)font + index * SPRITE + 12);
}

/* any multi-byte character of the plane or beyond it in the first len bytes (BIG: up to the end) */
static int has_wide(const unsigned char *t, int len) {
    int at = 0;
    while (at < len && t[at]) {
        unsigned int cp; int kind, n;
        if (t[at] < 0x80) { at++; continue; }
        n = utf8_char(t, len, at, &cp, &kind);
        if (kind) return 1;
        at += n;
    }
    return 0;
}

/* a string's width in a font, as drawn: multi-byte characters their advance, '?' for those beyond the plane */
static int string_width(void *glyphs, const unsigned char *t, int len) {
    void *font = sprite_get((short)(*(unsigned int *)glyphs & 0x3fff));
    int at = 0, w = 0;
    while (at < len && t[at]) {
        unsigned int cp; int kind, n = utf8_char(t, len, at, &cp, &kind), k;
        if (kind == 1) w += advance_of(cp);
        else if (kind == 2) w += byte_width(glyphs, font, '?');
        else for (k = 0; k < n; k++) w += byte_width(glyphs, font, t[at + k]);
        at += n;
    }
    return w;
}

static int take_candidate(unsigned char used[], int first, int count) {
    int ranges[8] = { 65, 90, 97, 122, 48, 57, 32, 126 };
    int r, byte, index;
    for (r = 0; r < 8; r += 2)
        for (byte = ranges[r]; byte <= ranges[r + 1]; byte++) {
            index = byte - first;
            if (index >= 0 && index < count && !used[byte]) { used[byte] = 1; return byte; }
        }
    return -1;
}

void sprite_plot(void *sprite, int flip, int batch) {
    sprite_plot_t original = (sprite_plot_t)original_sprite;
    if (active_base != 0) {
        int offset = (int)((char *)sprite - (char *)active_base);
        if (offset >= 0 && offset % SPRITE == 0) {
            int slot = offset / SPRITE;
            if (slot < active_count && active_slots[slot]) {
                double *sx = (double *)(turtle + 0x18), *sy = (double *)(turtle + 0x20);
                double x = *sx, y = *sy;
                *sx = x * (2.0 / 3.0); *sy = y * (2.0 / 3.0);
                original(sprite, flip, batch);
                *sx = x; *sy = y;
                return;
            }
        }
    }
    original(sprite, flip, batch);
}

int glyphs_plot(void *glyphs, const unsigned char *text, int byte_count, int alignment, int batch) {
    glyphs_plot_t original = (glyphs_plot_t)original_glyphs;
    unsigned char used[256], mapped[256], patched[256];
    unsigned int codepoints[256];
    int unique = 0, saved_count = 0, first, count, at, out = 0, i, wide = 0;
    void *font;
    if (glyphs == 0 || text == 0 || byte_count <= 0 || byte_count > 4096 || in_glyph_call || unifont == 0)
        return original(glyphs, text, byte_count, alignment, batch);
    first = *(int *)((char *)glyphs + 4);
    count = *(int *)((char *)glyphs + 8);
    if (first < -128 || first > 255 || count <= 0 || count > 256)
        return original(glyphs, text, byte_count, alignment, batch);
    byte_count = whole_chars(text, byte_count);
    if (byte_count == 0) return 0;
    for (i = 0; i < 256; i++) { used[i] = 0; patched[i] = 0; }
    for (at = 0; at < byte_count;) {
        unsigned int cp; int kind, n = utf8_char(text, byte_count, at, &cp, &kind);
        if (kind == 0 && n == 1) used[text[at]] = 1;
        else if (kind == 2) { used['?'] = 1; wide = 1; }
        else if (kind == 1) {
            int known = 0;
            wide = 1;
            for (i = 0; i < unique; i++) if (codepoints[i] == cp) { known = 1; break; }
            if (!known) {
                if (unique >= 256) return original(glyphs, text, byte_count, alignment, batch);
                codepoints[unique++] = cp;
            }
        }
        at += n;
    }
    if (!wide) return original(glyphs, text, byte_count, alignment, batch);
    for (i = 0; i < unique; i++) {
        int candidate = take_candidate(used, first, count);
        if (candidate < 0) return original(glyphs, text, byte_count, alignment, batch);
        mapped[i] = (unsigned char)candidate;
    }
    font = sprite_get((short)(*(unsigned int *)glyphs & 0x3fff));
    if (font == 0) return original(glyphs, text, byte_count, alignment, batch);
    active_base = font;
    active_count = count;
    for (i = 0; i < 256; i++) active_slots[i] = 0;
    for (at = 0; at < byte_count;) {
        unsigned int cp; int kind, n = utf8_char(text, byte_count, at, &cp, &kind), k;
        if (kind == 0) for (k = 0; k < n; k++) output[out++] = text[at + k];
        else if (kind == 2) output[out++] = '?';
        else {
            int slot = -1;
            for (i = 0; i < unique; i++) if (codepoints[i] == cp) { slot = (int)mapped[i] - first; output[out++] = mapped[i]; break; }
            if (slot >= 0 && !patched[slot]) {
                unsigned char *target = (unsigned char *)font + slot * SPRITE;
                for (k = 0; k < SPRITE; k++) { saved[saved_count * SPRITE + k] = target[k]; target[k] = ((unsigned char *)unifont)[k]; }
                saved_slots[saved_count++] = slot;
                patched[slot] = 1;
                active_slots[slot] = 1;
                *(unsigned short *)(target + 0) = (unsigned short)(unifont_x + PAD + STRIDE * (cp & 255));
                *(unsigned short *)(target + 2) = (unsigned short)(unifont_y + PAD + STRIDE * ((cp >> 8) & 255));
                *(unsigned short *)(target + 4) = CELL;
                *(unsigned short *)(target + 6) = CELL;
                *(short *)(target + 12) = (short)advance_of(cp);
            }
        }
        at += n;
    }
    output[out] = 0;
    in_glyph_call = 1;
    original(glyphs, output, out, alignment, batch);
    /* both textures now, in drawing order, before later panels can cover this string */
    if (main_atlas != 0 && font_atlas != 0) { sprite_batch_draw(main_atlas); sprite_batch_draw(font_atlas); }
    in_glyph_call = 0;
    for (i = 0; i < saved_count; i++) {
        unsigned char *target = (unsigned char *)font + saved_slots[i] * SPRITE;
        int k;
        for (k = 0; k < SPRITE; k++) target[k] = saved[i * SPRITE + k];
    }
    for (i = 0; i < 256; i++) active_slots[i] = 0;
    active_base = 0;
    active_count = 0;
    return byte_count;
}

/* text_w: the width of a string in the game's main font (unscaled, int) */
int text_w(const unsigned char *text) {
    if (text == 0 || unifont == 0 || !has_wide(text, BIG)) return ((text_w_t)original_text_w)(text);
    return string_width(main_font, text, BIG);
}

/* the width of a string in a font, scaled by the turtle (float) */
float text_width(void *glyphs, const unsigned char *text) {
    if (glyphs == 0 || text == 0 || unifont == 0 || !has_wide(text, BIG)) return ((text_width_t)original_text_width)(glyphs, text);
    return (float)(string_width(glyphs, text, BIG) * *(double *)(turtle + 0x18));
}

static int wrap_space(unsigned char b) { return b == 0x20 || b == 0x09 || b == 0x0b || b == 0x0c; }

/* wrap_text_ex: the next line of *cursor that fits in width (in the font's unscaled widths), advancing *cursor */
unsigned char *wrap_text(unsigned char **cursor, void *glyphs, int width, int keep_space) {
    unsigned char *src;
    void *font;
    int i = 0, acc = 0, brk = -1, line, consumed, k;
    if (cursor == 0 || *cursor == 0 || glyphs == 0 || unifont == 0 || !has_wide(*cursor, BIG))
        return ((wrap_t)original_wrap)(cursor, glyphs, width, keep_space);
    src = *cursor;
    if (keep_space == 0) while (wrap_space(*src)) src++;
    font = sprite_get((short)(*(unsigned int *)glyphs & 0x3fff));
    for (;;) {
        unsigned char b = src[i];
        unsigned int cp; int kind, n, w;
        if (b == 0) { line = i; consumed = i; break; }
        if (b == 0x0a || b == 0x0d) {
            line = i; consumed = i + 1;
            if (b == 0x0d && src[i + 1] == 0x0a) consumed = i + 2;
            break;
        }
        n = utf8_char(src, BIG, i, &cp, &kind);
        if (wrap_space(b)) brk = i;
        else if (kind && i > 0) brk = i;
        if (kind == 1) w = advance_of(cp);
        else if (kind == 2) w = byte_width(glyphs, font, '?');
        else for (w = 0, k = 0; k < n; k++) w += byte_width(glyphs, font, src[i + k]);
        acc += w;
        if (acc >= width || i + n > WRAP_SIZE - 1) {
            if (brk > 0) { line = brk; consumed = brk; }
            else if (i > 0) { line = i; consumed = i; }
            else { line = n; consumed = n; }
            break;
        }
        i += n;
    }
    for (k = 0; k < line; k++) wrap_buf[k] = src[k];
    wrap_buf[line] = 0;
    *cursor = src + consumed;
    return wrap_buf;
}
`;

class UnicodeText {
    constructor(core) {
        this.core = core;
        this.ready = false;
        this.failed = false;
        const fn = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
        this.g = {
            atlasGet: fn(A.atlasGet, 'pointer', ['int']), texture: fn(A.atlasTexture, 'pointer', ['pointer', 'int', 'int']),
            loadSheet: fn(A.atlasLoadSheet, 'int', ['pointer', 'int', 'int', 'int', 'int', 'int', 'pointer']),
            upload: fn(A.atlasUpload, 'int', ['pointer', 'int', 'int']), freeImage: fn(A.atlasFreeImage, 'void', ['int']),
            spriteCount: fn(A.spriteCount, 'int', []), spriteGet: fn(A.spriteGet, 'pointer', ['int16']),
        };
        this.path = this.fontPath();
        if (!this.path) { log.warn('unicode text: no overlay\\unicode-font.png beside the game; text stays single-byte'); return; }
        try { this.install(); } catch (e) { this.failed = true; log.error('unicode text: installing failed; text stays single-byte', e); }
    }

    fontPath() {
        const dir = this.core.gameDir || this.core.gameDirectory || '';
        for (const p of [`${dir}\\..\\overlay\\unicode-font.png`, `${dir}\\unicode-font.png`]) if (win().exists(p)) return win().fullPath(p);
        return '';
    }

    // the replaced functions must be the ones this was written for (the stock exe's; all or none)
    check() {
        const hex = a => Array.from(new Uint8Array(ptr(a).readByteArray(7)), b => b.toString(16).padStart(2, '0')).join('');
        for (const [name, bytes] of Object.entries(EXPECT)) if (hex(A[name]) !== bytes) return `${name} at ${ptr(A[name])} is ${hex(A[name])}`;
        const g = ptr(A.glyphsPlot), op = g.readU8();
        if (op !== 0xe9 && hex(A.glyphsPlot) !== '5557565331db81') return `glyphs_batch_plot_ex at ${g} is ${hex(A.glyphsPlot)}`;
        return '';
    }

    install() {
        const wrong = this.check();
        if (wrong) { log.warn(`unicode text: not the expected game code (${wrong}); text stays single-byte`); return; }
        const M = n => Memory.alloc(n);
        const s = this.state = {
            original_glyphs: M(4), original_sprite: M(4), original_text_w: M(4), original_text_width: M(4), original_wrap: M(4),
            unifont: M(4), unifont_x: M(4), unifont_y: M(4), main_atlas: M(4), font_atlas: M(4),
            active_base: M(4), active_count: M(4), in_glyph_call: M(4), active_slots: M(256), output: M(4097),
            saved: M(256 * 32), saved_slots: M(256 * 4), wrap_buf: M(256),
        };
        this.cm = new CModule(C_SOURCE, {
            ...s, main_font: ptr(A.mainFont), turtle: ptr(A.turtle), sprite_batch_draw: ptr(A.spriteDraw), sprite_get: ptr(A.spriteGet),
        });
        const replaced = [];
        try {
            for (const [at, name, slot] of [[A.spritePlot, 'sprite_plot', 'original_sprite'], [A.glyphsPlot, 'glyphs_plot', 'original_glyphs'],
                [A.textW, 'text_w', 'original_text_w'], [A.textWidth, 'text_width', 'original_text_width'], [A.wrapText, 'wrap_text', 'original_wrap']]) {
                s[slot].writePointer(Interceptor.replaceFast(ptr(at), this.cm[name]));
                replaced.push(at);
            }
        } catch (e) {
            for (const at of replaced) Interceptor.revert(ptr(at));
            throw e;
        } finally { Interceptor.flush(); }

        // the font, right after load_gfx's first atlas upload (each load_gfx: it may build the atlases again)
        const self = this;
        this.inLoadGfx = false;
        Interceptor.attach(ptr(A.loadGfx), {
            onEnter() { self.inLoadGfx = true; self.ready = utf8.font.ready = false; s.unifont.writePointer(NULL); },
            onLeave() { self.inLoadGfx = false; if (!self.ready) self.loadFont('after load_gfx'); },
        });
        Interceptor.attach(ptr(A.atlasUpload), {
            onEnter(args) { this.mine = self.inLoadGfx && !self.ready && !self.loading && args[0].equals(self.g.atlasGet(0)); },
            onLeave(r) { if (this.mine && r.toInt32() !== 0) { self.inLoadGfx = false; self.loadFont('after the main atlas upload'); } },
        });
        log.info('unicode text: drawing, widths and wrapping in C; the font loads with the game\'s graphics');
    }

    // a narrow path for the game's file functions (the short form when the path isn't ASCII)
    narrowPath(p) {
        if (/^[\x20-\x7e]*$/.test(p)) return Memory.allocAnsiString(p);
        const k = Process.getModuleByName('kernel32.dll');
        const short = new NativeFunction(k.getExportByName('GetShortPathNameW'), 'uint32', ['pointer', 'pointer', 'uint32'], 'stdcall');
        const out = Memory.alloc(2048 * 2), n = short(Memory.allocUtf16String(p), out, 2048);
        const s = n > 0 && n < 2048 ? out.readUtf16String() : '';
        return Memory.allocAnsiString(s && /^[\x20-\x7e]*$/.test(s) ? s : p);
    }

    loadFont(when) {
        if (this.ready || this.loading) return;
        this.loading = true;
        try {
            const g = this.g, s = this.state, atlas = g.atlasGet(FONT_ATLAS);
            if (atlas.isNull()) { log.warn('unicode text: no atlas 15'); return; }
            if (g.texture(atlas, 4096, 4096).isNull()) { log.warn('unicode text: no image for the font atlas'); return; }
            const base = g.spriteCount();
            const added = g.loadSheet(atlas, 0, SHEET, SHEET, 0, 1, this.narrowPath(this.path));
            const uploaded = g.upload(atlas, 0, 3) || g.upload(atlas, 0, 2) || g.upload(atlas, 0, 0);
            g.freeImage(FONT_ATLAS);
            if (!uploaded || g.spriteCount() === base) { log.warn(`unicode text: the font didn't load (${added} sprites, upload ${uploaded}); text stays single-byte`); return; }
            const font = g.spriteGet(base);
            s.unifont_x.writeS32(font.readU16()); s.unifont_y.writeS32(font.add(2).readU16());
            s.main_atlas.writePointer(g.atlasGet(0)); s.font_atlas.writePointer(atlas);
            s.unifont.writePointer(font);
            this.ready = utf8.font.ready = true;
            log.info(`unicode text: font ready (${when}): sprite ${base}, at ${font.readU16()},${font.add(2).readU16()}`);
        } catch (e) {
            log.error('unicode text: loading the font failed', e);
        } finally { this.loading = false; }
    }

    bind() {}
    begin() {}
    // load_gfx came before this script (not with the dev runner or the Gadget, which start first): load it now
    tick() {
        if (this.ready || this.failed || this.lateTried || !this.state) return;
        this.lateTried = true;
        if (!this.inLoadGfx && this.g.atlasGet(0).add(16).readU32() !== 0) this.loadFont('late, at a frame');
    }
}

module.exports = { UnicodeText };
