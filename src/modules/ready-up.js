'use strict';
// Ready up, ported from src/online/ready_up.h. READY UP in the lobby's action row toggles your ready;
// your vote tag on your card is faded until you're ready and solid when you are. When everyone in the
// lobby is ready, a 5 second countdown shows in the middle of every screen, and then the host's game goes
// on as if START GAME was pressed. Anyone un-readying (or leaving) stops it.
// Guests send ReadyUp (their ready, 0/1); the host keeps everyone's and sends ReadyState (the mask of
// ready seats and the seconds left, 0 = no countdown).
//
// ReadyLogic is the module without the game (testable in Node); ReadyUp wires it to the core and draws.

const log = require('../log');

const Type = { ReadyUp: 34, ReadyState: 35 }; // protocol.js (checked by tests/protocol.test.js)
const COUNTDOWN_MS = 5000;

function bitCount(m) { let n = 0; for (; m; m &= m - 1) n++; return n; }

class ReadyLogic {
    // io: lobby() -> {inLobby, hosting}, seats() -> {occupied, self, partyActive},
    //     sendHost(type, bytes), broadcast(type, bytes), startRun(), log(text), now() -> ms
    constructor(io) { this.io = io; this.reset(); }

    reset() { this.mask = 0; this.seconds = 0; this.countStart = 0; this.sentMask = 0xff; this.sentSeconds = 0xff; }
    isReady(seat) { return seat >= 0 && seat < 4 && ((this.mask >> seat) & 1) === 1; }

    toggle() {
        const l = this.io.lobby(), s = this.io.seats();
        if (!l.inLobby || s.partyActive) return;
        if (l.hosting) { this.mask ^= 1; return; }
        const me = s.self;
        if (me < 1) return;
        const want = this.isReady(me) ? 0 : 1;
        this.mask ^= 1 << me; // (shown at once; the host's word follows)
        this.io.sendHost(Type.ReadyUp, [want]);
    }

    label() { return this.isReady(this.io.seats().self) ? 'READY!' : 'READY UP'; }

    // a ReadyUp / ReadyState from peer (index into the core's peers); false = invalid, drop the peer
    receive(peer, type, b0, b1) {
        const l = this.io.lobby();
        if (type === Type.ReadyUp) {
            if (!l.hosting || b0 > 1) return false;
            const seat = 1 + peer;
            if (this.io.seats().partyActive) return true;
            if (b0) this.mask |= 1 << seat; else this.mask &= ~(1 << seat) & 0xff;
            return true;
        }
        if (type !== Type.ReadyState || l.hosting || b0 > 15 || b1 > 5) return false;
        this.mask = b0; this.seconds = b1;
        return true;
    }

    // every tick (host): keep the mask to who's here, run the countdown, tell the guests
    tick() {
        const l = this.io.lobby();
        if (!l.inLobby) { this.reset(); return; }
        if (!l.hosting) return;
        const s = this.io.seats();
        const here = s.occupied & 0xf;
        this.mask &= here;
        // everyone in the lobby ready (bots always are: only players are counted) starts the run
        const all = bitCount(here) >= 1 && this.mask === here && !s.partyActive;
        const now = this.io.now();
        if (!all) { this.countStart = 0; this.seconds = 0; }
        else {
            if (!this.countStart) this.countStart = now;
            const gone = now - this.countStart;
            if (gone >= COUNTDOWN_MS) {
                this.countStart = 0; this.seconds = 0; this.mask = 0;
                this.io.log('Everyone is ready: starting.');
                this.io.startRun();
            } else this.seconds = 5 - Math.floor(gone / 1000);
        }
        if (this.mask !== this.sentMask || this.seconds !== this.sentSeconds) {
            this.sentMask = this.mask; this.sentSeconds = this.seconds;
            this.io.broadcast(Type.ReadyState, [this.mask, this.seconds]);
        }
    }
}

// --- in the game ---------------------------------------------------------------------------------
class ReadyUp {
    constructor(core) {
        this.core = core;
        this.logic = new ReadyLogic({
            lobby: () => { const l = core.lobby(); return { inLobby: !l.lobby.equals(0), hosting: l.hosting }; },
            seats: () => core.seats(),
            sendHost: (type, bytes) => core.sendHost(type, bytes),
            broadcast: (type, bytes) => core.broadcast(type, bytes),
            startRun: () => core.startSelectedRun(),
            log: text => core.log(text),
            now: () => Date.now(),
        });
        this.labels = { 'READY!': Memory.allocAnsiString('READY!'), 'READY UP': Memory.allocAnsiString('READY UP') };
        this.draw = this.makeDraw();
        const L = this.logic;
        const cb = (name, f, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f(...a); } catch (e) { log.error(`ready ${name} failed`, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.callbacks = [
            cb('toggle', () => L.toggle(), 'void', []),
            cb('label', () => this.labels[L.label()], 'pointer', [], this.labels['READY UP']),
            cb('receive', (peer, type, b0, b1) => (L.receive(peer, type, b0, b1) ? 1 : 0), 'int', ['int', 'int', 'int', 'int'], 0),
            cb('tick', () => L.tick(), 'void', []),
            cb('reset', () => L.reset(), 'void', []),
            cb('is_ready', seat => (L.isReady(seat) ? 1 : 0), 'int', ['int'], 0),
            cb('draw', () => this.draw(L.seconds), 'void', []),
        ];
        core.readyClaim(...this.callbacks); // before drt_start
    }

    bind() {}
    begin() {}
    tick() {} // (the core calls the logic's tick where ready_up.h's ran)

    // the countdown, big in the middle of the screen in the game's font (from the first lobby card's draw)
    makeDraw() {
        const f = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
        const width = f(0x404e00, 'float', []), height = f(0x404e20, 'float', []);
        const moveTo = f(0x409ca0, 'void', ['double', 'double']), scaleTo = f(0x409ce0, 'void', ['double']);
        const turnTo = f(0x409c60, 'void', ['double']), color = f(0x409d20, 'void', ['float', 'float', 'float', 'float']);
        const text = f(0x474b80, 'void', ['pointer', 'int']);
        const nativeScale = ptr(0x4d14ac), drawState = ptr(0x4d10c0);
        const setPosition = (x, y, s) => { moveTo(x, y); scaleTo(s); turnTo(0); color(1, 1, 1, 1); }; // mission::set_position
        const banner = Memory.allocAnsiString("EVERYONE'S READY");
        const digits = Memory.alloc(4);
        return seconds => {
            if (!seconds) return;
            const w = width(), h = height(), native = nativeScale.readFloat();
            digits.writeAnsiString(String(seconds));
            const scale = native * 7;
            const keep = drawState.readByteArray(96);
            try {
                for (let shadow = 1; shadow >= 0; shadow--) {
                    setPosition(w * 0.5 - 3 * scale + shadow * scale * 0.35, h * 0.42 + shadow * scale * 0.35, scale);
                    if (shadow) color(0, 0, 0, 0.8); else color(1, 0.85, 0.25, 1);
                    text(digits, 0);
                }
                setPosition(w * 0.5 - 40 * native, h * 0.42 + 12 * scale, native * 1.6);
                text(banner, 0);
            } finally {
                drawState.writeByteArray(keep);
            }
        };
    }
}

module.exports = { ReadyUp, ReadyLogic, Type };
