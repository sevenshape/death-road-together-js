'use strict';
// Drawing on the game's own functions (its turtle: position, scale, turn, colour, then a sprite).
// The hot loop, many coloured squares a frame (the vote's tags and dice: ~200,000 a second while dice roll),
// is a small C function Frida compiles when the script loads (CModule): one call from JS per batch. Calling
// the game's five functions per square from JS measured 2.2 us a square against 0.063 us here (DRTC_TEST_DICE
// bench), i.e. ~7 ms of a 16.7 ms frame. Everything else here is plain JS.

const fn = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
const g = {
    spriteCount: fn(0x406960, 'int', []), sprite: fn(0x47c460, 'void', ['pointer', 'int', 'int']),
    moveTo: fn(0x409ca0, 'void', ['double', 'double']), scaleTo: fn(0x409ce0, 'void', ['double']),
    turnTo: fn(0x409c60, 'void', ['double']), color: fn(0x409d20, 'void', ['float', 'float', 'float', 'float']),
    text: fn(0x474b80, 'void', ['pointer', 'int']), textWidth: fn(0x4039f0, 'float', ['pointer', 'pointer']),
    width: fn(0x404e00, 'float', []), height: fn(0x404e20, 'float', []),
};
const SPRITES = ptr(0x86ca3c), TURTLE = ptr(0x4d10c0), TURTLE_BYTES = 96, NATIVE_SCALE = ptr(0x4d14ac), FONT = ptr(0xa3fb04);

// a sprite's record, or null when there's no such sprite or it isn't loaded (mission_game.h draw_sprite)
function spriteRecord(id) {
    if (id <= 0 || id >= g.spriteCount()) return null;
    const s = SPRITES.readPointer().add(32 * id);
    return s.add(0x1c).readPointer().isNull() ? null : s;
}
function drawSprite(id, flip) { const s = spriteRecord(id); if (s) g.sprite(s, flip, 0); }
// mission_game.h set_position: the turtle at x, y, that scale, upright, white
function setPosition(x, y, scale) { g.moveTo(x, y); g.scaleTo(scale); g.turnTo(0); g.color(1, 1, 1, 1); }
// run draw() and put the game's turtle back after
function keepTurtle(draw) {
    const keep = TURTLE.readByteArray(TURTLE_BYTES);
    try { return draw(); } finally { TURTLE.writeByteArray(keep); }
}

const SOURCE = `
typedef void (*turn_t)(double);
typedef void (*colour_t)(float, float, float, float);
typedef void (*move_t)(double, double);
typedef void (*scale_t)(double);
typedef void (*sprite_t)(void *, int, int);
typedef int (*count_t)(void);
/* n squares, 8 doubles each: centre x, y, scale x, y (the solid sprite is 16 px), red, green, blue, alpha */
void draw_squares(const double *s, int n, int sprite) {
    if (n <= 0 || sprite <= 0 || sprite >= ((count_t)0x406960)()) return;
    unsigned char *record = *(unsigned char **)0x86ca3c + 32 * sprite;
    if (!*(void **)(record + 0x1c)) return;
    ((turn_t)0x409c60)(0.0);
    for (int i = 0; i < n; i++, s += 8) {
        ((colour_t)0x409d20)((float)s[4], (float)s[5], (float)s[6], (float)s[7]);
        ((move_t)0x409ca0)(s[0], s[1]);
        ((scale_t)0x409d00)(s[2]);
        ((scale_t)0x409d10)(s[3]);
        ((sprite_t)0x47c460)(record, 0, 0);
    }
}
`;
let squaresFn = null, cmodule = null, buffer = null, bufferBytes = 0;
// squares: a Float64Array holding at least n squares
function drawSquares(squares, n, sprite) {
    if (n <= 0) return;
    if (!squaresFn) { cmodule = new CModule(SOURCE); squaresFn = new NativeFunction(cmodule.draw_squares, 'void', ['pointer', 'int', 'int']); }
    if (n * 64 > bufferBytes) { bufferBytes = Math.max(n * 64, 64 * 4096); buffer = Memory.alloc(bufferBytes); }
    buffer.writeByteArray(squares.buffer.byteLength === n * 64 ? squares.buffer : squares.slice(0, n * 8).buffer);
    squaresFn(buffer, n, sprite);
}

module.exports = { g, drawSprite, drawSquares, setPosition, keepTurtle, spriteRecord, NATIVE_SCALE, FONT };
