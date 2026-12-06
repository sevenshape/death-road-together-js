'use strict';
// The text size, ported from src/online/lobby_ui.h (text_size::load / options) and src/menu_layout.h:
//  - the preference (70-130 %, "online-ui.ini" in the save folder: TextPercent, or the older TextSize);
//  - the Options page's UI TEXT SIZE slider: found or added, placed on the native controls row when it's
//    free, else in any free area of the page, else beside Fast Text; its events snap the native slider's
//    0-100 range to the seven sizes and save the choice;
//  - every frame, the gaps between neighbouring buttons (so scaled labels don't touch) and the display
//    mode captions.
// The wrappers that scale each text draw stay native (they run on every draw); they read the level JS sets.
// Test: DRT_CHECK_MENU=1 runs the native options layout and gaps too, from the same state, and compares.

const log = require('../log');
const win = require('../win32');

const f = Math.fround;
const fabs = Math.abs;
const LABELS = [70, 80, 90, 100, 110, 120, 130].map(p => `UI TEXT SIZE: ${p}%`);
const Handler = { DisplayMode: 0x487490, Square1: 0x487580, Square2: 0x487610 };
const Target = { Controls: 0x4d153c, Last: 0x4d150c, Hidden1: 0x4d151c, Hidden2: 0x4d152c };
const STOCK_CONTROLS_LABEL = 0x4d7158;
const BUTTONS = ptr(0x6ca300), COUNT = ptr(0x6ca2e0), BUTTON_BYTES = 0x150;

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
        this.check = !!win.getEnv('DRT_CHECK_MENU'); this.checked = { options: 0, gaps: 0 }; this.differences = { options: 0, gaps: 0 };
        const cb = (name, f2, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f2(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.slider = cb('slider', (b, e) => this.onSlider(b, e), 'int', ['pointer', 'int'], 0);
        this.callbacks = [
            cb('load', () => this.load(), 'void', [], undefined),
            cb('options', () => (this.check ? this.compare('options', () => this.core.textOptionsNative(), () => this.options()) : this.options()), 'void', [], undefined),
            cb('gaps', () => (this.check ? this.compare('gaps', () => this.core.menuGapsNative(), () => this.gaps()) : this.gaps()), 'void', [], undefined),
        ];
        core.textClaim(...this.callbacks); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`text size ${what} failed`, e);
    }
    bind() {}
    begin() {
        const at = parseInt(win.getEnv('DRTC_TEST_OPTIONS') || '', 10);
        this.testOptions = at > 0 ? Date.now() + at : 0;
    }
    // test: DRTC_TEST_OPTIONS=ms clicks the title's OPTIONS once, that long after start (as a click would)
    tick() {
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

    load() {
        if (this.file) return;
        this.file = `${this.core.saveDir}\\online-ui.ini`;
        const path = Memory.allocAnsiString(this.file), display = this.str('Display');
        const legacy = this.getInt(display, this.str('TextSize'), 1, path) | 0;
        const percent = this.getInt(display, this.str('TextPercent'), legacy >= 0 && legacy <= 4 ? 80 + legacy * 10 : 90, path) | 0;
        if (percent >= 70 && percent <= 130 && percent % 10 === 0) this.levelPtr.writeS32((percent - 70) / 10);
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
        const native = this.core.menuSliderNative();
        for (let i = 0; i < this.count(); i++) { const h = this.btn(i).add(0xe4).readPointer(); if (h.equals(this.slider) || h.equals(native)) return this.btn(i); }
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

    // DRT_CHECK_MENU: the native step and this one from the same buttons; compare them
    describe() {
        const n = this.count(), out = [];
        const native = this.core.menuSliderNative();
        for (let i = 0; i < n; i++) {
            const b = this.btn(i);
            let handler = b.add(0xe4).readPointer();
            handler = handler.equals(this.slider) || handler.equals(native) ? 'slider' : String(handler);
            let label = null; try { const p = b.add(0xc8).readPointer(); label = p.isNull() ? null : p.readCString(); } catch (e) { label = null; }
            out.push([b.add(16).readFloat(), b.add(20).readFloat(), b.add(24).readFloat(), b.add(0x20).readFloat(), b.add(0x24).readFloat(),
                b.add(0xbd).readU8(), b.add(0xbe).readU8(), handler, label].join(','));
        }
        return out;
    }
    compare(what, native, js) {
        const n = this.count(), before = BUTTONS.readByteArray(BUTTON_BYTES * Math.max(n, 1));
        // the native step knows its own slider handler, not ours: show it ours as its own
        const nativeSlider = this.core.menuSliderNative();
        for (let i = 0; i < n; i++) { const h = this.btn(i).add(0xe4); if (h.readPointer().equals(this.slider)) h.writePointer(nativeSlider); }
        native();
        const expected = this.describe(), nativeCount = this.count();
        BUTTONS.writeByteArray(before); COUNT.writeS32(n);
        js();
        const actual = this.describe();
        this.checked[what]++;
        const diff = [];
        if (actual.length !== expected.length) diff.push(`count js ${actual.length} native ${nativeCount}`);
        for (let i = 0; i < Math.min(actual.length, expected.length); i++) if (actual[i] !== expected[i]) diff.push(`button ${i}: js ${actual[i]} native ${expected[i]}`);
        if (diff.length && ++this.differences[what] <= 5) log.warn(`${what} check ${this.checked[what]}: ${diff.slice(0, 4).join('; ')}`);
        if (this.checked[what] % 600 === 0 || (what === 'options' && this.checked[what] <= 2))
            log.info(`${what} check: ${this.checked[what]} compared, ${this.differences[what]} with differences`);
    }
}

module.exports = { TextSize };
