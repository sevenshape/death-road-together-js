'use strict';
// The host's mission send, ported from src/online/mission_game.h (collect / publish / end_view and the looks in
// mission_tick): every 100 ms during a location the host
//   - collects the things a guest's replica draws (players' survivors, NPC survivors, zombies, props) from
//     the game's 599-thing pool (one read of the whole pool),
//   - sends a survivor's look when it changed (Appearance for a seat, Resident for an NPC, again every 3 s),
//   - and to each ready guest: the frame (the 63 x 63 tile window around that guest's survivor, else the
//     first one's), the tile rows that changed since that guest's last frame (one memory read per row:
//     the room's tiles are a plain array, see tileAt), and the actors in batches of 10.
// The core calls send() at that point of mission_tick once claimed (drt_mission_send_claim). The rest of the
// mission (entering / leaving, the guest's side, the hooks, drawing) stays native for now.

const log = require('../log');
const win = require('../win32');
const { O, CHAR_BYTES, engineValid } = require('./characters');

const Type = { MissionFrame: 11, MissionTiles: 12, MissionActors: 13, MissionEnd: 15, Appearance: 16, Resident: 17 }; // protocol.h
const COLUMNS = 63, ROWS = 63, BATCH = 10, CAPACITY = 599;
const THINGS = 0x9632e0, THING = 0x304;
const ROOMS = 0x86dbc0, ROOM = 0x34, CURRENT_ROOM = 0x4d14b0, SPRITE_BASE = 0x86ca3c, TILE = 0x110;
// the wire layouts (mission_wire.h, packed; the sizes come from drt_mission and are checked at start)
const A = { id: 0, generation: 2, x: 6, y: 8, z: 10, room: 12, kind: 13, seat: 14, facing: 15, visual: 16, upper: 18, step: 19, pose: 20 };
const F = { epoch: 0, number: 4, left: 8, top: 10, count: 12, room: 14, seat: 15, spectator: 16, columns: 17, rows: 19, changed: 21 };
const ACTOR = 21, FRAME = 29, ROW = 5 + COLUMNS * 5 * 2, ACTORS = 5 + BATCH * ACTOR;
const ALL_ROWS = (1n << BigInt(ROWS)) - 1n;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
// mission_game.h coordinate: a float position in quarter pixels
function coordinate(dv, at) {
    const v = dv.getFloat32(at, true);
    return Number.isFinite(v) ? Math.trunc(clamp(v * 4, -32768, 32767)) : 0;
}
const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

// one frame's tile rows from a room's tiles: rows[y] = the sprite ids (u16 x 5 layers per column), as publish
// builds them. read(y, x0, n) gives the bytes of n tiles of map row y from column x0.
function buildRows(h, width, height, tileBase, limit, read) {
    const rows = [];
    for (let y = 0; y < ROWS; y++) {
        const r = new Uint8Array(ROW), dv = new DataView(r.buffer);
        dv.setUint32(0, h.number, true); r[4] = y;
        const my = h.top + y;
        if (my >= 0 && my < height) {
            const n = Math.min(COLUMNS, width - h.left);
            if (n > 0) {
                const tiles = new DataView(read(my, h.left, n));
                for (let x = 0; x < n; x++) for (let layer = 0; layer < 5; layer++) {
                    const at = x * TILE + 10 * layer, index = tiles.getInt16(at + 2, true), sprite = tileBase + index + tiles.getUint8(at + 4);
                    if (index > 0 && sprite > 0 && sprite < limit) dv.setUint16(5 + (x * 5 + layer) * 2, sprite & 0xffff, true);
                }
            }
        }
        rows.push(r);
    }
    return rows;
}
function frameBytes(h, changed) {
    const b = new Uint8Array(FRAME), dv = new DataView(b.buffer);
    dv.setUint32(F.epoch, h.epoch, true); dv.setUint32(F.number, h.number, true);
    dv.setInt16(F.left, h.left, true); dv.setInt16(F.top, h.top, true); dv.setUint16(F.count, h.count, true);
    b[F.room] = h.room; b[F.seat] = h.seat; b[F.spectator] = h.spectator;
    dv.setUint16(F.columns, h.columns, true); dv.setUint16(F.rows, h.rows, true); dv.setBigUint64(F.changed, changed, true);
    return b;
}

class MissionSend {
    constructor(core) {
        this.core = core;
        const fn = (a, r, args) => new NativeFunction(ptr(a), r, args, 'mscdecl');
        this.g = { sprites: fn(0x406960, 'int', []), record: fn(0x428ae0, 'pointer', ['int']), petBodies: fn(0x489bb0, 'int', ['int']) };
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.residentSent = new Float64Array(CAPACITY + 1);
        this.last = [0, 1, 2, 3].map(() => ({ room: 0, rows: Array.from({ length: ROWS }, () => new Uint8Array(ROW)) }));
        this.out = Memory.alloc(CHAR_BYTES);
        this.counts = { frames: 0, rows: 0, actors: 0, looks: 0, sends: 0, ms: 0 };
        this.callback = new NativeCallback(() => { if (this.off) return; try { this.send(); } catch (e) { this.fail('send', e); } }, 'void', [], 'mscdecl');
        core.missionSendClaim(this.callback); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`mission ${what} failed`, e);
    }
    bind() {}
    begin() {
        const M = this.M = this.core.mission();
        // (the wire sizes are the core's: a different build would send garbage, so nothing is sent then)
        if (M.frameBytes !== FRAME || M.rowBytes !== ROW || M.actorBytes !== ACTOR || M.actorsBytes !== ACTORS || M.capacity !== CAPACITY) {
            this.off = true;
            log.error(`mission send off: the core's layout differs (frame ${M.frameBytes}, row ${M.rowBytes}, actor ${M.actorBytes}, actors ${M.actorsBytes}, capacity ${M.capacity})`);
        }
        this.peers = [0, 1, 2].map(i => this.core.missionPeer(i));
        this.checkEvery = Number(win.getEnv('DRT_CHECK_MISSION')) || 0; this.frame = 0; this.loggedAt = this.now();
    }
    tick() {
        if (!this.off && this.checkEvery && ++this.frame % this.checkEvery === 0) this.check();
        if (this.now() - this.loggedAt >= 10000) {
            this.loggedAt = this.now();
            const c = this.counts;
            if (c.sends) log.info(`mission send: ${c.sends} sends (${(c.ms / c.sends).toFixed(2)} ms each), ${c.frames} frames, ${c.rows} tile rows, ${c.actors} actor batches, ${c.looks} looks`);
            Object.keys(c).forEach(k => { c[k] = 0; });
        }
    }

    get chars() { return this.core.modules.Characters; }
    get epoch() { return this.M.epoch.readU32(); }
    survivors() { return [0, 1, 2, 3].map(i => this.M.survivor.add(4 * i).readPointer()); }
    petValid(bank, body) { return bank >= 1 && bank <= 2 && body < (this.g.petBodies(bank) >>> 0); }
    look(record) { this.chars.describeInto(record, false, this.out); return new Uint8Array(this.out.readByteArray(CHAR_BYTES)); }
    lookValid(c) { return !!c[O.name] && engineValid(c, this.chars.env()); }

    // collect: the actors, as bytes (ACTOR each); send: also the NPC looks (off for the check)
    collect(send) {
        const M = this.M, epoch = this.epoch, limit = this.g.sprites();
        const pool = ptr(THINGS + THING), all = new Uint8Array(pool.readByteArray(CAPACITY * THING)), dv = new DataView(all.buffer);
        const life = new Uint32Array(M.life.readByteArray(4 * (CAPACITY + 1)));
        const seatOf = {}; this.survivors().forEach((p, i) => { if (!p.isNull()) { const id = (p.toUInt32() - THINGS) / THING; if (!(id in seatOf)) seatOf[id] = i; } });
        const out = [];
        for (let id = 1; id <= CAPACITY; id++) {
            const t = (id - 1) * THING, at = k => all[t + k];
            if (dv.getUint16(t, true) !== id || at(4) >= 200) continue;
            const seat = id in seatOf ? seatOf[id] : -1;
            if ((dv.getUint16(t + 0x54, true) || at(0x13) || at(0x12)) && !(at(2) === 1 && seat >= 0)) continue;
            const a = new Uint8Array(ACTOR), av = new DataView(a.buffer);
            const generation = life[id] || 1;
            av.setUint16(A.id, id, true); av.setUint32(A.generation, generation, true); a[A.room] = at(4);
            av.setInt16(A.x, coordinate(dv, t + 0x2c), true); av.setInt16(A.y, coordinate(dv, t + 0x30), true); av.setInt16(A.z, coordinate(dv, t + 0x34), true);
            a[A.facing] = at(8) !== 0 ? 1 : 0;
            if (at(2) === 1) {
                const ch = dv.getInt32(t + 0x148, true);
                if (ch < 1 || ch > 255) continue;
                const c = this.g.record(ch);
                a[A.kind] = seat >= 0 ? 1 : 4; a[A.seat] = seat >= 0 ? seat : 0; a[A.step] = Math.min(2, at(0x152));
                const bank = c.add(0x96).readU16();
                if (bank) {
                    const body = c.add(0xbc).readU16();
                    if (!this.petValid(bank, body)) continue;
                    a[A.upper] = bank & 0xff; av.setUint16(A.visual, body, true);
                } else if (seat < 0) {
                    const look = this.look(c);
                    if (!this.lookValid(look)) continue;
                    if (send) this.resident(id, generation, look, epoch);
                }
            } else if (at(2) === 2) {
                a[A.kind] = 2; av.setUint16(A.visual, dv.getUint16(t + 0x14c, true), true); a[A.upper] = at(0x14e); a[A.step] = at(0x153) & 1; a[A.pose] = at(0x23a) & 3;
            } else {
                a[A.kind] = 3;
                const visual = dv.getUint16(t + 0xd8, true) & 0x3fff;
                if (!visual || visual >= limit) continue;
                av.setUint16(A.visual, visual, true);
            }
            out.push(a);
        }
        return out;
    }
    // an NPC survivor's look to every guest when it changed (and every 3 s again); kept where the core keeps it
    resident(id, generation, look, epoch) {
        const M = this.M, r = M.residents.add(M.residentBytes * id);
        const now = this.now();
        if (r.readU32() === epoch && r.add(4).readU32() === generation && same(new Uint8Array(r.add(M.lookOffset).readByteArray(CHAR_BYTES)), look) && now - this.residentSent[id] <= 3000) return;
        r.writeU32(epoch); r.add(4).writeU32(generation); r.add(M.lookOffset).writeByteArray(look.buffer);
        this.residentSent[id] = now;
        const wire = new Uint8Array(10 + CHAR_BYTES), dv = new DataView(wire.buffer);
        dv.setUint32(0, epoch, true); dv.setUint32(4, generation, true); dv.setUint16(8, id, true); wire.set(look, 10);
        this.core.broadcast(Type.Resident, wire); this.counts.looks++;
    }

    // the frame for a seat (header + every tile row), as frame_native; null: no view
    view(seat, count) {
        const sv = this.survivors();
        let watch = seat;
        if (sv[seat].isNull()) for (watch = 0; watch < 4 && sv[watch].isNull(); ++watch) { /* the first survivor */ }
        if (watch === 4 || !count) return null;
        const hero = sv[watch], room = hero.add(4).readU8();
        const R = room <= 0xfe ? ptr(ROOMS + room * ROOM) : ptr(CURRENT_ROOM).readPointer();
        const tiles = R.add(4).readPointer(), width = R.add(8).readS32(), height = R.add(12).readS32();
        const left = clamp(Math.floor(hero.add(0x2c).readFloat() / 16) - (COLUMNS >> 1), 0, Math.max(0, Math.min(512, width) - COLUMNS));
        const top = clamp(Math.floor(hero.add(0x30).readFloat() / 16) - (ROWS >> 1), 0, Math.max(0, Math.min(512, height) - ROWS));
        const h = { epoch: this.epoch, number: this.M.frame.readU32(), left, top, count, room, seat: watch, spectator: watch !== seat ? 1 : 0,
            columns: clamp(width, 1, 512), rows: clamp(height, 1, 512) };
        const base = ptr(SPRITE_BASE).readPointer(), atlas = R.readPointer();
        const tileBase = Math.floor(((atlas.toUInt32() - base.toUInt32()) >>> 0) / 32) | 0, limit = this.g.sprites();
        h.tiles = buildRows(h, width, height, tileBase, limit, (y, x0, n) => tiles.add((y * width + x0) * TILE).readByteArray(n * TILE));
        return h;
    }
    endView(i) {
        const p = this.peers[i];
        if (!p.hasView.readU8()) return true;
        p.hasView.writeU8(0); this.core.peerClearInput(i);
        const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, p.missionEpoch.readU32(), true);
        return this.core.sendPeer(i, Type.MissionEnd, b);
    }
    publish(i, seat, actors) {
        const h = this.view(seat, actors.length);
        if (!h) return this.endView(i);
        const p = this.peers[i], last = this.last[seat], epoch = h.epoch;
        const keyframe = !p.hasView.readU8() || p.missionEpoch.readU32() !== epoch || last.room !== h.room;
        let changed = 0n;
        for (let y = 0; y < ROWS; y++) {
            if (keyframe || !same(last.rows[y].subarray(5), h.tiles[y].subarray(5))) { changed |= 1n << BigInt(y); last.rows[y] = h.tiles[y]; }
        }
        let ok = this.core.sendPeer(i, Type.MissionFrame, frameBytes(h, changed));
        for (let y = 0; y < ROWS && ok; y++) if (changed & (1n << BigInt(y))) { ok = this.core.sendPeer(i, Type.MissionTiles, last.rows[y]); this.counts.rows++; }
        last.room = h.room; p.missionEpoch.writeU32(epoch); p.hasView.writeU8(1);
        for (let k = 0; k < actors.length && ok; k += BATCH) {
            const n = Math.min(actors.length - k, BATCH), b = new Uint8Array(ACTORS), dv = new DataView(b.buffer);
            dv.setUint32(0, h.number, true); b[4] = n;
            for (let j = 0; j < n; j++) b.set(actors[k + j], 5 + j * ACTOR);
            ok = this.core.sendPeer(i, Type.MissionActors, b); this.counts.actors++;
        }
        this.counts.frames++;
        return ok;
    }
    // mission_tick's send (the core has checked the time and the mission)
    send() {
        const t0 = Date.now(), M = this.M;
        M.frame.writeU32((M.frame.readU32() + 1) >>> 0);
        const actors = this.collect(true), sv = this.survivors();
        for (let i = 0; i < 4; i++) {
            if (sv[i].isNull()) continue;
            const look = this.look(this.g.record(M.character.add(4 * i).readS32())), at = M.appearance.add(CHAR_BYTES * i);
            if (this.lookValid(look) && !same(look, new Uint8Array(at.readByteArray(CHAR_BYTES)))) {
                const wire = new Uint8Array(1 + CHAR_BYTES); wire[0] = i; wire.set(look, 1);
                this.core.broadcast(Type.Appearance, wire); at.writeByteArray(look.buffer); this.counts.looks++;
            }
        }
        for (let i = 1; i < 4; i++) {
            if (this.core.peerReady(i - 1) && !this.publish(i - 1, i, actors)) this.core.closePeer(i - 1, 'Mission send failed');
        }
        this.counts.sends++; this.counts.ms += Date.now() - t0;
    }

    // DRT_CHECK_MISSION=<frames> (host, in a location): the actors and each seat's frame, JS against native
    check() {
        if (!this.core.lobby().hosting || !this.core.modules.Progression.refs.missionActive.readU8()) return;
        const mem = this.checkMem || (this.checkMem = { actors: Memory.alloc(CAPACITY * ACTOR), frame: Memory.alloc(FRAME), rows: Memory.alloc(ROWS * ROW) });
        const diffs = [];
        const js = this.collect(false), n = this.core.missionCollectNative(mem.actors);
        const native = new Uint8Array(mem.actors.readByteArray(n * ACTOR));
        if (n !== js.length) diffs.push(`actors js ${js.length} native ${n}`);
        else for (let k = 0; k < n; k++) if (!same(js[k], native.subarray(k * ACTOR, (k + 1) * ACTOR))) { diffs.push(`actor ${k} (id ${js[k][0] | (js[k][1] << 8)})`); break; }
        let views = 0, tiles = 0;
        for (let seat = 0; seat < 4; seat++) {
            const h = this.view(seat, js.length), w = this.core.missionFrameNative(seat, js.length, mem.frame, mem.rows);
            if (!h || w < 0) { if (!!h !== (w >= 0)) diffs.push(`seat ${seat} view js ${!!h} native ${w}`); continue; }
            views++;
            if (!same(frameBytes(h, ALL_ROWS), new Uint8Array(mem.frame.readByteArray(FRAME)))) diffs.push(`seat ${seat} frame`);
            const rows = new Uint8Array(mem.rows.readByteArray(ROWS * ROW));
            for (let y = 0; y < ROWS; y++) {
                const r = h.tiles[y];
                for (let k = 5; k < ROW; k += 2) if (r[k] | r[k + 1]) tiles++;
                if (!same(r, rows.subarray(y * ROW, (y + 1) * ROW))) { diffs.push(`seat ${seat} row ${y}`); break; }
            }
        }
        log.info(`mission check: ${js.length} actors, ${views} views (${tiles} tile layers), ${diffs.length ? diffs.length + ' differ: ' + diffs.slice(0, 4).join('; ') : '0 differ'}`);
    }
}

module.exports = { MissionSend, buildRows, frameBytes, coordinate, Type, A, F, ACTOR, FRAME, ROW, ACTORS };
