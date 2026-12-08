'use strict';
// The vote's host decisions, ported from src/online/vote.h (Ballot, roll_off) and the host part of
// src/online/vote_game.h (VotePick from guests, vote_tick's decision):
//  - who may pick what (Ballot.pick): members only, choices that exist, only the host in Host mode;
//  - the result: Timed (all voted the same before the deadline, else most votes after it, no votes = the
//    first choice), Host (the host's pick), First (the first pick of a member still here);
//  - any tie for the most votes: a d20 per tied choice, the highest rolls again until one stands alone,
//    shown to everyone (VoteRoll) and applied when the dice have stopped and the marks have landed.
// The ballot lives in the core's memory (struct Ballot, as native.js lays it out):
// the core's menus and marks read the same ballot. Opening the ballot from the game's event menu, the
// event text, the guests' side and the drawing stay native for now.
//
// The rules (pick / result / tieMask / rollOff) are plain functions on a plain ballot, tested in Node
// against vote.h compiled as is.

const log = require('../log');
const { charAt } = require('../utf8');

const FLIGHT_MS = 110, IMPACT_MS = 85; // (a mark's flight and impact, as vote-ui.js draws them)
const Mode = { Timed: 0, Host: 1, First: 2 };
const TIE = -2;
const Type = { VoteOpen: 21, VoteText: 22, VotePick: 23, VoteMarks: 24, VoteClose: 25, VoteRoll: 31 }; // protocol.js (checked by tests/protocol.test.js)

// --- the rules (vote.h) --------------------------------------------------------------------------
// b: {id, deadline, count, members, mode, picks: [4], first, firstSeat}
function pick(b, seat, choice) {
    if (seat < 0 || seat >= 4 || !(b.members & (1 << seat)) || choice < 0 || choice >= b.count || (b.mode === Mode.Host && seat !== 0)) return false;
    b.picks[seat] = choice;
    if (b.first < 0) { b.first = choice; b.firstSeat = seat; }
    return true;
}

function result(b, now) {
    if (!b.members) return 0;
    if (b.mode === Mode.Host) return (b.members & 1) ? b.picks[0] : -1;
    if (b.mode === Mode.First) {
        if (b.firstSeat >= 0 && (b.members & (1 << b.firstSeat))) return b.first;
        for (let i = 0; i < 4; i++) if ((b.members & (1 << i)) && b.picks[i] >= 0) return b.picks[i];
        return -1;
    }
    const tally = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 4; i++) if (b.members & (1 << i)) {
        if (b.picks[i] < 0) { if (now < b.deadline) return -1; }
        else ++tally[b.picks[i]];
    }
    if (now < b.deadline) {
        let voters = 0;
        for (let i = 0; i < 4; i++) if (b.members & (1 << i)) ++voters;
        for (let i = 0; i < b.count; i++) if (tally[i] === voters) return i;
        return -1;
    }
    let best = 0;
    for (let i = 0; i < b.count; i++) if (tally[i] > tally[best]) best = i;
    if (!tally[best]) return 0;
    for (let i = 0; i < b.count; i++) if (i !== best && tally[i] === tally[best]) return TIE;
    return best;
}

// the choices tied for the most votes, a bit each (only meaningful when result() is TIE)
function tieMask(b) {
    const tally = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 4; i++) if ((b.members & (1 << i)) && b.picks[i] >= 0) ++tally[b.picks[i]];
    let top = 0;
    for (let i = 0; i < b.count; i++) top = tally[i] > top ? tally[i] : top;
    let mask = 0;
    for (let i = 0; i < b.count; i++) if (top && tally[i] === top) mask |= 1 << i;
    return mask;
}

// one die per tied choice; the highest among them all rolls again until one stands alone
function rollOff(tied, rand20) {
    const rolls = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let round = 0; round < 64; round++) {
        let best = 0, at = -1, count = 0;
        for (let i = 0; i < 8; i++) if (tied & (1 << i)) { rolls[i] = rand20() & 0xff; if (rolls[i] > best) { best = rolls[i]; at = i; } }
        let next = 0;
        for (let i = 0; i < 8; i++) if ((tied & (1 << i)) && rolls[i] === best) { next |= 1 << i; ++count; }
        if (count <= 1) return { rolls, winner: at };
        tied = next;
    }
    for (let i = 0; i < 8; i++) if (tied & (1 << i)) return { rolls, winner: i };
    return { rolls, winner: 0 };
}

// --- the event on the wire (vote.h records, vote_game.h open_host / vote_receive) ---------------------
const OPEN_BYTES = 49, TEXT_BYTES = 205;
const cstrLen = (b, at = 0) => { let n = at; while (n < b.length && b[n]) n++; return n - at; };

// vote.h plain(), and UTF-8: newlines, printable ASCII and bytes above 0x7f (a character may run across two
// VoteText records), then only NULs (at least one)
function plain(bytes) {
    let end = false;
    for (const c of bytes) {
        if (!c) { end = true; continue; }
        if (end || (c !== 10 && (c < 32 || c === 127))) return false;
    }
    return end;
}

// vote_game.h clean(), and UTF-8: up to `limit` source bytes (stopping at a NUL), keeping newlines, printable
// ASCII and whole UTF-8 characters of the plane (a translated event's, i18n.js); the game's colour codes,
// single bytes above 0x7f, are dropped as before. At most capacity-1 bytes, never part of a character.
function clean(src, capacity, limit) {
    const out = [], n = Math.min(limit, src.length);
    let end = 0;
    while (end < n && src[end]) end++;
    for (let i = 0; i < end && out.length + 1 < capacity;) {
        const c = src[i];
        if (c < 0x80) { if (c === 10 || (c >= 32 && c < 127)) out.push(c); i++; continue; }
        const ch = charAt(src, i, end);
        if (ch.kind === 1) {
            if (out.length + ch.n + 1 > capacity) break;
            for (let k = 0; k < ch.n; k++) out.push(src[i + k]);
        }
        i += ch.n;
    }
    return Uint8Array.from(out);
}

const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));
const textOf = b => String.fromCharCode(...b.subarray(0, cstrLen(b))); // (one char per byte: UTF-8 stays bytes)
// the guest's text in the core's memory as such strings: the bytes up to a NUL (at most max), and back with a NUL
const bytesAt = (p, max) => textOf(new Uint8Array(p.readByteArray(max)));
const putBytes = (p, s) => { p.writeByteArray([...ascii(s), 0]); return p; };
function hintNavigation(count, first, second) { return count === 2 && first === 'HIT THE ROAD' && second === 'Read another Hint'; }

// open_host's packets: the VoteOpen record, then one VoteText per 199 bytes of text and one per choice.
// title, text: raw game bytes; choices: raw bytes of each 0x70 choice slot; scripted: the game's own count
function eventPackets({ id, count, members, mode, seconds, title, text, choices, scripted }) {
    const body = clean(text, 5000, 4999), bytes = body.length;
    const lines = Math.floor((bytes + 198) / 199) & 0xff;
    const open = new Uint8Array(OPEN_BYTES), dv = new DataView(open.buffer);
    dv.setUint32(0, id, true); open[4] = count; open[5] = mode; open[6] = seconds; open[7] = lines; open[8] = members;
    open.set(clean(title, 40, 40), 9);
    const texts = [];
    for (let i = 0; i < lines + count; i++) {
        const t = new Uint8Array(TEXT_BYTES);
        new DataView(t.buffer).setUint32(0, id, true); t[4] = i;
        if (i < lines) t.set(body.subarray(199 * i, 199 * i + Math.min(199, bytes - 199 * i)), 5);
        else if (!scripted && !choices[0][0]) t.set(ascii('OK'), 5);
        else t.set(clean(choices[i - lines], 80, 79), 5);
        texts.push(t);
    }
    return { open, texts, lines };
}

// The guest's side of an event: VoteOpen / VoteText / VoteMarks / VoteRoll / VoteClose, checked as in
// vote_receive (false = invalid, the host is dropped). st: {prompt: {id, count, mode, seconds, lines,
// members, title (bytes)} | null, lastRemote, received, body (string), labels [], marks}; act: what the
// game does (display, acceptMarks, diceStart, clearPrompt)
function receiveEvent(st, type, b, act) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const p = st.prompt;
    if (type === Type.VoteMarks) {
        const id = dv.getUint32(0, true), picks = [4, 5, 6, 7].map(i => dv.getInt8(i));
        if (!p || id !== p.id) return false;
        for (const x of picks) if (x < -1 || x >= p.count) return false;
        act.acceptMarks({ id, picks });
        return true;
    }
    if (type === Type.VoteRoll) {
        const id = dv.getUint32(0, true), rolls = Array.from(b.subarray(4, 12)), winner = b[12];
        if (!p || id !== p.id || winner >= p.count || !rolls[winner]) return false;
        for (let i = 0; i < 8; i++) if (rolls[i] > 20 || (i >= p.count && rolls[i])) return false;
        act.diceStart(b);
        return true;
    }
    if (type === Type.VoteOpen) {
        const o = { id: dv.getUint32(0, true), count: b[4], mode: b[5], seconds: b[6], lines: b[7], members: b[8], title: b.slice(9, 49) };
        if (p || !o.id || o.id <= st.lastRemote || !o.count || o.count > 8 || o.seconds < 5 || o.seconds > 60 ||
            o.members > 15 || o.mode > Mode.First || o.lines > 26 || !plain(o.title)) return false;
        st.prompt = o; st.lastRemote = o.id;
        return true;
    }
    if (type === Type.VoteClose) {
        if (dv.getUint32(0, true) !== (p ? p.id : 0) || !p) return false;
        act.clearPrompt();
        return true;
    }
    if (type !== Type.VoteText) return false;
    const id = dv.getUint32(0, true), index = b[4], raw = b.subarray(5, 205);
    if (!p || id !== p.id || index !== st.received || st.received >= p.lines + p.count || !plain(raw)) return false;
    const text = textOf(raw);
    if (st.received < p.lines) {
        if (st.body.length + text.length > 4999) return false;
        st.body += text;
    } else {
        if (text.length >= 80) return false;
        st.labels[st.received - p.lines] = text;
    }
    if (++st.received === p.lines + p.count) act.display();
    return true;
}

// what the guest's event page says under the text (display())
function pageText(body, prompt, labels, localVoter) {
    let text;
    if (!localVoter) text = `${body}\n\nSPECTATING`;
    else if (prompt.mode === Mode.First && (prompt.count === 1 || hintNavigation(prompt.count, labels[0], labels[1]))) text = body;
    else if (prompt.mode === Mode.Timed) text = `${body}\n\nVote within ${prompt.seconds} seconds.`;
    else text = `${body}\n\n${prompt.mode === Mode.Host ? 'The host chooses.' : 'First choice wins.'}`;
    return text.slice(0, 5499); // (snprintf into 5500)
}

// --- in the game ---------------------------------------------------------------------------------
class VoteFlow {
    constructor(core) {
        this.core = core;
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber(); // the clock the ballot's deadline uses
        const bcrypt = Process.findModuleByName('bcrypt.dll') || Module.load('bcrypt.dll');
        const genRandom = new NativeFunction(bcrypt.getExportByName('BCryptGenRandom'), 'int32', ['pointer', 'pointer', 'uint32', 'uint32'], 'stdcall');
        const four = Memory.alloc(4);
        this.d20 = () => { // vote_dice.h's d20()
            const v = genRandom(NULL, four, 4, 2) === 0 ? four.readU32() : ((this.now() * 2654435761) >>> 0);
            return (v % 20) + 1;
        };
        this.rollMem = Memory.alloc(16);
        const cb = (name, fn, ret, args, fallback) => new NativeCallback((...a) => {
            try { return fn(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('pick', (seat, choice) => (this.pickInMemory(seat, choice) ? 1 : 0), 'int', ['int', 'int'], 0),
            cb('receive_pick', (peer, id, choice) => (this.receivePick(peer, id, choice) ? 1 : 0), 'int', ['int', 'uint32', 'int'], 0),
            cb('decide', () => this.decide(), 'void', [], undefined),
        ];
        core.voteClaim(...this.callbacks); // before drt_start
        this.moreCallbacks = [
            cb('open_host', () => this.openHost(), 'void', [], undefined),
            cb('receive', (type, body, size) => (this.receive(type, body, size) ? 1 : 0), 'int', ['int', 'pointer', 'int'], 0),
            cb('capture', () => this.capture(), 'void', [], undefined),
            cb('publish_marks', () => this.publishMarks(), 'void', [], undefined),
            cb('guest_tick', () => this.guestTick(), 'void', [], undefined),
        ];
        core.voteClaimMore(...this.moreCallbacks);
        const f = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
        this.menu = { // the game's own event (CYOA) menu
            close: f(0x4749f0, 'void', []), begin: f(0x433ae0, 'void', ['int']), title: f(0x433c70, 'void', ['pointer']),
            text: f(0x433d00, 'void', ['pointer']), addChoice: f(0x433e00, 'pointer', []), label: f(0x433d90, 'void', ['pointer']),
            show: f(0x433c60, 'void', ['int']),
        };
        this.packet = Memory.alloc(256);
        const testVote = (() => { const k = Process.getModuleByName('kernel32.dll');
            const g = new NativeFunction(k.getExportByName('GetEnvironmentVariableA'), 'uint32', ['pointer', 'pointer', 'uint32'], 'stdcall');
            const buf = Memory.alloc(64), n = g(Memory.allocAnsiString('DRTC_TEST_GUEST_VOTE'), buf, 64);
            return n > 0 && n < 64 ? buf.readCString() : null; })();
        this.testVote = testVote; this.testVoted = 0; this.testShownAt = 0;
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`vote ${what} failed`, e);
    }

    bind() {}
    tick() {}
    begin() {}
    // the core's vote state (pointers into the core's memory), looked up once
    get host() { return this._host || (this._host = this.core.voteHost()); }

    get guest() { return this._guest || (this._guest = this.core.voteGuest()); }
    // is a mark on the winner still flying or just landing? (wait for it before applying the choice)
    marksLanding(winner) {
        const m = this.readMarks(), now = this.now();
        for (let i = 0; i < 4; i++) if (m.picks[i] === winner && now - this.guest.launched.add(8 * i).readU64().toNumber() < FLIGHT_MS + IMPACT_MS) return true;
        return false;
    }
    // apply the winner in the game's own event menu (as if it was clicked)
    resolve(winner) {
        this.num(0x13e8).writeS32(this.num(0x13ec).readS32());
        this.num(0x179c).writeS32(winner); this.num(0x17a4).writeS32(winner); this.num(0x17a0).writeS32(1);
        this.host.resolving.writeU8(1);
    }
    // the game's event menu data (vote_game.h data() / num())
    data() { return ptr(0x433c82).readPointer(); }
    num(offset) { return this.data().add(offset); }
    localVoter(mask) { const seat = this.core.localSlot(); return seat >= 0 && seat < 4 && (mask & (1 << seat)) !== 0; }

    // the core's ballot <-> a plain ballot
    readBallot() {
        const p = this.host.ballot;
        return {
            id: p.readU32(), deadline: p.add(8).readU64().toNumber(), count: p.add(16).readU8(), members: p.add(17).readU8(),
            mode: p.add(18).readU8(), picks: [0, 1, 2, 3].map(i => p.add(19 + i).readS8()), first: p.add(24).readS32(), firstSeat: p.add(28).readS32(),
        };
    }
    writePicks(b) {
        const p = this.host.ballot;
        b.picks.forEach((v, i) => p.add(19 + i).writeS8(v));
        p.add(24).writeS32(b.first); p.add(28).writeS32(b.firstSeat);
    }
    pickInMemory(seat, choice) {
        const b = this.readBallot();
        if (!pick(b, seat, choice)) return false;
        this.writePicks(b);
        return true;
    }

    // a guest's VotePick (vote_game.h vote_receive): false = invalid, the guest is dropped
    receivePick(peer, id, choice) {
        const lobby = this.core.lobby();
        const sequence = this.host.sequence.readU32();
        if (!lobby.hosting || !id || id > sequence || choice >= 8) return false;
        const b = this.readBallot();
        if (!b.id || id !== b.id || this.host.resolving.readU8() || this.host.pending.readS32() >= 0) return true;
        if (b.mode === Mode.Timed && this.now() >= b.deadline) return true;
        const seat = 1 + peer;
        if (!(this.core.livingSeats() & (1 << seat)) || !(b.members & (1 << seat))) return true;
        if (!pick(b, seat, choice)) return false;
        this.writePicks(b);
        return true;
    }

    // every tick on the host while its ballot is open (the end of vote_tick)
    decide() {
        const b = this.readBallot();
        const now = this.now();
        let pending = this.host.pending.readS32();
        if (pending < 0) {
            let r = result(b, now);
            if (r === TIE) { // any tie for the most votes: a d20 per tied choice, shown to everyone
                const roll = rollOff(tieMask(b), this.d20);
                const bytes = new Uint8Array(13);
                new DataView(bytes.buffer).setUint32(0, b.id, true);
                bytes.set(roll.rolls, 4); bytes[12] = roll.winner;
                this.rollMem.writeByteArray(bytes);
                this.core.diceStart(this.rollMem);
                this.core.broadcast(Type.VoteRoll, Array.from(bytes));
                this.core.log(`vote ${b.id}: tie (choices ${tieMask(b).toString(2)}), d20 rolls ${roll.rolls.join(',')}, choice ${roll.winner} wins`);
                r = roll.winner;
            }
            this.host.pending.writeS32(r);
            pending = r;
        }
        if (pending >= 0) {
            if (this.core.diceRolling(b.id)) return; // the dice are still rolling on screen
            if (this.marksLanding(pending)) return; // a mark on the winner is still flying
            this.resolve(pending);
        }
    }
}

Object.assign(VoteFlow.prototype, {
    // --- host: open the ballot for the game's event and send the event (open_host) ---
    openHost() {
        const scripted = this.num(0x13fc).readS32();
        if (scripted < 0 || scripted > 8) return;
        const count = Math.max(1, scripted);
        const connected = this.core.voteMembers(), living = this.core.livingSeats();
        if (connected === 1 && (living & 1)) return;
        const mask = connected & living;
        const { mode, seconds } = this.core.voteSettings();
        const seqPtr = this.host.sequence;
        let id = (seqPtr.readU32() + 1) >>> 0; seqPtr.writeU32(id);
        if (!id) { id = (id + 1) >>> 0; seqPtr.writeU32(id); }
        this.core.modules.VoteArt.particles();
        const data = this.data();
        const choices = []; for (let i = 0; i < 8; i++) choices.push(new Uint8Array(data.add(0x1404 + i * 0x70).readByteArray(0x70)));
        const firstText = textOf(choices[0]), secondText = textOf(choices[1]);
        const dialogue = count === 1 || hintNavigation(count, firstText, secondText);
        const administrative = this.guest.administrative;
        let voteMode = administrative.readU8() ? Mode.Host : (dialogue ? Mode.First : mode);
        if (voteMode === Mode.Host && !(mask & 1)) {
            if (administrative.readU8()) { this.menu.close(); administrative.writeU8(0); return; }
            voteMode = Mode.First;
        }
        const ev = eventPackets({ id, count, members: mask, mode: voteMode, seconds, scripted, choices,
            title: new Uint8Array(data.readByteArray(40)), text: new Uint8Array(data.add(0x5c).readByteArray(4999)) });
        // the ballot (= Ballot{} with these fields)
        const p = this.host.ballot;
        p.writeU32(id); p.add(8).writeU64(uint64((this.now() + 1000 * seconds).toString()));
        p.add(16).writeU8(count); p.add(17).writeU8(mask); p.add(18).writeU8(voteMode);
        for (let i = 0; i < 4; i++) p.add(19 + i).writeS8(-1);
        p.add(24).writeS32(-1); p.add(28).writeS32(-1);
        this.core.broadcast(Type.VoteOpen, Array.from(ev.open));
        for (const t of ev.texts) this.core.broadcast(Type.VoteText, Array.from(t));
    },

    // --- the marks: who picked what (publish_marks on the host, accept_marks on both) ---
    readMarks() { const m = this.guest.marks; return { id: m.readU32(), picks: [0, 1, 2, 3].map(i => m.add(4 + i).readS8()) }; },
    acceptMarks(next) {
        const g = this.guest, cur = this.readMarks(), now = this.now();
        for (let i = 0; i < 4; i++) {
            if (next.id === cur.id && next.picks[i] === cur.picks[i]) continue;
            g.launched.add(8 * i).writeU64(next.picks[i] >= 0 ? uint64(now.toString()) : 0);
            g.sounded.add(i).writeU8(0);
        }
        g.marks.writeU32(next.id);
        next.picks.forEach((v, i) => g.marks.add(4 + i).writeS8(v));
    },
    publishMarks() {
        const b = this.readBallot(), cur = this.readMarks();
        const next = { id: b.id, picks: [0, 1, 2, 3].map(i => ((b.members & (1 << i)) ? b.picks[i] : -1)) };
        if (next.id === cur.id && next.picks.every((v, i) => v === cur.picks[i])) return;
        this.acceptMarks(next);
        const bytes = new Uint8Array(8); new DataView(bytes.buffer).setUint32(0, next.id, true);
        next.picks.forEach((v, i) => { bytes[4 + i] = v & 0xff; });
        this.core.broadcast(Type.VoteMarks, Array.from(bytes));
    },

    // --- guest: an event packet from the host ---
    readPrompt() {
        const p = this.guest.prompt, id = p.readU32();
        if (!id) return null;
        return { id, count: p.add(4).readU8(), mode: p.add(5).readU8(), seconds: p.add(6).readU8(), lines: p.add(7).readU8(),
            members: p.add(8).readU8(), title: new Uint8Array(p.add(9).readByteArray(40)) };
    },
    receive(type, bodyPtr, size) {
        const b = new Uint8Array(bodyPtr.readByteArray(size));
        const g = this.guest;
        const st = { prompt: this.readPrompt(), lastRemote: g.lastRemote.readU32(), received: g.receivedParts.readU32(),
            body: bytesAt(g.body, 5200), labels: [] };
        const before = { prompt: st.prompt, received: st.received, body: st.body };
        const ok = receiveEvent(st, type, b, {
            acceptMarks: m => this.acceptMarks(m),
            diceStart: bytes => { this.packet.writeByteArray(bytes); this.core.diceStart(this.packet); },
            clearPrompt: () => this.core.voteClearPrompt(),
            display: () => { this.writeText(st, before); this.display(); },
        });
        if (ok) this.writeText(st, before);
        return ok;
    },
    // the guest's event state back into the core's memory (only what changed)
    writeText(st, before) {
        const g = this.guest;
        if (st.prompt && st.prompt !== before.prompt) {
            const o = st.prompt, p = g.prompt;
            p.writeU32(o.id); p.add(4).writeU8(o.count); p.add(5).writeU8(o.mode); p.add(6).writeU8(o.seconds);
            p.add(7).writeU8(o.lines); p.add(8).writeU8(o.members); p.add(9).writeByteArray(Array.from(o.title));
            g.lastRemote.writeU32(st.lastRemote);
        }
        if (st.received !== before.received) {
            g.receivedParts.writeU32(st.received);
            if (st.body !== before.body) putBytes(g.body, st.body);
            st.labels.forEach((t, i) => { if (t !== undefined) putBytes(g.labels.add(80 * i), t); });
            before.received = st.received; before.body = st.body; st.labels = [];
        }
    },
    // show the event in the game's own menu (display())
    display() {
        this.core.modules.VoteArt.particles();
        if (this.core.voteSettingsPage() === 'ROAD ROSTER') this.menu.close();
        const g = this.guest, prompt = this.readPrompt();
        const labels = [0, 1, 2, 3, 4, 5, 6, 7].map(i => bytesAt(g.labels.add(80 * i), 80));
        this.menu.begin(0);
        this.menu.title(g.prompt.add(9));
        const text = pageText(bytesAt(g.body, 5200), prompt, labels, this.localVoter(prompt.members));
        this.menu.text(putBytes(Memory.alloc(text.length + 1), text));
        for (let i = 0; i < prompt.count; i++) { this.menu.addChoice(); this.menu.label(g.labels.add(80 * i)); }
        this.menu.show(1);
        g.displayed.writeU8(1);
    },

    // --- a click in the event menu (capture()): the host's own pick, or the guest's sent to the host ---
    capture() {
        const g = this.guest, h = this.host;
        if (!this.core.voteModal() || h.resolving.readU8() || !this.num(0x17a0).readS32()) return;
        const choice = this.num(0x179c).readS32();
        const lobby = this.core.lobby();
        const b = this.readBallot();
        if (lobby.hosting && b.id) {
            this.num(0x17a0).writeS32(0);
            if (h.pending.readS32() < 0 && (b.mode !== Mode.Timed || this.now() < b.deadline)) this.pickInMemory(0, choice);
        } else if (!lobby.hosting && g.displayed.readU8()) {
            this.num(0x17a0).writeS32(0);
            const prompt = this.readPrompt();
            if (prompt && this.localVoter(prompt.members) && prompt.mode !== Mode.Host && choice >= 0 && choice < prompt.count) this.sendPick(prompt.id, choice);
        }
    },
    sendPick(id, choice) {
        const bytes = new Uint8Array(5); new DataView(bytes.buffer).setUint32(0, id, true); bytes[4] = choice & 0xff;
        this.core.sendHost(Type.VotePick, Array.from(bytes));
    },
    // tests: DRTC_TEST_GUEST_VOTE=N votes for choice N (or the last) once per event, 1.5 s after it shows;
    // on the opening hint page (HIT THE ROAD / Read another Hint) always the left one, HIT THE ROAD:
    // "Read another Hint" there wins at once (first choice wins) and the run never starts
    guestTick() {
        if (this.testVote === null) return;
        const prompt = this.readPrompt();
        // (not when the host chooses: a guest can't pick then, and the host drops a guest that does)
        if (!this.guest.displayed.readU8() || !prompt || prompt.id === this.testVoted || prompt.count <= 1 || prompt.mode === Mode.Host) return;
        const now = this.now();
        if (!this.testShownAt) { this.testShownAt = now; return; }
        if (now - this.testShownAt > 1500) {
            this.testVoted = prompt.id; this.testShownAt = 0;
            const g = this.guest;
            const hint = hintNavigation(prompt.count, bytesAt(g.labels, 80), bytesAt(g.labels.add(80), 80));
            this.sendPick(prompt.id, hint ? 0 : Math.min(parseInt(this.testVote, 10) || 0, prompt.count - 1));
        }
    },
});

module.exports = { VoteFlow, plain, clean, eventPackets, receiveEvent, pageText, pick, result, tieMask, rollOff, Mode, TIE, Type };
