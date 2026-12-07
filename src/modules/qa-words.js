'use strict';
// The feature pack's test words, QA file runner and log (step 44): from dr_rare_unlocks.dll (credit: the
// DRTC-UVULA feature pack), reimplemented from its observed behaviour (disassembly of the stock-runtime build).
//  - Its words that only set what its own per-frame code then acts on (the feature pack's QA flows):
//      dr-title-test-cursor ( -- )       a flag
//      dr-title-test-cars   ( -- 120 )
//      dr-mouse-arm-test    ( -- 1 )     binds actions 5 / 6 to 0x105 / 0x200 (the game's 0x430b60), saves
//                                        (0x474f20)
//    and, only with DRTC_RARE_QA_FILE, dr-qa-title-extra / arm-gameplay / arm-vehicle / arm-cosmetics /
//    map-builder ( -- ) (a flag and the time), dr-qa-display ( n -- ), dr-qa-default-preferences ( -- ),
//    dr-qa-mouse-aim ( n -- ). The JS keeps the same values; the DLL's own per-frame code is what reads
//    them, so while it is there its function runs after ours and the values it wrote are compared (A/B).
//    These are taken over where the DLL defines them (its dr_rare_init calls the game's define): the QA
//    file runs inside dr_rare_init, before anything later could.
//  - The QA file: with DRTC_RARE_QA_FILE, on the first VM boot only, its bytes ("rb", at most 0x4e1f, up to
//    a NUL) are evaluated as script. Here: the same text, compared with what the DLL evaluates; run by the JS
//    when there is no DLL (step 46).
//  - The log, %APPDATA%\.madgarden\DR2C\dr-rare-unlocks.log: fopen "a" + "%s\n" in text mode, so CRLF.
// Left to the DLL (they test its own handlers; they go with those): dr-mouse-test, dr-mouse-persist-test,
// dr-rare-test-cosmetics.
// Test switch: DRTC_TEST_QA_WORDS=1 (bench profiles): the always-defined words once wired.

const log = require('../log');
const win = () => require('../win32');
const vm = () => require('../vm');

const QA_LIMIT = 0x4e1f, LOG_NAME = 'dr-rare-unlocks.log';
const DEFINE = 0x4242a0, EVALUATE = 0x48fb60;
// what each word writes, in the order the DLL's function writes it: 'one', 'arg' (the number it pops),
// 'tick' (GetTickCount), 'tickHi' / 'tickLo' (GetTickCount64)
const SPEC = {
    'dr-title-test-cursor': { writes: ['one'] },
    'dr-title-test-cars': { pushes: 120 },
    'dr-mouse-arm-test': { pushes: 1, arm: true },
    'dr-qa-title-extra': { writes: ['tickHi', 'tickLo', 'one'] },
    'dr-qa-arm-gameplay': { writes: ['one', 'tickHi', 'tickLo'] },
    'dr-qa-arm-vehicle': { writes: ['one', 'tickHi', 'tickLo'] },
    'dr-qa-arm-cosmetics': { writes: ['one', 'tick'] },
    'dr-qa-display': { pops: 1, writes: ['arg', 'one'] },
    'dr-qa-default-preferences': { writes: ['one'] },
    'dr-qa-map-builder': { writes: ['one', 'tick'] },
    'dr-qa-mouse-aim': { pops: 1, writes: ['arg', 'tick', 'one'] },
};
const TICK_SLACK = 2000; // ms between our clock reading and the DLL's

// the QA file's script: its bytes up to the limit, up to a NUL
function qaText(bytes) {
    const b = bytes.subarray(0, Math.min(bytes.length, QA_LIMIT));
    const nul = b.indexOf(0);
    return nul < 0 ? b : b.subarray(0, nul);
}
// a log line as the DLL writes it (text-mode "%s\n")
const logLine = s => `${s}\r\n`;
// the DLL's line at startup
const readyLine = (rares, perks, traits) => `Collection ready: ${rares} rare characters, ${perks} perks, ${traits} traits`;
// our values for a word's writes
function values(spec, arg, tick64) {
    const lo = Number(tick64 & 0xffffffffn), hi = Number(tick64 >> 32n);
    return (spec.writes || []).map(w => (w === 'one' ? 1 : w === 'arg' ? arg | 0 : w === 'tick' ? lo : w === 'tickHi' ? hi : lo));
}

// append a line to the feature pack's log (as the DLL: best effort)
function appendLog(saveDir, line) {
    try { const f = new File(`${saveDir}\\${LOG_NAME}`, 'ab'); f.write(logLine(line)); f.close(); } catch (e) { /* as the DLL */ }
}

class QaWords {
    constructor(core) {
        this.core = core;
        this.state = {}; // word -> the values it wrote last
        this.orig = {}; this.callbacks = {}; this.run = {};
        this.ab = { checks: 0, mismatches: 0 }; this.calls = {};
        this.evaluated = [];
        this.test = Number(win().getEnv('DRTC_TEST_QA_WORDS')) || 0;
        this.qaPath = win().getEnv('DRTC_RARE_QA_FILE') || '';
        const g = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.v = { pop: g(0x425560, 'int', ['pointer']), push: g(0x424b00, 'void', ['pointer', 'int']) };
        this.bind_ = g(0x430b60, 'void', ['int', 'int', 'int', 'int', 'int']);
        this.saveOptions = g(0x474f20, 'void', []);
        const k32 = Process.getModuleByName('kernel32.dll');
        this.tick64 = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        for (const w of Object.keys(SPEC)) {
            this.run[w] = p => { this.calls[w] = (this.calls[w] || 0) + 1; try { this.word(p, w); } catch (e) { this.fail(w, e); } };
            this.callbacks[w] = new NativeCallback(this.run[w], 'void', ['pointer'], 'mscdecl');
        }
        this.watchInit();
    }
    bind() {}
    begin() {}
    fail(what, e) { if (this.failed) return; this.failed = true; log.error(`QA word ${what} failed`, e); }
    dllModule() { return Process.findModuleByName('dr_rare_unlocks.dll'); }

    // inside dr_rare_init: its define calls get our functions (theirs kept), its evaluate calls are seen
    watchInit() {
        const hook = m => {
            if (m.name.toLowerCase() !== 'dr_rare_unlocks.dll' || this.initHooked) return;
            const init = m.findExportByName('dr_rare_init');
            if (!init) return;
            this.initHooked = true;
            const self = this;
            Interceptor.attach(init, {
                onEnter() {
                    self.boots = (self.boots || 0) + 1;
                    self.inInit = [
                        Interceptor.attach(ptr(DEFINE), { onEnter(a) { self.onDefine(a); } }),
                        Interceptor.attach(ptr(EVALUATE), { onEnter(a) { self.onEvaluate(a[0]); } }),
                    ];
                },
                onLeave() {
                    for (const l of self.inInit || []) l.detach();
                    self.inInit = null;
                    try { self.afterInit(); } catch (e) { log.error('QA words: after dr_rare_init', e); }
                },
            });
        };
        const m = Process.findModuleByName('dr_rare_unlocks.dll');
        if (m) hook(m); else Process.attachModuleObserver({ onAdded: hook });
    }
    onDefine(a) {
        let name;
        try { name = a[1].readCString(); } catch (e) { return; }
        if (!SPEC[name]) return;
        this.origAt = this.origAt || {}; this.origAt[name] = ptr(a[2].toString());
        this.orig[name] = new NativeFunction(this.origAt[name], 'void', ['pointer'], 'mscdecl');
        a[2] = this.callbacks[name];
        this.defined = (this.defined || 0) + 1;
    }
    onEvaluate(text) {
        if (!this.qaPath || this.evaluated.length > 64) return;
        try { const s = text.readCString(); if (s && s.length > 0) this.evaluated.push(s); } catch (e) { /* not ours to judge */ }
    }
    afterInit() {
        // the QA file: what we would run, compared with what the DLL ran (the first boot only)
        if (this.qaPath && this.boots === 1) {
            const ours = this.qaScript();
            if (ours !== null) this.compare('the QA file script', this.evaluated.includes(ours) ? 'run' : 'not run', 'run');
        }
        this.evaluated = [];
        log.info(`QA words: ${this.defined || 0} in JS (boot ${this.boots}${this.qaPath ? `, QA file ${this.boots === 1 ? 'compared' : 'not run again'}` : ''}); A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches`);
    }
    // the QA file's script as text (Latin-1, as the VM reads bytes), or null when it can't be read
    qaScript() {
        try {
            const b = qaText(new Uint8Array(File.readAllBytes(this.qaPath)));
            let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
            return s;
        } catch (e) { return null; }
    }
    // step 46: in place of dr_rare_init's QA part, without the DLL
    runQaFile() { const s = this.qaScript(); if (s) vm().evaluate(s); }
    // step 46, no DLL (no-dll.js, after each VM boot): the words it would define (the QA file's only with
    // DRTC_RARE_QA_FILE), then on the first boot the QA file. The QA flows that act on their values are the
    // DLL's per-frame code: gone with it.
    withoutDll(boot) {
        this.boots = boot;
        const v = vm(), names = Object.keys(SPEC).filter(w => this.qaPath || !w.startsWith('dr-qa-'));
        for (const w of names) v.define(w, this.run[w]);
        this.defined = names.length;
        if (this.qaPath && boot === 1) this.runQaFile();
        log.info(`QA words: ${names.length} in JS (boot ${boot}, no DLL${this.qaPath ? `, QA file ${boot === 1 ? 'run' : 'not run again'}` : ''})`);
    }

    tick() {
        if (!this.test || !this.defined) return;
        const n = this.test; this.test = 0;
        try { this.selfTest(n); } catch (e) { log.error('QA words test failed', e); }
    }

    word(p, w) {
        const spec = SPEC[w];
        const arg = spec.pops ? this.v.pop(p) : 0;
        const ours = values(spec, arg, BigInt(this.tick64().toString()));
        if (spec.writes) this.state[w] = ours;
        if (spec.arm) { this.bind_(0, 5, 1, 0, 0x105); this.bind_(0, 6, 1, 0, 0x200); this.saveOptions(); }
        const f = this.orig[w];
        if (f) {
            if (spec.pops) this.v.push(p, arg);
            f(p);
            if (spec.pushes !== undefined) this.compare(`${w}: what it leaves`, spec.pushes, this.v.pop(p));
            if (spec.writes) this.compareWrites(w, spec, ours);
        }
        if (spec.pushes !== undefined) this.v.push(p, spec.pushes);
    }

    // ---- A/B against the DLL ----
    // the DLL function's stores to its own globals, in order: [{ at, size }]
    writes(w) {
        if (this.writesOf && this.writesOf[w]) return this.writesOf[w];
        const m = this.dllModule(), f = this.origAt && this.origAt[w];
        if (!m || !f) return null;
        const out = [];
        let p = f;
        for (let n = 0; n < 40; n++) {
            const ins = Instruction.parse(p);
            const mm = ins.mnemonic === 'mov' && ins.opStr.match(/^(byte|dword) ptr \[(0x[0-9a-f]+)\], /);
            if (mm) { const at = ptr(mm[2]); if (at.compare(m.base) >= 0 && at.compare(m.base.add(m.size)) < 0) out.push({ at, size: mm[1] === 'byte' ? 1 : 4 }); }
            if (ins.mnemonic === 'ret') break;
            p = ins.next;
        }
        (this.writesOf = this.writesOf || {})[w] = out;
        return out;
    }
    compareWrites(w, spec, ours) {
        const at = this.writes(w);
        if (!at || at.length !== ours.length) { this.compare(`${w}: its stores`, ours.length, at ? at.length : -1); return; }
        spec.writes.forEach((kind, i) => {
            const theirs = at[i].size === 1 ? at[i].at.readU8() : at[i].at.readU32();
            const ok = kind === 'tick' || kind === 'tickLo' ? Math.abs(((theirs - ours[i]) | 0)) <= TICK_SLACK : theirs === (ours[i] >>> 0);
            this.compare(`${w}: ${kind}`, ok ? 'same' : ours[i] >>> 0, ok ? 'same' : theirs);
        });
    }
    compare(what, ours, theirs) {
        this.ab.checks++;
        if (ours === theirs) return;
        this.ab.mismatches++;
        if (this.ab.mismatches <= 20) log.error(`QA words A/B: ${what} differs from dr_rare_unlocks.dll: ${ours} here, ${theirs} there`);
    }

    // DRTC_TEST_QA_WORDS: the words defined at every boot, twice each
    selfTest() {
        for (let k = 0; k < 2; k++) vm().evaluate('dr-title-test-cursor dr-title-test-cars drop dr-mouse-arm-test drop');
        // the log: a line ends as the DLL's do (CRLF)
        const path = `${this.core.saveDir}\\${LOG_NAME}`;
        appendLog(this.core.saveDir, 'QA words test');
        const b = new Uint8Array(File.readAllBytes(path)), tail = String.fromCharCode(...b.subarray(b.length - 15));
        this.compare('the log line', JSON.stringify(tail), JSON.stringify('QA words test\r\n'));
        log.info(`QA words test: A/B ${this.ab.checks} checks, ${this.ab.mismatches} mismatches; calls ${JSON.stringify(this.calls)}`);
    }
}

module.exports = { QaWords, qaText, logLine, readyLine, values, appendLog, SPEC, QA_LIMIT };
