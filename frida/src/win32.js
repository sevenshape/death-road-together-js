'use strict';
// The few Win32 calls the JS side needs: environment, child processes, files.

const k32 = Process.getModuleByName('kernel32.dll');
const fn = (name, ret, args) => new NativeFunction(k32.getExportByName(name), ret, args, 'stdcall');

const GetEnvironmentVariableW = fn('GetEnvironmentVariableW', 'uint32', ['pointer', 'pointer', 'uint32']);
const SetEnvironmentVariableW = fn('SetEnvironmentVariableW', 'int', ['pointer', 'pointer']);
const CreateProcessW = fn('CreateProcessW', 'int',
    ['pointer', 'pointer', 'pointer', 'pointer', 'int', 'uint32', 'pointer', 'pointer', 'pointer', 'pointer']);
const WaitForSingleObject = fn('WaitForSingleObject', 'uint32', ['pointer', 'uint32']);
const GetExitCodeProcess = fn('GetExitCodeProcess', 'int', ['pointer', 'pointer']);
const TerminateProcess = fn('TerminateProcess', 'int', ['pointer', 'uint32']);
const CloseHandle = fn('CloseHandle', 'int', ['pointer']);
const GetLastError = fn('GetLastError', 'uint32', []);
const GetCurrentProcessId = fn('GetCurrentProcessId', 'uint32', []);
const GetTempPathW = fn('GetTempPathW', 'uint32', ['uint32', 'pointer']);
const GetFullPathNameW = fn('GetFullPathNameW', 'uint32', ['pointer', 'uint32', 'pointer', 'pointer']);
const GetFileAttributesW = fn('GetFileAttributesW', 'uint32', ['pointer']);
const DeleteFileW = fn('DeleteFileW', 'int', ['pointer']);
const GetSystemDirectoryW = fn('GetSystemDirectoryW', 'uint32', ['pointer', 'uint32']);

const CREATE_NO_WINDOW = 0x08000000;
const CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
const CREATE_UNICODE_ENVIRONMENT = 0x00000400;

function wideOut(call, size = 32768) {
    const buffer = Memory.alloc(size * 2);
    const n = call(buffer, size);
    return n > 0 && n < size ? buffer.readUtf16String(n) : null;
}

function getEnv(name) {
    return wideOut((b, n) => GetEnvironmentVariableW(Memory.allocUtf16String(name), b, n));
}

function setEnv(name, value) {
    SetEnvironmentVariableW(Memory.allocUtf16String(name), value === null ? NULL : Memory.allocUtf16String(value));
}

function tempDir() { return wideOut((b, n) => GetTempPathW(n, b), 1024); }
function fullPath(path) { return wideOut((b, n) => GetFullPathNameW(Memory.allocUtf16String(path), n, b, NULL), 1024); }
function exists(path) { return GetFileAttributesW(Memory.allocUtf16String(path)) !== 0xffffffff; }
function remove(path) { DeleteFileW(Memory.allocUtf16String(path)); }
function powershellPath() { return `${wideOut((b, n) => GetSystemDirectoryW(b, n), 1024)}\\WindowsPowerShell\\v1.0\\powershell.exe`; }

// Quotes one argument the way CommandLineToArgvW reads it back.
function quote(arg) {
    if (arg !== '' && !/[\s"]/.test(arg)) return arg;
    return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

class Child {
    constructor(handle, pid) { this.handle = handle; this.pid = pid; this.started = Date.now(); }
    // null while running, else the exit code
    poll() {
        if (this.handle === null) return this.code;
        if (WaitForSingleObject(this.handle, 0) !== 0) return null;
        const code = Memory.alloc(4);
        GetExitCodeProcess(this.handle, code);
        this.code = code.readU32();
        this.close();
        return this.code;
    }
    kill() { if (this.handle !== null) { TerminateProcess(this.handle, 1); this.close(); this.code = 1; } }
    close() { if (this.handle !== null) { CloseHandle(this.handle); this.handle = null; } }
}

// Starts a process without a window. Returns a Child, or throws.
function spawn(exe, args, { cwd = null, flags = 0, keepHandle = true } = {}) {
    const commandLine = [exe, ...args].map(quote).join(' ');
    const si = Memory.alloc(68); si.writeU32(68); // STARTUPINFOW (x86)
    const pi = Memory.alloc(16);                   // PROCESS_INFORMATION
    const cmd = Memory.allocUtf16String(commandLine); // must be writable
    const dir = cwd ? Memory.allocUtf16String(cwd) : NULL;
    const tryFlags = [CREATE_NO_WINDOW | flags];
    if (flags & CREATE_BREAKAWAY_FROM_JOB) tryFlags.push(CREATE_NO_WINDOW | (flags & ~CREATE_BREAKAWAY_FROM_JOB));
    for (const f of tryFlags) {
        if (CreateProcessW(Memory.allocUtf16String(exe), cmd, NULL, NULL, 0, f, NULL, dir, si, pi)) {
            const process = pi.readPointer();
            CloseHandle(pi.add(4).readPointer()); // the thread handle
            const pid = pi.add(8).readU32();
            if (!keepHandle) { CloseHandle(process); return new Child(null, pid); }
            return new Child(process, pid);
        }
    }
    throw new Error(`CreateProcess failed (${GetLastError()}): ${commandLine}`);
}

module.exports = {
    getEnv, setEnv, tempDir, fullPath, exists, remove, powershellPath, spawn, quote,
    currentPid: () => GetCurrentProcessId(),
    CREATE_BREAKAWAY_FROM_JOB,
};
