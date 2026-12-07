'use strict';
// Step 47: the feature pack's (DRTC-UVULA) exe side on the stock prog.exe, put in by the JS at process start,
// so the patched exe (the stock one plus a `.drmod` section) is no longer needed. The pack's exe differs from
// the stock one only in .text (364 short runs, 1293 bytes: jumps into its dispatch stubs and its own code,
// instructions repointed to bigger arrays in `.drmod`, larger limits) and the added section (VA 0xa60000,
// 0x53572 bytes, mostly the zeroed bigger arrays; its code calls through the stock import table).
// First stage: the bytes are read from a copy of the pack's exe (DRTC_TEST_DRMOD_FROM=<its path>) and put
// in as they are: the section at its address (reserved before the game's first instruction), then the
// .text runs that differ. Later stages replace them with JS, piece by piece, as with dr_rare_unlocks.dll.
// Nothing happens when the exe already has `.drmod` (the pack's exe) or no source is given.

const log = require('./log');

const IMAGE = 0x400000;
const DRMOD = 0xa60000;
const MAX_DIFF = 4096; // bytes of .text that may differ (the known pack: 1293)

// the sections of a PE file's bytes: { name: { va, vsize, raw, rsize } }
function sections(b) {
    const u16 = o => b[o] | (b[o + 1] << 8), u32 = o => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
    if (b.length < 0x40 || b[0] !== 0x4d || b[1] !== 0x5a) throw new Error('not an exe');
    const pe = u32(0x3c);
    if (u32(pe) !== 0x4550) throw new Error('no PE header');
    const count = u16(pe + 6), table = pe + 24 + u16(pe + 20), out = {};
    for (let i = 0; i < count; i++) {
        const s = table + 40 * i;
        let name = ''; for (let k = 0; k < 8 && b[s + k]; k++) name += String.fromCharCode(b[s + k]);
        out[name] = { va: u32(s + 12), vsize: u32(s + 8), raw: u32(s + 20), rsize: u32(s + 16) };
    }
    return out;
}

// the runs where two byte arrays differ: [[start, end)], neighbours one equal byte apart joined
function diffRuns(a, b) {
    const runs = [], n = Math.min(a.length, b.length);
    for (let i = 0; i < n;) {
        if (a[i] === b[i]) { i++; continue; }
        let j = i;
        while (j < n && (a[j] !== b[j] || (j + 1 < n && a[j + 1] !== b[j + 1]))) j++;
        runs.push([i, j]); i = j;
    }
    return runs;
}

// what to put in, from the pack's exe bytes and the running exe's .text: { text: [{ at, bytes }], section }
function plan(pack, liveText) {
    const s = sections(pack), t = s['.text'], d = s['.drmod'];
    if (!t || !d) throw new Error('the source has no .text or no .drmod');
    if (d.va + IMAGE !== DRMOD) throw new Error(`its .drmod is at 0x${(d.va + IMAGE).toString(16)}`);
    const packText = pack.subarray(t.raw, t.raw + Math.min(t.vsize, t.rsize));
    if (packText.length !== liveText.length) throw new Error('its .text is not the running exe\'s size');
    const runs = diffRuns(liveText, packText);
    const total = runs.reduce((n, [i, j]) => n + j - i, 0);
    if (total > MAX_DIFF) throw new Error(`its .text differs in ${total} bytes: not the stock exe's pack`);
    return {
        text: runs.map(([i, j]) => ({ at: IMAGE + t.va + i, bytes: packText.slice(i, j) })),
        section: pack.slice(d.raw, d.raw + Math.min(d.vsize, d.rsize)), size: d.vsize, total,
    };
}

// what holds an address (VirtualQuery): for the log when it can't be had
function describe(k32, a) {
    const q = new NativeFunction(k32.getExportByName('VirtualQuery'), 'size_t', ['pointer', 'pointer', 'size_t'], 'stdcall');
    const m = Memory.alloc(28);
    if (!q(a, m, 28)) return 'VirtualQuery failed';
    const base = m.readPointer(), allocBase = m.add(4).readPointer(), size = m.add(12).readU32(), state = m.add(16).readU32(), type = m.add(24).readU32();
    const mod = Process.findModuleByAddress(allocBase);
    return `region ${base} +0x${size.toString(16)}, allocation ${allocBase}${mod ? ` (${mod.name})` : ''}, state 0x${state.toString(16)}, type 0x${type.toString(16)}`;
}

// the 32-bit TEB of the thread whose stack reservation starts at `floor` (its DeallocationStack, +0xe0c),
// or null: the TEB NtQueryInformationThread gives, or the 32-bit one 0x2000 after it (WOW64)
function mainStackTeb(k32, floor) {
    const nt = Process.getModuleByName('ntdll.dll');
    const query = new NativeFunction(nt.getExportByName('NtQueryInformationThread'), 'uint32', ['pointer', 'int', 'pointer', 'uint32', 'pointer'], 'stdcall');
    const open = new NativeFunction(k32.getExportByName('OpenThread'), 'pointer', ['uint32', 'int', 'uint32'], 'stdcall');
    const close = new NativeFunction(k32.getExportByName('CloseHandle'), 'int', ['pointer'], 'stdcall');
    const info = Memory.alloc(28);
    for (const t of Process.enumerateThreads()) {
        const h = open(0x0040, 0, t.id); // THREAD_QUERY_INFORMATION
        if (h.isNull()) continue;
        const ok = query(h, 0, info, 28, NULL) === 0;
        close(h);
        if (!ok) continue;
        const teb = info.add(4).readPointer();
        for (const c of [teb, teb.add(0x2000)]) {
            try { if (c.add(0xe0c).readPointer().equals(floor) && c.add(4).readPointer().compare(floor) > 0) return c; } catch (e) { /* not mapped */ }
        }
    }
    return null;
}

// in the game: before the host installs anything, before the game's first instruction
function install(getEnv) {
    if (Process.findRangeByAddress(ptr(DRMOD))) return null; // the pack's exe (or already in)
    const from = getEnv('DRTC_TEST_DRMOD_FROM');
    if (!from) return null;
    const main = Process.mainModule, t = sections(new Uint8Array(main.base.readByteArray(0x1000)))['.text'];
    const liveText = new Uint8Array(main.base.add(t.va).readByteArray(t.vsize));
    const p = plan(new Uint8Array(File.readAllBytes(from)), liveText);
    const k32 = Process.getModuleByName('kernel32.dll');
    const alloc = new NativeFunction(k32.getExportByName('VirtualAlloc'), 'pointer', ['pointer', 'size_t', 'uint32', 'uint32'], 'stdcall');
    const size = (p.size + 0xfff) & ~0xfff;
    let at = alloc(ptr(DRMOD), size, 0x3000, 0x40), where = 'reserved'; // MEM_RESERVE | MEM_COMMIT, PAGE_EXECUTE_READWRITE
    if (!at.equals(ptr(DRMOD))) {
        // the stock exe's image ends at 0xa60000, and Windows puts the main thread's stack (its 2 MB
        // reserve) right after it; the pack's longer image pushes it further. The stack grows down from
        // the top: its lowest 0x54000 bytes are only reached past 1.7 MB deep. Those pages are committed
        // here, and the thread's stack floor (TEB DeallocationStack) raised above them, so a stack that
        // deep overflows as usual instead of running into .drmod.
        const teb = mainStackTeb(k32, ptr(DRMOD));
        if (!teb) throw new Error(`0x${DRMOD.toString(16)} is taken (VirtualAlloc gave ${at}): ${describe(k32, ptr(DRMOD))}`);
        at = alloc(ptr(DRMOD), size, 0x1000, 0x40); // MEM_COMMIT inside the stack's reservation
        if (!at.equals(ptr(DRMOD))) throw new Error(`the main stack's lowest pages could not be committed (${at})`);
        teb.add(0xe0c).writePointer(ptr(DRMOD + size));
        where = `the main thread's stack reserve, its floor now 0x${(DRMOD + size).toString(16)}`;
    }
    at.writeByteArray(p.section);
    for (const r of p.text) Memory.patchCode(ptr(r.at), r.bytes.length, code => code.writeByteArray(r.bytes));
    log.info(`.drmod in from ${from}: the section (0x${size.toString(16)} bytes at 0x${DRMOD.toString(16)}, ${where}), ${p.text.length} .text runs (${p.total} bytes)`);
    return p;
}

module.exports = { install, plan, sections, diffRuns, DRMOD };
