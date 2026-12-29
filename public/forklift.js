// ============================================================================
// FORKLIFT: mô phỏng xe nâng trong kho kệ truyền thống. Không phụ thuộc Three.js.
//
// Quy tắc vận hành:
//  - Xe chạy trong lối đi, tránh kệ, tường và khu vực cố định; đường đi ngắn nhất có tính số lần rẽ.
//  - Nhập: lấy hàng ở cửa -> chạy tới ô -> quay mặt vào kệ -> nâng càng -> đặt -> hạ càng.
//  - Xuất: chạy tới ô -> nâng càng -> lấy -> hạ càng -> chở ra cửa.
//  - Mỗi vị trí pallet lấy trực tiếp được, không phải dời pallet khác.
// Giới hạn: chưa mô phỏng xe nâng nhường nhau; hai xe không cùng làm việc ở một chỗ nhưng có thể vượt qua nhau.
// ============================================================================
import { localSize, localToWorld, footprint, findAccess, selectiveCells, traditionalPlan, rackRect, polygonArea } from './layout-io.js';
import { pointInside } from './optimizer.js';
import { BASE_Y, SUPPORT_Y, VARIANTS } from './simulation.js';
import { defaultEquipment } from './equipment.js';

const HALF = 0.7;       // nửa bề ngang xe + khoảng hở an toàn (m)
export const FORK = 1.1; // khoảng cách từ tâm xe tới tâm pallet trên càng (m)

/** Mô tả kho truyền thống: kệ, vị trí pallet, cửa. Lấy từ bản vẽ nếu có, không thì từ phương án cùng diện tích với cụm shuttle. */
export function tradModel(state, trad) {
    const blocks = state.racks.filter((r) => r.type === 'shuttle'), racks = [], cells = [], lanes = [];
    const tierH = blocks[0]?.tierH ?? 1.5;
    const addRack = (cx, cz, long, short, n, deep, alongZ, sides, fill) => {
        const id = racks.length;
        racks.push({ cx, cz, long, short, n, alongZ, x0: cx - (alongZ ? short : long) / 2, x1: cx + (alongZ ? short : long) / 2, z0: cz - (alongZ ? long : short) / 2, z1: cz + (alongZ ? long : short) / 2 });
        for (let i = 0; i < n; i++) for (let k = 0; k < deep; k++) {
            const a = ((i + 0.5) / n - 0.5) * long, b = ((k + 0.5) / deep - 0.5) * short;
            const s = sides || (deep === 1 ? [-1, 1] : [k < deep / 2 ? -1 : 1]);
            cells.push({ rack: id, x: cx + (alongZ ? b : a), z: cz + (alongZ ? a : b), out: s.map((q) => (alongZ ? [q, 0] : [0, q])), half: short / deep / 2, fill });
        }
    };
    if (state.original) {
        for (const o of state.original) { const c = selectiveCells(o); addRack(o.x + o.l / 2, o.z + o.w / 2, c.long, c.short, c.n, c.deep, c.alongZ, null, 0.7); }
    } else {
        for (const r of blocks) {
            const p = traditionalPlan(r, trad.aisle), side = findAccess(r, state.racks, state.room, state.gate).side;
            const cx = side * r.cellX / 2, z0 = -p.envD / 2, o = localToWorld(r, 0, 0), u = localToWorld(r, 0, 1), up = [u[0] - o[0], u[1] - o[1]];
            p.rowsZ.forEach((z, i) => {
                const [wx, wz] = localToWorld(r, cx, z0 + z), s = i % 2 === 0 ? 1 : -1; // hàng chẵn quay ra lối đi phía sau, hàng lẻ phía trước
                addRack(wx, wz, p.cols * r.cellX, r.pitchZ, p.cols, 1, !!r.rot, [s * (r.rot ? up[0] : up[1])], r.fill);
            });
            p.aislesZ.forEach((z) => { const [x, y] = localToWorld(r, cx, z0 + z); lanes.push({ x, z: y, l: r.rot ? trad.aisle - 0.3 : p.envW, w: r.rot ? p.envW : trad.aisle - 0.3 }); });
        }
        state.racks.filter((r) => r.type === 'static').forEach((r) => racks.push({ hidden: true, ...rackRect(r) }));
    }
    return { racks, cells, lanes, tierH, tiers: trad.tiers, floor: state.floor, room: state.room, blocked: state.blocked || [], door: pickDoor(state, blocks[0]) };
}

function pickDoor(state, block) {
    const cargo = (state.doors || []).filter((d) => d.kind === 'cargo').map((d) => ({ x: (d.x1 + d.x2) / 2, z: (d.z1 + d.z2) / 2, len: Math.hypot(d.x2 - d.x1, d.z2 - d.z1), wallX: Math.abs(d.x2 - d.x1) < Math.abs(d.z2 - d.z1) })).sort((a, b) => b.len - a.len)[0];
    if (cargo) {
        const s = pointInside(state.floor, cargo.x + (cargo.wallX ? 0.4 : 0), cargo.z + (cargo.wallX ? 0 : 0.4)) ? 1 : -1;
        return { x: cargo.x, z: cargo.z, nx: cargo.wallX ? s : 0, nz: cargo.wallX ? 0 : s };
    }
    if (state.gate) { const g = state.gate; return { x: g.x, z: g.z, nx: g.axis === 'x' ? g.dir : 0, nz: g.axis === 'z' ? g.dir : 0 }; }
    const { length: L, width: W } = state.room;
    if (!block) return { x: 0, z: W / 2, nx: 1, nz: 0 };
    // Không có cửa trên bản vẽ: đặt cửa ở bức tường phía đầu kệ có băng tải, giống phía của kho shuttle
    const side = findAccess(block, state.racks, state.room).side, f = footprint(block), cx = block.x + f.w / 2, cz = block.z + f.d / 2;
    const o = localToWorld(block, 0, 0), u = localToWorld(block, side, 0), dx = Math.round(u[0] - o[0]), dz = Math.round(u[1] - o[1]);
    if (dx) return { x: dx < 0 ? 0 : L, z: cz, nx: -dx, nz: 0 };
    return { x: cx, z: dz < 0 ? 0 : W, nx: 0, nz: -dz };
}

const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

/** Bản đồ đường đi ngắn nhất từ cửa tới mọi điểm trong kho (Dijkstra trên lưới, tính cả chi phí rẽ). */
export class RoadMap {
    constructor(model) {
        const { room, floor, racks, blocked, door } = model;
        const h = this.h = polygonArea(floor) > 12000 ? 1 : 0.5;
        const nx = this.nx = Math.ceil(room.length / h) + 1, nz = this.nz = Math.ceil(room.width / h) + 1;
        const free = this.free = new Uint8Array(nx * nz);
        const boxes = [...racks, ...blocked.map((b) => ({ x0: b.x, x1: b.x + b.l, z0: b.z, z1: b.z + b.w }))];
        const edges = floor.map((p, i) => [p, floor[(i + 1) % floor.length]]);
        const nearWall = (x, z) => edges.some(([[ax, az], [bx, bz]]) => {
            const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
            return Math.hypot(x - ax - t * dx, z - az - t * dz) < HALF - 0.01;
        });
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
            const x = i * h, z = j * h;
            if (boxes.some((b) => x > b.x0 - HALF + 0.01 && x < b.x1 + HALF - 0.01 && z > b.z0 - HALF + 0.01 && z < b.z1 + HALF - 0.01)) continue;
            if (pointInside(floor, x, z) && !nearWall(x, z)) free[j * nx + i] = 1;
        }
        this.start = this.nearest(door.x + door.nx * 1.6, door.z + door.nz * 1.6, 6);
        this.dist = new Float64Array(nx * nz * 4).fill(Infinity);
        this.prev = new Int32Array(nx * nz * 4).fill(-1);
        if (this.start >= 0) this.search();
    }
    xy(n) { return [(n % this.nx) * this.h, Math.floor(n / this.nx) * this.h]; }
    nearest(x, z, r) {
        let best = -1, bd = r;
        const { h, nx, nz } = this;
        for (let j = Math.max(0, Math.floor((z - r) / h)); j <= Math.min(nz - 1, Math.ceil((z + r) / h)); j++) {
            for (let i = Math.max(0, Math.floor((x - r) / h)); i <= Math.min(nx - 1, Math.ceil((x + r) / h)); i++) {
                const d = Math.hypot(i * h - x, j * h - z);
                if (this.free[j * nx + i] && d < bd) { bd = d; best = j * nx + i; }
            }
        }
        return best;
    }
    search() {
        const { nx, nz, h, dist, prev, free } = this, heap = [], TURN = 4;
        const push = (k, v) => { let i = heap.push([k, v]) - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= k) break; heap[i] = heap[p]; i = p; } heap[i] = [k, v]; };
        const pop = () => {
            const top = heap[0], e = heap.pop();
            if (heap.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++; if (heap[c][0] >= e[0]) break; heap[i] = heap[c]; i = c; } heap[i] = e; }
            return top;
        };
        for (let d = 0; d < 4; d++) { dist[this.start * 4 + d] = 0; push(0, this.start * 4 + d); }
        while (heap.length) {
            const [k, s] = pop();
            if (k > dist[s]) continue;
            const n = s >> 2, d = s & 3, i = n % nx, j = (n - i) / nx;
            for (let e = 0; e < 4; e++) {
                if (e === ((d + 2) & 3)) continue;
                const a = i + DIRS[e][0], b = j + DIRS[e][1];
                if (a < 0 || b < 0 || a >= nx || b >= nz || !free[b * nx + a]) continue;
                const t = (b * nx + a) * 4 + e, c = k + h + (e === d ? 0 : TURN);
                if (c < dist[t] - 1e-9) { dist[t] = c; prev[t] = s; push(c, t); }
            }
        }
    }
    /** Trạng thái tốt nhất (ô lưới + hướng) để đứng tại điểm n. */
    best(n) { let b = -1; for (let d = 0; d < 4; d++) if (this.dist[n * 4 + d] < (b < 0 ? Infinity : this.dist[b])) b = n * 4 + d; return b; }
    chain(s) { const out = []; for (let k = s; k >= 0; k = this.prev[k]) out.push(k >> 2); return out; }
    /** Các điểm rẽ trên đường từ trạng thái a tới trạng thái b (-1 = cửa). */
    route(a, b) {
        const up = a < 0 ? [this.start] : this.chain(a), down = b < 0 ? [this.start] : this.chain(b);
        const at = new Map(up.map((n, i) => [n, i]));
        const j = down.findIndex((n) => at.has(n)), nodes = [...up.slice(0, at.get(down[j]) + 1), ...down.slice(0, j).reverse()];
        const pts = nodes.map((n) => this.xy(n));
        return pts.filter((p, i) => i === 0 || i === pts.length - 1 || (pts[i - 1][0] === p[0]) !== (p[0] === pts[i + 1][0]) || (pts[i - 1][1] === p[1]) !== (p[1] === pts[i + 1][1]));
    }
}

/** Gắn cho mỗi vị trí pallet chỗ đứng của xe nâng; vị trí nào không vào được thì loại ra. */
export function prepareTrad(model) {
    const map = new RoadMap(model);
    model.map = map;
    model.cells.forEach((c) => {
        let best = null;
        for (const [ox, oz] of c.out) {
            for (let d = HALF; d <= 2.2; d += map.h / 2) {
                const n = map.nearest(c.x + ox * (c.half + d), c.z + oz * (c.half + d), map.h * 0.75);
                if (n < 0) continue;
                const s = map.best(n);
                if (s < 0) continue;
                const [x, z] = map.xy(n);
                // đứng thẳng hàng với ô kệ, cách mặt kệ đúng bằng điểm trên lưới
                const spot = ox ? { x, z: c.z } : { x: c.x, z };
                if (!best || map.dist[s] < best.cost) best = { state: s, cost: map.dist[s], x: spot.x, z: spot.z, face: Math.atan2(-oz, -ox) };
                break;
            }
        }
        c.spot = best;
    });
    model.reach = model.cells.filter((c) => c.spot).length;
    return model;
}

export class ForkliftSim {
    constructor(model, { eq = defaultEquipment(), rnd = Math.random, auto = true, stock = null, slots = null, maxTier = Infinity } = {}) {
        Object.assign(this, { model, eq, rnd, auto, dt: 0, time: 0, orders: [], queue: [], log: [], counts: { in: 0, out: 0 }, lastType: 'out' });
        this.maxTier = Math.min(model.tiers, maxTier);
        this.version = new Array(model.tiers + 1).fill(1);
        this.usable = model.cells.map((c, i) => (c.spot ? i : -1)).filter((i) => i >= 0);
        const same = slots && slots.length === model.tiers + 1 && slots[1]?.length === model.cells.length;
        this.slots = [null];
        for (let t = 1; t <= model.tiers; t++) this.slots[t] = model.cells.map((c, i) => (same ? { ...slots[t][i], res: false } : { full: !!c.spot && stock === null && rnd() < c.fill, res: false, v: Math.floor(rnd() * VARIANTS) }));
        if (stock !== null) {
            const all = [];
            for (let t = 1; t <= model.tiers; t++) for (const i of this.usable) all.push(this.slots[t][i]);
            for (let n = Math.min(stock, all.length); n > 0; n--) { const k = Math.floor(rnd() * all.length); all[k].full = true; all[k] = all[all.length - 1]; all.pop(); }
        }
        this.setTrucks(eq.fkCount);
    }
    setTrucks(n) {
        const [x, z] = this.model.map.start >= 0 ? this.model.map.xy(this.model.map.start) : [0, 0], { nx, nz } = this.model.door;
        this.trucks = Array.from({ length: n }, (_, idx) => ({
            idx, x, z, y: 0, at: -1, heading: Math.atan2(nz, nx), v: 0, fork: 0, reach: 0, span: 1, load: null, proc: null, task: null, route: [], state: 'Chờ lệnh', mode: 'idle', idleSince: idx * 0.01, busy: 0, retryAt: 0
        }));
    }
    tierY(t) { return BASE_Y + (t - 1) * this.model.tierH + SUPPORT_Y; }
    get capacity() { return this.usable.length * this.model.tiers; }
    stored(maxT = this.model.tiers) { let n = 0; for (let t = 1; t <= maxT; t++) for (const s of this.slots[t]) if (s.full) n++; return n; }

    findTarget(type) {
        const { cells } = this.model, want = type === 'out', busy = this.trucks.filter((q) => q.task).map((q) => cells[q.task.i].spot);
        const ok = (t, i) => { const s = this.slots[t][i]; return s.full === want && !s.res && !busy.some((b) => Math.hypot(b.x - cells[i].spot.x, b.z - cells[i].spot.z) < 2.5); };
        const n = this.usable.length;
        if (!n) return null;
        for (let k = 0; k < 30; k++) { const t = 1 + Math.floor(this.rnd() * this.maxTier), i = this.usable[Math.floor(this.rnd() * n)]; if (ok(t, i)) return { type, t, i }; }
        const t0 = Math.floor(this.rnd() * this.maxTier), i0 = Math.floor(this.rnd() * n);
        for (let a = 0; a < this.maxTier; a++) for (let b = 0; b < n; b++) { const t = 1 + ((t0 + a) % this.maxTier), i = this.usable[(i0 + b) % n]; if (ok(t, i)) return { type, t, i }; }
        return null;
    }
    pickTask() {
        const src = this.orders.length ? this.orders : this.queue;
        let types;
        if (src.length) { const first = src === this.orders ? src[0].type : src[0]; types = [first, first === 'in' ? 'out' : 'in'].filter((t) => src.some((o) => (o.type || o) === t)); }
        else if (this.auto) {
            const ratio = this.stored(this.maxTier) / Math.max(1, this.usable.length * this.maxTier), goal = this.model.cells[0]?.fill ?? 0.7;
            types = ratio < goal - 0.05 ? ['in', 'out'] : ratio > goal + 0.05 ? ['out', 'in'] : this.lastType === 'in' ? ['out', 'in'] : ['in', 'out'];
        } else return null;
        for (const type of types) {
            const k = this.findTarget(type);
            if (!k) continue;
            if (src.length) { const o = src.splice(src.findIndex((q) => (q.type || q) === type), 1)[0]; if (o.type) { k.order = o; o.start = this.time; } }
            this.lastType = type;
            return k;
        }
        return null;
    }
    enqueue(type) {
        const pending = this.queue.filter((q) => q === type).length + this.trucks.filter((s) => s.task?.type === type && !s.task.done).length;
        const full = this.stored(this.maxTier), cells = this.usable.length * this.maxTier;
        if ((type === 'in' ? cells - full : full) - pending <= 0 || this.queue.length >= 20) return false;
        this.queue.push(type);
        return true;
    }
    step(dt) { const n = Math.max(1, Math.ceil(dt / 0.04)); for (let i = 0; i < n; i++) this.tick(dt / n); }
    tick(dt) {
        this.dt = dt; this.time += dt;
        for (const s of this.trucks) if (s.proc && s.proc.next().done) { s.proc = null; s.task = null; s.idleSince = this.time; }
        for (const s of this.trucks.filter((q) => !q.proc && this.time >= q.retryAt).sort((a, b) => a.idleSince - b.idleSince)) {
            const k = this.pickTask();
            if (!k) { s.retryAt = this.time + 0.3; s.state = 'Chờ lệnh'; s.mode = 'idle'; continue; }
            this.slots[k.t][k.i].res = true;
            s.task = k; s.proc = this.work(s, k);
        }
        for (const s of this.trucks) if (s.proc) s.busy += dt;
    }
    *wait(sec) { for (let t = 0; t < sec; t += this.dt) yield; }
    *turn(s, to) {
        let d = to - s.heading;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        if (Math.abs(d) < 0.02) { s.heading = to; return; }
        const T = this.eq.fkTurn * Math.abs(d) / (Math.PI / 2), h0 = s.heading;
        for (let t = 0; t < T; t += this.dt) { s.heading = h0 + d * (t / T); yield; }
        s.heading = to;
    }
    /** Chạy tới chỗ đứng của ô kệ (cell) hoặc ra cửa (cell = null). */
    *drive(s, cell, label) {
        const to = cell ? cell.spot.state : -1;
        if (to === s.at && s.at >= 0) return;
        const pts = this.model.map.route(s.at, to);
        if (cell) pts.push([cell.spot.x, cell.spot.z]);
        s.route = pts;
        s.state = label;
        while (s.route.length) {
            const [px, pz] = s.route[0], dx = px - s.x, dz = pz - s.z, len = Math.hypot(dx, dz);
            if (len > 0.3) {
                s.mode = 'turn';
                yield* this.turn(s, Math.atan2(dz, dx));
                s.mode = s.load ? 'loaded' : 'move';
                const vmax = (s.load ? this.eq.fkLoad : this.eq.fkEmpty) / 3.6, acc = this.eq.fkAcc, ux = dx / len, uz = dz / len, x0 = s.x, z0 = s.z;
                let done = 0; s.v = 0;
                while (len - done > 1e-4) {
                    s.v = Math.min(s.v + acc * this.dt, vmax, Math.sqrt(2 * acc * (len - done)) + 0.005);
                    done = Math.min(len, done + s.v * this.dt);
                    s.x = x0 + ux * done; s.z = z0 + uz * done;
                    if (len - done > 1e-4) yield;
                }
            }
            s.x = px; s.z = pz; s.v = 0;
            s.route.shift();
        }
        s.at = to;
    }
    *raise(s, y) {
        const v = y > s.fork ? (s.load ? this.eq.fkUpL : this.eq.fkUpE) : this.eq.fkDown;
        while (s.fork !== y) { const r = y - s.fork, st = v * this.dt; s.fork = Math.abs(r) <= st ? y : s.fork + Math.sign(r) * st; if (s.fork !== y) yield; }
    }
    /** Đưa càng vào, lấy hoặc đặt pallet, rút càng ra. */
    *handle(s, swap) {
        const T = this.eq.fkHandle;
        for (let t = 0; t < T / 2; t += this.dt) { s.reach = Math.min(1, t / (T / 2)); yield; }
        swap();
        for (let t = 0; t < T / 2; t += this.dt) { s.reach = Math.max(0, 1 - t / (T / 2)); yield; }
        s.reach = 0;
    }
    finish(o) { if (o) { o.done = this.time; this.log.push(o); } }
    *work(s, k) {
        const cell = this.model.cells[k.i], slot = this.slots[k.t][k.i], { nx, nz } = this.model.door, out = Math.atan2(-nz, -nx), y = this.tierY(k.t);
        const dist = Math.hypot(cell.x - cell.spot.x, cell.z - cell.spot.z);
        const toDoor = function* (self, label) { yield* self.drive(s, null, label); s.mode = 'turn'; yield* self.turn(s, out); s.span = 0.5; s.mode = 'lift'; };
        const toCell = function* (self, label) { yield* self.drive(s, cell, label); s.mode = 'turn'; yield* self.turn(s, cell.spot.face); s.span = dist - FORK; s.mode = 'lift'; s.state = `Nâng càng lên tầng ${k.t}`; yield* self.raise(s, y); };
        if (k.type === 'in') {
            yield* toDoor(this, 'Ra cửa lấy hàng');
            s.state = 'Lấy hàng ở cửa';
            yield* this.handle(s, () => { s.load = { v: Math.floor(this.rnd() * VARIANTS) }; });
            yield* toCell(this, `Chở hàng vào kệ tầng ${k.t}`);
            s.state = 'Đặt pallet vào kệ';
            yield* this.handle(s, () => { slot.v = s.load.v; s.load = null; slot.full = true; slot.res = false; this.version[k.t]++; });
            k.done = true; this.counts.in++; this.finish(k.order);
            s.state = 'Hạ càng'; yield* this.raise(s, 0);
        } else {
            yield* toCell(this, `Đến lấy hàng tầng ${k.t}`);
            s.state = 'Lấy pallet khỏi kệ';
            yield* this.handle(s, () => { s.load = { v: slot.v }; slot.full = false; slot.res = false; this.version[k.t]++; });
            s.state = 'Hạ càng'; yield* this.raise(s, 0);
            yield* toDoor(this, 'Chở hàng ra cửa');
            s.state = 'Trả hàng ở cửa';
            yield* this.handle(s, () => { s.load = null; });
            k.done = true; this.counts.out++; this.finish(k.order);
        }
    }
    setMaxTier(n) { this.maxTier = Math.max(1, Math.min(this.model.tiers, n)); }
    get pendingOrders() { return this.orders.length; }
    get isIdle() { return !this.orders.length && !this.queue.length && this.trucks.every((s) => !s.proc); }
}
