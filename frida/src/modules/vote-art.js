'use strict';
// The vote art, ported from src/online/vote_paint.h (the spray-paint tags) and src/online/vote_dice.h
// (the d20 roll-off's drawing). Shapes, colours and the seeded variation must stay exactly as in C++
// (AGENTS.md): every float operation is rounded to single precision with fround(), in the C++ order,
// and the result is checked square by square against the C++ (frida/README.md, step 6).
//
// This file only computes squares (centre, scale, colour); the core draws them in one call
// (drt_draw_squares), so a tag of ~400 squares is one native call, not 2000. Tags are cached: each stays
// still while it's up. The roll itself (who rolled what, when it started, when it's done) stays in C++.

const log = require('../log');

const f = Math.fround;
// C's roundf: halves away from zero (Math.round rounds -2.5 to -2)
const roundf = x => (x < 0 ? -Math.floor(-x + 0.5) : Math.floor(x + 0.5));
const ceilf = Math.ceil, floorf = Math.floor, fabs = Math.abs;
const sinf = x => f(Math.sin(x)), cosf = x => f(Math.cos(x)), atan2f = (y, x) => f(Math.atan2(y, x));
const sqrtf = x => f(Math.sqrt(x));
const clamp = (v, lo, hi) => (v < lo ? lo : hi < v ? hi : v);

// --- paint (vote_paint.h) ------------------------------------------------------------------------
const INKS = [[1, 0.71, 0.12], [0.91, 0.10, 0.99], [0.08, 0.86, 1], [0.16, 1, 0.42]].map(c => c.map(f));
const WIDTH = 16, HEIGHT = 22;
const SHAPES = [
    ['.....#..........', '......######....', '....##++#####...', '...##++#######..', '..###+########..',
     '.##############.', '.##############.', '.##############.', '..#############.', '..#############.',
     '#..###########..', '....###########.', '......####.###..', '......####.###..', '......####..##..',
     '.......###......', '.......###......', '.......###......', '........##......', '........##......',
     '........##......', '.........#......'],
    ['................', '......####......', '....##++#####...', '...##++#######..', '...##+#########.',
     '..#############.', '.###############', '.###############', '.###############', '..#############.',
     '#..###########..', '....#########...', '.#....######....', '......#####.....', '......####......',
     '......#####.....', '......####......', '......###.......', '......###.......', '......##........',
     '......###.......', '.......#........'],
    ['......##........', '..#..#####......', '....##++####....', '...##++######...', '..###+########..',
     '..#############.', '.##############.', '..#############.', '..#############.', '...############.',
     '....###########.', '.....##########.', '......#########.', '........##.####.', '........##.####.',
     '........##.####.', '.........######.', '...........####.', '............###.', '............###.',
     '.............###', '..............#.'],
    ['................', '...#....###.....', '......######....', '....##++#####...', '...##++#######..',
     '..###+#########.', '.###############', '.###############', '.##############.', '..#############.',
     '..#############.', '..#.##########..', '.....#########..', '.....#########..', '.....#########..',
     '.....###.#####..', '.....###.#####..', '......##.#####..', '.......######...', '........#####...',
     '........#####...', '.........###....'],
];
// each shape's ink columns (the C++ extents; vote_game.h lines the tags up by them)
const EXTENTS = SHAPES.map(rows => {
    let left = WIDTH, right = 0;
    rows.forEach(row => [...row].forEach((c, x) => { if (c !== '.') { left = Math.min(left, x); right = Math.max(right, x + 1); } }));
    return { left, right };
});

// A growing list of squares, 8 doubles each, without an array per square.
class Squares {
    constructor() { this.data = new Float64Array(8 * 1024); this.n = 0; }
    push(cx, cy, sx, sy, r, g, b, a) {
        if ((this.n + 1) * 8 > this.data.length) { const d = new Float64Array(this.data.length * 2); d.set(this.data); this.data = d; }
        const o = this.n++ * 8, d = this.data;
        d[o] = cx; d[o + 1] = cy; d[o + 2] = sx; d[o + 3] = sy; d[o + 4] = r; d[o + 5] = g; d[o + 6] = b; d[o + 7] = a;
    }
    * [Symbol.iterator]() { for (let i = 0; i < this.n; i++) yield this.data.subarray(i * 8, i * 8 + 8); }
}

const MASK64 = (1n << 64n) - 1n;
// out: squares as [cx, cy, sx, sy, r, g, b, a] (cx..sy doubles as C++ passes them, colours floats)
function tagSquares(seat, centerX, centerY, pixel, seed, fade = 1) {
    centerX = f(centerX); centerY = f(centerY); pixel = f(pixel); fade = f(fade);
    let r = ((BigInt.asUintN(64, seed) * 0x9E3779B97F4A7C15n) & MASK64) | 1n;
    const next = () => {
        r ^= (r << 13n) & MASK64; r ^= r >> 7n; r ^= (r << 17n) & MASK64;
        return r;
    };
    const mod = (m) => Number(next() % BigInt(m));
    const c = INKS[seat];
    const dark = c.map(v => f(v * f(0.55))), rim = c.map(v => f(v * f(0.3)));
    const light = c.map(v => f(f(v + 1) * 0.5));
    const x0 = f(roundf(f(centerX / pixel)) - 7), y0 = f(roundf(f(centerY / pixel)) - 6);
    const out = new Squares();
    const px = (gx, gy, col, a) => {
        gx = f(gx); gy = f(gy);
        const x = roundf(f(f(x0 + gx) * pixel)), y = roundf(f(f(y0 + gy) * pixel)), s = ceilf(pixel);
        out.push(f(x + f(s * 0.5)), f(y + f(s * 0.5)), s / 16, s / 16, col[0], col[1], col[2], f(a * fade));
    };
    // the blob: a 14x12 ellipse with a bumpy edge
    const bumps = [];
    for (let i = 0; i < 12; i++) bumps.push(f(f(f(mod(100) / 100) * f(1.6)) - f(0.6)));
    const PI = f(3.14159265);
    const inside = [];
    for (let gy = 0; gy < 12; gy++) {
        inside.push([]);
        for (let gx = 0; gx < 14; gx++) {
            const dx = f(f(gx - 6.5) / 6), dy = f(f(gy - 5.5) / 5);
            const angle = Math.trunc(f(f(f(atan2f(dy, dx) + PI) / f(2 * PI)) * 12)) % 12;
            inside[gy].push(f(f(dx * dx) + f(dy * dy)) <= f(1 + f(bumps[angle] * f(0.35))));
        }
    }
    // drips: from the lower half of the blob, down 3-9 pixels, 1-2 wide, a bead at the end
    const drips = [];
    const want = 2 + mod(3);
    for (let i = 0; i < want; i++) {
        const x = 2 + mod(10);
        let bottom = 0;
        for (let gy = 0; gy < 12; gy++) if (inside[gy][x]) bottom = gy;
        const len = 3 + mod(7);
        if (bottom) drips.push({ x, from: bottom, len });
    }
    const paint = (gx, gy) => {
        if (gy >= 0 && gy < 12 && gx >= 0 && gx < 14 && inside[gy][gx]) return true;
        for (const d of drips) {
            if ((gx === d.x || (d.len > 5 && gx === d.x + 1 && gy < d.from + d.len - 1)) && gy > d.from && gy <= d.from + d.len) return true;
            if (gy === d.from + d.len + 1 && (gx === d.x || gx === d.x + 1)) return true;
        }
        return false;
    };
    // the rim, then the paint (darker on its lower/right edge), then the light
    for (let gy = -1; gy < 24; gy++) for (let gx = -1; gx < 16; gx++) {
        if (paint(gx, gy)) continue;
        if (paint(gx + 1, gy) || paint(gx - 1, gy) || paint(gx, gy + 1) || paint(gx, gy - 1)) px(gx, gy, rim, f(0.9));
    }
    for (let gy = 0; gy < 24; gy++) for (let gx = 0; gx < 16; gx++) {
        if (!paint(gx, gy)) continue;
        px(gx, gy, (!paint(gx, gy + 1) || !paint(gx + 1, gy)) ? dark : c, 1);
    }
    for (const [hx, hy] of [[4, 2], [5, 2], [3, 3], [4, 3], [3, 4]]) if (inside[hy][hx]) px(hx, hy, light, 1);
    // overspray: a few loose specks around the blob
    for (let i = 0; i < 5; i++) {
        const a = f(mod(628) / 100), d = f(7.5 + f(mod(30) / 10));
        px(roundf(f(6.5 + f(cosf(a) * d))), roundf(f(5.5 + f(f(sinf(a) * d) * f(0.8)))), c, f(0.85));
    }
    return out;
}

// --- dice (vote_dice.h draw) ---------------------------------------------------------------------
const FRAME_MS = f(1000 / 60);
const DIGITS = [[7, 5, 5, 5, 7], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1],
    [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 1, 1, 1], [7, 5, 7, 5, 7], [7, 5, 7, 1, 7]];
const C = v => v.map(f);
const BLACK = C([0.07, 0.07, 0.09]), BONE = C([0.95, 0.93, 0.88]), BONE_LINE = C([0.70, 0.67, 0.60]), SOOT = C([0.25, 0.25, 0.28]);
const EDGE = C([0.10, 0.08, 0.12]), CRACK = C([0.35, 0.35, 0.38]), INK_LIGHT = C([0.55, 0.55, 0.58]), INK_DARK = C([0.10, 0.08, 0.12]);

// roll: {rolls: [8], winner}; elapsedMs since the roll started; screen: () => [width, height] (floats)
function diceSquares(i, cx, cy, u, elapsedMs, roll, screen) {
    cx = f(cx); cy = f(cy); u = f(u);
    const out = new Squares();
    const rect = (x, y, w, h, r, g, b, a) => {
        if (w <= 0 || h <= 0 || a <= 0) return;
        out.push(x + w * 0.5, y + h * 0.5, w / 16, h / 16, r, g, b, a);
    };
    const digit = (x, y, d, p, col) => {
        for (let row = 0; row < 5; row++) for (let c = 0; c < 3; c++)
            if ((DIGITS[d % 10][row] >> (2 - c)) & 1) rect(f(x + f(c * p)), f(y + f(row * p)), ceilf(p), ceilf(p), col[0], col[1], col[2], 1);
    };
    let hexAngle = NaN, hexCos = 0, hexSin = 0;
    const insideHex = (x, y, a, r) => {
        if (a !== hexAngle) { hexAngle = a; hexCos = cosf(a); hexSin = sinf(a); }
        const c = hexCos, s = hexSin, rx = f(f(x * c) + f(y * s)), ry = f(f(-x * s) + f(y * c));
        return fabs(rx) <= f(r * f(0.866)) && f(fabs(ry) + f(fabs(rx) * f(0.577))) <= r;
    };
    const seg = (px, py, ax, ay, bx, by) => {
        const dx = f(bx - ax), dy = f(by - ay);
        const k = clamp(f(f(f(f(px - ax) * dx) + f(f(py - ay) * dy)) / f(f(dx * dx) + f(dy * dy))), 0, 1);
        const ex = f(f(px - ax) - f(k * dx)), ey = f(f(py - ay) - f(k * dy));
        return sqrtf(f(f(ex * ex) + f(ey * ey)));
    };
    const mix = (a, b, k) => a.map((v, j) => f(v + f(f(b[j] - v) * k)));

    const t = f(f(elapsedMs) / FRAME_MS);
    const rad = 14, PI = f(3.14159265);
    const gcx = roundf(f(cx / u)), gcy = roundf(f(cy / u));
    const won = roll.winner === i;
    const p = Math.min(1, f(t / 60));
    const q = f(1 - p);
    const spin = f(f(f(4 * PI) * f(1 - f(f(q * q) * q))) + (p < 1 ? f(f(i * 0.5) * q) : 0));
    const dark = won ? 0 : clamp(f(f(t - 60) / 15), 0, 1);
    let face, line;
    if (won && t >= 60) { face = C([1, 0.88, 0.42]); line = C([0.85, 0.6, 0.1]); }
    else { face = mix(BONE, BLACK, dark); line = mix(BONE_LINE, SOOT, dark); }
    const broken = !won && t >= 80, tb = f(t - 80);
    if (broken && tb > 45) return out;
    if (won && t >= 60) {
        blessing(gcx, gcy, u, t, rect, screen);
        const a = f(f(0.35) + f(f(0.3) * sinf(f(t * f(0.25)))));
        for (let dy = -19; dy <= 19; dy++) for (let dx = -19; dx <= 19; dx++)
            if (insideHex(dx, dy, spin, rad + 4) && !insideHex(dx, dy, spin, rad + 1))
                rect(f(f(gcx + dx) * u), f(f(gcy + dy) * u), ceilf(u), ceilf(u), 1, f(0.8), f(0.2), a);
    }
    const tri = [0, 1, 2].map(k => {
        const a = f(f(spin - f(PI / 2)) + f(k * f(2.0944)));
        return [f(f(cosf(a) * rad) * f(0.62)), f(f(sinf(a) * rad) * f(0.62))];
    });
    for (let dy = -16; dy <= 16; dy++) for (let dx = -16; dx <= 16; dx++) {
        const x = dx, y = dy;
        if (!insideHex(x, y, spin, rad)) continue;
        let col = !insideHex(x, y, spin, f(rad - f(1.3))) ? EDGE : face;
        if (col === face) {
            let near = 9;
            for (let k = 0; k < 3; k++) near = Math.min(near, seg(x, y, tri[k][0], tri[k][1], tri[(k + 1) % 3][0], tri[(k + 1) % 3][1]));
            if (near < f(0.6)) col = line;
            if (!won && t >= 70 && (fabs(f(y - f(x * f(0.4)))) < 0.5 || fabs(f(f(x + f(y * f(0.7))) - 2)) < 0.5)) col = CRACK;
        }
        let ox = 0, oy = 0, alpha = 1;
        if (broken) { // six shards by angle, flying out and falling
            const sector = Math.min(5, floorf(f(f(atan2f(y, x) + PI) / f(1.0472))));
            const a = f(f(f(sector * f(1.0472)) - PI) + f(0.52)), v0 = f(f(0.6) + f(sector * f(0.08)));
            ox = f(f(cosf(a) * v0) * tb);
            oy = f(f(f(f(sinf(a) * v0) * tb) * f(0.6)) + f(f(f(0.05) * tb) * tb));
            alpha = Math.max(0, f(1 - f(tb / 45)));
        }
        rect(roundf(f(f(f(gcx + x) + ox) * u)), roundf(f(f(f(gcy + y) + oy) * u)), ceilf(u), ceilf(u), col[0], col[1], col[2], alpha);
    }
    if (broken) return out;
    // the number, big and upright: tumbling faces while it spins, then the real roll
    const shown = t >= 60 ? roll.rolls[i] : ((Math.trunc(Math.trunc(t) / 4)) * 7 + i * 13 + 5) % 20 + 1;
    const ink = dark > 0.5 ? INK_LIGHT : INK_DARK;
    const sc = f(2 * u), dw = f(3 * sc), gap = sc, total = shown >= 10 ? f(f(dw * 2) + gap) : dw;
    const nx = f(f(gcx * u) - f(total / 2)), ny = f(f(gcy * u) - f(f(2.5) * sc));
    if (shown >= 10) { digit(nx, ny, Math.trunc(shown / 10), sc, ink); digit(f(f(nx + dw) + gap), ny, shown % 10, sc, ink); }
    else digit(nx, ny, shown, sc, ink);
    return out;
}

// The beam's points (rows of every second pixel inside the widest cone), for the last beam asked for.
let beamKey = '', beamRows = null;
function beamGeometry(sx0, sy0, dist, aim, gw, gh) {
    const key = `${sx0}|${sy0}|${dist}|${aim}|${gw}|${gh}`;
    if (key === beamKey) return beamRows;
    const widest = f(0.16), reach = f(dist + 18), rows = [];
    for (let y = 0; y < gh; y += 2) {
        const points = [];
        for (let x = 0; x < gw; x += 2) {
            const dx = f(x - sx0), dy = f(y - sy0), d = sqrtf(f(f(dx * dx) + f(dy * dy)));
            if (!(d < reach)) continue;
            const off = fabs(f(atan2f(dy, dx) - aim));
            if (!(off < widest)) continue;
            points.push({ x, off, off90: f(off * 90), near: clamp(f(d / dist), f(0.2), 1), end: d > dist ? f(1 - f(f(d - dist) / 18)) : 1 });
        }
        rows.push({ y, points });
    }
    beamKey = key; beamRows = rows;
    return rows;
}

// The winner's blessing: a soft cone of god-rays from the top corner on its side, with falling sparks.
function blessing(gcx, gcy, u, t, rect, screen) {
    const tl = f(t - 60);
    const [sw, sh] = screen();
    const gw = f(sw / u), gh = f(sh / u);
    const sx0 = gcx > f(gw * 0.5) ? f(gw + 30) : -30, sy0 = -40;
    const ax = f(gcx - sx0), ay = f(gcy - sy0), dist = sqrtf(f(f(ax * ax) + f(ay * ay))), aim = atan2f(ay, ax);
    const half = f(f(0.16) * Math.min(1, f(tl / 10)));
    if (half <= 0) return;
    const c98 = f(0.98), c88 = f(0.88), c86 = f(0.86), c45 = f(0.45), h2 = ceilf(f(2 * u));
    // The C++ walks every second pixel of the screen. Only points inside the widest cone (half <= 0.16)
    // and near enough can be lit; the rest give q = 0. Those points and their time-independent values
    // are worked out once per beam; each frame redoes only the rays. Same squares as the full walk.
    const geometry = beamGeometry(sx0, sy0, dist, aim, gw, gh);
    const tRays = f(t * f(0.04));
    for (const row of geometry) {
        const y = row.y;
        let runX = -1, runA = 0, runC = 0;
        const flush = end => {
            if (runX >= 0) {
                const a = f(runA / 16);
                if (runC) rect(f(runX * u), f(y * u), f(f(end - runX) * u), h2, 1, c98, c88, a);
                else rect(f(runX * u), f(y * u), f(f(end - runX) * u), h2, 1, c86, c45, a);
            }
            runX = -1;
        };
        const step = (x, q, c) => { if (q !== runA || c !== runC || runX < 0) { flush(x); if (q > 0) { runX = x; runA = q; runC = c; } } };
        let previous = -2;
        for (const p of row.points) {
            if (p.x !== previous + 2) step(previous + 2, 0, 0); // a point outside the cone between them
            previous = p.x;
            let q = 0, c = 0;
            if (p.off < half) {
                const k = f(1 - f(p.off / half));
                const rays = f(f(0.65) + f(f(0.35) * sinf(f(p.off90 + tRays))));
                const a = f(f(f(f(f(k * k) * rays) * p.near) * p.end) * f(0.42));
                if (a > f(0.03)) { q = roundf(f(a * 16)); c = k > f(0.75) ? 1 : 0; }
            }
            step(p.x, q, c);
        }
        if (previous + 2 < gw) step(previous + 2, 0, 0);
        flush(gw);
    }
    for (let k = 0; k < 14; k++) {
        const fr = f(f(f(f(t * f(0.6)) + f(k * f(7.3))) % 50) / 50);
        const spread = f(f(sinf(f(k * f(1.9))) * half) * f(0.8));
        const px = f(sx0 + f(f(cosf(f(aim + spread)) * dist) * fr)), py = f(sy0 + f(f(sinf(f(aim + spread)) * dist) * fr));
        rect(f(roundf(px) * u), f(roundf(py) * u), ceilf(u), ceilf(u), 1, 1, f(0.95), f(f(0.9) * fr));
    }
}

// --- in the game ---------------------------------------------------------------------------------
class VoteArt {
    constructor(core) {
        this.core = core;
        this.bufferBytes = 64 * 4096;
        this.buffer = Memory.alloc(this.bufferBytes);
        this.cache = new Map(); // tag key -> Float64Array of squares
        const width = new NativeFunction(ptr(0x404e00), 'float', [], 'mscdecl');
        const height = new NativeFunction(ptr(0x404e20), 'float', [], 'mscdecl');
        this.screen = () => [width(), height()];
        this.tagCallback = new NativeCallback((sprite, seat, cx, cy, pixel, seed, fade) => {
            try { this.tag(sprite, seat, cx, cy, pixel, seed, fade); } catch (e) { this.fail('tag', e); }
        }, 'void', ['int', 'int', 'float', 'float', 'float', 'uint64', 'float'], 'mscdecl');
        this.diceCallback = new NativeCallback((choice, cx, cy, u, elapsed, rollPtr, sprite) => {
            try { this.dice(choice, cx, cy, u, elapsed, rollPtr, sprite); } catch (e) { this.fail('dice', e); }
        }, 'void', ['int', 'float', 'float', 'float', 'uint32', 'pointer', 'int'], 'mscdecl');
        core.voteArtClaim(this.tagCallback, this.diceCallback); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return; // one report: these run every frame
        this.failed = true;
        log.error(`vote art ${what} failed`, e);
    }

    bind() {}
    begin() {}
    tick() {}

    // squares: a Float64Array of n squares (8 doubles each)
    draw(squares, n, sprite) {
        if (n * 64 > this.bufferBytes) { this.bufferBytes = n * 64; this.buffer = Memory.alloc(this.bufferBytes); }
        this.buffer.writeByteArray(squares.buffer.byteLength === n * 64 ? squares.buffer : squares.slice(0, n * 8).buffer);
        this.core.drawSquares(this.buffer, n, sprite);
    }

    tag(sprite, seat, cx, cy, pixel, seed, fade) {
        if (seat < 0 || seat > 3) return;
        const key = `${seat}|${cx}|${cy}|${pixel}|${seed}|${fade}`;
        let squares = this.cache.get(key);
        if (!squares) {
            const sq = tagSquares(seat, cx, cy, pixel, BigInt(seed.toString()), fade);
            squares = sq.data.slice(0, sq.n * 8);
            if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value);
            this.cache.set(key, squares);
        }
        this.draw(squares, squares.length / 8, sprite);
    }

    dice(choice, cx, cy, u, elapsed, rollPtr, sprite) {
        const rolls = Array.from(new Uint8Array(rollPtr.add(4).readByteArray(8)));
        const roll = { rolls, winner: rollPtr.add(12).readU8() };
        const sq = diceSquares(choice, cx, cy, u, elapsed, roll, this.screen);
        if (sq.n) this.draw(sq.data, sq.n, sprite);
    }
}

module.exports = { VoteArt, tagSquares, diceSquares, EXTENTS, INKS };
