'use strict';
// The game's DeathForth script VM, as the online core uses it (addresses as the old C++ host had them).
//   define(name, fn)   a native word: fn(vm) runs when a script executes `name`
//   evaluate(text)     runs script text, e.g. "dr-online-status topmsg"
//   find(name)         the word's entry, or null
//   pushString(vm, s)  leaves a string on the stack (the VM keeps the pointer: reuse a per-word buffer)

const utf8 = require('./utf8');

const VM = ptr(0xa3fb20);
const defineWord = new NativeFunction(ptr(0x4242a0), 'pointer', ['pointer', 'pointer', 'pointer', 'int'], 'mscdecl');
const evalText = new NativeFunction(ptr(0x48fb60), 'void', ['pointer'], 'mscdecl');
const findWord = new NativeFunction(ptr(0x4252c0), 'pointer', ['pointer', 'pointer'], 'mscdecl');
const pushStr = new NativeFunction(ptr(0x424b80), 'void', ['pointer', 'pointer'], 'mscdecl');

const keep = []; // names and callbacks the VM points at: never freed

function define(name, fn) {
    const nameMem = Memory.allocAnsiString(name);
    const callback = new NativeCallback(vm => fn(vm), 'void', ['pointer'], 'mscdecl');
    keep.push(nameMem, callback);
    defineWord(VM, nameMem, callback, 0);
}

function evaluate(text) {
    evalText(Memory.allocUtf8String(text)); // (UTF-8, as the .df files)
}

function find(name) {
    const p = findWord(VM, Memory.allocAnsiString(name));
    return p.isNull() ? null : p;
}

// A fixed buffer per caller, like the C++ side's static char arrays.
class StringSlot {
    constructor(size = 256) { this.size = size; this.mem = Memory.alloc(size); keep.push(this.mem); }
    // UTF-8 (unicode-text.js draws it; Steam names), cut at a character to fit; control characters become ?
    push(vm, text) {
        this.mem.writeByteArray([...utf8.fit(utf8.drawable(text), this.size - 1), 0]);
        pushStr(vm, this.mem);
    }
}

module.exports = { define, evaluate, find, StringSlot };
