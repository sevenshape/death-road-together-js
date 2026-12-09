'use strict';
// UTF-8 for text the game draws (unicode-text.js draws the Basic Multilingual Plane): bytes <-> strings, and
// cutting to a byte budget at a character boundary. Plain JS (Node's tests load it).

// bytes (an array or Uint8Array, up to the first 0) -> string; an invalid sequence's byte becomes U+FFFD
function decode(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length && bytes[i];) {
        const b = bytes[i], need = b < 0x80 ? 0 : b < 0xc2 ? -1 : b < 0xe0 ? 1 : b < 0xf0 ? 2 : b < 0xf5 ? 3 : -1;
        if (need < 0) { out += '�'; i++; continue; }
        let cp = need === 3 ? b & 7 : need === 2 ? b & 15 : need === 1 ? b & 31 : b, k = 1;
        for (; k <= need; k++) { const c = bytes[i + k]; if (c === undefined || (c & 0xc0) !== 0x80) break; cp = (cp << 6) | (c & 0x3f); }
        const shortest = need === 3 ? cp >= 0x10000 && cp <= 0x10ffff : need === 2 ? cp >= 0x800 && (cp < 0xd800 || cp > 0xdfff) : true;
        if (k <= need || !shortest) { out += '�'; i++; continue; }
        out += String.fromCodePoint(cp);
        i += need + 1;
    }
    return out;
}

// string -> UTF-8 bytes (a lone surrogate becomes '?')
function encode(s) {
    const out = [];
    for (const ch of String(s)) {
        const cp = ch.codePointAt(0);
        if (cp < 0x80) out.push(cp);
        else if (cp < 0x800) out.push(0xc0 | cp >> 6, 0x80 | cp & 63);
        else if (cp >= 0xd800 && cp <= 0xdfff) out.push(63);
        else if (cp < 0x10000) out.push(0xe0 | cp >> 12, 0x80 | cp >> 6 & 63, 0x80 | cp & 63);
        else out.push(0xf0 | cp >> 18, 0x80 | cp >> 12 & 63, 0x80 | cp >> 6 & 63, 0x80 | cp & 63);
    }
    return out;
}

// the UTF-8 bytes of s, at most max of them, cut before a character that doesn't fit whole
function fit(s, max) {
    const out = [];
    for (const ch of String(s)) {
        const b = encode(ch);
        if (out.length + b.length > max) break;
        out.push(...b);
    }
    return out;
}

// text for a label: control characters (and the game's private-use colour codes, U+E000-U+F8FF), characters
// beyond the plane, U+FFFD and the listed ones become '?'
function drawable(s, also = '') {
    let out = '';
    for (const ch of String(s)) {
        const cp = ch.codePointAt(0);
        const bad = cp < 32 || (cp >= 0x7f && cp < 0xa0) || (cp >= 0xd800 && cp <= 0xdfff) || (cp >= 0xe000 && cp <= 0xf8ff) || cp === 0xfffd || cp > 0xffff || also.includes(ch);
        out += bad ? '?' : ch;
    }
    return out;
}

// unicode-text.js's font: ready once loaded (until the game loads its graphics again); while it is, a
// character of the plane draws as one glyph of advance(cp) units, one beyond it as '?'
const font = { ready: false };
const HALF = 5, FULL = 8;
function advance(cp) { return cp < 0x1100 || (cp >= 0xff61 && cp <= 0xffdc) ? HALF : FULL; }

// the character at b[at] (of the first len bytes) as unicode-text.js's C reads it: n bytes; kind 0 bytes drawn
// as they are (one byte, an invalid sequence's first, a private-use code), 1 a character of the plane (cp), 2 beyond it
function charAt(b, at, len = b.length) {
    const b0 = b[at], cont = k => at + k < len && (b[at + k] & 0xc0) === 0x80;
    if (b0 >= 0xc2 && b0 < 0xe0 && cont(1)) return { n: 2, kind: 1, cp: (b0 & 0x1f) << 6 | b[at + 1] & 0x3f };
    if (b0 >= 0xe0 && b0 < 0xf0 && cont(1) && cont(2) && !(b0 === 0xe0 && b[at + 1] < 0xa0) && !(b0 === 0xed && b[at + 1] >= 0xa0)) {
        const cp = (b0 & 0x0f) << 12 | (b[at + 1] & 0x3f) << 6 | b[at + 2] & 0x3f;
        return { n: 3, kind: cp >= 0xe000 && cp <= 0xf8ff ? 0 : 1, cp };
    }
    if (b0 >= 0xf0 && b0 < 0xf5 && cont(1) && cont(2) && cont(3) && !(b0 === 0xf0 && b[at + 1] < 0x90) && !(b0 === 0xf4 && b[at + 1] >= 0x90))
        return { n: 4, kind: 2, cp: 0x3f };
    return { n: 1, kind: 0, cp: b0 };
}

module.exports = { decode, encode, fit, drawable, font, advance, charAt };
