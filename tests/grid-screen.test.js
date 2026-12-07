'use strict';
// The cheats feature's grid screen (frida/src/modules/grid-screen.js) on a fake memory under plain Node:
// `node tests/grid-screen.test.js`. Whether it matches the DLL's screen is checked in the game (the A/B check;
// DRTC_TEST_GRID=1); these cover the rules, and the cases that check didn't reach.
const assert = require('assert');
const { GridLogic, A, OWN, ENTRY, G, FIELD, LAYOUT_KEYS, cvtt } = require('../frida/src/modules/grid-screen');

let checks = 0;
const check = (ok, what) => { checks++; assert.ok(ok, what); };
const F = Math.fround;
const BASE = 0x1000000, SPRITES = 0x2000000, CHAR = 0x3000000, FLAG = 0x3100000;
const W = 1280, H = 720;

function setup(n = 0) {
    const buf = new ArrayBuffer(0x4000000), dv = new DataView(buf), u8 = new Uint8Array(buf);
    const t = { calls: [], rets: {}, widgets: [], dv, u8, fit: false, ui: A.uiGrid, hitAt: 0 };
    const L = Object.fromEntries(LAYOUT_KEYS.map(k => [k, BASE + OWN[k]]));
    // the game's few globals the screen reads, inside the fake memory (moved down)
    const map = a => { a >>>= 0; if (a >= 0x400000 && a < 0xc00000) return a - 0x400000 + 0x3800000; return a; };
    const env = {
        L, builder: 0x7777,
        r8: a => u8[map(a)], r16: a => dv.getUint16(map(a), true), r32: a => dv.getUint32(map(a), true), s32: a => dv.getInt32(map(a), true),
        f32: a => dv.getFloat32(map(a), true), f64: a => dv.getFloat64(map(a), true),
        w8: (a, v) => { u8[map(a)] = v; }, w16: (a, v) => dv.setUint16(map(a), v, true), w32: (a, v) => dv.setInt32(map(a), v | 0, true), wf32: (a, v) => dv.setFloat32(map(a), v, true),
        read: (a, n2) => u8.slice(map(a), map(a) + n2), write: (a, b) => u8.set(b, map(a)),
        call: (name, args) => {
            t.calls.push([name, ...args.map(v => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v))]);
            if (name === 'create') { const w = 0x500000 + t.widgets.length * 0x200; t.widgets.push(w); return w; }
            if (name === 'screenW') return W;
            if (name === 'screenH') return H;
            if (name === 'charAt') return t.charAt === undefined ? CHAR : t.charAt;
            if (name === 'ui') return t.ui;
            if (name === 'hit') return t.hitAt;
            if (name === 'textWidth') return t.width || 0;
            if (name === 'base' || name === 'label') return 0x55;
            return 0;
        },
        handler: name => ({ back: 0x1001, cell: 0x1002, scroll: 0x1003, hover: 0x1004 })[name],
        fitText: () => t.fit, fitFlag: FLAG,
    };
    t.env = env; t.L = L; t.G = new GridLogic(env);
    env.w32(L.count, n);
    env.w32(A.sprites, SPRITES);
    env.wf32(A.unit, 2);
    env.w32(A.scene, 0x7777); env.w32(L.shown, 1);
    for (let i = 0; i < 24; i++) env.w32(L.cells + 4 * i, 0x600000 + i * 0x200);
    t.cstr = a => { let s = ''; for (let k = 0; env.r8(a + k); k++) s += String.fromCharCode(env.r8(a + k)); return s; };
    t.str = (a, s) => env.write(a, [...Buffer.from(s, 'latin1'), 0]);
    t.entry = (i, f) => { const e = L.entries + i * ENTRY; for (const [k, v] of Object.entries(f)) { if (typeof v === 'string') t.str(e + G[k], v); else env.w32(e + G[k], v); } return e; };
    t.sprite = (i, w, h) => { env.w16(SPRITES + i * 32 + 4, w); env.w16(SPRITES + i * 32 + 6, h); };
    t.names = () => t.calls.map(c => c[0]).join(' ');
    return t;
}
const hidden = t => Array.from({ length: 24 }, (_, i) => t.env.r8(t.env.r32(t.L.cells + 4 * i) + 0xbd)).join('');

check(cvtt(3.9) === 3 && cvtt(-3.9) === -3 && cvtt(Infinity) === -2147483648 && cvtt(NaN) === -2147483648, 'cvtt: truncates; out of range 0x80000000');

// the top row, the page text, the cells hidden
{
    let t = setup(0);
    t.G.refresh(5);
    check(t.env.s32(t.L.top) === 0 && t.cstr(t.L.page) === '0-0 / 0' && hidden(t) === '1'.repeat(24) && t.env.s32(t.L.hovered) === -1, 'refresh: no entries');
    t = setup(24); t.G.refresh(3);
    check(t.env.s32(t.L.top) === 0 && t.cstr(t.L.page) === '1-24 / 24' && hidden(t) === '0'.repeat(24), 'refresh: 24 entries: one page');
    t = setup(61); t.G.refresh(100);
    check(t.env.s32(t.L.top) === 19 && t.cstr(t.L.page) === '39-61 / 61' && hidden(t) === '0'.repeat(23) + '1', 'refresh: 61 entries: the last top row (31 rows - 12)');
    t.G.refresh(-4);
    check(t.env.s32(t.L.top) === 0 && t.cstr(t.L.page) === '1-24 / 61', 'refresh: below 0: 0');
    t.G.refresh(7);
    check(t.env.s32(t.L.top) === 7 && t.cstr(t.L.page) === '15-38 / 61', 'refresh: in range');
    t = setup(25); t.G.refresh(9);
    check(t.env.s32(t.L.top) === 1 && t.cstr(t.L.page) === '3-25 / 25' && hidden(t) === '0'.repeat(23) + '1', 'refresh: 25 entries: one row more');
}

// the builder
{
    const t = setup(30);
    t.env.w32(t.L.top, 50);
    t.G.build();
    const creates = t.calls.filter(c => c[0] === 'create');
    check(t.calls[0][0] === 'clear' && t.calls[1].join() === 'layout,10,16', 'build: cleared, the layout');
    check(creates.length === 29 && creates[0].slice(4).join() === 'BACK,4097' && creates[1][5] === A.label && creates[1][4] === t.L.title, 'build: BACK, the title');
    check(creates.slice(2, 26).every((c, i) => c[3] === i && c[4] === '' && c[5] === 0x1002), 'build: 24 cells, each its index');
    check(creates[26][5] === 0x1003 && creates[27][5] === 0x1004 && creates[28][4] === t.L.page && creates[28][5] === A.label, 'build: the scrollbar, the hover panel, the page text');
    const [back, , c0, c1, c2] = t.widgets;
    check(t.env.f32(back + 0x10) === F(W * F(0.074)) && t.env.f32(back + 0x14) === F(H * F(0.064)), 'build: BACK placed');
    check(t.env.f32(c1 + 0x10) === F(W * F(F(0.335) + F(0.18))) && t.env.f32(c2 + 0x14) === F(H * F(F(0.064) + F(0.146))) && t.env.f32(c0 + 0x10) === F(W * F(0.18)), 'build: cells in two columns');
    const w = t.calls.find(c => c[0] === 'width' && c[1] === c0), h = t.calls.find(c => c[0] === 'height' && c[1] === c0);
    check(w[2] === F(W * F(0.328)) && h[2] === F(H * F(0.059)), 'build: a cell\'s size');
    check(t.env.r32(t.L.cells) === c0 && t.env.r32(t.L.cells + 4 * 23) === t.widgets[25], 'build: the cells kept');
    check(t.env.s32(t.L.top) === 3 && t.cstr(t.L.page) === '7-30 / 30' && t.env.s32(t.L.hovered) === -1, 'build: the top row clamped (15 rows - 12)');
}

// BACK and Escape
{
    let t = setup(3);
    t.env.w32(t.L.kind, -1);
    check(t.G.back(0x123, 3) === 0x55 && t.env.s32(t.L.shown) === 0 && t.names() === 'label close evaluate' && t.calls[2][1] === 'dr-grid-cancelled', 'back: a click: closed, cancelled');
    t = setup(3); t.env.w32(t.L.kind, 2);
    t.G.back(0x123, 3);
    check(t.names() === 'label close', 'back: the picker\'s grid: no word');
    t = setup(3); t.G.back(0x123, 6);
    check(t.names() === 'label' && t.env.s32(t.L.shown) === 1, 'back: drawn: the label only');
}

// a cell: clicks
{
    let t = setup(5);
    t.env.w32(t.L.top, 1); t.env.w32(t.L.kind, -1);
    t.entry(4, { id: -9 });
    t.env.w32(0x700 + 4, 3);
    check(t.G.cell(0x700, 3) === 1 && !t.calls.length, 'cell: past the end: nothing (index 3 at top 1: entry 5)');
    t.env.w32(0x700 + 4, 2); t.env.w32(t.L.top, 1);
    // (index 2 at top 1: entry 4)
    check(t.G.cell(0x700, 3) === 1 && t.names() === 'base close evaluate' && t.calls[2][1] === '-9 dr-grid-picked' && t.env.s32(t.L.shown) === 0, 'cell: picked: its id');
    t = setup(5); t.env.w32(t.L.kind, 3); t.env.w32(t.L.ch, 2);
    t.entry(0, { id: 0x14002 });
    t.G.cell(0x700, 3);
    check(t.env.r16(CHAR + FIELD[3]) === 0x4002 && t.names() === 'base close charAt preview go' && t.calls[2][1] === 2 && t.calls[3][1] === 2 && t.calls[4][1] === A.maker, 'cell: the picker\'s: the part set, the maker refreshed, back to it');
    t = setup(5); t.env.w32(t.L.kind, 3); t.charAt = 0;
    t.G.cell(0x700, 3);
    check(t.names() === 'base close charAt', 'cell: no character: nothing more');
    t = setup(5);
    check(t.G.cell(0x700, 2) === 0x55 && t.names() === 'base', 'cell: other events: the generic handler\'s answer');
}

// a cell: its frame (6)
{
    let t = setup(5);
    t.env.w32(t.L.kind, 1); t.env.w32(t.L.current, 77); t.entry(0, { id: 77 });
    const b = 0x700;
    [0.1, 0.2, 0.3, 0.4].forEach((v, k) => t.env.wf32(b + 0x40 + 4 * k, v));
    let seen;
    const call = t.env.call;
    t.env.call = (name, args) => { if (name === 'base') seen = [0, 1, 2, 3].map(k => t.env.f32(b + 0x40 + 4 * k)); return call(name, args); };
    check(t.G.cell(b, 6) === 0x55, 'cell 6: the generic handler\'s answer');
    check(seen.join() === [F(0.36), F(0.76), F(0.54), 1].join() && t.env.f32(b + 0x40) === F(0.1), 'cell 6: the current value: green while drawn, put back');
    t = setup(5); t.entry(0, { gold: 1 });
    t.env.wf32(b + 0x28, 60); t.env.wf32(b + 0x2c, 10); t.env.wf32(b + 0x10, 100); t.env.wf32(b + 0x14, 50);
    t.G.cell(b, 6);
    check(t.names() === 'base translate rotate scale colour frame' && t.calls[5].slice(1).join() === `${F(29)},${F(4)}` && t.calls[4].slice(1).join() === [1, F(0.73), F(0.18), 1].join(), 'cell 6: gold: the frame');
    t = setup(5); t.entry(0, { gold: 1 }); t.env.wf32(b + 0x28, 60); t.env.wf32(b + 0x2c, 2);
    t.G.cell(b, 6);
    check(t.names() === 'base', 'cell 6: gold, too small: no frame');
}

// a cell: drawn (7)
{
    const b = 0x700;
    const draw = (n, f, set) => {
        const t = setup(n); t.env.w32(t.L.kind, -1);
        t.env.wf32(b + 0x28, 60); t.env.wf32(b + 0x2c, 10);
        t.env.write(A.drawState, new Uint8Array(new Float64Array([300, 200]).buffer));
        t.entry(0, f);
        if (set) set(t);
        t.G.cell(b, 7);
        return t;
    };
    // the name cut: 120 / (2 * 5) = 12, less 2 without a sprite
    let t = draw(1, { name: 'ABCDEFGHIJKLMNOPQRST' });
    check(t.names() === 'translate scale text' && t.calls[0].slice(1).join() === '300,200' && t.calls[2][1] === 'ABCDEFGHIJ', 'cell 7: a grid of the words: the name cut (no sprite: 10)');
    t = draw(1, { name: 'ABCDEFGHIJKLMNOPQRST', sprite: 5 }, t2 => t2.sprite(5, 16, 32));
    check(t.names() === 'translate scale rotate colour sprite translate scale text' && t.calls[7][1] === 'ABCDEFGH', 'cell 7: with a sprite: drawn, the name cut to 8');
    check(t.calls[0].slice(1).join() === `${-0.4 * 120 + 300},200` && t.calls[1][1] === F(20) * 0.7 / 32 && t.calls[4][1] === SPRITES + 5 * 32, 'cell 7: the sprite at the left, scaled to the cell');
    check(t.calls[5][1] === 300 + 120 * 0.055, 'cell 7: the name moved right of it');
    t = draw(1, { name: 'AB', sprite: -1, gold: 1 });
    check(t.names() === 'translate tint scale text' && t.calls[0][1] === 300 + 120 * 0.055 && t.calls[3][1] === 'AB', 'cell 7: a negative sprite: none drawn, still moved; gold: tinted');
    t = draw(1, { name: 'ABC' }, t2 => { t2.env.wf32(b + 0x28, 2); });
    check(t.calls[2][1] === 'A', 'cell 7: too narrow: one character');
    // the picker's: scaled to fit
    t = draw(1, { name: 'NAME' }, t2 => { t2.env.w32(t2.L.kind, 2); t2.width = 200; });
    check(t.names() === 'translate scale textWidth scale text' && t.calls[3][1] === 0.78 * 2 * (120 * 0.92) / 200, 'cell 7: the picker\'s: a long name scaled down');
    t = draw(1, { name: 'NAME' }, t2 => { t2.env.w32(t2.L.kind, 2); t2.width = 50; });
    check(t.names() === 'translate scale textWidth text', 'cell 7: the picker\'s: a name that fits');
    // the main-menu feature's fitted text
    t = draw(1, { name: 'NAME', sprite: 0 }, t2 => { t2.fit = true; });
    check(t.names() === 'translate translate scale textFit' && t.calls[1][1] === 300 - 120 * 0.5 && t.calls[2][1] === 2 * 0.78 && t.env.r8(FLAG) === 0, 'cell 7: fitted text');
    check(Array.from(t.env.read(A.drawState, 16)).join() === Array.from(new Uint8Array(new Float64Array([300, 200]).buffer)).join(), 'cell 7: the draw state put back');
}

// the scrollbar
{
    const b = 0x900;
    let t = setup(24);
    check(t.G.scroll(b, 3) === 1 && !t.calls.length, 'scroll: one page: nothing');
    t = setup(61);
    t.env.wf32(b + 0x14, 300); t.env.wf32(b + 0x2c, 200); t.env.w32(A.mouseY, 400);
    t.G.scroll(b, 3);
    // (19 * (400 - 300 + 200) / 400 + 0.5 = 14.75)
    check(t.env.s32(t.L.top) === 14 && t.names() === 'base', 'scroll: a click: the top row from the pointer');
    t.env.w32(A.mouseY, 0); t.G.scroll(b, 3);
    check(t.env.s32(t.L.top) === 0, 'scroll: above it: 0');
    t = setup(61); t.env.w32(t.L.top, 19);
    t.env.wf32(b + 0x10, 900); t.env.wf32(b + 0x14, 300); t.env.wf32(b + 0x28, 10); t.env.wf32(b + 0x2c, 200);
    t.G.scroll(b, 6);
    const th = F(Math.max(F(F(0.08) * 200), F(F(12 * 200) / 31)));
    check(t.names() === 'base translate rotate scale colour frame' && t.calls[1].slice(1).join() === `900,${F(F(F(200 - th) * 1) + 300)}` && t.calls[5][2] === F(th / 2 - 1), 'scroll: the thumb at the bottom');
}

// the hover panel
{
    const b = 0xb00;
    const show = (f, set) => {
        const t = setup(3); t.env.w32(t.L.kind, -1); t.env.w32(t.L.hovered, 1);
        t.env.wf32(b + 0x28, 100); t.env.wf32(b + 0x2c, 100);
        t.env.write(A.drawState, new Uint8Array(new Float64Array([1000, 400]).buffer));
        t.entry(1, f);
        if (set) set(t);
        check(t.G.hover(b, 7) === 1, 'hover: answers 1');
        return t;
    };
    const texts = t => t.calls.filter(c => c[0] === 'text').map(c => (typeof c[1] === 'number' ? t.cstr(c[1]) : c[1]));
    let t = setup(3); t.env.w32(t.L.hovered, 3);
    check(t.G.hover(b, 7) === 1 && !t.calls.length, 'hover: nothing hovered (past the end)');
    // per line: 200 / (4.65 * 2) = 21, less 2: 19 characters
    t = show({ name: 'N', hover: 'one two three four five six seven' });
    check(texts(t).join('|') === 'N|one two three four|five six seven', 'hover: lines cut at the last space');
    t = show({ name: 'N', hover: 'abcdefghijklmnopqrstuvwxyz' });
    check(texts(t).join('|') === 'N|abcdefghijklmnopqrs|tuvwxyz', 'hover: no space: cut where it is full');
    t = show({ name: 'N', hover: 'a\nb' });
    check(texts(t).join('|') === 'N|a|b', 'hover: a new line');
    t = show({ name: 'N', hover: 'a\n\nb' });
    check(texts(t).join('|') === 'N|a|', 'hover: an empty line ends it');
    t = show({ name: 'N', hover: Array.from({ length: 14 }, (_, i) => `L${i}`).join('\n') });
    check(texts(t).length === 12 && texts(t)[11] === 'L10', 'hover: at most 11 lines');
    const ty = t.calls.filter(c => c[0] === 'translate').map(c => c[2]);
    check(ty[1] === -0.21 * 200 + 400 && ty[2] === 1 * 2 * 9 + (-0.21 * 200 + 400), 'hover: lines 9 units apart, from the top (no sprite)');
    t = show({ name: 'N', hover: '', sprite: 4, gold: 1 }, t2 => t2.sprite(4, 40, 20));
    check(t.names() === 'translate tint scale text tint translate scale rotate colour sprite' && t.calls[5][2] === -200 * 0.18 + 400 && t.calls[6][1] === 0.23 * 200 / 40, 'hover: gold, its sprite');
    // loot: the zeros skipped, a negative one counted, rows of three
    t = show({ name: 'N', loot: 0 }, t2 => { const e = t2.L.entries + ENTRY; [7, 0, -1, 8, 9, 10].forEach((v, k) => t2.env.w32(e + G.loot + 4 * k, v)); [7, 8, 9, 10].forEach(i => t2.sprite(i, 10, 10)); });
    const sp = t.calls.filter(c => c[0] === 'sprite').map(c => (c[1] - SPRITES) / 32), tr = t.calls.filter(c => c[0] === 'translate').slice(-4);
    check(sp.join() === '7,8,9,10', 'hover: loot drawn');
    const lx = 200 * -0.37 + 1000;
    check(tr[0][1] === F(0) * 0.36 + lx && tr[1][1] === F(2 * 200) * 0.36 + lx && tr[2][1] === F(0) * 0.36 + lx && tr[2][2] === (1 * 0.16 + 0.25) * 200 + 400, 'hover: loot in rows of three (the negative one keeps its place)');
    t = setup(3); check(t.G.hover(b, 6) === 0x55 && t.names() === 'base', 'hover 6: the generic handler');
}

// input
{
    const ev = 0xd00;
    const send = (t, type, f) => { t.env.write(ev, new Uint8Array(0x20)); t.env.w32(ev, type); f(t.env); return t.G.filter(ev); };
    let t = setup(61); t.env.w32(t.L.top, 5);
    check(send(t, 0x403, e => e.w32(ev + 0x14, -1)) === 1 && t.env.s32(t.L.top) === 7, 'filter: the wheel down: 2 rows');
    check(send(t, 0x403, e => e.w32(ev + 0x14, 3)) === 1 && t.env.s32(t.L.top) === 5, 'filter: the wheel up: 2 rows');
    check(send(t, 0x403, e => { e.w32(ev + 0x14, 3); e.w32(ev + 0x18, 1); }) === 1 && t.env.s32(t.L.top) === 7, 'filter: flipped');
    check(send(t, 0x403, () => {}) === 1 && t.env.s32(t.L.top) === 7, 'filter: no movement: used, nothing');
    check(send(t, 0x300, e => e.w32(ev + 0x10, 0x4e)) === 1 && t.env.s32(t.L.top) === 19, 'filter: Page Down: 12 (clamped)');
    check(send(t, 0x300, e => e.w32(ev + 0x10, 0x4b)) === 1 && t.env.s32(t.L.top) === 7, 'filter: Page Up: 12');
    check(send(t, 0x300, e => e.w32(ev + 0x10, 0x04)) === 0, 'filter: other keys: not used');
    check(send(t, 0x301, e => e.w32(ev + 0x10, 0x29)) === 0, 'filter: a key up: not used');
    check(send(t, 0x300, e => { e.w32(ev + 0x10, 0x29); e.w8(ev + 0xd, 1); }) === 0 && t.env.s32(t.L.shown) === 1, 'filter: Escape repeated: not used');
    t.env.w32(t.L.kind, -1);
    check(send(t, 0x300, e => e.w32(ev + 0x10, 0x29)) === 1 && t.env.s32(t.L.shown) === 0 && t.names().endsWith('close evaluate'), 'filter: Escape: closed, cancelled');
    check(send(t, 0x403, e => e.w32(ev + 0x14, -1)) === 0, 'filter: not shown: not used');
    t = setup(61); t.ui = 0x4d1400;
    check(send(t, 0x403, e => e.w32(ev + 0x14, -1)) === 0, 'filter: another UI state: not used');
    t = setup(61); t.env.w32(A.scene, 0x1234);
    check(send(t, 0x403, e => e.w32(ev + 0x14, -1)) === 0, 'filter: another screen: not used');
}

// the entry under the pointer
{
    const t = setup(61); t.env.w32(t.L.top, 4); t.env.w32(A.mouseX, 10); t.env.w32(A.mouseY, 20);
    t.hitAt = t.env.r32(t.L.cells + 4 * 5);
    t.G.track();
    check(t.env.s32(t.L.hovered) === 13 && t.calls.find(c => c[0] === 'hit').join() === 'hit,10,20', 'track: the cell under the pointer: 2 * top + its index');
    t.hitAt = 0x99; t.G.track();
    check(t.env.s32(t.L.hovered) === -1, 'track: none');
    t.env.w32(t.L.shown, 0); t.env.w32(t.L.hovered, 5); t.G.track();
    check(t.env.s32(t.L.hovered) === 5, 'track: not shown: left');
}

console.log(`grid screen: ${checks} checks passed`);
