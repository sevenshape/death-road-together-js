'use strict';
// The lobby's character picker and the run's setup, ported from src/online/party_game.h: roll (a random
// character), select_character (a guest asks the host, the host or a solo player sets the seat), freeze_party
// (check every pick again before a run), prepare / restore_run_setup (the game's Leader and Buddy setup tabs
// preview two reserved custom slots: the lobby's characters go there while the setup is open, and the old
// drafts come back after), has_run_draft / starting_slot / create_starting_character (the run's first
// survivors), and the picker's script ops (party-words.js asks here).
//
// The core forwards those functions here once claimed (drt_pick_claim), so every caller (the title, the
// town, the QA checks) runs this one copy. The state stays in the core (drt_party / drt_pick).

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');
const { engineValid, CHAR_BYTES, IMAGE_BYTES } = require('./characters');
const { occupied, isBot, editable } = require('./party-words');

const Type = { Pick: 6, Activity: 8 }; // protocol.h (checked by the Node test)
const RUN_DRAFT_SLOTS = [255, 254], START_CHARS_CREATED = 0x7d19a0, SOLO_START = 0xa3f6b4, PERK = 0x71e0f4, TRAIT = 0x71e0f0;
const EVENT_REF = 732; // a game character's rare event

class Picker {
    constructor(core) {
        this.core = core;
        const fn = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = {
            custom: fn(0x428bd0, 'pointer', ['int']), initSlot: fn(0x42c6b0, 'void', ['int']), newRecord: fn(0x429010, 'int', []),
            record: fn(0x428ae0, 'pointer', ['int']), newCharacter: fn(0x429a10, 'int', []),
        };
        this.out = Memory.alloc(CHAR_BYTES);
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('roll', out => out.writeByteArray(Array.from(this.roll())), 'void', ['pointer'], undefined),
            cb('select', c => (this.select(this.read(c)) ? 1 : 0), 'int', ['pointer'], 0),
            cb('freeze', () => (this.freeze() ? 1 : 0), 'int', [], 0),
            cb('prepare', () => this.prepare(), 'void', [], undefined),
            cb('restore', () => this.restore(), 'void', [], undefined),
            cb('has_draft', i => (this.hasDraft(i) ? 1 : 0), 'int', ['int'], 0),
            cb('starting_slot', i => (this.startingSlot(i) ? 1 : 0), 'int', ['int'], 0),
            cb('create_start', i => this.createStart(i), 'int', ['int'], 0),
        ];
        this.table = Memory.alloc(4 * this.callbacks.length);
        this.callbacks.forEach((c, i) => this.table.add(4 * i).writePointer(c));
        core.pickClaim(this.table); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`picker ${what} failed`, e);
    }
    bind() {}
    begin() { this.checkEvery = Number(win.getEnv('DRT_CHECK_PARTY')) || 0; this.frame = 0; }
    tick() { if (this.checkEvery && ++this.frame % this.checkEvery === 0) this.check(); }

    // DRT_CHECK_PARTY: the two pure questions against the native copies
    check() {
        let n = 0; const diffs = [];
        for (let i = -1; i < 5; i++) {
            const pairs = [['draft', this.hasDraft(i), this.core.hasRunDraftNative(i) !== 0], ['slot', this.startingSlot(i), this.core.startingSlotNative(i) !== 0]];
            for (const [what, a, b] of pairs) { n++; if (a !== b) diffs.push(`${what} ${i}: js ${a} native ${b}`); }
        }
        log.info(`picker check: ${n} answers, ${diffs.length ? diffs.length + ' differ: ' + diffs.join('; ') : '0 differ'}`);
    }

    get chars() { return this.core.modules.Characters; }
    get words() { return this.core.modules.PartyWords; }
    get refs() { return this._refs || (this._refs = this.core.pick()); }
    get party() { return this.words.refs; }
    picture() { return this.words.picture(); }
    read(p) { return new Uint8Array(p.readByteArray(CHAR_BYTES)); }
    seatCharacter(i) { return this.words.seatPtr(i).add(this.party.characterOffset); }
    named(i) { return this.seatCharacter(i).readU8() !== 0; }
    // may seat i's pick be copied (rare-library.js, or the core's when that is left native)
    mayCopy(i) {
        const lib = this.core.modules.RareLibrary, c = this.seatCharacter(i);
        return lib ? lib.mayCopy(this.read(c)) : this.core.mayCopyPick(c) !== 0;
    }
    valid(c) { return engineValid(c, this.chars.env()); }
    describe(p) { this.chars.describeInto(p, false, this.out); return this.read(this.out); }
    apply(p, c, full) { this.chars.applyTo(p, c, full); }
    status(text) { this.core.setStatus(text); }

    // a random character: the game makes one in its scratch slot 255 (which, and the setup's perk and trait
    // picks, are put back)
    roll() {
        const tmp = this.g.custom(255), saved = tmp.readByteArray(IMAGE_BYTES), perk = ptr(PERK).readPointer(), trait = ptr(TRAIT).readPointer();
        this.g.initSlot(255);
        const c = this.describe(tmp);
        tmp.writeByteArray(saved); ptr(PERK).writePointer(perk); ptr(TRAIT).writePointer(trait);
        return c;
    }
    select(c) {
        const sel = this.party.selectedSeat.readS32(), p = this.picture();
        if (!editable(p, sel)) return false;
        if (!this.valid(c)) { this.status('Character unavailable: its cosmetics are not supported by this mod pack. No files will be transferred.'); return false; }
        if (p.lobby !== 0n && !p.hosting) return this.core.peerReady(0) && this.core.sendHost(Type.Pick, Array.from(c));
        this.seatCharacter(sel).writeByteArray(Array.from(c));
        if (p.hosting) this.core.pushRoster();
        return true;
    }
    // check every local and remote pick again before any of them goes into a run
    freeze() {
        for (let i = 0; i < 4; i++) {
            const p = this.picture();
            if (!occupied(p, i) && !isBot(p, i)) continue;
            if (i < 2 && this.hasDraft(i) && !this.valid(this.describe(this.g.custom(RUN_DRAFT_SLOTS[i])))) {
                this.status('The setup character uses cosmetics outside this mod pack. Choose a supported character.'); return false;
            }
            if (!this.named(i)) this.seatCharacter(i).writeByteArray(Array.from(this.roll()));
            if (!this.valid(this.read(this.seatCharacter(i)))) { this.status('Choose a character supported by this mod pack before starting.'); return false; }
        }
        const l = this.core.lobby();
        if (l.hosting) {
            if (!this.core.joinable(0)) return false;
            for (let i = 0; i < 3; i++) if (this.core.peerConnected(i) && !this.core.peerReady(i)) { this.core.joinable(1); return false; }
        }
        this.core.runState().partyActive.writeU8(1);
        if (l.hosting) { this.core.pushRoster(); vm.evaluate('dr-sample-unlocks'); }
        return true;
    }

    // --- the run's setup drafts ---------------------------------------------------------------------------
    rs(field) { return this.refs.runSetup.add(this.refs[field]); }
    restore() {
        if (!this.rs('prepared').readU8()) return;
        for (let i = 0; i < 2; i++) this.g.custom(RUN_DRAFT_SLOTS[i]).writeByteArray(this.rs('oldDrafts').add(i * IMAGE_BYTES).readByteArray(IMAGE_BYTES));
        ptr(SOLO_START).writeS32(this.rs('oldSolo').readS32());
        this.rs('prepared').writeU8(0);
    }
    prepare() {
        this.restore();
        const p = this.picture();
        if ((p.lobby !== 0n && !p.hosting) || (p.lobby === 0n && !this.named(0))) return;
        const perk = ptr(PERK).readPointer(), trait = ptr(TRAIT).readPointer();
        if (!ptr(START_CHARS_CREATED).readS32()) {
            for (const slot of RUN_DRAFT_SLOTS) this.g.initSlot(slot);
            ptr(START_CHARS_CREATED).writeS32(1);
        }
        this.rs('prepared').writeU8(1);
        this.rs('lobby').writeU64(uint64(p.lobby.toString()));
        this.rs('oldSolo').writeS32(ptr(SOLO_START).readS32());
        for (let i = 0; i < 2; i++) {
            this.rs('players').add(8 * i).writeU64(uint64(p.seats[i].id.toString()));
            const slot = RUN_DRAFT_SLOTS[i];
            this.rs('oldDrafts').add(i * IMAGE_BYTES).writeByteArray(this.g.custom(slot).readByteArray(IMAGE_BYTES));
            if ((occupied(p, i) || isBot(p, i)) && this.named(i)) {
                this.g.initSlot(slot);
                this.apply(this.g.custom(slot), this.read(this.seatCharacter(i)), true);
            }
        }
        ptr(PERK).writePointer(perk); ptr(TRAIT).writePointer(trait);
        const buddy = occupied(p, 1) || isBot(p, 1);
        if (p.lobby !== 0n || buddy) ptr(SOLO_START).writeS32(buddy ? 0 : 1);
    }
    hasDraft(i) {
        if (i < 0 || i >= 2 || !this.rs('prepared').readU8()) return false;
        const l = this.core.lobby(), self = this.words.seatPtr(i).readU64();
        return this.rs('lobby').readU64().equals(l.lobby) && this.rs('players').add(8 * i).readU64().equals(self);
    }
    startingSlot(i) {
        const p = this.picture();
        return occupied(p, i) || isBot(p, i) || (i === 1 && p.lobby === 0n && this.hasDraft(i) && !ptr(SOLO_START).readS32());
    }
    createStart(i) {
        if (!this.startingSlot(i)) return 0;
        if (this.hasDraft(i)) {
            // the exact draft the player saw, edits in the setup tabs included
            const draft = this.g.custom(RUN_DRAFT_SLOTS[i]);
            if (!draft.add(28).readU8() || !this.valid(this.describe(draft))) return 0;
            const id = this.g.newRecord();
            if (id > 0) {
                const dest = this.g.record(id);
                dest.writeByteArray(draft.readByteArray(IMAGE_BYTES));
                const special = dest.add(0xd2).readU16(), mode = dest.add(0xd0).readU16();
                if (special && !dest.add(EVENT_REF).readPointer().isNull()) {
                    dest.add(EVENT_REF).writePointer(special <= 167 && mode <= 1 ? this.chars.refs.rareEvents.add(4 * (special + mode * 256)).readPointer() : NULL);
                }
            }
            return id;
        }
        const id = this.g.newCharacter();
        if (id > 0) this.apply(this.g.record(id), this.read(this.seatCharacter(i)), true);
        return id;
    }

    // --- the picker's script ops (dr-party-action), or undefined for the ones it doesn't answer -------------
    number(op, arg) {
        const party = this.party, sel = () => party.selectedSeat.readS32();
        switch (op) {
        case 2: return this.select(this.roll()) ? 1 : 0;
        case 3: return this.select(new Uint8Array(CHAR_BYTES)) ? 1 : 0;
        case 4: {
            if (arg < 0 || arg >= 96) return 0;
            const c = this.g.custom(arg + 2);
            return !c.isNull() && c.add(28).readU8() && this.select(this.describe(c)) ? 1 : 0;
        }
        case 8: {
            const s = sel();
            if (!editable(this.picture(), s) || !this.mayCopy(s)) return 0;
            this.refs.editSource.writeByteArray(this.seatCharacter(s).readByteArray(CHAR_BYTES));
            this.refs.editPending.writeS32(s);
            return 1;
        }
        case 9: return party.draftSeat.readS32() === sel() && this.select(this.describe(this.g.custom(1))) ? 1 : 0;
        case 12: return this.startingSlot(arg) ? 1 : 0;
        case 13: {
            const id = this.createStart(arg);
            if (!isBot(this.picture(), arg)) this.core.missionCharacter(arg, id); // (a bot isn't a player's survivor)
            return id;
        }
        case 14: {
            const p = this.picture(), run = this.core.runState();
            if (!((p.lobby === 0n || p.hosting) && (p.lobby !== 0n || this.named(0)))) return 0;
            const ok = p.partyActive || this.freeze();
            if (ok && !run.townSession.readU8() && !run.inSharedRun.readU8()) {
                run.inSharedRun.writeU8(1);
                if (p.hosting) this.core.broadcast(Type.Activity, [2]);
            }
            return ok ? 1 : 0;
        }
        case 21: {
            const s = sel();
            if (!editable(this.picture(), s) || !this.mayCopy(s)) return 0;
            for (let j = 0; j < 96; j++) {
                if (this.g.custom(j + 2).add(28).readU8()) continue;
                const c = this.read(this.seatCharacter(s));
                this.g.initSlot(j + 2);
                this.apply(this.g.custom(j + 2), c, true);
                vm.evaluate('filesave{ save-custchars }');
                return j + 1;
            }
            return 0;
        }
        case 26: this.prepare(); return 0;
        case 27: this.restore(); return 0;
        default: return undefined;
        }
    }
}

module.exports = { Picker, Type, RUN_DRAFT_SLOTS };
