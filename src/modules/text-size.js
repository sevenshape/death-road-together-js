'use strict';
// The text size, ported from src/online/lobby_ui.h (text_size::load / options) and src/menu_layout.h:
//  - the preference (70-130 %, "online-ui.ini" in the save folder: TextPercent, or the older TextSize);
//  - the Options page's UI TEXT SIZE slider: found or added, placed on the native controls row when it's
//    free, else in any free area of the page, else beside Fast Text; its events snap the native slider's
//    0-100 range to the seven sizes and save the choice;
//  - every frame, the gaps between neighbouring buttons (so scaled labels don't touch) and the display
//    mode captions.
//  - the scaling of each text draw: 8 of the game's calls to its text functions (a button's label, a label,
//    a span of text) are pointed here; each draws at the chosen size and puts the game's scale back
//    (lobby_ui.h's text_size::label / span / wrap). DRT_PROFILE=1 logs how many a second.

const log = require('../log');
const win = () => require('../win32'); // (lazy: Node loads this file for textLevel's test)

const f = Math.fround;
const fabs = Math.abs;
const LABELS = [70, 80, 90, 100, 110, 120, 130].map(p => `UI TEXT SIZE: ${p}%`);
const Handler = { DisplayMode: 0x487490, Square1: 0x487580, Square2: 0x487610 };
const Target = { Controls: 0x4d153c, Last: 0x4d150c, Hidden1: 0x4d151c, Hidden2: 0x4d152c };
const STOCK_CONTROLS_LABEL = 0x4d7158;
const P = a => (typeof ptr === 'function' ? ptr(a) : null); // (Node loads this file for textLevel's test)
const BUTTONS = P(0x6ca300), COUNT = P(0x6ca2e0), BUTTON_BYTES = 0x150;
const SCALES = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3].map(f); // (floats, as the C++ multiplied by)
const SCALE = P(0x4d10d8), UNIT = P(0x4d14ac);
const Draw = { Wrap: 0x47ad50, Label: 0x4038b0, Span: 0x403630 };
// the calls pointed at the wrappers: [call site, the function it calls, which wrapper, opcode (call / jmp)]
const SITES = [[0x433068, Draw.Wrap, 'wrap'], [0x433089, Draw.Wrap, 'wrap'], [0x432b00, Draw.Wrap, 'wrap'], [0x432d29, Draw.Wrap, 'wrap'],
    [0x474b31, Draw.Label, 'label'], [0x474b76, Draw.Label, 'label', 0xe9], [0x41bf58, Draw.Span, 'span'], [0x41c0b7, Draw.Label, 'label']];

class TextSize {
    constructor(core) {
        this.core = core;
        const fn = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
        this.g = {
            width: fn(0x404e00, 'float', []), height: fn(0x404e20, 'float', []),
            setW: fn(0x41ca70, 'void', ['pointer', 'float']), setH: fn(0x41caf0, 'void', ['pointer', 'float']),
            addButton: fn(0x41cb70, 'pointer', ['float', 'float', 'int', 'pointer', 'pointer']), sliderInit: fn(0x41cb30, 'void', ['pointer']),
            sliderDefault: fn(0x47bca0, 'int', ['pointer', 'int']), drawLabel: fn(0x474a80, 'void', ['pointer', 'int', 'int', 'pointer']),
        };
        const k = Process.getModuleByName('kernel32.dll');
        this.getInt = new NativeFunction(k.getExportByName('GetPrivateProfileIntA'), 'uint32', ['pointer', 'pointer', 'int', 'pointer'], 'stdcall');
        this.writeString = new NativeFunction(k.getExportByName('WritePrivateProfileStringA'), 'int', ['pointer', 'pointer', 'pointer', 'pointer'], 'stdcall');
        this.labels = LABELS.map(s => Memory.allocAnsiString(s));
        this.strings = {};
        this.str = s => this.strings[s] || (this.strings[s] = Memory.allocAnsiString(s));
        this.value = Memory.alloc(4); // the native slider's 0-100 value
        this.file = '';
        this.boxes = []; this.boxesCount = -1; // the gaps' memory of each button
        const cb = (name, f2, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f2(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.slider = cb('slider', (b, e) => this.onSlider(b, e), 'int', ['pointer', 'int'], 0);
        this.callbacks = [
            cb('load', () => this.load(), 'void', [], undefined),
            cb('options', () => this.options(), 'void', [], undefined),
            cb('gaps', () => this.gaps(), 'void', [], undefined),
        ];
        core.textClaim(...this.callbacks); // before drt_start
        // the draw wrappers: a failure draws at the game's own size
        const draw = {
            wrap: new NativeFunction(ptr(Draw.Wrap), 'int', ['pointer', 'int'], 'mscdecl'),
            label: new NativeFunction(ptr(Draw.Label), 'int', ['pointer', 'pointer', 'int', 'int'], 'mscdecl'),
            span: new NativeFunction(ptr(Draw.Span), 'int', ['pointer', 'pointer', 'int', 'int', 'int'], 'mscdecl'),
        };
        this.draws = 0; this.drawing = false;
        const wrapped = (name, ret, args, body) => new NativeCallback((...a) => {
            this.draws++;
            try { return body(...a); } catch (e) { this.fail(name, e); return draw[name](...a); }
        }, ret, args, 'mscdecl');
        this.wrappers = {
            label: wrapped('label', 'int', ['pointer', 'pointer', 'int', 'int'], (font, s, align, effect) => this.scaled(() => draw.label(font, s, align, effect))),
            span: wrapped('span', 'int', ['pointer', 'pointer', 'int', 'int', 'int'], (font, s, n, align, effect) => this.scaled(() => draw.span(font, s, n, align, effect))),
            // event 6 paints the button's face at its own size; only the label (7) and its wrapping scale
            wrap: wrapped('wrap', 'int', ['pointer', 'int'], (b, event) => {
                if (event !== 7) return draw.wrap(b, event);
                const prior = UNIT.readFloat();
                UNIT.writeFloat(f(prior * SCALES[this.level()]));
                try { return this.scaled(() => draw.wrap(b, event)); } finally { UNIT.writeFloat(prior); }
            }),
        };
    }
    // a wrapped draw calls back into the same text functions: scale once, and put the scale back after
    scaled(drawIt) {
        if (this.drawing) return drawIt();
        const x = SCALE.readDouble(), y = SCALE.add(8).readDouble(), k = SCALES[this.level()];
        this.drawing = true;
        SCALE.writeDouble(x * k); SCALE.add(8).writeDouble(y * k);
        try { return drawIt(); } finally { SCALE.writeDouble(x); SCALE.add(8).writeDouble(y); this.drawing = false; }
    }
    // point the game's calls at the wrappers (all or none: each must still call what it called)
    hookDraws() {
        for (const [at, target, , op = 0xe8] of SITES) {
            const site = ptr(at);
            if (site.readU8() !== op || site.add(5).add(site.add(1).readS32()).toUInt32() !== target) { log.warn(`text size: the draw call at ${site} is not the expected one; text stays at the game's size`); return; }
        }
        for (const [at, , name, op = 0xe8] of SITES) {
            const site = ptr(at), to = this.wrappers[name];
            Memory.patchCode(site, 5, code => { code.writeU8(op); code.add(1).writeS32(to.sub(site.add(5)).toInt32()); });
        }
        log.info(`text size: ${SITES.length} draw calls wrapped`);
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`text size ${what} failed`, e);
    }
    bind() {}
    begin() {
        this.hookDraws();
        this.profile = !!win().getEnv('DRT_PROFILE'); this.drawsAt = Date.now();
        const at = parseInt(win().getEnv('DRTC_TEST_OPTIONS') || '', 10);
        this.testOptions = at > 0 ? Date.now() + at : 0;
    }
    // test: DRTC_TEST_OPTIONS=ms clicks the title's OPTIONS once, that long after start (as a click would)
    tick() {
        if (this.profile && Date.now() - this.drawsAt >= 10000) {
            log.info(`text size: ${Math.round(this.draws * 1000 / (Date.now() - this.drawsAt))} wrapped draws a second`);
            this.draws = 0; this.drawsAt = Date.now();
        }
        if (!this.testOptions || Date.now() < this.testOptions) return;
        this.testOptions = 0;
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i);
            let label = null; try { const p = b.add(0xc8).readPointer(); label = p.isNull() ? null : p.readCString(); } catch (e) { label = null; }
            if (label !== 'OPTIONS') continue;
            const target = b.add(0xe0).readS32();
            log.info(`test: going to OPTIONS' screen ${target.toString(16)}`);
            new NativeFunction(ptr(0x474780), 'void', ['int'], 'mscdecl')(target); // the game's own screen change
            return;
        }
        log.warn('test: no OPTIONS button');
    }

    get levelPtr() { return this._level || (this._level = this.core.textLevel()); }
    level() { return this.levelPtr.readS32(); }

    // the one text size (since the main-menu port): online-ui.ini; when it has none yet, the main-menu
    // feature's menu-ui.ini (the feature pack's own copy of this preference, same rules). Saved to online-ui.ini.
    load() {
        if (this.file) return;
        this.file = `${this.core.saveDir}\\online-ui.ini`;
        const display = this.str('Display');
        const reader = file => {
            const path = Memory.allocAnsiString(file);
            return key => { const v = this.getInt(display, this.str(key), -1, path) | 0; return v === -1 ? null : v; };
        };
        let level = textLevel(reader(this.file));
        if (level === undefined) {
            level = textLevel(reader(`${this.core.saveDir}\\menu-ui.ini`));
            if (level !== undefined && level !== null) log.info(`text size: ${70 + 10 * level}% from menu-ui.ini (the main-menu feature's)`);
        }
        if (level !== undefined && level !== null) this.levelPtr.writeS32(level);
    }

    // the slider's events (menu_slider_event): the native slider keeps its handle and drag; snap to 7 sizes
    onSlider(b, event) {
        this.value.writeS32(Math.trunc((this.level() * 100 + 3) / 6));
        b.add(0xe8).writePointer(this.value);
        if (event === 7) { this.g.drawLabel(this.labels[this.level()], 1, 1, ptr(0xa3fb04)); return 1; }
        const result = this.g.sliderDefault(b, event);
        if (event >= 1 && event <= 3) {
            const next = Math.trunc((this.value.readS32() * 6 + 50) / 100);
            if (next >= 0 && next <= 6 && next !== this.level()) {
                if (this.writeString(this.str('Display'), this.str('TextPercent'), Memory.allocAnsiString(String(70 + 10 * next)), Memory.allocAnsiString(this.file)))
                    this.levelPtr.writeS32(next);
            }
        }
        b.add(0xc8).writePointer(this.labels[this.level()]);
        return result;
    }

    count() { return COUNT.readS32(); }
    btn(i) { return BUTTONS.add(BUTTON_BYTES * i); }
    sliderFind() {
        for (let i = 0; i < this.count(); i++) { if (this.btn(i).add(0xe4).readPointer().equals(this.slider)) return this.btn(i); }
        return null;
    }
    sliderAdd() {
        if (this.count() >= 299) return null;
        const b = this.g.addButton(0, 0, 0, this.labels[this.level()], this.slider);
        b.add(8).writeS32(128); this.g.sliderInit(b);
        return b;
    }
    position(b, x, y, w, h) {
        const sw = this.g.width(), sh = this.g.height();
        b.add(16).writeFloat(f(sw * x)); b.add(20).writeFloat(f(sh * y)); this.g.setW(b, f(sw * w)); this.g.setH(b, f(sh * h));
    }
    // party_game.h free_area (online controls left out: the title's, which aren't on the Options page)
    freeArea(x, y, w, h, first = null, second = null) {
        const sw = this.g.width(), sh = this.g.height(), t = this.core.titleRefs(), kick = this.core.modules.TitleLayout && this.core.modules.TitleLayout.kick;
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i);
            if ((first && b.equals(first)) || (second && b.equals(second)) || b.add(0xbd).readU8()) continue;
            const handler = b.add(0xe4).readPointer(), action = b.add(0xe8).readPointer();
            if (handler.equals(t.card) || (handler.equals(ptr(0x47b960)) && (action.equals(t.invite) || action.equals(t.toggle) || action.equals(t.leaveLobby) ||
                action.equals(t.kickNative) || (kick && action.equals(kick))))) continue;
            if (fabs(f(b.add(16).readFloat() - f(sw * x))) < f(f(b.add(0x20).readFloat() + f(sw * w)) * f(0.5)) &&
                fabs(f(b.add(20).readFloat() - f(sh * y))) < f(f(b.add(0x24).readFloat() + f(sh * h)) * f(0.5))) return false;
        }
        return true;
    }

    // the Options page (text_size::options)
    options() {
        let b = this.sliderFind();
        let local = null, last = null;
        for (let i = 0; i < this.count(); i++) {
            const control = this.btn(i), target = control.add(0xe0).readU32();
            if (target === Target.Controls) {
                local = control;
                if (control.add(0xc8).readPointer().equals(ptr(STOCK_CONTROLS_LABEL))) control.add(0xc8).writePointer(this.str('Controls'));
            } else if (target === Target.Last || target === Target.Hidden1 || target === Target.Hidden2) {
                if (target === Target.Last) last = control;
                control.add(0xbd).writeU8(1); control.add(0xbe).writeU8(1);
                // the feature pack still paints disabled controls: move their visual origin off screen
                control.add(24).writeFloat(f(-4 * this.g.width()));
            }
        }
        if (b) return;
        // the native controls row, when another mod has left it available
        if (local && last && !local.add(0xbd).readU8() && fabs(f(local.add(20).readFloat() - last.add(20).readFloat())) < 1) {
            const sw = this.g.width(), sh = this.g.height();
            const left = f(f(local.add(16).readFloat() - f(local.add(32).readFloat() * f(0.5))) / sw);
            const right = f(f(last.add(16).readFloat() + f(last.add(32).readFloat() * f(0.5))) / sw);
            const y = f(local.add(20).readFloat() / sh), h = f(local.add(36).readFloat() / sh);
            const half = f(f(right - left) * f(0.5));
            // (the stock heading's frame overlaps the row's border)
            if (half > f(0.2) && this.freeArea(f(left + half), y, f(2 * half), f(h * f(0.88)), local, b)) {
                if (!b) b = this.sliderAdd();
                if (b) {
                    const width = f(half - f(0.005));
                    this.position(local, f(left + f(width * f(0.5))), y, width, h);
                    this.position(b, f(right - f(width * f(0.5))), y, width, h);
                    return;
                }
            }
        }
        if (b) return;
        // any unused area of the stock Options page, modded layouts included
        for (const y of [0.94, 0.06, 0.87, 0.13, 0.80, 0.20, 0.73, 0.27, 0.66, 0.34, 0.59, 0.41, 0.52].map(f)) {
            for (const x of [0.80, 0.20, 0.5].map(f)) {
                if (!this.freeArea(x, y, f(0.28), f(0.05))) continue;
                const control = this.sliderAdd();
                if (control) this.position(control, x, y, f(0.28), f(0.05));
                return;
            }
        }
        // a full layout still has room on the Fast Text row
        for (let i = 0; i < this.count(); i++) {
            const row = this.btn(i);
            let label = null; try { const p = row.add(0xc8).readPointer(); label = p.isNull() ? null : p.readCString(); } catch (e) { label = null; }
            if (label !== 'Fast Text') continue;
            const extra = this.sliderAdd();
            if (!extra) return;
            const w = this.g.width(), h = this.g.height();
            const x = f(row.add(16).readFloat() / w), y = f(row.add(20).readFloat() / h), width = f(row.add(32).readFloat() / w), height = f(row.add(36).readFloat() / h);
            this.position(row, f(x - f(width * f(0.25))), y, f(width * f(0.49)), height);
            this.position(extra, f(x + f(width * f(0.25))), y, f(width * f(0.49)), height);
            return;
        }
    }

    // every frame (menu_button_gaps): trim neighbouring buttons that would touch, keep originals to undo it
    gaps() {
        const count = this.count();
        if (count < 0 || count > 300) return;
        const table = new DataView(BUTTONS.readByteArray(BUTTON_BYTES * Math.max(count, 1)));
        let changed = count !== this.boxesCount;
        for (let i = 0; i < count; i++) {
            const o = BUTTON_BYTES * i;
            const x = table.getFloat32(o + 16, true), y = table.getFloat32(o + 20, true), w = table.getFloat32(o + 32, true), h = table.getFloat32(o + 36, true);
            const handler = table.getUint32(o + 0xe4, true);
            if (handler === Handler.DisplayMode) {
                const b = this.btn(i), caption = b.add(0xc8).readPointer(), mode = table.getInt32(o + 4, true);
                if (!caption.isNull()) {
                    const text = caption.readCString();
                    if (mode === 1 && (text === 'Fullscreen SOFT' || text === 'Fullscreen Windowed')) b.add(0xc8).writePointer(this.str('Windowed Fullscreen'));
                    if (mode === 2 && text === 'Fullscreen HARD') b.add(0xc8).writePointer(this.str('Fullscreen'));
                }
            }
            const visible = (handler && !table.getUint8(o + 0xbd) && w > 0 && h > 0 && fabs(table.getFloat32(o + 24, true)) < w) ? 1 : 0;
            const box = this.boxes[i] || (this.boxes[i] = {});
            if (i >= this.boxesCount || box.x !== x || box.y !== y || box.w !== w || box.h !== h || box.handler !== handler || box.visible !== visible) {
                if (i >= this.boxesCount || box.w !== w) box.ow = w;
                if (i >= this.boxesCount || box.h !== h) box.oh = h;
                box.x = x; box.y = y; box.w = w; box.h = h; box.visible = visible; box.handler = handler; changed = true;
            }
        }
        if (!changed) return;
        this.boxesCount = count;
        const trim = new Array(count).fill(0);
        const gap = Math.max(3, f(4 * ptr(0x4d14ac).readFloat()));
        for (let i = 0; i < count; i++) {
            const a = this.boxes[i]; if (!a.visible) continue;
            for (let j = i + 1; j < count; j++) {
                const b = this.boxes[j]; if (!b.visible) continue;
                if (fabs(f(a.y - b.y)) > f(f(0.45) * Math.min(a.oh, b.oh))) continue;
                const distance = f(fabs(f(a.x - b.x)) - f(f(a.ow + b.ow) * f(0.5)));
                if (distance >= gap || distance < -gap) continue;
                trim[i] = Math.max(trim[i], f(gap - distance)); trim[j] = Math.max(trim[j], f(gap - distance));
            }
        }
        for (let i = 0; i < count; i++) {
            const box = this.boxes[i]; if (!box.visible) continue;
            let w = f(box.ow - Math.min(trim[i], f(box.ow * f(0.25)))), h = box.oh;
            if (box.handler === Handler.Square1 || box.handler === Handler.Square2) w = h = Math.min(w, h);
            else if (fabs(f(box.ow - h)) < 1) h = w;
            if (w !== box.w || h !== box.h) { const b = this.btn(i); this.g.setW(b, w); this.g.setH(b, h); box.w = w; box.h = h; }
        }
    }
}

// a text size from an ini's [Display] (read(key): its number, or null when absent): the level 0-6 (70-130 %),
// null for an unusable value, undefined when the file has neither key. TextSize is the older 0-4 (80-120 %).
function textLevel(read) {
    const legacy = read('TextSize'), percent = read('TextPercent');
    if (legacy === null && percent === null) return undefined;
    const l = legacy === null ? 1 : legacy, p = percent === null ? (l >= 0 && l <= 4 ? 80 + l * 10 : 90) : percent;
    return p >= 70 && p <= 130 && p % 10 === 0 ? (p - 70) / 10 : null;
}

module.exports = { TextSize, textLevel };
