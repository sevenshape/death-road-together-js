'use strict';
// The rare library, ported from src/online/rare_library.h (and party_game.h receive_rare): the rares a
// player may pick in a lobby are the feature pack's collection (dr_rare_unlocks.dll) plus, for installs
// without it, the ones met online, kept in online-rares-v1.dat in the save folder (whole character
// descriptions, 211 bytes each, at most 512, never VM pointers). The core forwards its four answers here once
// claimed (drt_rare_claim): may a seat's pick be copied, the library's size, its entry i, and a rare earned
// in a co-op run (into the feature pack's collection, else into the file).

const log = require('../log');
const win = require('../win32');
const { O, validCharacter, engineValid, CHAR_BYTES, IMAGE_BYTES } = require('./characters');

const MAX = 512, FILE_NAME = 'online-rares-v1.dat', MUTEX = 'Local\\DRTC-Online-Rare-Collection-v1';
const ERROR_FILE_NOT_FOUND = 2, WAIT_OBJECT_0 = 0, WAIT_ABANDONED = 0x80;
const MOVEFILE_REPLACE_EXISTING = 1, MOVEFILE_WRITE_THROUGH = 8;

// local_rares::read on the file's bytes: every entry a whole, valid, named rare with a special; else null
function parseRares(bytes) {
    if (bytes.length % CHAR_BYTES || bytes.length / CHAR_BYTES > MAX) return null;
    const out = [];
    for (let at = 0; at < bytes.length; at += CHAR_BYTES) {
        const c = bytes.slice(at, at + CHAR_BYTES);
        if (!validCharacter(c) || !c[O.name] || !c[O.rare] || !c[O.special]) return null;
        out.push(c);
    }
    return out;
}
const sameRare = (a, b) => a.large === b[O.large] && a.special === b[O.special];
// native_owns: natives is the feature pack's collection as [{large, special}] (its u16 fields at 0xd0 / 0xd2)
const owns = (natives, c) => natives.some(n => sameRare(n, c));
// library_size / library_character's order: the collection, then the file's rares it doesn't have.
// Returns {native: i} or {local: entry} or null.
function libraryEntry(natives, locals, index) {
    if (index >= 0 && index < natives.length) return { native: index };
    if (index >= natives.length) {
        let k = natives.length;
        for (const c of locals) if (!owns(natives, c) && index === k++) return { local: c };
    }
    return null;
}
const librarySize = (natives, locals) => natives.length + locals.filter(c => !owns(natives, c)).length;

class RareLibrary {
    constructor(core) {
        this.core = core;
        this.path = `${core.saveDir}\\${FILE_NAME}`;
        const k32 = Process.getModuleByName('kernel32.dll');
        const k = (name, ret, args) => new NativeFunction(k32.getExportByName(name), ret, args, 'stdcall');
        this.k = {
            attributes: new SystemFunction(k32.getExportByName('GetFileAttributesW'), 'uint32', ['pointer'], 'stdcall'),
            createMutex: k('CreateMutexW', 'pointer', ['pointer', 'int', 'pointer']), wait: k('WaitForSingleObject', 'uint32', ['pointer', 'uint32']),
            release: k('ReleaseMutex', 'int', ['pointer']), close: k('CloseHandle', 'int', ['pointer']),
            move: k('MoveFileExW', 'int', ['pointer', 'pointer', 'uint32']), remove: k('DeleteFileW', 'int', ['pointer']),
        };
        this.entries = []; this.loaded = false;
        this.out = Memory.alloc(CHAR_BYTES); this.image = Memory.alloc(IMAGE_BYTES);
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        const read = p => new Uint8Array(p.readByteArray(CHAR_BYTES));
        this.callbacks = [
            cb('may_copy', c => (this.mayCopy(read(c)) ? 1 : 0), 'int', ['pointer'], 0),
            cb('size', () => this.size(), 'int', [], 0),
            cb('character', (i, out) => out.writeByteArray(this.character(i)), 'void', ['int', 'pointer'], undefined),
            cb('receive', c => (this.receive(read(c)) ? 1 : 0), 'int', ['pointer'], 0),
        ];
        this.table = Memory.alloc(4 * this.callbacks.length);
        this.callbacks.forEach((c, i) => this.table.add(4 * i).writePointer(c));
        core.rareClaim(this.table); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`rare library ${what} failed`, e);
    }
    // the feature pack's calls (party_game.h bind_party), when it is there
    bind() {
        const m = Process.findModuleByName('dr_rare_unlocks.dll');
        const at = name => (m ? m.findExportByName(name) : null);
        const count = at('dr_party_rare_count'), rare = at('dr_party_rare'), collect = at('dr_party_collect');
        this.pack = {
            count: count && rare ? new NativeFunction(count, 'int', [], 'mscdecl') : null,
            rare: rare ? new NativeFunction(rare, 'pointer', ['int'], 'mscdecl') : null,
            collect: collect ? new NativeFunction(collect, 'void', ['pointer'], 'mscdecl') : null,
        };
    }
    begin() {
        this.checkEvery = Number(win.getEnv('DRT_CHECK_RARE')) || 0; this.frame = 0;
        // TEST ONLY (bench profiles): two rares saved through JS (and one again, which must not add a third), so
        // DRT_CHECK_RARE shows the native reader takes the file JS wrote
        const n = Number(win.getEnv('DRTC_TEST_RARE_SAVE')) || 0;
        for (let i = 0; i < n; i++) {
            const c = new Uint8Array(CHAR_BYTES), put = (at, s) => { for (let k = 0; k < s.length; k++) c[at + k] = s.charCodeAt(k); };
            put(O.name, `Test Rare ${i % 2}`); put(O.perk, 'Strong'); put(O.trait, 'Fast');
            c[O.rare] = 1; c[O.special] = 3 + (i % 2); c[O.health] = 40; c[O.slots] = 1;
            log.info(`test: saved a rare (special ${c[O.special]}): ${this.save(c) ? 'ok' : 'failed'}, file has ${this.entries.length}`);
        }
    }
    tick() { if (this.checkEvery && ++this.frame % this.checkEvery === 0) this.check(); }

    get chars() { return this.core.modules.Characters; }
    nativeCount() { return this.pack && this.pack.count ? this.pack.count() : 0; }
    // the collection's rares as {large, special}
    natives() {
        const out = [], n = this.nativeCount();
        for (let i = 0; i < n; i++) {
            const p = this.pack.rare(i);
            if (!p.isNull()) out.push({ large: p.add(0xd0).readU16(), special: p.add(0xd2).readU16() });
            else out.push({ large: -1, special: -1 });
        }
        return out;
    }

    // local_rares::read: true when the file is good or there is none (then empty)
    read() {
        this.entries = [];
        const name = Memory.allocUtf16String(this.path), a = this.k.attributes(name);
        if (a.value === 0xffffffff) return a.lastError === ERROR_FILE_NOT_FOUND;
        let bytes;
        try { bytes = new Uint8Array(File.readAllBytes(this.path)); } catch (e) { return false; }
        const got = parseRares(bytes);
        if (!got) return false;
        this.entries = got;
        return true;
    }
    ensureLoaded() { if (!this.loaded) this.loaded = this.read(); }
    // local_rares::save: one more rare in the file (unless it is there), under a mutex for two copies on a desktop
    save(look) {
        const mutex = this.k.createMutex(NULL, 0, Memory.allocUtf16String(MUTEX));
        if (mutex.isNull()) return false;
        const lock = this.k.wait(mutex, 1500);
        if (lock !== WAIT_OBJECT_0 && lock !== WAIT_ABANDONED) { this.k.close(mutex); return false; }
        let ok = this.read();
        const exists = this.entries.some(c => c[O.large] === look[O.large] && c[O.special] === look[O.special]);
        if (ok && !exists) {
            const temp = `${this.path}.tmp`;
            ok = this.entries.length < MAX;
            if (ok) {
                try {
                    const all = new Uint8Array(CHAR_BYTES * (this.entries.length + 1));
                    this.entries.forEach((c, i) => all.set(c, CHAR_BYTES * i));
                    all.set(look, CHAR_BYTES * this.entries.length);
                    const f = new File(temp, 'wb'); f.write(all.buffer); f.flush(); f.close();
                } catch (e) { ok = false; }
                if (ok) ok = this.k.move(Memory.allocUtf16String(temp), Memory.allocUtf16String(this.path), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) !== 0;
                if (ok) this.entries.push(Uint8Array.from(look)); else this.k.remove(Memory.allocUtf16String(temp));
            }
        }
        this.loaded = ok;
        this.k.release(mutex); this.k.close(mutex);
        return ok;
    }

    // may_copy_pick: a pick another player may copy (outside a lobby any; in one a rare only if it's ours)
    mayCopy(look) {
        if (!look[O.name]) return false;
        if (this.core.lobby().lobby.equals(0) || !look[O.rare]) return true;
        const natives = this.natives();
        if (owns(natives, look)) return true;
        this.ensureLoaded();
        return this.entries.some(c => c[O.large] === look[O.large] && c[O.special] === look[O.special]);
    }
    size() { this.ensureLoaded(); return librarySize(this.natives(), this.entries); }
    character(index) {
        const natives = this.natives();
        if (index >= natives.length) this.ensureLoaded();
        const e = libraryEntry(natives, this.entries, index);
        if (!e) return new Uint8Array(CHAR_BYTES);
        if (e.local) return e.local;
        this.chars.describeInto(this.pack.rare(e.native), false, this.out);
        return new Uint8Array(this.out.readByteArray(CHAR_BYTES));
    }
    // receive_rare: a rare earned in a co-op run (Type Collect, or the host's own)
    receive(c) {
        const env = this.chars.env();
        if (!env.gameMode || !c[O.rare] || !engineValid(c, env) || !c[O.name]) return false;
        if (this.pack && this.pack.collect) {
            this.image.writeByteArray(new Uint8Array(IMAGE_BYTES));
            this.chars.applyTo(this.image, c, true);
            this.pack.collect(this.image);
            if (owns(this.natives(), c)) return true;
        }
        const ok = this.save(c);
        log.info(`rare library: kept ${String.fromCharCode(...c.subarray(0, c.indexOf(0)))} in ${FILE_NAME}: ${ok ? 'ok' : 'failed'}`);
        return ok;
    }

    // DRT_CHECK_RARE=<frames>: the library and every seat's may-copy, JS against native
    check() {
        const mem = this.checkMem || (this.checkMem = Memory.alloc(CHAR_BYTES)), diffs = [];
        this.loaded = false; // (both read the file again)
        const n = this.size(), nn = this.core.librarySizeNative();
        if (n !== nn) diffs.push(`size js ${n} native ${nn}`);
        for (let i = -1; i <= Math.max(n, nn); i++) {
            const js = this.character(i);
            this.core.libraryCharacterNative(i, mem);
            const native = new Uint8Array(mem.readByteArray(CHAR_BYTES));
            const k = js.findIndex((x, j) => x !== native[j]);
            if (k >= 0) diffs.push(`entry ${i} byte ${k}`);
        }
        const words = this.core.modules.PartyWords, picker = this.core.modules.Picker;
        let seats = 0;
        const rarePicks = [];
        if (words && picker) {
            for (let i = 0; i < 4; i++) {
                const p = picker.seatCharacter(i), look = new Uint8Array(p.readByteArray(CHAR_BYTES)), a = this.mayCopy(look), b = this.core.mayCopyPickNative(p) !== 0;
                seats++;
                if (look[O.rare]) rarePicks.push(`seat ${i} ${String.fromCharCode(...look.subarray(0, Math.max(0, look.indexOf(0))))} (may copy ${a})`);
                if (a !== b) diffs.push(`seat ${i} may copy js ${a} native ${b}`);
            }
        }
        log.info(`rare check: library ${n} (${this.nativeCount()} from the collection, file ${this.entries.length}), ${seats} seats${rarePicks.length ? ' [' + rarePicks.join(', ') + ']' : ''}, ${diffs.length ? diffs.length + ' differ: ' + diffs.slice(0, 4).join('; ') : '0 differ'}`);
    }
}

module.exports = { RareLibrary, parseRares, libraryEntry, librarySize, owns, FILE_NAME };
