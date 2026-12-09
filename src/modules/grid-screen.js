'use strict';
// The cheats feature's grid screen (cheats part 2a): the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll
// shows a picker grid (cheats.df's dr-grid-begin / -entry / -loot / -open, cheat-words.js) on a screen of its
// own. Reimplemented here from the DLL's disassembly (stock-runtime build; credit: the DRTC-UVULA feature
// pack). The screen (0x48ae20's builder; [0x87b164] it while it is up, the game's UI state 0x4d14ec):
//   BACK (the generic label handler, then on a click: closed (0x4749f0), "dr-grid-cancelled" for a grid the
//   words opened), the title, 24 cells (two columns of 12), a scrollbar, a hover panel and the page text
//   ("%d-%d / %d"), placed by the screen's size. The top row: 0 under 25 entries, else up to rows - 12.
//   A cell (entry 2 * top + its index; past the count it does nothing): a click closes the screen and
//   evaluates "<id> dr-grid-picked" (a grid of the words) or writes the id into the character's part (a grid
//   of the maker's picker, rare-rewards.js's slot 4) and refreshes the maker (0x42b170, eax = the character)
//   and goes back (0x474780 (0x4d1270)); drawn: its sprite (+0x164) on the left, its name (a grid of the words: cut to
//   what fits; the picker's: scaled to fit, or the main-menu feature's fitted text), gold (+0x168): tinted and
//   framed; the current value of the picker's: green.
//   The scrollbar: a click sets the top row from the pointer's height; drawn: a gold thumb.
//   The hover panel (the entry under the pointer, found each frame): its sprite, name, its hover text cut
//   into up to 11 lines at spaces / new lines, and up to 6 loot icons in rows of three.
//   Input (dispatch slot 15: the game's event poll; an event used is cleared): the wheel scrolls 2 rows,
//   Page Down / Page Up 12, Escape is BACK.
// While the DLL's own screen is up (its slot 4's picker, while rare-rewards.js is beside the DLL's) its code
// runs it.
// Test switch DRTC_TEST_GRID: 1 = A/B (the DLL's screen runs; ours runs beside each of its handlers on what it
// saw, the calls it made to the game and what it wrote compared) and a drive (grids of 3 .. 400 entries
// opened by the words; the pointer, the wheel, the page keys, the scrollbar, a pick / Escape / BACK), 2 =
// live and the same drive.

const log = require('../log');
const { afterRareInit } = require('../rare-init');
const win = () => require('../win32');
const vm = () => require('../vm');

const F = Math.fround;
// the game's
const A = { clear: 0x476b30, layout: 0x41c7f0, create: 0x41cb70, width: 0x41ca70, height: 0x41caf0, screenW: 0x404e00, screenH: 0x404e20,
    label: 0x47b960, base: 0x47acf0, close: 0x4749f0, evaluate: 0x48fb60, charAt: 0x428bd0, go: 0x474780, maker: 0x4d1270, preview: 0x42b170,
    translate: 0x409ca0, rotate: 0x409c60, scale: 0x409ce0, colour: 0x409d20, tint: 0x409e40, frame: 0x447e10, sprite: 0x47c460,
    text: 0x474b80, textFit: 0x474a80, textWidth: 0x4039f0, font: 0xa3fb04, hit: 0x431460, ui: 0x4069e0, uiGrid: 0x4d14ec, scene: 0x87b164,
    open: 0x48ae20, drawState: 0x4d10c0, unit: 0x4d14ac, sprites: 0x86ca3c, mouseX: 0x9525a0, mouseY: 0x9525a4 };
// the DLL's (stock-runtime build)
const DLL = { entries: 0xe91e8, title: 0x14a1e8, page: 0x14a238, count: 0x14a260, top: 0x14a264, hovered: 0x14a268, shown: 0x14a26c,
    current: 0x14a270, kind: 0x14a274, ch: 0x14a278, cells: 0x14a27c, fitFlag: 0x14a2dc, other1: 0x14a744, other2: 0x14a74c,
    handlers: { build: 0x13a70, back: 0x13f20, cell: 0x13f70, scroll: 0x14650, hover: 0x14920, filter: 0x15090 }, openWord: 0x3370, back: 0x50490 };
const ENTRY = 0x184, MAX = 0x400, CELLS = 24;
const G = { name: 0, hover: 0x60, id: 0x160, sprite: 0x164, gold: 0x168, loot: 0x16c };
const FIELD = [0xbe, 0xc6, 0xc8, 0xca, 0xc4, 0xc0, 0xc2]; // the picker's kinds' parts (the DLL's +0x4c194)
const GOLD = [1, F(0.73), F(0.18), 1], TINT = [1, F(0.76), F(0.23)], GREEN = [F(0.36), F(0.76), F(0.54), 1];
// the widgets: [x, y] of the screen's size, width (of its width), height (of its height)
const PLACE = { back: [0.074, 0.064, 0.124, 0.074], title: [0.5, 0.064, 0.68, 0.074], scroll: [0.7, 0.498, 0.028, 0.763],
    hover: [0.854, 0.498, 0.272, 0.763], page: [0.4, 0.94, 0.34, 0.058] };
const CELL = { dx: 0.335, dy: 0.064, x: 0.18, y: 0.146, w: 0.328, h: 0.059 };
// our own copy of the DLL's state (entries, then the rest)
const OWN = { entries: 0, title: 0x61000, page: 0x61050, count: 0x61078, top: 0x6107c, hovered: 0x61080, shown: 0x61084, current: 0x61088,
    kind: 0x6108c, ch: 0x61090, cells: 0x61094, size: 0x61100 };
const LAYOUT_KEYS = ['entries', 'title', 'page', 'count', 'top', 'hovered', 'shown', 'current', 'kind', 'ch', 'cells'];

// cvttsd2si / cvttss2si: out of range (or NaN) is 0x80000000
const cvtt = x => (x > -2147483649 && x < 2147483648 ? Math.trunc(x) : -2147483648);
const bytesOf = s => Uint8Array.from(s, c => c.charCodeAt(0) & 0xff);
// snprintf(dst, size, ...) of these bytes: what fits, a NUL
const fit = (b, size) => { const n = Math.min(b.length, size - 1), out = new Uint8Array(n + 1); out.set(b.subarray(0, n)); return out; };
const cstrBytes = b => { const n = b.indexOf(0); return n < 0 ? b : b.subarray(0, n); };
const latin = b => Array.from(b, c => String.fromCharCode(c)).join('');

// The screen on an env (tests/grid-screen.test.js gives a fake one):
//   L: the state's addresses (LAYOUT_KEYS), builder: the screen's builder (what [0x87b164] holds while it is up)
//   r8 / r16 / r32 / s32 / f32 / f64 (a), w8 / w16 / w32 / wf32 (a, v), read (a, n), write (a, bytes)
//   call (name, args): the game's function (A); a text argument may be bytes (no NUL) or an address
//   handler (name): the screen's handlers (back / cell / scroll / hover; label is the game's)
//   fitText (): the main-menu feature's fitted text is on; fitFlag: the byte it reads while this draws
class GridLogic {
    constructor(env) { this.env = env; this.paths = {}; }
    path(k) { this.paths[k] = (this.paths[k] || 0) + 1; this.lastPath = k; }
    count() { return this.env.s32(this.env.L.count); }
    entry(i) { return this.env.L.entries + i * ENTRY; }
    spriteSize(spr) {
        const e = this.env, t = (e.r32(A.sprites) + ((spr << 5) >>> 0)) >>> 0;
        return { at: t, size: Math.max(e.r16(t + 4), e.r16(t + 6)) };
    }
    // the top row clamped, the page text, the cells past the end hidden, nothing hovered
    refresh(want) {
        const e = this.env, L = e.L, n = this.count();
        const last = n < 25 ? 0 : ((((n + 1) >>> 0) >>> 1) - 12) | 0;
        const top = want < 0 ? 0 : Math.min(last, want);
        e.w32(L.top, top);
        const end = Math.min((2 * top + 24) | 0, n);
        e.write(L.page, fit(bytesOf(`${n ? (2 * top + 1) | 0 : n}-${end} / ${n}`), 0x28));
        for (let i = 0; i < CELLS; i++) e.w8(e.r32(L.cells + 4 * i) + 0xbd, ((i + 2 * top) | 0) >= n ? 1 : 0);
        e.w32(L.hovered, -1);
    }
    // 0x48ae20's builder
    build() {
        const e = this.env, L = e.L;
        this.path('build');
        e.call('clear', []);
        e.call('layout', [10, 16]);
        const place = (w, fx, fy, fw, fh) => {
            const W = F(e.call('screenW', [])), H = F(e.call('screenH', []));
            e.wf32(w + 0x10, F(W * fx)); e.wf32(w + 0x14, F(H * fy));
            e.call('width', [w, F(W * F(fw))]);
            e.call('height', [w, F(H * F(fh))]);
        };
        const make = (index, text, handler, p) => { const w = e.call('create', [0, 0, index, text, handler]); place(w, F(p[0]), F(p[1]), p[2], p[3]); return w; };
        make(0, bytesOf('BACK'), e.handler('back'), PLACE.back);
        make(0, L.title, A.label, PLACE.title);
        for (let i = 0; i < CELLS; i++) {
            const w = e.call('create', [0, 0, i, new Uint8Array(0), e.handler('cell')]);
            place(w, F(F((i & 1) * F(CELL.dx)) + F(CELL.x)), F(F((i >> 1) * F(CELL.dy)) + F(CELL.y)), CELL.w, CELL.h);
            e.w32(L.cells + 4 * i, w);
        }
        make(0, new Uint8Array(0), e.handler('scroll'), PLACE.scroll);
        make(0, new Uint8Array(0), e.handler('hover'), PLACE.hover);
        make(0, L.page, A.label, PLACE.page);
        this.refresh(e.s32(L.top));
    }
    // closed by BACK / Escape: a grid of the words says so
    cancel() {
        const e = this.env, kind = e.s32(e.L.kind);
        e.w32(e.L.shown, 0);
        e.call('close', []);
        if (kind < 0) e.call('evaluate', [bytesOf('dr-grid-cancelled')]);
    }
    back(b, ev) {
        const r = this.env.call('label', [b, ev]);
        if (ev === 3) { this.path('back: click'); this.cancel(); }
        return r;
    }
    cell(b, ev) {
        const e = this.env, L = e.L, i = (2 * e.s32(L.top) + e.s32(b + 4)) | 0;
        if (i >= this.count()) { this.path('cell: past the end'); return 1; }
        const ent = this.entry(i);
        if (ev === 7) { this.drawCell(b, ent); return 1; }
        if (ev === 6) return this.frameCell(b, ent);
        if (ev !== 3) return e.call('base', [b, ev]);
        e.call('base', [b, 3]);
        if (i < 0) return 1;
        const id = e.r32(ent + G.id), kind = e.s32(L.kind);
        if (kind < 0) {
            this.path('cell: picked');
            e.w32(L.shown, 0);
            e.call('close', []);
            e.call('evaluate', [fit(bytesOf(`${id | 0} dr-grid-picked`), 0x40).subarray(0, -1)]);
            return 1;
        }
        const ch = e.r32(L.ch);
        e.w32(L.shown, 0);
        e.call('close', []);
        const p = e.call('charAt', [ch]);
        if (!p) { this.path('cell: no character'); return 1; }
        if (FIELD[kind] === undefined) { this.path('cell: an unknown kind'); return 1; }
        this.path('cell: the part set');
        e.w16(p + FIELD[kind], id & 0xffff);
        e.call('preview', [ch]);
        e.call('go', [A.maker]);
        return 1;
    }
    // the gold frame (a gold entry's cell; the scrollbar's thumb)
    goldFrame(b, w, h) {
        const e = this.env, u = e.f32(A.unit), saved = e.read(A.drawState, 0x60);
        e.call('translate', [e.f32(b + 0x10), e.f32(b + 0x14)]);
        e.call('rotate', [0]);
        e.call('scale', [u]);
        e.call('colour', GOLD);
        e.call('frame', [F(w / u - 1), F(h / u - 1)]);
        e.write(A.drawState, saved);
    }
    frameCell(b, ent) {
        const e = this.env, L = e.L;
        let r;
        if (e.s32(L.kind) >= 0 && e.r32(ent + G.id) === e.r32(L.current)) {
            this.path('cell: the current one');
            const saved = e.read(b + 0x40, 16);
            GREEN.forEach((v, k) => e.wf32(b + 0x40 + 4 * k, v));
            r = e.call('base', [b, 6]);
            e.write(b + 0x40, saved);
        } else r = e.call('base', [b, 6]);
        if (!e.r32(ent + G.gold)) return r;
        const u = e.f32(A.unit), w = e.f32(b + 0x28), h = e.f32(b + 0x2c);
        if (0 >= u || u >= w || u >= h) { this.path('cell: gold, too small'); return r; } // (as ucomiss: NaN draws)
        this.path('cell: gold');
        this.goldFrame(b, w, h);
        return r;
    }
    drawCell(b, ent) {
        const e = this.env, saved = e.read(A.drawState, 0x60);
        const x0 = e.f64(A.drawState), y0 = e.f64(A.drawState + 8), w2 = F(e.f32(b + 0x28) * 2), u = e.f32(A.unit);
        const spr = e.s32(ent + G.sprite);
        let x1 = x0;
        if (spr !== 0) {
            if (spr > 0) {
                const s = this.spriteSize(spr);
                if (s.size) {
                    const h2 = F(e.f32(b + 0x2c) * 2), sx = -0.4 * w2 + x0, sy = h2 * 0.7, kept = e.read(A.drawState, 0x60);
                    e.call('translate', [sx, y0]);
                    e.call('scale', [sy / s.size]);
                    e.call('rotate', [0]);
                    e.call('colour', [1, 1, 1, 1]);
                    e.call('sprite', [s.at, 0, 0]);
                    e.write(A.drawState, kept);
                }
            }
            x1 = x0 + w2 * 0.055;
        }
        e.call('translate', [x1, y0]);
        if (e.r32(ent + G.gold)) e.call('tint', TINT);
        if (e.fitText()) {
            this.path('cell: fitted name');
            e.call('translate', [x1 - w2 * (spr === 0 ? 0.5 : 0.29), y0]);
            e.call('scale', [u * 0.78]);
            e.w8(e.fitFlag, 1);
            e.call('textFit', [ent + G.name, 0, 1, A.font]);
            e.w8(e.fitFlag, 0);
        } else if (e.s32(e.L.kind) < 0) {
            // (a grid of the words: the name cut to what fits)
            e.call('scale', [0.78 * u]);
            let n = cvtt(w2 / (u * 5));
            n = (n + (spr === 0 ? -2 : -4)) | 0;
            if (n < 2) n = 1;
            const name = cstrBytes(e.read(ent + G.name, 0x60));
            this.path(n < name.length ? 'cell: name cut' : 'cell: name');
            e.call('text', [fit(name.subarray(0, n), 0x60).subarray(0, -1), 0]);
        } else {
            const lim = w2 * (spr === 0 ? 0.92 : 0.78), s = 0.78 * u;
            e.call('scale', [s]);
            const tw = e.call('textWidth', [A.font, ent + G.name]);
            if (lim > 0 && tw > lim) { this.path('cell: name scaled'); e.call('scale', [s * lim / tw]); } else this.path('cell: name');
            e.call('text', [ent + G.name, 0]);
        }
        e.write(A.drawState, saved);
    }
    scroll(b, ev) {
        const e = this.env, L = e.L, n = this.count();
        const rows = ((n + 1 + ((n + 1) >>> 31)) >> 1), last = (rows - 12) | 0;
        if (n < 25 || last === 0) return 1;
        if (ev === 3) {
            const h = e.f32(b + 0x2c);
            let v = F(F(e.s32(A.mouseY)) - e.f32(b + 0x14));
            v = F(v + h);
            const t = cvtt(F(F(F(F(last) * v) / F(h + h)) + 0.5));
            this.path('scroll: click');
            this.refresh(t);
        }
        const r = e.call('base', [b, ev]);
        if (ev !== 6) return r;
        const u = e.f32(A.unit), w = e.f32(b + 0x28);
        if (0 >= u || u >= w) return r;
        const h = e.f32(b + 0x2c), a = F(F(12 * h) / F(rows)), m = F(F(0.08) * h), th = m > a ? m : a;
        if (u >= th) return r;
        const k = F(F(F(F(e.s32(L.top)) * 2) / F(last)) - 1);
        const y = F(F(F(h - th) * k) + e.f32(b + 0x14));
        this.path('scroll: thumb');
        const saved = e.read(A.drawState, 0x60);
        e.call('translate', [e.f32(b + 0x10), y]);
        e.call('rotate', [0]);
        e.call('scale', [u]);
        e.call('colour', GOLD);
        e.call('frame', [F(w / u - 1), F(th / u - 1)]);
        e.write(A.drawState, saved);
        return r;
    }
    hover(b, ev) {
        const e = this.env, L = e.L;
        if (ev === 6) return e.call('base', [b, 6]);
        if (ev !== 7) return 1;
        const hv = e.s32(L.hovered);
        if (hv < 0 || hv >= this.count()) return 1;
        const ent = this.entry(hv), saved = e.read(A.drawState, 0x60);
        const x0 = e.f64(A.drawState), y0 = e.f64(A.drawState + 8), W2 = F(e.f32(b + 0x28) * 2), hd = F(e.f32(b + 0x2c) * 2), u = e.f32(A.unit);
        e.call('translate', [x0, -0.39 * hd + y0]);
        if (e.r32(ent + G.gold)) e.call('tint', TINT);
        const s = 0.8 * u, Wd = W2;
        if (e.s32(L.kind) < 0) e.call('scale', [s]);
        else {
            const lim = 0.9 * Wd;
            e.call('scale', [s]);
            const tw = e.call('textWidth', [A.font, ent + G.name]);
            if (lim > 0 && tw > lim) e.call('scale', [lim * s / tw]);
        }
        e.call('text', [ent + G.name, 0]);
        e.call('tint', [1, 1, 1]);
        const spr = e.s32(ent + G.sprite);
        if (spr > 0) {
            const sz = this.spriteSize(spr);
            if (sz.size) {
                const by = -hd * 0.18 + y0, sc = 0.23 * hd, kept = e.read(A.drawState, 0x60);
                e.call('translate', [x0, by]);
                e.call('scale', [sc / sz.size]);
                e.call('rotate', [0]);
                e.call('colour', [1, 1, 1, 1]);
                e.call('sprite', [sz.at, 0, 0]);
                e.write(A.drawState, kept);
            }
        }
        // the hover text in lines
        const buf = new Uint8Array(0x101);
        buf.set(fit(cstrBytes(e.read(ent + G.hover, 0x100)), 0x100));
        let per = cvtt(Wd / (4.65 * u));
        per = per >= 4 ? per : 3;
        let lines = 0;
        if (buf[0]) {
            const max = (per - 2) | 0, yoff = spr !== 0 ? 0.01 * hd : -0.21 * hd;
            let p = 0, line = 0;
            for (;;) {
                let brk = -1, j = 0;
                for (;;) {
                    const c = buf[p + j];
                    if (!c || c === 0x0a) break;
                    if (j === max) { if (brk <= 0) brk = max; j = brk; break; }
                    if (c === 0x20) brk = j;
                    j++;
                }
                const c = buf[p + j];
                const y = line * u * 9 + (yoff + y0);
                e.call('translate', [x0, y]);
                e.call('scale', [0.75 * u]);
                e.call('text', [cstrBytes(buf.subarray(p, p + j)), 0]);
                lines++;
                p = c === 0x20 || c === 0x0a ? p + j + 1 : p + j;
                if (j === 0) break;
                if ((line >>> 0) > 9) break;
                line++;
                if (!buf[p]) break;
            }
        }
        this.path(`hover: ${lines > 1 ? 'lines' : lines ? 'a line' : 'no text'}`);
        // the loot icons
        const lx = Wd * -0.37 + x0, lsc = 0.12 * hd;
        let idx = 0, icons = 0;
        for (let k = 0; k < 6; k++) {
            const ls = e.s32(ent + G.loot + 4 * k);
            if (!ls) continue;
            const q = (idx / 3) | 0, r = idx - 3 * q;
            const xo = F(r * W2) * 0.36, yo = q * 0.16 + 0.25;
            idx++;
            if (ls <= 0) continue;
            const sz = this.spriteSize(ls);
            if (!sz.size) continue;
            const kept = e.read(A.drawState, 0x60);
            e.call('translate', [xo + lx, yo * hd + y0]);
            e.call('scale', [lsc / sz.size]);
            e.call('rotate', [0]);
            e.call('colour', [1, 1, 1, 1]);
            e.call('sprite', [sz.at, 0, 0]);
            e.write(A.drawState, kept);
            icons++;
        }
        if (icons) this.path('hover: loot');
        e.write(A.drawState, saved);
        return 1;
    }
    up() { const e = this.env; return e.s32(e.L.shown) !== 0 && (e.call('ui', []) >>> 0) === A.uiGrid && (e.r32(A.scene) >>> 0) === (e.builder >>> 0); }
    // an event (slot 15's): 1 = used here
    filter(ev) {
        const e = this.env, L = e.L;
        if (!this.up()) return 0;
        const type = e.r32(ev);
        if (type === 0x300) {
            const sc = e.r32(ev + 0x10);
            if (sc === 0x4e || sc === 0x4b) { this.path(`keys: ${sc === 0x4e ? 'page down' : 'page up'}`); this.refresh((e.s32(L.top) + (sc === 0x4b ? -12 : 12)) | 0); return 1; }
            if (sc === 0x29 && !e.r8(ev + 0xd)) { this.path('keys: escape'); this.cancel(); return 1; }
            return 0;
        }
        if (type !== 0x403) return 0;
        let y = e.s32(ev + 0x14);
        if (e.r32(ev + 0x18) === 1) y = -y | 0;
        if (y === 0) return 1;
        this.path('wheel');
        this.refresh((e.s32(L.top) + (y <= 0 ? 2 : -2)) | 0);
        return 1;
    }
    // each frame: the entry under the pointer
    track() {
        const e = this.env, L = e.L;
        if (!this.up()) return;
        const w = e.call('hit', [F(e.s32(A.mouseX)), F(e.s32(A.mouseY))]) >>> 0;
        e.w32(L.hovered, -1);
        for (let i = 0; i < CELLS; i++) if ((e.r32(L.cells + 4 * i) >>> 0) === w) { e.w32(L.hovered, (2 * e.s32(L.top) + i) | 0); return; }
    }
}

// the calls' arguments as compared ('d' a double, 'f' a float, 'i' / 'p' a word, 's' a C string)
const SIG = { clear: '', layout: 'ff', create: 'iiisp', width: 'pf', height: 'pf', label: 'pi', base: 'pi', close: '', evaluate: 's', charAt: 'i',
    preview: 'i', go: 'p', translate: 'dd', rotate: 'd', scale: 'd', colour: 'ffff', tint: 'fff', frame: 'ff', sprite: 'pii', text: 'si', textFit: 'siip' };
const NATIVE = { clear: ['void', []], layout: ['void', ['float', 'float']], create: ['uint32', ['int', 'int', 'int', 'pointer', 'pointer']],
    width: ['void', ['pointer', 'float']], height: ['void', ['pointer', 'float']], screenW: ['float', []], screenH: ['float', []],
    label: ['int', ['pointer', 'int']], base: ['int', ['pointer', 'int']], close: ['void', []], evaluate: ['void', ['pointer']],
    charAt: ['uint32', ['int']], go: ['void', ['pointer']], translate: ['void', ['double', 'double']], rotate: ['void', ['double']],
    scale: ['void', ['double']], colour: ['void', ['float', 'float', 'float', 'float']], tint: ['void', ['float', 'float', 'float']],
    frame: ['void', ['float', 'float']], sprite: ['void', ['pointer', 'int', 'int']], text: ['void', ['pointer', 'int']],
    textFit: ['void', ['pointer', 'int', 'int', 'pointer']], open: ['void', ['pointer']], textWidth: ['double', ['pointer', 'pointer']], hit: ['uint32', ['float', 'float']], ui: ['uint32', []] };

class GridScreen {
    constructor(core) {
        this.core = core;
        this.test = Number(win().getEnv('DRTC_TEST_GRID')) || 0;
        this.compare = this.test === 1; this.driving = this.test >= 1;
        this.ab = { checks: 0, mismatches: 0, said: 0 };
        this.live = false; this.watching = false; this.frames = []; this.tickN = 0; this.boots = 0;
        this.paths = {};
        afterRareInit('grid screen', (m, p) => { try { this.afterInit(m, p); } catch (e) { this.fail('after dr_rare_init', e); } });
    }
    bind() {}
    begin() {}
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`grid screen ${what} failed`, e); }
    // (the main-menu feature's fitted text: its switch, a DLL of version 6 or later; the byte its text code
    // reads while a cell's name is drawn)
    fitText() { const d = this.dll; return !!d && d.version >= 6 && (d.flags.readU32() & 1) !== 0; }
    fitFlag() { return this.dll ? this.dll.base.add(DLL.fitFlag).toUInt32() : this.ownFlag.toUInt32(); }
    // cheat-words.js's dr-grid-open goes here while this screen is in
    takesOpen() { return this.live; }

    afterInit(m, p) {
        this.boots++;
        const version = p.readU32();
        if (version < 7) { if (this.boots === 1) log.warn(`grid screen: dr_rare_init's struct is version ${version}; the DLL keeps its screen`); return; }
        const dispatch = p.add(0x18).readPointer(), flags = p.add(0x24).readPointer();
        this.dll = { base: m.base, size: m.size, flags, version, dispatch };
        if (!(flags.readU32() & 4)) { if (this.boots === 1) log.info('grid screen: the cheats feature is off'); return; }
        // (the known build: its dr-grid-open sets its shown flag and opens its builder)
        const w = m.base.add(DLL.openWord);
        if (w.add(5).readU32() !== m.base.add(DLL.shown).toUInt32() || w.add(0x13).readU32() !== m.base.add(DLL.handlers.build).toUInt32()) {
            if (this.boots === 1) log.warn('grid screen: not the known dr_rare_unlocks.dll; the DLL keeps its screen');
            return;
        }
        if (this.compare) this.watchDll(m); else this.goLive(dispatch);
    }

    // ---- live: our state, our handlers; slot 15 wrapped ----
    goLive(dispatch) {
        if (!this.own) this.setUpOwn();
        const prev = dispatch.add(4 * 15).readPointer();
        if (!prev.equals(this.slot15)) {
            this.next15 = new NativeFunction(prev, 'int', ['pointer'], 'mscdecl');
            const range = Process.findRangeByAddress(dispatch), was = range ? range.protection : 'rw-';
            if (!was.includes('w')) Memory.protect(dispatch, 4 * 40, 'rw-');
            dispatch.add(4 * 15).writePointer(this.slot15);
            if (!was.includes('w')) Memory.protect(dispatch, 4 * 40, was);
        }
        if (!this.live) log.info(`grid screen: in JS (boot ${this.boots})`);
        this.live = true;
    }
    setUpOwn() {
        this.own = Memory.alloc(OWN.size);
        this.ownFlag = Memory.alloc(4);
        this.scratch = Array.from({ length: 4 }, () => Memory.alloc(0x110)); this.scratchAt = 0;
        const b = this.own.toUInt32();
        this.L = Object.fromEntries(LAYOUT_KEYS.map(k => [k, b + OWN[k]]));
        this.fns = {};
        for (const [name, [ret, args]] of Object.entries(NATIVE)) this.fns[name] = new NativeFunction(ptr(A[name]), ret, args, 'mscdecl');
        // (0x42b170 takes the character in eax)
        this.previewCode = Memory.alloc(Process.pageSize);
        Memory.patchCode(this.previewCode, 32, c => {
            const w = new X86Writer(c, { pc: this.previewCode });
            w.putMovRegRegOffsetPtr('eax', 'esp', 4); w.putJmpAddress(ptr(A.preview)); w.flush();
        });
        this.fns.preview = new NativeFunction(this.previewCode, 'void', ['int'], 'mscdecl');
        this.logic = new GridLogic(this.liveEnv());
        this.logic.paths = this.paths;
        const L = this.logic, cb = (name, f, ret, args) => new NativeCallback((...a) => { try { return f(...a); } catch (e) { this.fail(name, e); return 1; } }, ret, args, 'mscdecl');
        this.cbs = {
            build: cb('build', () => L.build(), 'void', []),
            back: cb('back', (b, ev) => L.back(b >>> 0, ev), 'int', ['uint32', 'int']),
            cell: cb('cell', (b, ev) => L.cell(b >>> 0, ev), 'int', ['uint32', 'int']),
            scroll: cb('scroll', (b, ev) => L.scroll(b >>> 0, ev), 'int', ['uint32', 'int']),
            hover: cb('hover', (b, ev) => L.hover(b >>> 0, ev), 'int', ['uint32', 'int']),
        };
        this.slot15 = new NativeCallback(ev => {
            const r = this.next15(ev);
            try { if (r && !ev.isNull() && this.logic.filter(ev.toUInt32())) ev.writeU32(0); } catch (e) { this.fail('slot 15', e); }
            return r;
        }, 'int', ['pointer'], 'mscdecl');
    }
    liveEnv() {
        const P = a => ptr(a >>> 0), self = this;
        const kept = new Map(); // (a widget's text: the widget keeps the pointer)
        const arg = (v, kind, keep) => {
            if (kind !== 'pointer') return v;
            if (v instanceof Uint8Array) {
                if (keep) {
                    const k = latin(v);
                    if (!kept.has(k)) { const m = Memory.alloc(v.length + 1); m.writeByteArray(Array.from(v).concat([0])); kept.set(k, m); }
                    return kept.get(k);
                }
                const s = self.scratch[self.scratchAt++ % self.scratch.length];
                s.writeByteArray(Array.from(v.subarray(0, 0x10f)).concat([0]));
                return s;
            }
            return P(v);
        };
        return {
            L: this.L, get builder() { return self.cbs ? self.cbs.build.toUInt32() : 0; },
            r8: a => P(a).readU8(), r16: a => P(a).readU16(), r32: a => P(a).readU32(), s32: a => P(a).readS32(),
            f32: a => P(a).readFloat(), f64: a => P(a).readDouble(),
            w8: (a, v) => P(a).writeU8(v), w16: (a, v) => P(a).writeU16(v), w32: (a, v) => P(a).writeS32(v | 0), wf32: (a, v) => P(a).writeFloat(v),
            read: (a, n) => new Uint8Array(P(a).readByteArray(n)), write: (a, b) => P(a).writeByteArray(b),
            call: (name, args) => {
                const sig = NATIVE[name] ? NATIVE[name][1] : ['int'];
                const r = self.fns[name](...args.map((v, k) => arg(v, sig[k], name === 'create')));
                return typeof r === 'object' && r !== null && r.toUInt32 ? r.toUInt32() : r;
            },
            handler: name => self.cbs[name].toUInt32(),
            fitText: () => self.fitText(), get fitFlag() { return self.fitFlag(); },
        };
    }
    // dr-grid-open (cheat-words.js's grid): ours shown
    open(grid) {
        if (!this.live || !this.own) return false;
        const e = this.logic.env, L = this.L, n = Math.min(grid.entries.length, MAX);
        e.write(L.title, grid.title);
        grid.entries.slice(0, n).forEach((x, i) => e.write(L.entries + i * ENTRY, x));
        e.w32(L.count, n);
        // (a new grid: its scroll and marks as dr-grid-begin left them; opened again: as the screen left them)
        if (grid.began !== this.seenBegan) {
            this.seenBegan = grid.began;
            e.w32(L.top, grid.r264); e.w32(L.hovered, grid.r268); e.w32(L.current, grid.r270); e.w32(L.kind, grid.r274);
        }
        e.w32(L.shown, 1);
        this.fns.open(this.cbs.build);
        this.paths.open = (this.paths.open || 0) + 1;
        return true;
    }

    tick() {
        this.tickN++;
        if (this.live && this.logic) { try { this.logic.track(); } catch (e) { this.fail('the pointer', e); } }
        if (this.driving && this.dll && (this.live || this.watching)) { try { this.drive(); } catch (e) { this.fail('drive', e); } }
        if (this.compare && this.watching && this.tickN % 1800 === 0) log.info(`grid screen: ${this.abText()}`);
    }

    // ---- A/B: the DLL's screen runs; ours beside each of its handlers ----
    watchDll(m) {
        if (this.watching) return;
        this.watching = true;
        const self = this, base = m.base, end = m.base.add(m.size), H = DLL.handlers;
        const inDll = p => p.compare(base) >= 0 && p.compare(end) < 0;
        this.dllL = Object.fromEntries(LAYOUT_KEYS.map(k => [k, base.add(DLL[k]).toUInt32()]));
        this.real = {};
        for (const name of ['screenW', 'screenH', 'textWidth', 'hit', 'ui']) this.real[name] = new NativeFunction(ptr(A[name]), ...NATIVE[name], 'mscdecl');
        const top = () => self.frames[self.frames.length - 1];
        const RET = ['create', 'base', 'label', 'charAt'];
        for (const [name, sig] of Object.entries(SIG)) {
            if (name === 'preview') continue;
            const keep = RET.includes(name);
            Interceptor.attach(ptr(A[name]), {
                onEnter() {
                    const fr = top();
                    if (!fr || fr.inside || !inDll(this.returnAddress)) return;
                    this.fr = fr; fr.inside = true;
                    try { fr.dllCalls.push(`${name}(${readArgs(sig, this.context.esp)})`); } catch (e) { self.fail('A/B game calls', e); }
                },
                onLeave(r) {
                    if (!this.fr) return;
                    this.fr.inside = false;
                    if (keep) (this.fr.rets[name] = this.fr.rets[name] || []).push(r.toUInt32());
                },
            });
        }
        // (a text's width depends on the draw state when it is measured: measured as the DLL measures it, for ours)
        Interceptor.attach(ptr(A.textWidth), { onEnter() {
            const fr = top();
            if (!fr || fr.inside || !inDll(this.returnAddress)) return;
            try { (fr.rets.textWidth = fr.rets.textWidth || []).push(self.real.textWidth(this.context.esp.add(4).readPointer(), this.context.esp.add(8).readPointer())); } catch (e) { self.fail('A/B textWidth', e); }
        } });
        // (the maker's refresh: the DLL calls its own slot 5 handler, the character in eax)
        // (the maker's refresh may call the DLL's other handlers, and the game: not this frame's calls; the part the
        // pick set kept as it is now)
        const charAt = new NativeFunction(ptr(A.charAt), 'uint32', ['int'], 'mscdecl');
        Interceptor.attach(base.add(0x8640), {
            onEnter() {
                const fr = top();
                if (!fr || fr.inside || !inDll(this.returnAddress)) return;
                this.fr = fr; fr.inside = true;
                try {
                    fr.dllCalls.push(`preview(${this.context.eax.toInt32()})`);
                    const ch = charAt(this.context.eax.toInt32()) >>> 0;
                    if (ch) fr.atPreview = { a: ch, b: new Uint8Array(ptr(ch).readByteArray(0x2e0)) };
                } catch (e) { self.fail('A/B preview', e); }
            },
            onLeave() { if (this.fr) this.fr.inside = false; },
        });
        for (const name of ['build', 'back', 'cell', 'scroll', 'hover', 'filter']) {
            Interceptor.attach(base.add(H[name]), {
                onEnter(a) {
                    let fr = null;
                    try { fr = self.enter(name, name === 'filter' ? [this.context.ecx.toUInt32()] : name === 'build' ? [] : [a[0].toUInt32(), a[1].toInt32()]); } catch (e) { self.fail(`A/B ${name}`, e); }
                    this.fr = fr; if (fr) self.frames.push(fr);
                },
                onLeave(r) {
                    if (!this.fr) return;
                    self.frames.pop();
                    try { self.leave(this.fr, r.toInt32()); } catch (e) { self.fail(`A/B ${name}`, e); }
                },
            });
        }
        log.info(`grid screen: A/B against the DLL's screen (boot ${this.boots})`);
    }
    enter(name, args) {
        const d = this.dll, fr = { name, args, dllCalls: [], rets: {}, snaps: [] };
        const snap = (a, n) => fr.snaps.push({ a: a >>> 0, b: new Uint8Array(ptr(a >>> 0).readByteArray(n)) });
        snap(this.dllL.count, 0x80); snap(A.scene, 4); snap(A.mouseX, 8);
        // (the title and the page text: the builder makes their labels before it writes the page text)
        snap(this.dllL.title, 0x78);
        if (name === 'filter') snap(args[0], 0x20);
        else if (args.length) snap(args[0], 0x100); // (the widget: closing the screen reuses it)
        if (name === 'build') this.movedAt = this.tickN; // (nothing hovered until the DLL's next frame)
        fr.ui = this.real.ui() >>> 0;
        fr.fit = this.fitText();
        fr.other = name === 'filter' && (d.base.add(DLL.other1).readS32() !== 0 || d.base.add(DLL.other2).readS32() !== 0);
        // the entry under the pointer, as the DLL's per-frame handler found it (checked where it is drawn; not
        // just after the pointer moved, by whatever moved it)
        const at = `${ptr(A.mouseX).readS32()},${ptr(A.mouseY).readS32()}`;
        if (at !== this.pointerAt) { this.pointerAt = at; this.movedAt = this.tickN; }
        if (name === 'hover' && args[1] === 7 && this.tickN - (this.movedAt || -9) > 2) {
            const { env } = this.shadowEnv(fr), L = new GridLogic(env);
            const was = env.s32(this.dllL.hovered);
            L.track();
            if (L.up()) this.check('the entry under the pointer', env.s32(this.dllL.hovered), was);
        }
        return fr;
    }
    shadowEnv(fr) {
        const self = this, over = new Map(), calls = [], d = this.dll;
        const byte = a => {
            const v = over.get(a);
            if (v !== undefined) return v;
            for (const s of fr.snaps) if (a >= s.a && a < s.a + s.b.length) return s.b[a - s.a];
            return ptr(a).readU8();
        };
        const read = (a, n) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = byte((a + k) >>> 0); return b; };
        const write = (a, b) => { for (let k = 0; k < b.length; k++) over.set((a + k) >>> 0, b[k]); };
        const dv = new DataView(new ArrayBuffer(8));
        const num = (a, n, f) => { const b = read(a, n); b.forEach((x, k) => dv.setUint8(k, x)); return f(dv); };
        const put = (a, n, f) => { f(dv); write(a, Array.from({ length: n }, (_, k) => dv.getUint8(k))); };
        const cstr = a => { let s = ''; for (let k = 0; k < 0x400; k++) { const c = byte((a + k) >>> 0); if (!c) break; s += String.fromCharCode(c); } return s; };
        const env = {
            L: this.dllL, builder: d.base.add(DLL.handlers.build).toUInt32(),
            r8: a => byte(a >>> 0), r16: a => num(a, 2, v => v.getUint16(0, true)), r32: a => num(a, 4, v => v.getUint32(0, true)),
            s32: a => num(a, 4, v => v.getInt32(0, true)), f32: a => num(a, 4, v => v.getFloat32(0, true)), f64: a => num(a, 8, v => v.getFloat64(0, true)),
            w8: (a, v) => write(a, [v & 0xff]), w16: (a, v) => put(a, 2, x => x.setUint16(0, v, true)), w32: (a, v) => put(a, 4, x => x.setInt32(0, v | 0, true)),
            wf32: (a, v) => put(a, 4, x => x.setFloat32(0, v, true)), read, write,
            call: (name, args) => {
                if (SIG[name] !== undefined) calls.push(`${name}(${oursArgs(SIG[name], args, cstr)})`);
                if (fr.rets[name]) return fr.rets[name].shift() || 0;
                if (name === 'ui') return fr.ui;
                if (name === 'screenW' || name === 'screenH') return self.real[name]();
                if (name === 'textWidth') return self.real.textWidth(ptr(args[0] >>> 0), ptr(args[1] >>> 0));
                if (name === 'hit') return self.real.hit(args[0], args[1]) >>> 0;
                return 0;
            },
            handler: name => d.base.add(DLL.handlers[name]).toUInt32(),
            fitText: () => fr.fit, fitFlag: d.base.add(DLL.fitFlag).toUInt32(),
        };
        return { env, over, calls };
    }
    leave(fr, r) {
        if (fr.other) return; // (another feature's state took the event first)
        const { env, over, calls } = this.shadowEnv(fr), L = new GridLogic(env);
        L.paths = this.paths;
        let ours;
        if (fr.name === 'build') ours = (L.build(), null);
        else if (fr.name === 'filter') ours = L.filter(fr.args[0]);
        else ours = L[fr.name](fr.args[0], fr.args[1]);
        const what = `${fr.name}${fr.args.length > 1 ? ` (${fr.args[1]})` : ''}`;
        if (fr.name === 'filter') { if (!ours) return; this.check('filter: used', 1, r); } else if (ours !== null) this.check(`${what}: the answer`, ours | 0, r | 0);
        this.check(`${what}: the game's functions called`, calls.join(' '), fr.dllCalls.join(' '));
        let bad = 0;
        for (const [a, v] of over) {
            // (the part a pick set: as it was when the DLL refreshed the maker; the maker's code after may change it)
            const at = fr.atPreview, now = at && a >= at.a && a < at.a + at.b.length ? at.b[a - at.a] : ptr(a).readU8();
            if (now !== v && bad++ < 3) this.check(`${what}: +0x${(a - this.dll.base.toUInt32()).toString(16)} (0x${a.toString(16)}) after`, v, now);
        }
        if (!bad) this.check(`${what}: what it wrote`, 0, 0);
    }
    check(what, ours, theirs) {
        this.ab.checks++;
        if (ours === theirs) return;
        this.ab.mismatches++;
        if (this.ab.said++ < 30) log.error(`grid screen A/B: ${what}: ours ${ours}, the DLL's ${theirs}`);
    }
    abText() { return `A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches; paths ${JSON.stringify(this.paths)}`; }

    // ---- the drive (DRTC_TEST_GRID): on the title, grids of the words opened and used through SDL events ----
    drive() {
        if (this.tickN % 20) return;
        const v = vm(), d = this.dll;
        if (!this.ev) {
            const sdl = Process.findModuleByName('SDL2.dll'), sf = (n, r, a) => new NativeFunction(sdl.getExportByName(n), r, a, 'mscdecl');
            this.push = sf('SDL_PushEvent', 'int', ['pointer']);
            const w = sf('SDL_GL_GetCurrentWindow', 'pointer', [])();
            this.windowId = w.isNull() ? 1 : sf('SDL_GetWindowID', 'uint32', ['pointer'])(w);
            this.ev = Memory.alloc(56); this.uiFn = new NativeFunction(ptr(A.ui), 'uint32', [], 'mscdecl');
            this.round = 0; this.step = 0; this.wait = 6;
        }
        if (this.pendingUp) { const [x, y] = this.pendingUp; this.pendingUp = null; this.button(0x402, x, y); return; }
        if (this.wait > 0) { this.wait--; return; }
        const L = this.live ? this.L : this.dllL, builder = this.live ? this.cbs.build.toUInt32() : d.base.add(DLL.handlers.build).toUInt32();
        const up = ptr(L.shown).readS32() && (this.uiFn() >>> 0) === A.uiGrid && (ptr(A.scene).readU32() >>> 0) === builder;
        if (!up) {
            if (this.opened) { this.opened = false; this.round++; log.info(`grid screen: drive round ${this.round} done; ${this.compare ? this.abText() : `paths ${JSON.stringify(this.paths)}`}`); }
            if (this.round >= 10) { if (!this.saidDone) { this.saidDone = true; log.info(`grid screen: drive done; ${this.compare ? this.abText() : `paths ${JSON.stringify(this.paths)}`}`); } return; }
            if ((((this.uiFn() | 0x20) >>> 0)) !== 0x4d147c || !v.find('dr-grid-open') || !v.find('drt-grid-begin')) return;
            this.openTestGrid(v);
            this.opened = true; this.step = 0; this.wait = 2;
            return;
        }
        if (!this.opened) return; // (a grid this drive didn't open: the maker's picker's)
        const s = this.step++, W = this.real ? this.real.screenW() : this.fns.screenW(), H = this.real ? this.real.screenH() : this.fns.screenH();
        const cellAt = i => { const w = ptr(ptr(L.cells + 4 * i).readU32()); return [Math.round(w.add(0x10).readFloat()), Math.round(w.add(0x14).readFloat())]; };
        if (s < 6 || (s >= 13 && s < 16)) this.motion(...cellAt((s * 5 + this.round) % CELLS));
        else if (s === 6 || s === 7) this.wheel(-1);
        else if (s === 8) this.wheel(1);
        else if (s === 9 || s === 11) this.key(0x4e, 0x4000004e);
        else if (s === 10) this.key(0x4b, 0x4000004b);
        else if (s === 12) { const x = Math.round(W * F(0.7)), y = Math.round(H * (F(0.498) + 0.25 * F(0.763))); this.motion(x, y); this.button(0x401, x, y); this.pendingUp = [x, y]; }
        else if (s >= 16) {
            const how = this.round % 3;
            if (how === 0) { const [x, y] = cellAt(this.round % 4); this.motion(x, y); this.button(0x401, x, y); this.pendingUp = [x, y]; }
            else if (how === 1) this.key(0x29, 27);
            else { const x = Math.round(W * F(0.074)), y = Math.round(H * F(0.064)); this.motion(x, y); this.button(0x401, x, y); this.pendingUp = [x, y]; }
            this.wait = 4;
        }
    }
    openTestGrid(v) {
        const sizes = [3, 24, 25, 61, 400, 0, 26, 48, 49, 130], n = sizes[this.round % sizes.length];
        let seed = 31 + this.round;
        const rnd = k => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % k; };
        const words = 'the a road zombie car gas food medical ammo long-distance-word-without-any-break-at-all survivor\n end'.split(' ');
        const text = k => { const out = []; for (let i = 0; i < k; i++) out.push(words[rnd(words.length)]); return out.join(' ').replace(/"/g, ''); };
        const title = `TEST GRID ${n} ${text(6)}`;
        v.evaluate(`' drop to dr-grid-picked ' noop to dr-grid-cancelled "${title}" dr-grid-begin`);
        for (let i = 0; i < n; i++) {
            const name = i % 9 === 0 ? text(8) : text(1 + rnd(3)), hover = i % 5 === 0 ? '' : text(rnd(60));
            v.evaluate(`${i * 7 - 3} "${name}" "${hover}" ${rnd(4) ? 1 + rnd(200) : 0} ${rnd(3) === 0 ? 1 : 0} dr-grid-entry`);
            const loot = rnd(9);
            for (let k = 0; k < loot; k++) v.evaluate(`${rnd(5) ? 1 + rnd(200) : 0} dr-grid-loot`);
        }
        v.evaluate('dr-grid-open');
        this.movedAt = this.tickN + 2; // (built from inside the frame hook, unseen: nothing hovered until the DLL's next frame)
        log.info(`grid screen: drive: a grid of ${n} opened (round ${this.round})`);
    }
    motion(x, y) {
        const e = this.ev; e.writeByteArray(new Uint8Array(56));
        e.writeU32(0x400); e.add(8).writeU32(this.windowId); e.add(20).writeS32(x); e.add(24).writeS32(y);
        e.add(28).writeS32(x - ptr(A.mouseX).readS32()); e.add(32).writeS32(y - ptr(A.mouseY).readS32());
        this.push(e);
        ptr(A.mouseX).writeS32(x); ptr(A.mouseY).writeS32(y);
        this.movedAt = this.tickN; // (the DLL found the entry under the pointer before this, this frame: the A/B check waits)
    }
    button(type, x, y) {
        const e = this.ev; e.writeByteArray(new Uint8Array(56));
        e.writeU32(type); e.add(8).writeU32(this.windowId); e.add(16).writeU8(1); e.add(17).writeU8(type === 0x401 ? 1 : 0); e.add(18).writeU8(1);
        e.add(20).writeS32(x); e.add(24).writeS32(y);
        this.push(e);
    }
    wheel(y) {
        const e = this.ev; e.writeByteArray(new Uint8Array(56));
        e.writeU32(0x403); e.add(8).writeU32(this.windowId); e.add(20).writeS32(y);
        this.push(e);
    }
    key(scancode, sym) {
        const e = this.ev;
        for (const type of [0x300, 0x301]) {
            e.writeByteArray(new Uint8Array(56));
            e.writeU32(type); e.add(8).writeU32(this.windowId); e.add(12).writeU8(type === 0x300 ? 1 : 0);
            e.add(16).writeS32(scancode); e.add(20).writeS32(sym);
            this.push(e);
        }
    }
}

// a call's arguments off the stack (the DLL's), and as ours passes them
function readArgs(sig, sp) {
    const out = [];
    let o = 4;
    for (const k of sig) {
        const a = sp.add(o);
        if (k === 'd') { out.push(String(a.readDouble())); o += 8; continue; }
        out.push(k === 'f' ? String(a.readFloat()) : k === 'i' ? String(a.readS32()) : k === 'p' ? String(a.readU32()) : JSON.stringify(a.readPointer().isNull() ? '' : a.readPointer().readCString() || ''));
        o += 4;
    }
    return out.join();
}
function oursArgs(sig, args, cstr) {
    return [...sig].map((k, i) => {
        const v = args[i];
        if (k === 'd') return String(v);
        if (k === 'f') return String(F(v));
        if (k === 'i') return String(v | 0);
        if (k === 'p') return String(v >>> 0);
        return JSON.stringify(v instanceof Uint8Array ? latin(v) : cstr(v >>> 0));
    }).join();
}

module.exports = { GridScreen, GridLogic, A, DLL, OWN, ENTRY, MAX, CELLS, G, FIELD, PLACE, CELL, SIG, cvtt, bytesOf, fit, latin, LAYOUT_KEYS, NATIVE };
