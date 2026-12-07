'use strict';
// The rare words (step 42): four plain script words the feature pack's (DRTC-UVULA) dr_rare_unlocks.dll
// defines at each VM boot; reimplemented here from the DLL's observed behaviour (disassembly of the
// stock-runtime build; credit: the DRTC-UVULA feature pack). Stack effects (top last):
//   dr-rare-apply-perk   ( character -- )   the rare whose perk the character has gives it its make-up
//   dr-rare-apply-trait  ( character -- )   ... whose trait: the six personality stats
//                                           (both: then that rare's event word, if it has one)
//   dr-rare-import-event ( xt i -- )        entry i's event word (the DLL runs "<path> <i> dr-rare-import-event"
//                                           for every collected rare with an event path, at each boot)
//   dr-rare-capture      ( character -- )   a living recruit (kind 2, alive) into the collection
// A character comes off the stack through the game's 0x490b00. The apply words are what the feature pack's
// perk / trait records call (+0x134, recruit.js), on a recruit that has a rare's perk or trait.
// The collection and its event words are rare-collection.js's (the entries, `side`).
//
// While the DLL is there (steps 42-45): after its boot, the four word entries are pointed at the functions
// here, and each call also runs the DLL's own function and compares (A/B, mismatches logged as errors): the
// apply words on a copy of the character (handed to the DLL through 0x490b00, see HAND_OVER), the
// import after reading its arguments (the DLL pops them and keeps its own table, which its collect and
// restore still use), capture by passing the character on (the DLL saves the file). The import at boot is
// redone here and both tables compared. Without the DLL (step 46) these words are defined here.
// Test switch: DRTC_TEST_RARE_WORDS=1 (bench profiles): once wired, both apply words on made-up characters
// for every collected rare (and one that matches none); =2 also capture (made-up rares into the collection).

const log = require('../log');
const win = () => require('../win32');
const vm = () => require('../vm');
const RC = require('./rare-collection');

// 0x490b00 replaced (once, while the DLL is there) by this: the game's own unless a character is being handed
// over. C, not a JS callback: it runs for every script word that takes a character. (State through a
// pointer cell: Frida's CModule on 32-bit leaves a module's own writable globals unmapped; see mouse.js.)
const HAND_OVER = `
typedef void *(*PopCharacter)(void *vm);
extern void **handp;
void *pop_character(void *vm) { return handp[0] ? handp[0] : ((PopCharacter)handp[1])(vm); }
`;
const WORDS = ['dr-rare-apply-perk', 'dr-rare-apply-trait', 'dr-rare-import-event', 'dr-rare-capture'];
const VM = ptr(0xa3fb20), POP_CHARACTER = ptr(0x490b00);
const { ENTRY, IMAGE, E, C } = RC;

class RareWords {
    constructor(core) {
        this.core = core;
        this.wiredFor = null; this.orig = {}; this.callbacks = {};
        this.ab = { checks: 0, mismatches: 0 }; this.calls = {};
        this.test = Number(win().getEnv('DRTC_TEST_RARE_WORDS')) || 0;
        const g = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.v = { pop: g(0x425560, 'int', ['pointer']), popPointer: g(0x425370, 'pointer', ['pointer']), cell: g(0x4238e0, 'pointer', ['pointer', 'pointer', 'int']),
            // the pointer in the cell at index (-1 the top), as popPointer reads it, without taking it off
            peekPointer: g(0x424c90, 'void', ['pointer', 'int', 'pointer']) };
        this.out = Memory.alloc(4);
        this.popCharacter = g(0x490b00, 'pointer', ['pointer']);
        // [0] the character 0x490b00 hands the DLL instead of popping one (NULL: as it was), [1] the original
        this.hand = Memory.alloc(8); this.handCell = Memory.alloc(4); this.handCell.writePointer(this.hand);
        this.scratch = Memory.alloc(IMAGE);
        const fns = {
            'dr-rare-apply-perk': p => this.apply(p, 0),
            'dr-rare-apply-trait': p => this.apply(p, 1),
            'dr-rare-import-event': p => this.importEvent(p),
            'dr-rare-capture': p => this.capture(p),
        };
        this.run = {};
        for (const w of WORDS) {
            this.run[w] = p => {
                this.calls[w] = (this.calls[w] || 0) + 1;
                try { fns[w](p); } catch (e) { this.fail(w, e); }
            };
            this.callbacks[w] = new NativeCallback(this.run[w], 'void', ['pointer'], 'mscdecl');
        }
    }
    bind() {}
    begin() {}
    get rc() { return this.core.modules.RareCollection; }
    dllModule() { return Process.findModuleByName('dr_rare_unlocks.dll'); }
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`rare word ${what} failed`, e); }

    tick() {
        this.runTest();
        const marker = vm().find('dr-rare-refresh-native');
        if (!marker || (this.wiredFor && marker.equals(this.wiredFor))) return;
        // a VM the DLL has set its words up in (it has run its import): ours go in after
        this.wiredFor = marker;
        try { this.wire(); } catch (e) { log.error('rare words: wiring failed', e); return; }
        // (the test a frame later: the replacement of 0x490b00 is committed once this frame's hook has returned)
        if (this.test) { this.testDue = this.test; this.test = 0; return; }
    }
    // tick, before the wiring above
    runTest() {
        if (!this.testDue) return;
        const n = this.testDue; this.testDue = 0;
        try { this.selfTest(n); } catch (e) { log.error('rare words test failed', e); }
    }
    wire() {
        const v = vm(), m = this.dllModule(), rc = this.rc;
        rc.ensureLoaded();
        this.orig = {}; this.table = null;
        const left = [];
        for (const w of WORDS) {
            const e = v.find(w);
            if (!e) { v.define(w, this.run[w]); continue; }
            // the word's C function: the first pointer into the DLL's code in its entry
            let slot = null;
            for (let k = 0; m && k < 16 && !slot; k++) {
                const p = e.add(4 * k).readPointer();
                if (p.compare(m.base) >= 0 && p.compare(m.base.add(m.size)) < 0) slot = e.add(4 * k);
            }
            if (!slot) { left.push(w); continue; }
            this.orig[w] = new NativeFunction(slot.readPointer(), 'void', ['pointer'], 'mscdecl');
            slot.writePointer(this.callbacks[w]);
        }
        if (Object.keys(this.orig).some(w => w.includes('apply') || w.includes('capture')) && !this.cm) {
            this.cm = new CModule(HAND_OVER, { handp: this.handCell });
            this.hand.writePointer(NULL);
            this.hand.add(4).writePointer(Interceptor.replaceFast(POP_CHARACTER, this.cm.pop_character));
        }
        if (this.orig['dr-rare-import-event']) this.table = this.findTable(this.orig['dr-rare-import-event']);
        // the import, as the DLL's boot does it (its own table is filled again too)
        rc.side.fill(null);
        let imported = 0;
        for (let i = 0; i < rc.count; i++) {
            const path = RC.text(RC.cstr(rc.table, i * ENTRY + E.path, 0x200));
            if (!path) continue;
            v.evaluate(`${path} ${i} dr-rare-import-event`);
            if (rc.side[i]) imported++;
        }
        this.compareSide('import');
        log.info(`rare words: in JS (${rc.count} rares, ${imported} event words${m ? `; compared with dr_rare_unlocks.dll${left.length ? `; left to it: ${left.join(', ')}` : ''}` : ''})`);
    }
    // the DLL's event word table: the address its import stores to (mov [reg*4 + table], eax)
    findTable(f) {
        let p = f;
        for (let n = 0; n < 40; n++) {
            const ins = Instruction.parse(p);
            const m = ins.mnemonic === 'mov' && ins.opStr.match(/^dword ptr \[\w+\*4 \+ (0x[0-9a-f]+)\], eax$/);
            if (m) return ptr(m[1]);
            if (ins.mnemonic === 'ret') break;
            p = ins.next;
        }
        return null;
    }

    // fn (the DLL's function, or a word in the test) with `c` as the character 0x490b00 hands over
    withCharacter(c, fn) {
        const prev = this.hand.readPointer();
        this.hand.writePointer(c);
        try { return fn(); } finally { this.hand.writePointer(prev); }
    }
    character(p) { return this.popCharacter(p); }

    apply(p, kind) {
        const w = kind ? 'dr-rare-apply-trait' : 'dr-rare-apply-perk';
        const c = this.character(p);
        if (c.isNull()) return;
        const rc = this.rc, before = c.readByteArray(IMAGE), bytes = new Uint8Array(before.slice(0));
        const i = RC.applyIndex(rc.table, rc.count, kind, bytes);
        if (i >= 0) {
            RC.applyRare(bytes, rc.table.subarray(i * ENTRY, (i + 1) * ENTRY), kind, rc.side[i] ? rc.side[i].toUInt32() : 0);
            c.writeByteArray(bytes.buffer);
        }
        const f = this.orig[w];
        if (!f) return;
        this.scratch.writeByteArray(before);
        this.withCharacter(this.scratch, () => f(p));
        this.compareBytes(`${w} (${i >= 0 ? `rare ${i}` : 'none'})`, bytes, new Uint8Array(this.scratch.readByteArray(IMAGE)));
    }
    importEvent(p) {
        const rc = this.rc, f = this.orig['dr-rare-import-event'];
        let i, xt;
        if (f) {
            // read its arguments where they are; the DLL takes them off
            const stack = p.add(8).readPointer();
            i = this.v.cell(p, stack, -1).add(8).readS32();
            this.out.writePointer(NULL); this.v.peekPointer(p, -2, this.out); xt = this.out.readPointer();
            f(p);
        } else { i = this.v.pop(p); xt = this.v.popPointer(p); }
        if (i >= 0 && i < rc.count) rc.side[i] = xt;
        if (f && this.table && i >= 0 && i < rc.count) this.compareValue(`dr-rare-import-event ${i}`, (rc.side[i] || NULL).toString(), this.table.add(4 * i).readPointer().toString());
    }
    capture(p) {
        const c = this.character(p);
        if (c.isNull()) return;
        const f = this.orig['dr-rare-capture'];
        this.rc.capture(c, f ? () => this.withCharacter(c, () => f(p)) : null);
        if (f) this.compareSide('capture');
    }

    // ---- A/B against the DLL ----
    mismatch(what, detail) {
        this.ab.mismatches++;
        if (this.ab.mismatches <= 20) log.error(`rare words A/B: ${what} differs from dr_rare_unlocks.dll: ${detail}`);
    }
    compareValue(what, ours, theirs) { this.ab.checks++; if (ours !== theirs) this.mismatch(what, `${ours} here, ${theirs} there`); }
    compareBytes(what, ours, theirs) {
        this.ab.checks++;
        for (let i = 0; i < ours.length; i++) if (ours[i] !== theirs[i]) { this.mismatch(what, `byte +0x${i.toString(16)}: ${ours[i]} here, ${theirs[i]} there`); return; }
    }
    compareSide(when) {
        if (!this.table) return;
        const rc = this.rc;
        for (let i = 0; i < rc.count; i++) this.compareValue(`event word ${i} (${when})`, (rc.side[i] || NULL).toString(), this.table.add(4 * i).readPointer().toString());
    }

    // DRTC_TEST_RARE_WORDS: the apply words on made-up characters for every collected rare (=2: capture too)
    selfTest(level) {
        const rc = this.rc, image = Memory.alloc(IMAGE);
        let seed = 4242;
        const rnd = k => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % k; };
        const made = () => { const c = new Uint8Array(IMAGE); for (let o = 0; o < IMAGE; o++) c[o] = rnd(256); c[C.name + 20] = 0; c[C.perk + 30] = 0; c[C.trait + 30] = 0; return c; };
        const named = (c, o, s) => { c.fill(0, o, o + 0x28); for (let k = 0; k < s.length; k++) c[o + k] = s.charCodeAt(k); };
        const run = (w, c) => { image.writeByteArray(c.buffer); this.withCharacter(image, () => this.run[w](VM)); };
        for (let i = 0; i <= rc.count; i++) {
            const e = i * ENTRY, c = made();
            // i == count: names no rare has
            named(c, C.perk, i < rc.count ? RC.text(RC.cstr(rc.table, e + E.perk, 0x28)) : 'No Such Perk');
            named(c, C.trait, i < rc.count ? RC.text(RC.cstr(rc.table, e + E.trait, 0x28)) : 'No Such Trait');
            run('dr-rare-apply-perk', c.slice());
            run('dr-rare-apply-trait', c.slice());
        }
        if (level >= 2) {
            // living (alive 1 and 2), not a recruit, dead; the first two with the game's event word for their
            // special where it has one; then the first again (already collected)
            const events = this.core.modules.Characters ? this.core.modules.Characters.refs.rareEvents : null;
            let first = null;
            // specials the game has an event word for and the collection doesn't have yet
            const taken = s => { for (let i = 0; i < rc.count; i++) if (rc.table[i * ENTRY + 0xd2] === s && !rc.table[i * ENTRY + 0xd0]) return true; return false; };
            const withEvent = [];
            for (let s = 1; events && s < 256 && withEvent.length < 2; s++) if (!events.add(4 * s).readPointer().isNull() && !taken(s)) withEvent.push(s);
            for (let k = 0; k < 5; k++) {
                const c = k === 4 ? first : made();
                if (k < 4) {
                    named(c, C.name, `Captured Rare ${k}`);
                    named(c, C.perk, k % 2 ? '' : `Captured Perk ${k}`); named(c, C.trait, '');
                    c[C.kind] = k === 2 ? 1 : 2; c.fill(0, C.alive, C.alive + 4); if (k !== 3) c[C.alive] = 1 + k;
                    c[C.state + 3] = 0; c[C.special] = k < withEvent.length ? withEvent[k] : 1 + rnd(100); c[C.special + 1] = 0; c[C.large] = 0; c[C.large + 1] = 0;
                    const ev = k < 2 && events ? events.add(4 * c[C.special]).readPointer() : NULL;
                    for (let b = 0; b < 4; b++) c[C.event + b] = (ev.toUInt32() >>> (8 * b)) & 0xff;
                    if (!k) first = c.slice();
                }
                run('dr-rare-capture', c);
            }
        }
        log.info(`rare words test: ${rc.count} rares; A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches; calls ${JSON.stringify(this.calls)}`);
    }
}

module.exports = { RareWords };
