'use strict';
// The main-menu feature's handlers (frida/src/modules/main-menu.js) on a fake memory under plain Node:
// `node tests/main-menu.test.js`. Whether they match the DLL is checked in the game (the A/B check;
// DRTC_TEST_MAIN_MENU=2); these cover the rules, the one text size's file (text-size.js's textLevel), and the paths that check didn't reach (a seat screen,
// no room at all, another player's select).
const assert = require('assert');
const { MenuLogic, scrollPlan, A } = require('../frida/src/modules/main-menu');
const { textLevel } = require('../frida/src/modules/text-size');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const f = Math.fround;

// sparse little-endian memory
class Memory {
    constructor() { this.pages = new Map(); }
    view(a) {
        const p = Math.floor(a / 4096);
        if (!this.pages.has(p)) this.pages.set(p, new DataView(new ArrayBuffer(4096 + 8)));
        return [this.pages.get(p), a % 4096];
    }
    get(a, t) { const [v, o] = this.view(a); return v[`get${t}`](o, true); }
    set(a, t, x) { const [v, o] = this.view(a); v[`set${t}`](o, x, true); }
}

const CELL = 0xab0a80, DOTS = 0x700000, FONT = 0x710000, GLYPHS = 0x720000, TEXT = 0x730000, LEVEL = 0x740000, TEST = 0x740004;
function setup(o = {}) {
    const m = new Memory(), calls = [];
    const env = {
        u8: a => m.get(a, 'Uint8'), u16: a => m.get(a, 'Uint16'), i32: a => m.get(a, 'Int32'), u32: a => m.get(a, 'Uint32'),
        f32: a => m.get(a, 'Float32'), f64: a => m.get(a, 'Float64'),
        set32: (a, v) => m.set(a, 'Uint32', v >>> 0), setF32: (a, v) => m.set(a, 'Float32', v), setF64: (a, v) => m.set(a, 'Float64', v),
        bytes: (a, n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = m.get(a + i, 'Uint8'); return b; },
        setBytes: (a, b) => b.forEach((x, i) => m.set(a + i, 'Uint8', x)),
        screen: () => o.screen === undefined ? A.menu : o.screen,
        hit: (x, y) => (o.hit ? o.hit(x, y) : 0),
        glyphs: p => (p === 1 ? GLYPHS : 0),
        tick: () => o.now || 1000,
        foreground: () => !!o.front, keysDown: () => !!o.keys,
        level: () => m.get(LEVEL, 'Int32'), scaling: () => !!o.scaling,
        orig: (slot, args) => { calls.push({ slot, args, x: m.get(A.textX, 'Float64'), sx: m.get(A.scaleX, 'Float64') }); return 77; },
        dll: { flags: () => (o.flags === undefined ? 1 : o.flags), level: () => m.get(LEVEL, 'Int32'), test: () => TEST, version: () => 7,
            seatsA: () => (o.seats ? 1 : 0), seatsB: () => (o.seats ? 1 : 0) },
    };
    // a font: characters from 0x20, each 8 units wide (a space 4)
    m.set(FONT, 'Uint32', 1); m.set(FONT + 4, 'Uint32', 0x20); m.set(FONT + 8, 'Uint32', 96);
    for (let c = 0x20; c < 0x80; c++) m.set(GLYPHS + (c - 0x20) * 32 + 0xc, 'Uint16', c === 0x20 ? 4 : 8);
    [0x2e, 0x2e, 0].forEach((b, i) => m.set(DOTS + i, 'Uint8', b));
    m.set(A.scaleX, 'Float64', 1); m.set(A.scaleY, 'Float64', 1); m.set(A.unit, 'Float32', 1); m.set(LEVEL, 'Int32', 3);
    m.set(A.count, 'Int32', 4);
    const L = new MenuLogic(env, CELL, DOTS);
    return { m, L, calls, env };
}
const text = (m, s) => { for (let i = 0; i < s.length; i++) m.set(TEXT + i, 'Uint8', s.charCodeAt(i)); m.set(TEXT + s.length, 'Uint8', 0); return TEXT; };
// a button at (cx, cy), half-width hw (the DLL treats +0x28 as that), half-height 10; the label
function button(m, i, cx, cy, hw) {
    const b = A.buttons + i * A.buttonBytes;
    m.set(b + 0x10, 'Float32', cx); m.set(b + 0x14, 'Float32', cy); m.set(b + 0x28, 'Float32', hw); m.set(b + 0x2c, 'Float32', 10);
    m.set(b + 0xa0, 'Uint8', 1); m.set(b + 0xc8, 'Uint32', DOTS); // (any non-empty label)
    return b;
}
const inButton = (t, b, x, y = 100) => { t.m.set(CELL, 'Uint32', b); t.L.s.inside = 1; t.m.set(A.textX, 'Float64', x); t.m.set(A.textY, 'Float64', y); };

// ---- the scroll ----
{
    const w = [0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80]; // ten characters
    const p0 = scrollPlan(w, 10, 0, 50, 4, 1);
    check(p0.first === 0 && !p0.leftDots && p0.rightDots && p0.offset === 0, 'paused at the start: from the first character, ".." on the right only');
    check(p0.last === 5, `as many as fit before the right ".." (${p0.last})`);
    const p1 = scrollPlan(w, 10, PAUSEPLUS(500), 50, 4, 1);
    check(p1.leftDots && p1.first === 3 && p1.offset === 6, `moving (18 units in): ".." on the left, then the first character past it (${p1.first} at ${p1.offset})`);
    const end = scrollPlan(w, 10, 450 + 30000 / 36 + 10, 50, 4, 1);
    check(!end.rightDots && end.last === 10, 'at the end: the last character shown, no ".." on the right');
    const period = 1000 * 30 / 36 + 450 + 600;
    check(scrollPlan(w, 10, Math.ceil(period) + 10, 50, 4, 1).offset === 0 && scrollPlan(w, 10, Math.ceil(period) + 600, 50, 4, 1).first > 0, 'after the end it starts over (still, then moving)');
    check(scrollPlan(w, 10, 10, 50, 4, 1).offset === 0, 'within the first 450 ms it stays still');
}
function PAUSEPLUS(ms) { return 450 + ms; }

// ---- a span inside a button ----
{
    const t = setup(), b = button(t.m, 0, 100, 100, 40);
    inButton(t, b, 70);
    const r = t.L.span(FONT, text(t.m, 'ABC'), 3, 0, 0);
    check(t.calls.length === 1 && t.calls[0].args[2] === 3 && r === 77, 'fits: drawn whole, the original\'s result');
    check(t.calls[0].x === 70 && t.m.get(A.textX, 'Float64') === 70, 'fits: at its own x, put back after');
    t.calls.length = 0;
    t.L.span(FONT, text(t.m, 'ABCDEFGHIJKLMNOP'), 16, 0, 0); // 128 units, the room 100 - 70 + 40 - 4 = 66
    check(t.calls.length === 1 && t.calls[0].args[2] === 8, `not hovered: cut at the last whole character (${t.calls[0] && t.calls[0].args[2]})`);
    t.calls.length = 0;
    inButton(t, b, 120); // a later start keeps its x (align 0: max(left, x)); the room is what's left: 16
    t.L.span(FONT, text(t.m, 'ABC'), 3, 0, 0);
    check(t.calls[0].x === 120 && t.calls[0].args[2] === 2, 'a later start: kept, and cut to the room left');
    t.calls.length = 0;
    inButton(t, b, 135.5);
    const none = t.L.span(FONT, text(t.m, 'ABCD'), 4, 0, 0);
    check(none === 0 && t.calls.length === 0 && t.m.get(A.textX, 'Float64') === 135.5, 'no room for one character: nothing drawn, 0');
}
{
    const t = setup(), b = button(t.m, 0, 100, 100, 40);
    inButton(t, b, 100);
    t.L.span(FONT, text(t.m, 'ABCDEFGHIJKLMNOP'), 16, 1, 0); // centred and too wide: drawn from the left instead
    check(t.calls[0].args[3] === 0 && t.calls[0].x === 64 && t.calls[0].args[2] === 9, `centred overflow: left-aligned at the left edge (${t.calls[0].x}, ${t.calls[0].args[2]})`);
}
{
    const t = setup(), b = button(t.m, 0, 100, 100, 40);
    inButton(t, b, 70);
    t.L.s.hovered = b; t.L.s.tick = 5000;
    t.L.span(FONT, text(t.m, 'ABCDEFGHIJKLMNOP'), 16, 0, 0);
    check(t.L.s.scrolling === 1 && t.L.s.length === 16 && t.L.s.button === b && t.L.s.start === 5000, 'hovered: scrolls, the text and its start remembered');
    check(t.calls.length === 2 && t.calls[0].args[1] === TEXT && t.calls[1].args[1] === DOTS, 'at its start: the text, then ".." on the right');
    check(t.m.get(A.textX, 'Float64') === 70, 'x put back');
    t.calls.length = 0;
    t.L.span(FONT, text(t.m, 'ABCDEFGHIJKLMNOP'), 16, 0, 0);
    check(t.calls.length === 2 && t.L.s.start === 5000, 'the same text again in the frame: still scrolls, not restarted');
    t.calls.length = 0;
    t.L.span(FONT, text(t.m, 'ZYXWVUTSRQPONMLK'), 16, 0, 0);
    check(t.calls.length === 1 && t.calls[0].args[2] < 16, 'another long text in the same frame: cut');
    t.L.s.scrolling = 0; t.L.s.tick = 5000 + 450 + 400; t.calls.length = 0;
    t.L.span(FONT, text(t.m, 'ABCDEFGHIJKLMNOP'), 16, 0, 0);
    check(t.calls.length === 3 && t.calls[0].args[1] === DOTS && t.calls[1].args[1] > TEXT, 'later: ".." on the left, the text from a later character');
}
{
    const t = setup(), b = button(t.m, 0, 100, 100, 40);
    inButton(t, b, 70, 300);
    t.L.span(FONT, text(t.m, 'ABCDEFGHIJKLMNOP'), 16, 0, 0);
    check(t.calls.length === 1 && t.calls[0].args[2] === 16, 'off the button\'s line: the original, untouched');
    t.calls.length = 0; t.m.set(A.textY, 'Float64', 100); t.m.set(b + 0xbe, 'Uint8', 1);
    t.L.span(FONT, text(t.m, 'ABCDEFGHIJKLMNOP'), 16, 0, 0);
    check(t.calls[0].args[2] === 16, 'a disabled button: untouched');
    t.calls.length = 0; t.L.s.inside = 0; t.m.set(b + 0xbe, 'Uint8', 0);
    t.L.span(FONT, text(t.m, 'ABCDEFGHIJKLMNOP'), 16, 0, 0);
    check(t.calls[0].args[2] === 16, 'outside the button list: untouched');
}
// the text size, inside the button list only
{
    const t = setup(), b = button(t.m, 0, 100, 100, 400);
    inButton(t, b, 70);
    t.L.slot36(FONT, text(t.m, 'AB'), 2, 0, 0);
    check(t.calls[0].sx === 1, `level 3 (100 %): scale ${t.calls[0].sx}`);
    t.m.set(LEVEL, 'Int32', 0); t.calls.length = 0;
    t.L.slot36(FONT, text(t.m, 'AB'), 2, 0, 0);
    check(t.calls[0].sx === 0.7 && t.m.get(A.scaleX, 'Float64') === 1, 'level 0 (70 %) while drawing, put back after');
    const t2 = setup({ flags: 0x40000001 }), b2 = button(t2.m, 0, 100, 100, 400);
    t2.m.set(LEVEL, 'Int32', 0); inButton(t2, b2, 70);
    t2.L.slot36(FONT, text(t2.m, 'AB'), 2, 0, 0);
    check(t2.calls[0].sx === 1, 'flag bit 30: no menu text size');
    const t3 = setup({ scaling: true }), b3 = button(t3.m, 0, 100, 100, 400);
    t3.m.set(LEVEL, 'Int32', 0); inButton(t3, b3, 70);
    t3.L.slot36(FONT, text(t3.m, 'AB'), 2, 0, 0);
    check(t3.calls[0].sx === 1, 'text-size.js already scaling this draw: not scaled twice');
}

// ---- the one text size's file: online-ui.ini, else menu-ui.ini (TextSize the older 0-4) ----
{
    const ini = o => k => (k in o ? o[k] : null);
    check(textLevel(ini({})) === undefined, 'neither key: undefined (look at the other file)');
    check(textLevel(ini({ TextPercent: 120 })) === 5, 'TextPercent 120: level 5');
    check(textLevel(ini({ TextSize: 0 })) === 1 && textLevel(ini({ TextSize: 4 })) === 5, 'TextSize 0 / 4: 80 / 120 %');
    check(textLevel(ini({ TextSize: 9 })) === 2, 'TextSize out of range: 90 %');
    check(textLevel(ini({ TextSize: 0, TextPercent: 130 })) === 6, 'TextPercent wins');
    check(textLevel(ini({ TextPercent: 75 })) === null, 'an unusable value: null (kept as it was)');
}

// ---- slot 35 ----
{
    const t = setup({ hit: () => 0x6ca450, now: 4242 });
    t.L.s.button = 0x6ca300; t.L.s.length = 9; t.L.s.scrolling = 1;
    t.m.set(CELL, 'Uint32', 123);
    t.L.slot35(0, 0);
    check(t.L.s.hovered === 0x6ca450 && t.L.s.length === 0 && t.L.s.scrolling === 0 && t.L.s.tick === 4242, 'a new hovered button forgets the scroll');
    check(t.calls.length === 1 && t.L.s.inside === 0 && t.m.get(CELL, 'Uint32') === 0, 'the list drawn, the mark taken off, the cell cleared');
}

// ---- slot 13 ----
{
    const t = setup();
    t.m.set(A.cursors + 2 * A.cursorBytes + 0x34, 'Uint32', 0x6ca300);
    check(t.L.slot13(2, 5, 5) === 2 * 0x38 && t.m.get(A.cursors + 2 * A.cursorBytes + 0x34, 'Uint32') === 0 && !t.calls.length, 'over no button: that player\'s hover cleared');
    const t2 = setup({ hit: () => 0x6ca300 });
    t2.L.slot13(2, 5, 5);
    check(t2.calls.length === 1, 'over a button: the original');
    const t3 = setup({ screen: 0x4d1000 });
    t3.L.slot13(2, 5, 5);
    check(t3.calls.length === 1, 'another screen: the original');
}

// ---- slot 14 ----
{
    const hover = (t, i, b) => t.m.set(A.cursors + i * A.cursorBytes + 0x34, 'Uint32', b);
    const t = setup({ hit: () => 0x6ca300 + 0x150 });
    const b = button(t.m, 1, 60, 70, 30);
    t.m.set(A.unit, 'Float32', 2); t.m.set(A.cursors + 0x18, 'Float32', 9); t.m.set(A.cursors + 0x1c, 'Float32', 9);
    hover(t, 0, b);
    t.env.orig = (slot, args) => { t.calls.push({ args, w: t.m.get(A.cursors + 0x18, 'Float32'), h: t.m.get(A.cursors + 0x1c, 'Float32') }); return 1; };
    t.L.slot14(0, 1, 2, 3, 4, 1);
    check(t.calls.length === 1 && t.calls[0].args[1] === 60 && t.calls[0].args[2] === 70 && t.calls[0].w === 15 && t.calls[0].h === 5, 'mouse select: player 1 placed on the button, its size');
    check(t.m.get(A.cursors + 0x18, 'Float32') === 9, 'the cursor\'s size put back');
    t.calls.length = 0;
    hover(t, 1, b); t.L.slot14(1, 1, 2, 3, 4, 1);
    check(!t.calls.length, 'another player\'s select (mouse): ignored');
    t.L.s.nav = 1; t.L.slot14(1, 1, 2, 3, 4, 1);
    check(t.calls.length === 1 && t.calls[0].args[1] === 1, 'with the keyboard in use: as it was');
    t.calls.length = 0; t.L.s.nav = 0;
    hover(t, 0, b + 4); t.L.slot14(0, 1, 2, 3, 4, 1);
    check(!t.calls.length, 'a hover that isn\'t a button: ignored');
    hover(t, 0, b); t.m.set(b + 0xbd, 'Uint8', 1); t.L.slot14(0, 1, 2, 3, 4, 1);
    check(!t.calls.length, 'a hidden button: ignored');
}
{
    const t = setup({ front: true, keys: true });
    t.m.set(A.mouseX, 'Int32', 10); t.m.set(A.mouseY, 'Int32', 20);
    t.L.slot14(0, 1, 2, 3, 4, 0);
    check(t.L.s.nav === 1 && t.L.s.lastX === 10 && t.calls.length === 1, 'a key held, window in front: keyboard use');
    const t2 = setup({ front: false, keys: true });
    t2.L.slot14(0, 1, 2, 3, 4, 0);
    check(t2.L.s.nav === 0, 'the window not in front: the keys don\'t count');
    t.env.keysDown = () => false; t.L.slot14(0, 1, 2, 3, 4, 0);
    check(t.L.s.nav === 1, 'the pointer still: keyboard use stays');
    t.m.set(A.mouseX, 'Int32', 11); t.L.slot14(0, 1, 2, 3, 4, 0);
    check(t.L.s.nav === 0, 'the pointer moved: keyboard use ends');
    t.L.s.nav = 1; t.m.set(A.mouseButtons, 'Int32', 1); t.L.slot14(0, 1, 2, 3, 4, 0);
    check(t.L.s.nav === 0, 'a mouse button: keyboard use ends');
}
{
    const t = setup({ seats: true, screen: A.seats | 0x10 });
    check(t.L.slot14(0, 1, 2, 3, 4, 0) === 0 && !t.calls.length, 'a seat screen: player 1\'s step held');
    t.L.slot14(1, 1, 2, 3, 4, 0);
    check(t.calls.length === 1, 'other players aren\'t held');
    const t2 = setup({ flags: 0, screen: A.menu });
    t2.L.slot14(0, 1, 2, 3, 4, 1);
    check(t2.calls.length === 1, 'the feature off: as it was');
}

console.log(`main menu: ${checks} checks passed`);
