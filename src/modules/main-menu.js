'use strict';
// The main-menu feature's handlers (after step 45): the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll puts
// four functions in the exe's dispatch slots when `mods/features/main-menu.df` exists (flag bit 1); these are
// reimplemented here from the DLL's observed behaviour (disassembly of the stock-runtime build; credit: the
// DRTC-UVULA feature pack). On the alternate title menu (screens 0x4d145c / 0x4d147c):
//  - slot 13 (the game's 0x4321b0, a player's pointer at x, y): over no button, that player's hovered button
//    is cleared instead;
//  - slot 14 (0x431b60, a player's cursor step): the keyboard: W A S D and the arrow keys (only while the
//    game's window is in front) mark keyboard use, a mouse move or button clears it; a select (the last
//    argument set) with the mouse acts only for player 1 and only on the button under the pointer, placed on
//    that button (its centre, its size). Also (vehicle-seats, read from the DLL while it has that feature)
//    player 1's step is held on two seat screens;
//  - slot 35 (0x41bc00, the button list's draw): notes the button under the pointer and the time, and marks
//    the draw so that
//  - slot 36 (0x403630, a span of text, Draw.Span) inside a button: draws at the menu's text size (70-130 %),
//    keeps the label inside its button (cut at the last whole character), and scrolls the hovered button's
//    label when it doesn't fit ("..", a pause of 450 ms, 36 units a second, 600 ms at the end).
// One text size (owner's choice, 2026-12-07): the level is text-size.js's (online-ui.ini; a menu-ui.ini
// setting is carried over), slot 36 scales only the draws text-size.js isn't already scaling, and the DLL's
// own copy (+0x18f90 from its per-frame handler, slot 19: menu-ui.ini, its Options slider, the button gaps
// and captions) is replaced with nothing, as text-size.js does all of that. (The A/B keeps the DLL's level
// and its copy running, so it compares like with like.)
// With the DLL there and the feature on, these replace the DLL's in the dispatch table after each
// dr_rare_init. Test switch DRTC_TEST_MAIN_MENU=1: the DLL's stay, and each of their calls is compared with
// what these would have done (this code run on a shadow of the memory it writes, its calls of the originals
// recorded): mismatches logged as errors; =2: that, and the title driven so every part runs (the pointer
// over each button, a long label, a held arrow key: drive() below); =3: driven, with these in the slots.

const log = require('../log');
const { afterRareInit } = require('../rare-init');
const win = () => require('../win32');
const utf8 = require('../utf8');

const A = {
    screen: 0x4069e0, hit: 0x431460, glyphs: 0x406930,
    mouseX: 0x9525a0, mouseY: 0x9525a4, mouseButtons: 0x9525a8,
    cursors: 0x79da80, cursorBytes: 0x38, buttons: 0x6ca300, count: 0x6ca2e0, buttonBytes: 0x150,
    unit: 0x4d14ac, textX: 0x4d10c0, textY: 0x4d10c8, scaleX: 0x4d10d8, scaleY: 0x4d10e0, angle: 0x4d10e8, shadow: 0x7cba38,
    menu: 0x4d147c, seats: 0x4d1364, seatsHost: 0x4d14ec, scene: 0x87b164, sceneRoad: 0x4b4420, stackTop: 0x86db90, stack: 0x86db3c, busy: 0x86d9f4,
};
// the DLL (stock-runtime build): its handlers, and its state (module offsets)
const DLL = {
    handlers: { 13: 0x8dc0, 14: 0x8e60, 35: 0x11560, 36: 0x11600 }, table: 0x4bf70,
    nav: 0x14fc7c, lastX: 0x6206c, lastY: 0x62070, level: 0x62078, scrolling: 0x152bc0, text: 0x152bc4, button: 0x152cc4,
    start: 0x152cc8, length: 0x152ccc, hovered: 0x152d14, tick: 0x152d18, inside: 0x152d1c, test: 0x14a2dc,
    seatsA: 0x14bf60, seatsB: 0x14bf74, version: 0xe8cf8, textSize: 0x18f90,
};
const SLOTS = [13, 14, 35, 36];
const KEYS = [0x57, 0x41, 0x53, 0x44, 0x26, 0x28, 0x25, 0x27]; // W A S D, up down left right
const PAUSE = 450, END = 600, SPEED = 36; // the scroll: ms before, ms at the end, units a second
const f = Math.fround;
const minsd = (a, b) => (a < b ? a : b); // SSE minsd / maxsd: the second operand unless the first wins
const maxsd = (a, b) => (a > b ? a : b);

function freshState() {
    return { nav: 0, lastX: 0, lastY: 0, scrolling: 0, text: new Uint8Array(0x100), button: 0, start: 0, length: 0, hovered: 0, tick: 0, inside: 0 };
}

// The handlers on an environment: memory (u8 / u16 / i32 / u32 / f32 / f64 reads, set8 / set32 / setF32 /
// setF64 / bytes), the game's functions (screen, hit, glyphs), the originals (orig(slot, args)), the clock,
// the keys, and the DLL's part (dll.flags / level / test / version / seatsA / seatsB). Addresses are numbers.
class MenuLogic {
    constructor(env, cell, dots) {
        this.env = env; this.cell = cell; this.dots = dots; // the exe's "current button" cell; a ".." string
        this.s = freshState();
        this.paths = {};
    }
    path(name) { this.paths[name] = (this.paths[name] || 0) + 1; }
    onMenu() { return ((this.env.screen() | 0x20) >>> 0) === A.menu; }

    slot13(idx, x, y) {
        const E = this.env;
        if (!this.onMenu()) { this.path('13 other screen'); return E.orig(13, [idx, x, y]); }
        if (E.hit(x, y)) { this.path('13 over a button'); return E.orig(13, [idx, x, y]); }
        if ((idx >>> 0) > 3) return 0;
        this.path('13 cleared');
        E.set32(A.cursors + idx * A.cursorBytes + 0x34, 0);
        return Math.imul(idx, A.cursorBytes);
    }

    slot14(idx, a, b, c, d, e) {
        const E = this.env, D = E.dll, all = () => E.orig(14, [idx, a, b, c, d, e]);
        if (idx === 0 && (D.version() >>> 0) >= 4 && D.seatsA() && D.seatsB()) {
            if (((E.screen() & ~0x10) >>> 0) === A.seats) { this.path('14 seats held'); return 0; }
            if ((E.screen() >>> 0) === A.seatsHost && E.u32(A.scene) === A.sceneRoad) {
                const k = E.i32(A.stackTop);
                if (((k - 1) >>> 0) <= 0x13 && ((E.u32(A.stack + 4 * k) & ~0x10) >>> 0) === A.seats && E.i32(A.busy) === 0) { this.path('14 seats held'); return 0; }
            }
        }
        if (!(D.flags() & 1) || !this.onMenu()) return all();
        if (e) {
            if ((idx >>> 0) > 3) return 0;
            const h = E.u32(A.cursors + idx * A.cursorBytes + 0x34), o = (h - A.buttons) | 0;
            if (o < 0 || o % A.buttonBytes || o >= Math.imul(E.i32(A.count), A.buttonBytes) || E.u16(h + 0xbd)) { this.path('14 select: no button'); return 0; }
            if (this.s.nav) { this.path('14 select: keyboard'); return all(); }
            if (idx !== 0) { this.path('14 select: not player 1'); return 0; }
            if (E.hit(f(E.i32(A.mouseX)), f(E.i32(A.mouseY))) !== h) { this.path('14 select: not under the pointer'); return 0; }
            this.path('14 select: mouse');
            const size = A.cursors + 0x18, keep = E.bytes(size, 8), unit = E.f32(A.unit);
            E.setF32(size, f(E.f32(h + 0x28) / unit)); E.setF32(size + 4, f(E.f32(h + 0x2c) / unit));
            const r = E.orig(14, [0, E.f32(h + 0x10), E.f32(h + 0x14), c, d, e]);
            E.setBytes(size, keep);
            return r;
        }
        const x = E.i32(A.mouseX), y = E.i32(A.mouseY);
        if (x !== this.s.lastX || y !== this.s.lastY || E.i32(A.mouseButtons) !== 0) this.s.nav = 0;
        this.s.lastX = x; this.s.lastY = y;
        if (E.foreground() && E.keysDown(KEYS)) { this.s.nav = 1; this.path('14 step: keyboard'); } else this.path('14 step');
        return all();
    }

    enter35() {
        const E = this.env, s = this.s;
        s.hovered = E.hit(f(E.i32(A.mouseX)), f(E.i32(A.mouseY))) >>> 0;
        if (s.hovered !== s.button) s.length = 0;
        s.scrolling = 0;
        s.tick = E.tick() >>> 0;
        s.inside = 1;
        E.set32(this.cell, 0);
    }
    leave35() { this.env.set32(this.cell, 0); this.s.inside = 0; }
    slot35(a, b) {
        this.enter35();
        try { this.env.orig(35, [a, b]); } finally { this.leave35(); }
        return this.cell;
    }

    slot36(font, s, n, align, effect) {
        const E = this.env;
        // (one text size: not when text-size.js is already scaling this draw)
        if ((E.dll.flags() & 0x40000000) || !this.s.inside || E.scaling()) return this.span(font, s, n, align, effect);
        const x = E.f64(A.scaleX), y = E.f64(A.scaleY), k = (E.level() * 10 + 70) / 100;
        E.setF64(A.scaleX, x * k); E.setF64(A.scaleY, k * y);
        try { return this.span(font, s, n, align, effect); } finally { E.setF64(A.scaleX, x); E.setF64(A.scaleY, y); }
    }

    // a run of characters' x positions (w[0] = 0, w[i] the right edge of the i-th), or null if one has no glyph.
    // While unicode-text.js draws UTF-8 (not the DLL's way: it counts each byte), a multi-byte character is one
    // glyph: its bytes all end at its right edge, and w.mid[i] marks the counts inside it (no cut or scroll there)
    widths(font, s, n, scale) {
        const E = this.env, first = E.u32(font + 4), count = E.u32(font + 8), g = E.glyphs(E.u32(font)) >>> 0;
        if (!g || !count) return null;
        const glyph = c => c < 0x20 || ((c - first) >>> 0) >= count ? -1 : E.u16(g + (c - first) * 32 + 0xc) * scale;
        const b = utf8.font.ready ? E.bytes(s, n) : null;
        const w = new Array(n + 1); w[0] = 0;
        for (let i = 1; i <= n;) {
            const c = E.u8(s + i - 1), ch = b && c >= 0x80 ? utf8.charAt(b, i - 1, n) : null;
            if (ch && ch.kind) {
                const a = ch.kind === 1 ? utf8.advance(ch.cp) * scale : glyph(0x3f);
                if (a < 0) return null;
                for (let k = 0; k < ch.n; k++) w[i + k] = w[i - 1] + a;
                w.mid = w.mid || [];
                for (let k = 0; k < ch.n - 1; k++) w.mid[i + k] = true;
                i += ch.n;
                continue;
            }
            const a = glyph(c);
            if (a < 0) return null;
            w[i] = w[i - 1] + a;
            i++;
        }
        return w;
    }

    span(font, s, n, align, effect) {
        const E = this.env, st = this.s, button = st.inside ? E.u32(this.cell) : 0;
        const plain = () => E.orig(36, [font, s, n, align, effect]);
        if ((align >>> 0) > 2 || n < 1 || n > 255 || !s || !font || !button) return plain();
        if (!E.u8(E.dll.test()) && (E.u8(button + 0xbe) || !E.u32(button + 0xc8) || !E.u8(E.u32(button + 0xc8)))) return plain();
        const sx = E.f64(A.scaleX);
        let width = E.u8(button + 0xa0) ? 1 : 1 - f(E.f32(button + 0x94) * E.f32(button + 0x98));
        if (0 >= sx) return plain();
        const unit = E.f32(A.unit);
        if (0 >= unit) return plain();
        width *= E.f32(button + 0x28);
        if (0 >= width || E.f64(A.angle) !== 0) return plain();
        if (Math.abs(E.f64(A.textY) - f(E.f32(button + 0x14) + E.f32(button + 0x1c))) > E.f32(button + 0x2c) + sx) return plain();
        const centre = f(E.f32(button + 0x10) + E.f32(button + 0x18));
        const w = this.widths(font, s, n, sx);
        if (!w) return plain();
        const a4 = 4 * unit, half = 0.5 * width, pad = Number.isNaN(a4) ? half : minsd(half, a4);
        const left = centre - width + pad, right = width + centre - pad;
        const adjust = E.i32(A.shadow) ? sx : 0, x0 = E.f64(A.textX), x = x0 - adjust, total = w[n];
        let start, room, al = align;
        if (align === 2) { start = Number.isNaN(x) ? right : minsd(right, x); room = start - left; } else if (align === 1) {
            const l = x - left, r = right - x, h = Number.isNaN(l) ? r : minsd(r, l);
            room = h + h; start = x;
            if (total > room) { room = right - left; start = left; al = 0; }
        } else { start = Number.isNaN(x) ? left : maxsd(left, x); room = right - start; }
        if (total > room && room > 0 && button === st.hovered) {
            const r = this.scroll(font, s, n, al, effect, w, { start, room, left, adjust, x0, unit, sx });
            if (r !== null) return r;
        }
        // cut: the most whole characters that fit
        let k = n;
        while (w[k] > room || (w.mid && w.mid[k])) {
            if (k <= 1) { this.path('36 nothing fits'); E.setF64(A.textX, x0); return 0; }
            k--;
        }
        this.path(k < n ? '36 cut' : '36 fits');
        E.setF64(A.textX, adjust + start);
        const r = E.orig(36, [font, s, k, al, effect]);
        E.setF64(A.textX, x0);
        return r;
    }

    // the hovered button's label scrolling (null: cut it instead)
    scroll(font, s, n, al, effect, w, v) {
        const E = this.env, st = this.s;
        if (st.length === n) {
            let same = true;
            for (let i = 0; i < n && same; i++) same = st.text[i] === E.u8(s + i);
            if (!same && st.scrolling) return null;
            if (!same) this.remember(s, n);
        } else if (st.scrolling) return null; else this.remember(s, n);
        const d = this.widths(font, this.dots, 2, v.sx);
        if (!d) return null;
        st.scrolling = 1;
        this.path('36 scrolls');
        const base = v.adjust + (al === 2 ? v.left : v.start);
        const dots = d[2] + d[2] <= v.room ? d[2] : 0;
        const p = scrollPlan(w, n, (st.tick - st.start) >>> 0, v.room, dots, v.unit);
        if (dots !== 0 && p.leftDots) { E.setF64(A.textX, base); E.orig(36, [font, this.dots, 2, 0, effect]); }
        if (p.last - p.first > 0) { E.setF64(A.textX, p.offset + base); E.orig(36, [font, s + p.first, p.last - p.first, 0, effect]); }
        if (dots !== 0 && p.rightDots) { E.setF64(A.textX, v.room + base - dots); E.orig(36, [font, this.dots, 2, 0, effect]); }
        E.setF64(A.textX, v.x0);
        return p.last - p.first;
    }
    remember(s, n) {
        const st = this.s;
        st.text.fill(0); st.text.set(this.env.bytes(s, n)); st.length = n; st.button = st.hovered; st.start = st.tick;
    }
}

// where the scroll is after `elapsed` ms: the characters shown [first, last), the first one's x, and the ".."
// at each end (the DLL's +0x1af70; w as in widths)
function scrollPlan(w, n, elapsed, room, dots, unit) {
    const over = w[n] - room;
    const period = 1000 * over / (SPEED * unit) + PAUSE + END;
    const moved = maxsd(elapsed % period + -PAUSE, 0) * unit * (SPEED / 1000);
    const off = Number.isNaN(over) ? moved : minsd(moved, over);
    const leftDots = off > 0, rightDots = over > off;
    const lp = leftDots ? dots : 0, rp = rightDots ? dots : 0;
    let first = 0;
    while (first < n && lp + off > w[first]) first++;
    while (first < n && w.mid && w.mid[first]) first++; // (not inside a UTF-8 character)
    let last = n;
    if (first < n) {
        const limit = off + room - rp;
        while (w[last] > limit) { last--; if (!(last > first)) { last = first; break; } }
    }
    return { first, last, offset: w[first] - off, leftDots, rightDots };
}

class MainMenu {
    constructor(core) {
        this.core = core;
        this.test = Number(win().getEnv('DRTC_TEST_MAIN_MENU')) || 0;
        this.compare = this.test === 1 || this.test === 2; this.driving = this.test >= 2;
        this.ab = { checks: 0, mismatches: 0, said: 0 };
        this.installed = false; this.boots = 0;
        const g = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = { screen: g(A.screen, 'uint32', []), hit: g(A.hit, 'uint32', ['float', 'float']), glyphs: g(A.glyphs, 'uint32', ['pointer']) };
        const u32 = Process.getModuleByName('user32.dll'), k32 = Process.getModuleByName('kernel32.dll');
        const sys = (m, n, r, a) => new NativeFunction(m.getExportByName(n), r, a, 'stdcall');
        this.sys = {
            front: sys(u32, 'GetForegroundWindow', 'pointer', []), owner: sys(u32, 'GetWindowThreadProcessId', 'uint32', ['pointer', 'pointer']),
            pid: sys(k32, 'GetCurrentProcessId', 'uint32', []), key: sys(u32, 'GetAsyncKeyState', 'int16', ['int']), tick: sys(k32, 'GetTickCount', 'uint32', []),
        };
        this.pidOut = Memory.alloc(4);
        this.dotsText = Memory.allocAnsiString('..');
        this.watchInit();
    }
    bind() {}
    begin() {}
    tick() { if (this.driving) this.drive(); }
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`main menu ${what} failed`, e); }

    // the memory and the game, as the handlers see them live
    liveEnv() {
        const g = this.g, sys = this.sys, P = a => ptr(a >>> 0), self = this;
        return {
            u8: a => P(a).readU8(), u16: a => P(a).readU16(), i32: a => P(a).readS32(), u32: a => P(a).readU32(), f32: a => P(a).readFloat(), f64: a => P(a).readDouble(),
            set32: (a, v) => P(a).writeU32(v >>> 0), setF32: (a, v) => P(a).writeFloat(v), setF64: (a, v) => P(a).writeDouble(v),
            bytes: (a, n) => new Uint8Array(P(a).readByteArray(n)), setBytes: (a, b) => P(a).writeByteArray(b),
            screen: () => g.screen(), hit: (x, y) => g.hit(x, y), glyphs: p => g.glyphs(P(p)), tick: () => sys.tick(),
            // (the test's held key: Interceptor's hooks don't see calls made from inside another hook's callback,
            // where the A/B runs this code, so its answers are given here too)
            foreground: () => { if (self.fakeKeys) return true; self.pidOut.writeU32(0); sys.owner(sys.front(), self.pidOut); return self.pidOut.readU32() === sys.pid(); },
            keysDown: keys => { let any = 0; for (const k of keys) any |= (self.fakeKeys && k === 0x28) ? 0x8000 : sys.key(k); return (any & 0x8000) !== 0; },
            orig: (slot, args) => self.orig[slot](...args),
            // the text size: text-size.js's (one preference); the DLL's in the A/B, which compares with it
            level: () => (self.compare ? self.dllEnv().level() : self.core.textLevel().readS32()),
            scaling: () => !self.compare && !!(self.core.modules && self.core.modules.TextSize && self.core.modules.TextSize.drawing),
            dll: this.dllEnv(),
        };
    }
    dllEnv() {
        const d = () => this.dll;
        return {
            flags: () => (d() ? d().flags.readU32() : this.flagsAt ? this.flagsAt.readU32() : 0), level: () => (d() ? d().base.add(DLL.level).readS32() : 2),
            test: () => (d() ? d().base.add(DLL.test).toUInt32() : this.zero.toUInt32()), version: () => (d() ? d().version : 0),
            seatsA: () => (d() ? d().base.add(DLL.seatsA).readU32() : 0), seatsB: () => (d() ? d().base.add(DLL.seatsB).readU32() : 0),
        };
    }

    watchInit() {
        this.zero = Memory.alloc(4);
        afterRareInit('main menu', (m, p) => { this.initArg = p; try { this.afterInit(m); } catch (e) { this.fail('after dr_rare_init', e); } });
    }

    afterInit(m) {
        this.boots++;
        const p = this.initArg, version = p.readU32();
        if (version < 7) { log.warn(`main menu: dr_rare_init's struct is version ${version}; the DLL keeps its handlers`); return; }
        const originals = p.add(0x14).readPointer(), dispatch = p.add(0x18).readPointer(), flags = p.add(0x24).readPointer(), cell = p.add(0x28).readPointer();
        this.dll = { base: m.base, flags, version: m.base.add(DLL.version).readU32() };
        if (!(flags.readU32() & 1)) { if (this.boots === 1) log.info('main menu: feature off (no main-menu.df)'); return; }
        // the DLL's handlers where this build has them
        for (const i of SLOTS) {
            const theirs = m.base.add(DLL.handlers[i]);
            if (!m.base.add(DLL.table + 4 * i).readPointer().equals(theirs)) { log.warn(`main menu: the DLL's slot ${i} isn't the known one; the DLL keeps its handlers`); return; }
        }
        if (!this.logic) this.setUp(originals, cell);
        const current = SLOTS.map(i => dispatch.add(4 * i).readPointer());
        if (this.compare) { this.watchDll(m); log.info(`main menu: A/B against the DLL's handlers (boot ${this.boots}); ${this.abText()}`); return; }
        if (SLOTS.some((i, k) => !current[k].equals(m.base.add(DLL.handlers[i])) && !current[k].equals(this.callbacks[i]))) {
            log.warn('main menu: the dispatch slots hold something unexpected; the DLL keeps its handlers'); return;
        }
        this.syncFromDll();
        this.quietDllTextSize(m);
        const range = Process.findRangeByAddress(dispatch), was = range ? range.protection : 'rw-';
        if (!was.includes('w')) Memory.protect(dispatch, 4 * 40, 'rw-');
        for (const i of SLOTS) dispatch.add(4 * i).writePointer(this.callbacks[i]);
        if (!was.includes('w')) Memory.protect(dispatch, 4 * 40, was);
        if (!this.installed) log.info(`main menu: slots ${SLOTS.join(', ')} in JS (boot ${this.boots})`);
        this.installed = true;
    }

    // No dr_rare_unlocks.dll (no-dll.js, after each VM boot, once it has written main-menu's flag bit as the DLL
    // does): .drmod's own tables, at the addresses its dr_rare_init struct gives the DLL (the stock-runtime
    // build, seen there: originals 0xab0ad0, dispatch 0xab04a0, the cell 0xab0a80, the flags 0xa60080), with
    // the original handlers in the four slots; these go in their place. False if the slots hold something else.
    withoutDll() {
        this.boots++;
        this.compare = false; this.driving = this.test === 3; // (the A/B needs the DLL)
        const originals = ptr(0xab0ad0), dispatch = ptr(0xab04a0), cell = ptr(0xab0a80);
        this.flagsAt = ptr(0xa60080);
        if (!this.logic) this.setUp(originals, cell);
        const current = SLOTS.map(i => dispatch.add(4 * i).readPointer());
        if (SLOTS.some((i, k) => !current[k].equals(this.originalAt[i]) && !current[k].equals(this.callbacks[i]))) {
            log.warn(`main menu: no DLL, and the dispatch slots hold something unexpected (${current.join(' ')})`); return false;
        }
        const range = Process.findRangeByAddress(dispatch), was = range ? range.protection : 'rw-';
        if (!was.includes('w')) Memory.protect(dispatch, 4 * 40, 'rw-');
        for (const i of SLOTS) dispatch.add(4 * i).writePointer(this.callbacks[i]);
        if (!was.includes('w')) Memory.protect(dispatch, 4 * 40, was);
        if (!this.installed) log.info(`main menu: slots ${SLOTS.join(', ')} in JS, no DLL (boot ${this.boots}; [0xab0b80] ${ptr(0xab0b80).readPointer()})`);
        this.installed = true;
        return true;
    }

    // the DLL's own text size (+0x18f90, from its per-frame handler: menu-ui.ini, its Options slider, the
    // button gaps and captions) does nothing once these are in: text-size.js does all of it, one preference
    quietDllTextSize(m) {
        if (this.quieted) return;
        const at = m.base.add(DLL.textSize);
        if (at.readU32() !== 0x53e58955) { log.warn("main menu: the DLL's text size code isn't the known one; left running"); return; }
        this.quietText = new NativeCallback(() => {}, 'void', [], 'mscdecl');
        Interceptor.replace(at, this.quietText);
        this.quieted = true;
        log.info("main menu: the DLL's menu text size off (text-size.js's is the one)");
    }

    setUp(originals, cell) {
        const o = i => originals.add(4 * i).readPointer();
        this.originalAt = Object.fromEntries(SLOTS.map(i => [i, o(i)]));
        const fn = (i, r, a) => new NativeFunction(this.originalAt[i], r, a, 'mscdecl');
        const sig = { 13: ['int', ['int', 'float', 'float']], 14: ['int', ['int', 'float', 'float', 'float', 'int', 'int']], 35: ['int', ['int', 'int']], 36: ['int', ['uint32', 'uint32', 'int', 'int', 'int']] };
        this.sig = sig;
        this.orig = Object.fromEntries(SLOTS.map(i => [i, fn(i, ...sig[i])]));
        this.cellAt = cell.toUInt32();
        this.logic = new MenuLogic(this.liveEnv(), this.cellAt, this.dotsText.toUInt32());
        const L = this.logic, guard = (i, body) => new NativeCallback((...a) => {
            try { return body(...a); } catch (e) { this.fail(`slot ${i}`, e); return this.orig[i](...a); }
        }, ...sig[i], 'mscdecl');
        this.callbacks = {
            13: guard(13, (idx, x, y) => L.slot13(idx, x, y)),
            14: guard(14, (idx, a, b, c, d, e) => L.slot14(idx, a, b, c, d, e)),
            35: guard(35, (a, b) => L.slot35(a, b)),
            36: guard(36, (font, s, n, al, e) => L.slot36(font, s, n, al, e)),
        };
    }

    // the DLL's state, read / written as ours
    dllState() {
        const b = this.dll.base, r = o => b.add(o);
        return {
            nav: r(DLL.nav).readU8(), lastX: r(DLL.lastX).readS32(), lastY: r(DLL.lastY).readS32(), scrolling: r(DLL.scrolling).readU8(),
            text: new Uint8Array(r(DLL.text).readByteArray(0x100)), button: r(DLL.button).readU32(), start: r(DLL.start).readU32(),
            length: r(DLL.length).readS32(), hovered: r(DLL.hovered).readU32(), tick: r(DLL.tick).readU32(), inside: r(DLL.inside).readU8(),
        };
    }
    syncFromDll() { this.logic.s = this.dllState(); }

    // ---- A/B: the DLL's handlers run; this code runs beside them on a shadow ----
    watchDll(m) {
        if (this.watching) return;
        this.watching = true;
        const self = this, frames = { 13: [], 14: [], 35: [], 36: [] };
        this.frames = frames;
        for (const i of SLOTS) {
            Interceptor.attach(this.originalAt[i], { onEnter(a) { const fr = frames[i][frames[i].length - 1]; if (fr) fr.calls.push(self.dllCall(i, a, fr)); } });
            Interceptor.attach(m.base.add(DLL.handlers[i]), {
                onEnter(a) { try { frames[i].push(self.before(i, a)); } catch (e) { frames[i].push(null); self.fail(`A/B slot ${i}`, e); } },
                onLeave() { const fr = frames[i].pop(); if (fr) { try { self.after(i, fr); } catch (e) { self.fail(`A/B slot ${i}`, e); } } },
            });
        }
    }
    shadowEnv(rec) {
        const live = this.logic.env, shadow = new Map(), key = (a, t) => `${a >>> 0}:${t}`;
        const get = (t, a, read) => (shadow.has(key(a, t)) ? shadow.get(key(a, t)) : read(a));
        const env = Object.assign({}, live, {
            u32: a => get('u32', a, live.u32), i32: a => get('u32', a, a2 => live.u32(a2)) | 0, f32: a => get('f32', a, live.f32), f64: a => get('f64', a, live.f64),
            set32: (a, v) => shadow.set(key(a, 'u32'), v >>> 0), setF32: (a, v) => shadow.set(key(a, 'f32'), v), setF64: (a, v) => shadow.set(key(a, 'f64'), v),
            setBytes: (a, b) => { for (let i = 0; i < b.length; i += 4) shadow.delete(key(a + i, 'f32')); },
            orig: (slot, args) => { rec.push(this.ourCall(slot, args, env)); return 0; },
        });
        env.shadow = shadow;
        return env;
    }
    // a call of an original, as comparable values (floats as bits; a text pointer as its offset in the span's
    // text or as the text it points to)
    norm(slot, vals, fr) {
        const out = [];
        const bits = v => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v, true); return b.getUint32(0, true); };
        const types = this.sig[slot][1];
        vals.forEach((v, k) => {
            if (slot === 36 && k === 1) {
                const s = v >>> 0, base = fr.args[1] >>> 0;
                out.push(s >= base && s <= base + fr.args[2] ? `+${s - base}` : `"${ptr(s).readCString()}"`);
            } else out.push(types[k] === 'float' ? bits(v) : v >>> 0);
        });
        return out.join(',');
    }
    ourCall(slot, args, env) {
        const fr = this.current;
        const at = slot === 36 ? ` x ${env.f64(A.textX)} scale ${env.f64(A.scaleX)} ${env.f64(A.scaleY)}` : slot === 14 ? ` size ${env.f32(A.cursors + 0x18)} ${env.f32(A.cursors + 0x1c)}` : '';
        return `${slot}(${this.norm(slot, args, fr)})${at}`;
    }
    dllCall(slot, a, fr) {
        const n = this.sig[slot][1].length, vals = [];
        for (let k = 0; k < n; k++) {
            const raw = a[k].toUInt32();
            if (this.sig[slot][1][k] === 'float') { const b = new DataView(new ArrayBuffer(4)); b.setUint32(0, raw, true); vals.push(b.getFloat32(0, true)); } else vals.push(raw | 0);
        }
        const R = o => ptr(o);
        const at = slot === 36 ? ` x ${R(A.textX).readDouble()} scale ${R(A.scaleX).readDouble()} ${R(A.scaleY).readDouble()}` : slot === 14 ? ` size ${R(A.cursors + 0x18).readFloat()} ${R(A.cursors + 0x1c).readFloat()}` : '';
        return `${slot}(${this.norm(slot, vals, fr)})${at}`;
    }
    before(i, a) {
        const sig = this.sig[i][1], args = sig.map((t, k) => {
            const raw = a[k].toUInt32();
            if (t !== 'float') return t === 'uint32' ? raw : raw | 0;
            const b = new DataView(new ArrayBuffer(4)); b.setUint32(0, raw, true); return b.getFloat32(0, true);
        });
        const fr = { args, calls: [], ours: [], watch: {} };
        const L = this.logic, liveEnv = L.env, env = this.shadowEnv(fr.ours), prev = this.current;
        this.current = fr;
        L.env = env;
        try {
            if (i === 13) { const at = A.cursors + (args[0] >>> 0) * A.cursorBytes + 0x34; if ((args[0] >>> 0) <= 3) fr.watch[at] = liveEnv.u32(at); L.slot13(...args); }
            else if (i === 14) L.slot14(...args);
            else if (i === 35) L.enter35();
            else L.slot36(...args);
            fr.shadow = env.shadow;
            fr.x = liveEnv.f64(A.textX); fr.sx = liveEnv.f64(A.scaleX); fr.sy = liveEnv.f64(A.scaleY);
        } finally { L.env = liveEnv; this.current = prev; }
        return fr;
    }
    after(i, fr) {
        const L = this.logic, theirs = this.dllState(), ours = L.s;
        if (i === 35) {
            const live = L.env; L.env = this.shadowEnv([]);
            try { L.leave35(); } finally { L.env = live; }
            fr.ours.push(this.ourCall(35, fr.args, L.env));
        }
        this.check(`slot ${i}: the originals called`, fr.ours.join(' | '), fr.calls.join(' | '));
        // (when the original ran, it is the one that sets the hovered button: compared as a call above)
        if (!fr.ours.length) for (const [at, before] of Object.entries(fr.watch)) {
            const k = `${at}:u32`, want = fr.shadow && fr.shadow.has(k) ? fr.shadow.get(k) : before;
            this.check(`slot ${i}: the hovered button at ${Number(at).toString(16)}`, want, ptr(Number(at)).readU32());
        }
        if (i === 36) {
            this.check('slot 36: the text x after', fr.x, ptr(A.textX).readDouble());
            this.check('slot 36: the scale after', `${fr.sx} ${fr.sy}`, `${ptr(A.scaleX).readDouble()} ${ptr(A.scaleY).readDouble()}`);
        }
        const fields = i === 14 ? ['nav', 'lastX', 'lastY'] : i === 35 ? ['hovered', 'scrolling', 'inside', 'length', 'button', 'start'] : i === 36 ? ['scrolling', 'length', 'button', 'start'] : [];
        for (const k of fields) this.check(`slot ${i}: ${k}`, ours[k] >>> 0, theirs[k] >>> 0);
        if (i === 35 || i === 36) {
            this.check(`slot ${i}: the remembered text`, Array.from(ours.text.slice(0, ours.length)).join(), Array.from(theirs.text.slice(0, theirs.length)).join());
            if (i === 35) this.check('slot 35: the time (within 50 ms)', true, Math.abs((theirs.tick - ours.tick) | 0) <= 50);
        }
        // the DLL's state carries on as ours (one difference doesn't become many)
        L.s = theirs;
        if (i === 35) L.s.inside = 0;
    }
    check(what, ours, theirs) {
        this.ab.checks++;
        if (ours === theirs) return;
        this.ab.mismatches++;
        if (this.ab.said++ < 30) log.error(`main menu A/B: ${what}: ours ${ours}, the DLL's ${theirs}`);
    }
    abText() { return `A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches; paths ${JSON.stringify(this.logic ? this.logic.paths : {})}`; }

    // DRTC_TEST_MAIN_MENU=2: on the title, the pointer (an SDL motion event, and the game's pointer globals) goes
    // to each button in turn (1.5 s each); the second button's label is long while the pointer holds on it
    // and then visits the others (one word: the game wraps labels at spaces), so it scrolls, then is cut;
    // then the Down arrow is held for 6 s with the window counted as in front (GetAsyncKeyState and
    // GetWindowThreadProcessId answered so for everyone, the DLL too), then the pointer visits buttons for
    // 6 s more; in those two phases player 1's selection is put on the button under the pointer each frame
    // (on this menu it is only kept while the player's own cursor is over a button). Then all is put back.
    drive() {
        if (!this.logic || !this.dll || !(this.dll.flags.readU32() & 1)) return;
        const now = Date.now();
        if (!this.driveAt) { this.driveStart(); this.driveAt = now + 3000; this.driveStep = 0; return; }
        // (the title rebuilds its labels: the long one is put back each frame while it lasts)
        if (this.longButton && !this.longButton.add(0xc8).readPointer().equals(this.long)) { this.longButton.add(0xc8).writePointer(this.long); this.relabelled = (this.relabelled || 0) + 1; }
        // (player 1's selection: on the button under the pointer each frame, in the last two phases)
        if (this.forceHover) ptr(A.cursors + 0x34).writeU32(this.logic.s.hovered);
        if (now < this.driveAt) return;
        if (((this.g.screen() | 0x20) >>> 0) !== A.menu) return;
        const count = ptr(A.count).readS32(), visible = [];
        for (let i = 0; i < count && i < 300; i++) {
            const b = ptr(A.buttons + i * A.buttonBytes);
            if (!b.add(0xbd).readU8() && b.add(0xe4).readU32() && !b.add(0xc8).readPointer().isNull()) visible.push(b);
        }
        if (visible.length < 2) return;
        const step = this.driveStep++, keys = 6 + visible.length;
        this.driveAt = now + 1500;
        if (step === 1) this.longButton = visible[1];
        if (step === keys) { this.longButton = null; this.fakeKeys = true; this.forceHover = true; log.info(`test: main menu: the Down arrow held; ${this.abText()}`); }
        if (step === keys + 4) { this.fakeKeys = false; log.info(`test: main menu: the pointer selects; ${this.abText()}`); }
        if (step === keys + 8) {
            this.forceHover = false;
            log.info(`test: main menu drive done; ${this.abText()}`);
            this.driving = false;
            return;
        }
        if (step >= keys && step < keys + 4) { this.pressDown(); return; } // (the pointer stays still while the key is held)
        const b = step >= 1 && step < 7 ? visible[1] : visible[(step + visible.length - 6 % visible.length) % visible.length];
        const x = Math.round(b.add(0x10).readFloat()), y = Math.round(b.add(0x14).readFloat());
        const e = this.motion; e.writeByteArray(new Uint8Array(56));
        e.writeU32(0x400); e.add(8).writeU32(this.windowId); e.add(20).writeS32(x); e.add(24).writeS32(y);
        e.add(28).writeS32(x - ptr(A.mouseX).readS32()); e.add(32).writeS32(y - ptr(A.mouseY).readS32());
        this.push(e);
        ptr(A.mouseX).writeS32(x); ptr(A.mouseY).writeS32(y);
        if (step % 4 === 0 || step < 8) log.info(`test: main menu pointer on button ${visible.indexOf(b)} (${b}; hovered 0x${(this.logic.s.hovered >>> 0).toString(16)}, player 1's 0x${ptr(A.cursors + 0x34).readU32().toString(16)}); ${this.abText()}`);
    }
    // a Down arrow press and release (SDL events), so the game moves player 1's selection
    pressDown() {
        const e = this.key;
        for (const type of [0x300, 0x301]) {
            e.writeByteArray(new Uint8Array(56));
            e.writeU32(type); e.add(8).writeU32(this.windowId); e.add(12).writeU8(type === 0x300 ? 1 : 0);
            e.add(16).writeS32(81); e.add(20).writeS32(0x40000051);
            this.push(e);
        }
    }
    driveStart() {
        this.key = Memory.alloc(56);
        this.long = Memory.allocAnsiString('ALABELWITHNOSPACESMUCHTOOLONGTOFITINSIDEITSBUTTON');
        const sdl = Process.findModuleByName('SDL2.dll'), sf = (n, r, a) => new NativeFunction(sdl.getExportByName(n), r, a, 'mscdecl');
        this.push = sf('SDL_PushEvent', 'int', ['pointer']);
        const w = sf('SDL_GL_GetCurrentWindow', 'pointer', [])();
        this.windowId = w.isNull() ? 1 : sf('SDL_GetWindowID', 'uint32', ['pointer'])(w);
        this.motion = Memory.alloc(56);
        const self = this, u32 = Process.getModuleByName('user32.dll'), pid = this.sys.pid();
        Interceptor.attach(u32.getExportByName('GetAsyncKeyState'), {
            onEnter(a) { this.vk = a[0].toInt32(); },
            onLeave(r) { if (self.fakeKeys && this.vk === 0x28) r.replace(ptr(0x8000)); },
        });
        Interceptor.attach(u32.getExportByName('GetWindowThreadProcessId'), {
            onEnter(a) { this.out = a[1]; },
            onLeave() { if (self.fakeKeys && !this.out.isNull()) this.out.writeU32(pid); },
        });
    }
}

module.exports = { MainMenu, MenuLogic, scrollPlan, freshState, A, KEYS };
