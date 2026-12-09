'use strict';
// Characters, ported from src/online/party.h (the wire record's checks), src/online/content.h (the
// cosmetics catalog) and src/online/party_game.h (describe / apply_character / engine_valid):
//  - a character crosses the network as a fixed 211-byte record: names as plain text, appearance choices
//    (body parts, specials, tints, skin, hair), and for a rare survivor its slots, health, stats, gear;
//  - describe reads one from the game's 0x2e0-byte character and checks every cosmetic value before
//    narrowing it (anything outside what this mod pack has becomes "unavailable");
//  - engine_valid: the record's checks plus the catalog (online-content.dat, made from this pack's sprite
//    sheets): every part, skin, hair and special must exist here; a rare's gear must be real weapons;
//  - apply_character writes one into the game's character (with the rare parts when asked).
// The core calls these through three forwards; everything else about characters stays native for now.
// Pure functions over byte arrays, tested in Node against the C++ (extracted) on generated characters.

const log = require('../log');

const CHAR_BYTES = 211, IMAGE_BYTES = 0x2e0, CONTENT_BYTES = 552;
const O = { name: 0, perk: 40, trait: 80, female: 120, large: 121, parts: 122, special: 129, specialHead: 130, specialBody: 131, headLarge: 132,
    tint: 133, skin: 145, hair: 146, body: 147, rare: 148, hasEvent: 149, slots: 150, health: 151, stats: 152, bonus: 165, gear: 178,
    stacks: 186, bound: 192, flags: 195 };
const PARTS = [0xbe, 0xc6, 0xc8, 0xca, 0xc4, 0xc0, 0xc2];
const clamp = (v, lo, hi) => (v < lo ? lo : hi < v ? hi : v);
const s8 = x => (x << 24) >> 24;

// party.h text_field: printable ASCII without " \ $, then only NULs (at least one)
function textField(c, at) {
    let ended = false;
    for (let i = 0; i < 40; i++) {
        const x = c[at + i];
        if (x === 0) ended = true;
        else if (ended || x < 32 || x > 126 || x === 34 || x === 92 || x === 36) return false;
    }
    return ended;
}
// party.h valid_character
function validCharacter(c) {
    if (!textField(c, O.name) || !textField(c, O.perk) || !textField(c, O.trait) || c[O.female] > 1 || c[O.large] > 1 || c[O.headLarge] > 1) return false;
    if (!c[O.name]) return c.every(x => x === 0);
    if (c[O.rare] > 1 || c[O.hasEvent] > 1 || c[O.slots] > 3 || c[O.health] > 64) return false;
    for (let i = 0; i < 3; i++) if (c[O.bound + i] > 1) return false;
    for (let i = 0; i < 13; i++) { const s = s8(c[O.stats + i]), b = s8(c[O.bonus + i]); if (s < -32 || s > 63 || b < -32 || b > 63) return false; }
    return true;
}

// content.h ContentCatalog
const partInPack = (part, value, count) => (part >= 7 || count < 0 ? false : (part === 0 || part >= 5) ? count > 0 && value < count : value <= count);
class Catalog {
    constructor() { this.ready = false; }
    load(bytes) {
        this.ready = false;
        if (!bytes || bytes.length !== CONTENT_BYTES || String.fromCharCode(...bytes.subarray(0, 8)) !== 'DRAC0002') return false;
        const read16 = o => bytes[o] | (bytes[o + 1] << 8);
        const parts = [[], []];
        for (let g = 0; g < 2; g++) for (let p = 0; p < 7; p++) {
            const n = read16(8 + 2 * (g * 7 + p));
            if (g === 1 && p === 4 && n) return false;
            if (n > (p === 0 || p >= 5 ? 256 : 255) || (!n && !(g === 1 && p === 4))) return false;
            parts[g][p] = n;
        }
        const skin = read16(36), hair = read16(38);
        if (!skin || skin > 256 || !hair || hair > 256) return false;
        if (bytes[40] || bytes[296]) return false;
        for (let i = 40; i < CONTENT_BYTES; i++) if (bytes[i] > 7) return false;
        Object.assign(this, { parts, skin, hair, rare: [bytes.slice(40, 296), bytes.slice(296, 552)], ready: true });
        return true;
    }
    appearance(c) {
        if (!validCharacter(c)) return false;
        if (!c[O.name]) return true;
        if (!this.ready || c[O.body] > 3) return false;
        const female = c[O.female];
        for (let p = 0; p < 7; p++) if (!partInPack(p, c[O.parts + p], this.parts[female][p])) return false;
        if (c[O.skin] >= this.skin || c[O.hair] >= this.hair) return false;
        if (c[O.special] && !this.rare[c[O.large]][c[O.special]]) return false;
        if (c[O.specialHead] && !(this.rare[c[O.headLarge]][c[O.specialHead]] & 1)) return false;
        if (c[O.specialBody] && !(this.rare[c[O.large]][c[O.specialBody]] & 6)) return false;
        return true;
    }
}

// party_game.h engine_valid: the catalog, and a rare's gear real weapons (in a game)
function engineValid(c, env) {
    if (!env.catalog.appearance(c)) return false;
    if (env.gameMode && c[O.name] && c[O.rare]) {
        if (!c[O.special] || !c[O.slots] || !c[O.health]) return false;
        for (let i = 0; i < 4; i++) { const id = c[O.gear + 2 * i] | (c[O.gear + 2 * i + 1] << 8); if (id >= (env.weaponLimit >>> 0)) return false; }
    }
    return true;
}
const unavailable = () => { const c = new Uint8Array(CHAR_BYTES); c[O.female] = 2; return c; };

// party_game.h portable_text: up to n-1 characters, anything not plain becomes ?
function portableText(out, at, src, from, n) {
    for (let i = 0; i < n; i++) out[at + i] = 0;
    for (let i = 0; i + 1 < n && src[from + i]; i++) { const c = src[from + i]; out[at + i] = (c >= 32 && c <= 126 && c !== 34 && c !== 92 && c !== 36) ? c : 63; }
}

// party_game.h describe. src: the game's character (Uint8Array, 0x2e0 bytes); image: the same after the
// feature pack resolved its appearance (or src itself). env: catalog, gameMode, weaponLimit, rareEvent(i).
function describe(src, image, rare, env) {
    if (!src || !src[28]) return new Uint8Array(CHAR_BYTES);
    const sv = new DataView(src.buffer, src.byteOffset, IMAGE_BYTES), iv = new DataView(image.buffer, image.byteOffset, IMAGE_BYTES);
    const field = o => iv.getUint16(o, true);
    // profile cosmetics are 16-bit (private collection references included): check before narrowing
    if (field(0x94) > 1 || field(0xd0) > 1 || field(0xd2) > 255 || (field(0xd4) & 0x3fff) > 255 || field(0xd6) > 255 ||
        field(0xd8) > 255 || field(0xda) > 255 || field(0xbc) > 3) return unavailable();
    for (const o of PARTS) if (field(o) > 255) return unavailable();
    const c = new Uint8Array(CHAR_BYTES);
    portableText(c, O.name, image, 28, 40); portableText(c, O.perk, image, 68, 40); portableText(c, O.trait, image, 108, 40);
    c[O.female] = field(0x94) !== 0 ? 1 : 0; c[O.body] = field(0xbc) & 0xff; c[O.large] = field(0xd0) !== 0 ? 1 : 0;
    c[O.special] = field(0xd2) & 0xff; c[O.specialHead] = field(0xd4) & 0x3fff & 0xff; c[O.specialBody] = field(0xd6) & 0xff;
    c[O.headLarge] = (field(0xd4) & 0x4000) ? ((field(0xd4) & 0x8000) !== 0 ? 1 : 0) : c[O.large];
    c[O.skin] = field(0xd8) & 0xff; c[O.hair] = field(0xda) & 0xff;
    for (let i = 0; i < 7; i++) c[O.parts + i] = field(PARTS[i]) & 0xff;
    for (let i = 0; i < 12; i++) { const v = iv.getFloat32(220 + 4 * i, true); c[O.tint + i] = v >= 1 ? 255 : v > 0 ? Math.trunc(Math.fround(Math.fround(v * 255) + 0.5)) & 0xff : 0; }
    if (c[O.special] && (rare || field(0xd2))) {
        c[O.rare] = 1;
        c[O.hasEvent] = (sv.getUint32(0x2dc, true) !== 0 || env.rareEvent(c[O.special] + 256 * c[O.large])) ? 1 : 0;
        c[O.slots] = clamp(src[684], 1, 3); c[O.health] = clamp(sv.getInt32(320, true), 1, 64);
        for (let i = 0; i < 13; i++) { c[O.stats + i] = clamp(s8(src[457 + i]), -32, 63) & 0xff; c[O.bonus + i] = clamp(s8(src[483 + i]), -32, 63) & 0xff; }
        for (let i = 0; i < 4; i++) {
            const id = sv.getInt32(i ? 680 + i * 12 : 680, true), v = id > 0 && id < env.weaponLimit ? id : 0;
            c[O.gear + 2 * i] = v & 0xff; c[O.gear + 2 * i + 1] = (v >> 8) & 0xff;
        }
        for (let i = 0; i < 3; i++) {
            const v = clamp(sv.getInt32(688 + 12 * i, true), 0, 999);
            c[O.stacks + 2 * i] = v & 0xff; c[O.stacks + 2 * i + 1] = v >> 8; c[O.bound + i] = sv.getInt32(696 + 12 * i, true) !== 0 ? 1 : 0;
        }
        c.set(src.subarray(504, 520), O.flags);
    }
    return engineValid(c, env) ? c : unavailable();
}

// party_game.h apply_character, onto dest (Uint8Array view of the game's character). Returns what the
// native side must still do: {event: index into the rare events, or restore: true} for a rare (full).
function applyCharacter(dest, c, full, env) {
    if (!dest || !c[O.name] || !engineValid(c, env)) return null;
    const dv = new DataView(dest.buffer, dest.byteOffset, IMAGE_BYTES);
    const todo = {};
    if (full && c[O.rare]) {
        const index = c[O.special] + c[O.large] * 256;
        if (c[O.hasEvent] && env.rareEvent(index)) todo.event = index; else todo.restore = true;
        dest[684] = c[O.slots]; dv.setInt32(320, c[O.health], true);
        dest.set(c.subarray(O.stats, O.stats + 13), 457); dest.set(c.subarray(O.bonus, O.bonus + 13), 483);
        for (let i = 0; i < 4; i++) dv.setInt32(680 + i * 12, c[O.gear + 2 * i] + 256 * c[O.gear + 2 * i + 1], true);
        for (let i = 0; i < 3; i++) {
            dv.setInt32(688 + 12 * i, Math.min(999, c[O.stacks + 2 * i] + 256 * c[O.stacks + 2 * i + 1]), true);
            dv.setInt32(696 + 12 * i, c[O.bound + i], true);
        }
        dest.set(c.subarray(O.flags, O.flags + 16), 504);
    }
    dest.set(c.subarray(O.name, O.name + 40), 28); dest.set(c.subarray(O.perk, O.perk + 40), 68); dest.set(c.subarray(O.trait, O.trait + 40), 108);
    const set16 = (o, v) => dv.setUint16(o, v, true);
    set16(0x94, c[O.female]); set16(0xbc, c[O.body]); set16(0xd0, c[O.large]); set16(0xd2, c[O.special]);
    set16(0xd4, c[O.specialHead] ? c[O.specialHead] | 0x4000 | (c[O.headLarge] ? 0x8000 : 0) : 0);
    set16(0xd6, c[O.specialBody]); set16(0xd8, c[O.skin]); set16(0xda, c[O.hair]);
    for (let i = 0; i < 7; i++) set16(PARTS[i], c[O.parts + i]);
    for (let i = 0; i < 12; i++) dv.setFloat32(220 + 4 * i, Math.fround(c[O.tint + i] / 255), true);
    return todo;
}

// --- in the game ---------------------------------------------------------------------------------
class Characters {
    constructor(core) {
        this.core = core;
        this.catalog = new Catalog();
        this.scratch = Memory.alloc(IMAGE_BYTES);
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('valid', c => (engineValid(this.read(c), this.env()) ? 1 : 0), 'int', ['pointer'], 0),
            cb('describe', (src, rare, out) => this.describeInto(src, rare !== 0, out), 'void', ['pointer', 'int', 'pointer'], undefined),
            cb('apply', (dest, c, full) => this.applyTo(dest, this.read(c), full !== 0), 'void', ['pointer', 'pointer', 'int'], undefined),
        ];
        core.characterClaim(...this.callbacks); // before drt_start
        // the catalog now, from the game folder as the core loads it: the core checks characters while it
        // starts (its self-test when it binds its words)
        try { this.catalog.load(new Uint8Array(File.readAllBytes(`${core.gameDir}\\online-content.dat`))); } catch (e) { log.warn('no cosmetics catalog', e.message); }
        log.info(`cosmetics catalog ${this.catalog.ready ? 'loaded' : 'missing: every named character is unavailable'}`);
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`characters ${what} failed`, e);
    }
    bind() {}
    tick() {}
    begin() {}

    get refs() {
        if (this._refs) return this._refs;
        const r = this.core.characters();
        // the rare collection's appearance and restore (rare-collection.js; step 40, they were the feature
        // pack's dr_party_appearance / dr_party_restore_rare): only where the collection is
        const rc = this.core.modules.RareCollection;
        r.resolveAppearance = rc && rc.present ? p => rc.appearance(p) : null;
        r.restoreRare = rc && rc.present ? (dest, large, special, name) => rc.restoreRare(dest, large, special, name) : null;
        return (this._refs = r);
    }
    env() {
        const r = this.refs;
        return { catalog: this.catalog, gameMode: !!r.gameMode.readU8(), weaponLimit: r.weaponLimit.readS32(), rareEvent: i => !r.rareEvents.add(4 * i).readPointer().isNull() };
    }
    read(c) { return new Uint8Array(c.readByteArray(CHAR_BYTES)); }

    describeInto(srcPtr, rare, out) {
        if (srcPtr.isNull()) { out.writeByteArray(new Uint8Array(CHAR_BYTES)); return; }
        const src = new Uint8Array(srcPtr.readByteArray(IMAGE_BYTES));
        let image = src;
        if (src[28] && this.refs.resolveAppearance) { // the feature pack resolves its appearance on a copy
            this.scratch.writeByteArray(src); this.refs.resolveAppearance(this.scratch);
            image = new Uint8Array(this.scratch.readByteArray(IMAGE_BYTES));
        }
        out.writeByteArray(describe(src, image, rare, this.env()));
    }
    applyTo(destPtr, c, full) {
        const env = this.env();
        if (destPtr.isNull() || !c[O.name] || !engineValid(c, env)) return;
        // as in C++: a rare's event first (or the feature pack's restore, whose writes the fields below then
        // overwrite), then the fields
        if (full && c[O.rare]) {
            const index = c[O.special] + c[O.large] * 256;
            if (c[O.hasEvent] && env.rareEvent(index)) destPtr.add(732).writePointer(this.refs.rareEvents.add(4 * index).readPointer());
            else if (this.refs.restoreRare) {
                const name = Memory.alloc(40); name.writeByteArray(c.subarray(O.name, O.name + 40));
                this.refs.restoreRare(destPtr, c[O.large], c[O.special], name);
            }
        }
        const dest = new Uint8Array(destPtr.readByteArray(IMAGE_BYTES));
        applyCharacter(dest, c, full, env);
        destPtr.writeByteArray(dest);
    }
}

module.exports = { O, Characters, Catalog, describe, applyCharacter, engineValid, validCharacter, CHAR_BYTES, IMAGE_BYTES };
