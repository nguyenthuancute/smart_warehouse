// ============================================================================
// SIMULATION: điều phối xe 4-way shuttle, thang nâng, băng tải cho MỘT cụm kệ
// Không phụ thuộc Three.js. Tọa độ theo trục riêng của cụm kệ (gốc ở tâm kệ).
//
// Quy tắc vận hành:
//  - Xe chỉ chạy trên ray: đường chính (dọc trục X) -> rẽ 90° vào làn chứa (dọc trục Z).
//  - Kệ lớn có nhiều đường chính, nối với nhau và với thang nâng bằng đường trung chuyển ở đầu kệ.
//  - Hàng xếp từ trong ra ngoài, lấy từ ngoài vào trong => xe chở hàng không đi xuyên pallet.
//  - Mỗi tầng chỉ có 1 xe được di chuyển tại một thời điểm (khóa tầng); xe chờ đỗ trong làn.
//  - Đổi tầng phải đi qua thang nâng.
// ============================================================================

import { defaultEquipment } from './equipment.js';

export const BASE_Y = 0.15;     // cao độ mặt ray tầng 1
export const SUPPORT_Y = 0.24;  // pallet nằm cao hơn mặt ray để xe chui lọt bên dưới
export const LIFT_UP = 0.05;    // hành trình nâng của bàn nâng trên xe
export const CONV_TOP = 0.55;   // cao độ mặt băng tải

export const VARIANTS = 3;

const shuffle = (a, rnd) => {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
};

export class BlockSim {
    constructor(spec, access, { maxTier = Infinity, auto = true, slots = null, eq = defaultEquipment(), rnd = Math.random, stock = null } = {}) {
        this.spec = spec;
        this.eq = eq;             // thông số thiết bị (xem equipment.js)
        this.rnd = rnd;
        this.stock = stock;       // số pallet ban đầu chính xác, dùng cho thí nghiệm
        this.orders = [];         // lệnh theo kịch bản: { id, type, t0 }
        this.log = [];            // lệnh đã hoàn thành kèm mốc thời gian
        const { side, liftRows, paths } = access;
        this.side = side;
        this.paths = paths;       // tuyến băng tải: các điểm [x, z] từ tâm thang nâng ra tới cửa
        this.pathLen = { in: this.lengthOf(paths.in), out: this.lengthOf(paths.out) };
        this.defineLanes();
        this.auto = auto;
        this.dt = 0;
        this.time = 0;
        this.W = spec.cols * spec.cellX;
        this.D = spec.rows * spec.pitchZ;
        this.midCol = side < 0 ? -1 : spec.cols;   // đường trung chuyển nối các đường chính với thang nâng
        this.liftCol = this.midCol + side;
        const mk = (name, row) => ({ name, row, y: CONV_TOP - SUPPORT_Y, owner: null, load: null, rider: null, busy: 0 });
        this.lifts = { in: mk('in', liftRows[0]), out: mk('out', liftRows[1]) };
        this.baseLiftY = CONV_TOP - SUPPORT_Y;
        this.queue = [];
        this.pallets = new Set();  // pallet đang di chuyển (trên băng tải / thang / xe)
        this.convIn = [];
        this.jobs = [];
        this.counts = { in: 0, out: 0 };
        this.token = new Array(spec.tiers + 1).fill(null);
        this.version = new Array(spec.tiers + 1).fill(1);
        this.lastType = 'out';
        this.maxTier = Math.max(1, Math.min(spec.tiers, maxTier));
        this.slots = [];
        this.initSlots(slots);
        this.shuttles = [];
        for (let i = 0; i < spec.shuttles; i++) {
            const s = {
                idx: i, tier: 1, c: 0, r: 0, x: 0, y: 0, z: 0, axis: 'x', v: 0, roll: 0, plate: 0,
                load: null, proc: null, task: null, route: [], state: 'Chờ lệnh', mode: 'idle', idleSince: i * 0.01, busy: 0, waiting: 0, retryAt: 0,
                run: 0, dist: 0, trips: 0 // giây chạy (để ước tính pin), mét đã đi, số pallet đã làm xong
            };
            this.shuttles.push(s);
            this.reseat(s);
        }
    }

    // ------------------------------------------------------------- tọa độ ---
    X(c) { return (c + 0.5) * this.spec.cellX - this.W / 2; }
    Z(r) { return (r + 0.5) * this.spec.pitchZ - this.D / 2; }
    tierY(t) { return BASE_Y + (t - 1) * this.spec.tierH; }
    lengthOf(p) { return p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0); }
    /** Tọa độ trên tuyến băng tải, cách tâm thang nâng d mét. */
    pathAt(name, d) {
        const p = this.paths[name];
        for (let i = 1; i < p.length; i++) {
            const [ax, az] = p[i - 1], [bx, bz] = p[i], len = Math.hypot(bx - ax, bz - az);
            if (d <= len || i === p.length - 1) { const k = len ? Math.min(1, d / len) : 0; return [ax + (bx - ax) * k, az + (bz - az) * k]; }
            d -= len;
        }
        return p[0];
    }

    /** Chia các hàng thành dải làn: mỗi dải phục vụ bởi một đường chính, xếp từ sát đường chính vào sâu. */
    defineLanes() {
        const { rows, aisles } = this.spec;
        this.bands = []; this.bandOf = []; this.aisleOf = [];
        aisles.forEach((a, i) => {
            const prev = i ? aisles[i - 1] : -1, next = i < aisles.length - 1 ? aisles[i + 1] : rows;
            const up = i ? Math.floor((a - prev - 1) / 2) : a, down = i < aisles.length - 1 ? Math.ceil((next - a - 1) / 2) : rows - 1 - a;
            this.bands.push(Array.from({ length: up }, (_, k) => a - 1 - k), Array.from({ length: down }, (_, k) => a + 1 + k));
            this.aisleOf[a] = a;
        });
        this.bands.forEach((b, i) => b.forEach((r) => { this.bandOf[r] = i; this.aisleOf[r] = aisles[i >> 1]; }));
        this.storeRows = rows - aisles.length;
    }

    // ---------------------------------------------------------- ô chứa hàng ---
    initSlots(prev) {
        const { tiers, cols, rows, fill } = this.spec;
        for (let t = 1; t <= tiers; t++) {
            this.slots[t] = [];
            for (let c = 0; c < cols; c++) {
                this.slots[t][c] = Array.from({ length: rows }, () => ({ full: false, res: false, v: Math.floor(this.rnd() * VARIANTS) }));
            }
        }
        if (this.stock !== null) { this.fillExact(this.stock); return; }
        const sameShape = prev && prev.length === tiers + 1 && prev[1]?.length === cols && prev[1][0]?.length === rows;
        for (let t = 1; t <= tiers; t++) {
            for (let c = 0; c < cols; c++) {
                for (const band of this.bands) {
                    const cells = [...band].reverse(); // từ trong ra ngoài
                    if (sameShape) cells.forEach((r) => { this.slots[t][c][r].full = prev[t][c][r].full; this.slots[t][c][r].v = prev[t][c][r].v; });
                    else {
                        const want = cells.length * fill;
                        const n = Math.min(cells.length, Math.floor(want) + (this.rnd() < want % 1 ? 1 : 0));
                        cells.slice(0, n).forEach((r) => { this.slots[t][c][r].full = true; });
                    }
                }
            }
        }
    }

    /** Xếp đúng n pallet vào các làn chọn ngẫu nhiên, từ trong ra ngoài. */
    fillExact(n) {
        const lanes = [];
        for (let t = 1; t <= this.spec.tiers; t++) for (let c = 0; c < this.spec.cols; c++) for (const b of this.bands) if (b.length) lanes.push({ t, c, left: [...b] });
        while (n > 0 && lanes.length) {
            const i = Math.floor(this.rnd() * lanes.length), l = lanes[i];
            this.slots[l.t][l.c][l.left.pop()].full = true;
            n--;
            if (!l.left.length) { lanes[i] = lanes[lanes.length - 1]; lanes.pop(); }
        }
    }

    slot(t, c, r) { return this.slots[t][c][r]; }
    touch(t) { this.version[t]++; }

    /** Ô trống sâu nhất còn đi tới được. */
    inTarget(t, c, band) {
        let best = null;
        for (const r of this.bands[band]) {
            const s = this.slot(t, c, r);
            if (s.full || s.res) break;
            best = r;
        }
        return best;
    }
    /** Pallet ngoài cùng của làn. */
    outTarget(t, c, band) {
        for (const r of this.bands[band]) {
            const s = this.slot(t, c, r);
            if (s.full) return s.res ? null : r;
            if (s.res) return null;
        }
        return null;
    }
    get capacity() { return this.spec.cols * this.storeRows * this.spec.tiers; }
    stored(maxT = this.spec.tiers) {
        let n = 0;
        for (let t = 1; t <= maxT; t++) for (const col of this.slots[t]) for (const s of col) if (s.full) n++;
        return n;
    }

    // ------------------------------------------------------------ giao việc ---
    laneBusy(t, c, band, self) {
        return this.shuttles.some((o) => {
            if (o === self) return false;
            if (o.tier === t && o.c === c && this.bandOf[o.r] === band) return true;
            if (o.spot && o.tier === t && o.spot.c === c && this.bandOf[o.spot.r] === band) return true; // đang trên đường vào làn đỗ này
            return !!o.task && o.task.t === t && o.task.c === c && this.bandOf[o.task.r] === band;
        });
    }

    findTarget(type, t, self) {
        const lanes = [];
        for (let c = 0; c < this.spec.cols; c++) this.bands.forEach((_, b) => lanes.push([c, b]));
        for (const [c, l] of shuffle(lanes, this.rnd)) {
            if (this.laneBusy(t, c, l, self)) continue;
            const r = type === 'in' ? this.inTarget(t, c, l) : this.outTarget(t, c, l);
            if (r !== null) return { type, t, c, r };
        }
        return null;
    }

    pickTask(s) {
        const free = (t) => this.token[t] === null || this.token[t] === s;
        if (!free(s.tier)) return null;
        let types = [];
        const scripted = this.orders.length > 0, manual = !scripted && this.queue.length > 0;
        if (scripted) { // theo thứ tự đến; nếu thang của lệnh đầu đang bận thì làm trước loại lệnh còn lại
            types = [this.orders[0].type];
            const other = types[0] === 'in' ? 'out' : 'in';
            if (this.orders.some((o) => o.type === other)) types.push(other);
            types.sort((a, b) => (this.lifts[a].owner ? 1 : 0) - (this.lifts[b].owner ? 1 : 0));
        } else if (manual) types = [...new Set(this.queue)];
        else if (this.auto) {
            const ratio = this.stored(this.maxTier) / (this.spec.cols * this.storeRows * this.maxTier);
            const goal = this.spec.fill;
            if (ratio < goal - 0.05) types = ['in', 'out'];
            else if (ratio > goal + 0.05) types = ['out', 'in'];
            else types = this.lastType === 'in' ? ['out', 'in'] : ['in', 'out'];
            types.sort((a, b) => (this.lifts[a].owner ? 1 : 0) - (this.lifts[b].owner ? 1 : 0));
        }
        if (!types.length) return null;
        // Ưu tiên ở lại tầng hiện tại; thỉnh thoảng đổi tầng, ưu tiên tầng chưa có xe
        const others = shuffle(Array.from({ length: this.maxTier }, (_, i) => i + 1).filter((t) => t !== s.tier && free(t)), this.rnd);
        others.sort((a, b) => this.shuttles.filter((o) => o.tier === a).length - this.shuttles.filter((o) => o.tier === b).length);
        const tiers = s.tier > this.maxTier ? others : this.rnd() < 0.7 ? [s.tier, ...others] : [...others, s.tier];
        for (const type of types) {
            for (const t of tiers) {
                const task = this.findTarget(type, t, s);
                if (!task) continue;
                if (scripted) task.order = this.orders.splice(this.orders.findIndex((o) => o.type === type), 1)[0];
                if (manual) this.queue.splice(this.queue.indexOf(type), 1);
                this.lastType = type;
                return task;
            }
        }
        return null;
    }

    /** Thêm lệnh nhập/xuất thủ công. Trả về false nếu kho đầy / hết hàng. */
    enqueue(type) {
        const pending = this.queue.filter((q) => q === type).length
            + this.shuttles.filter((s) => s.task && s.task.type === type && !s.task.done).length;
        const cells = this.spec.cols * this.storeRows * this.maxTier;
        const full = this.stored(this.maxTier);
        if (type === 'in' ? cells - full - pending <= 0 : full - pending <= 0) return false;
        if (this.queue.length >= 20) return false;
        this.queue.push(type);
        return true;
    }

    begin(s, task) {
        this.token[s.tier] = s;
        this.token[task.t] = s;
        this.slot(task.t, task.c, task.r).res = true;
        s.task = task;
        if (task.order) task.order.start = this.time;
        if (task.type === 'in') this.spawnInbound();
    }

    // --------------------------------------------------------- vòng cập nhật ---
    step(dt) {
        const n = Math.max(1, Math.ceil(dt / 0.04));
        for (let i = 0; i < n; i++) this.tick(dt / n);
    }

    tick(dt) {
        this.dt = dt;
        this.time += dt;
        this.moveConveyor();
        this.jobs = this.jobs.filter((j) => !j.next().done);
        for (const s of this.shuttles) {
            if (s.proc && s.proc.next().done) { s.proc = null; s.task = null; s.idleSince = this.time; }
        }
        const idle = this.shuttles.filter((s) => !s.proc).sort((a, b) => a.idleSince - b.idleSince);
        for (const s of idle) {
            const task = this.time >= s.retryAt ? this.pickTask(s) : null;
            if (!task && this.time >= s.retryAt) s.retryAt = this.time + 0.3;
            if (task) { this.begin(s, task); s.proc = this.life(s); } else { s.state = 'Chờ lệnh'; s.mode = 'idle'; }
        }
        for (const L of [this.lifts.in, this.lifts.out]) if (L.owner !== null) L.busy += dt;
        for (const s of this.shuttles) {
            if (s.proc) s.run += dt;
            if (s.proc && s.task && !s.task.done) { s.busy += dt; if (s.mode === 'wait') s.waiting += dt; }
            if (s.load) { s.load.x = s.x; s.load.z = s.z; s.load.y = s.y + SUPPORT_Y + LIFT_UP * s.plate; s.load.tier = s.tier; }
        }
    }

    // ---------------------------------------------------------- băng tải ---
    spawnInbound() {
        const p = { v: Math.floor(this.rnd() * VARIANTS), line: 'in', d: Math.max(this.edge, this.pathLen.in - 0.5), y: CONV_TOP, tier: 1 };
        this.convIn.push(p);
        this.pallets.add(p);
        this.slide(p, p.d);
    }
    get edge() { return this.spec.cellX / 2 + 0.6; } // vị trí chờ ngay trước thang nâng
    moveConveyor() {
        const last = Math.max(this.edge, this.pathLen.in - 0.5);
        this.convIn.forEach((p, i) => {
            const d = this.edge + i * 1.25;
            p.hidden = i > 0 && d > last + 0.1;
            this.slide(p, Math.min(d, last));
        });
    }
    /** Di chuyển pallet dọc tuyến băng tải tới vị trí cách thang nâng `goal` mét. */
    slide(p, goal) {
        const rem = goal - p.d, st = this.eq.conv * this.dt;
        p.d = Math.abs(rem) <= st ? goal : p.d + Math.sign(rem) * st;
        [p.x, p.z] = this.pathAt(p.line, p.d);
        return p.d === goal;
    }

    // ------------------------------------------------- các bước vận hành ---
    *wait(sec) { for (let t = 0; t < sec; t += this.dt) yield; }

    /** Lộ trình theo ray, chỉ rẽ vuông góc: làn -> đường chính -> đường trung chuyển -> thang nâng (hoặc làn khác). */
    planRoute(s, c, r) {
        const { cols } = this.spec, inRack = (q) => q.c >= 0 && q.c < cols;
        const from = { c: s.c, r: s.r }, to = { c, r };
        // Đoạn từ một ô ra tới trục đường chung (đường chính của làn hoặc đường trung chuyển)
        const exit = (q) => (inRack(q) ? { c: q.c, r: this.aisleOf[q.r] } : { c: this.midCol, r: q.r });
        const A = exit(from), B = exit(to);
        let pts;
        if (from.c === to.c && inRack(from) && A.r === B.r) pts = [to];
        else {
            pts = [A];
            if (A.r !== B.r) pts.push({ c: this.midCol, r: A.r }, { c: this.midCol, r: B.r });
            pts.push(B, to);
        }
        // Bỏ điểm trùng và gộp các đoạn thẳng hàng để xe không dừng giữa chừng
        const out = [];
        let prev = from;
        for (const p of pts) {
            if (p.c === prev.c && p.r === prev.r) continue;
            const before = out.length > 1 ? out[out.length - 2] : from, last = out[out.length - 1];
            if (last && ((before.c === last.c && last.c === p.c && (last.r - before.r) * (p.r - last.r) > 0)
                || (before.r === last.r && last.r === p.r && (last.c - before.c) * (p.c - last.c) > 0))) out.pop();
            out.push(p); prev = p;
        }
        return out;
    }

    *travel(s, c, r, label) {
        s.route = this.planRoute(s, c, r);
        while (s.route.length) {
            const p = s.route[0];
            const axis = p.c !== s.c ? 'x' : 'z';
            if (axis !== s.axis) {           // dừng hẳn, đổi bộ bánh rồi mới rẽ
                s.mode = 'turn'; s.state = 'Đổi hướng 90°';
                yield* this.wait(this.eq.shTurn);
                s.axis = axis;
            }
            s.state = label; s.mode = s.load ? 'loaded' : 'move';
            const goal = axis === 'x' ? this.X(p.c) : this.Z(p.r);
            const vmax = s.load ? this.eq.shLoad : this.eq.shEmpty, acc = s.load ? this.eq.shAccL : this.eq.shAccE;
            s.v = 0;
            for (;;) {
                const rem = goal - s[axis];
                const dist = Math.abs(rem);
                s.v = Math.min(s.v + acc * this.dt, vmax, Math.sqrt(2 * acc * dist) + 0.005);
                const st = Math.min(dist, s.v * this.dt);
                s[axis] += Math.sign(rem) * st;
                s.roll += Math.sign(rem) * st;
                s.dist += st;
                if (dist - st < 1e-4) { s[axis] = goal; break; }
                yield;
            }
            s.c = p.c; s.r = p.r; s.v = 0;
            s.route.shift();
        }
    }

    *plate(s, up) {
        s.mode = 'lift'; s.state = up ? 'Nâng pallet' : 'Hạ pallet';
        while (up ? s.plate < 1 : s.plate > 0) {
            s.plate = Math.max(0, Math.min(1, s.plate + (up ? 1 : -1) * this.dt / this.eq.shJack));
            yield;
        }
    }

    *acquire(L, who) { while (L.owner !== null && L.owner !== who) yield; L.owner = who; }

    *moveLift(L, y) {
        if (L.y === y) return;
        while (L.y !== y) {
            const rem = y - L.y, st = (L.load || L.rider ? this.eq.hoLoad : this.eq.hoEmpty) * this.dt;
            L.y = Math.abs(rem) <= st ? y : L.y + Math.sign(rem) * st;
            if (L.load) L.load.y = L.y + SUPPORT_Y;
            if (L.rider) L.rider.y = L.y;
            if (L.y !== y) yield;
        }
        yield* this.wait(this.eq.hoSettle); // dừng chính xác ở cao độ ray
    }

    /** Xe đi thang nâng sang tầng khác. */
    *ride(s, L, t) {
        yield* this.travel(s, this.midCol, L.row, `Ra thang để sang tầng ${t}`);
        s.state = 'Chờ thang nâng'; s.mode = 'wait';
        yield* this.acquire(L, s);
        yield* this.moveLift(L, this.tierY(s.tier));
        yield* this.travel(s, this.liftCol, L.row, 'Vào thang nâng');
        const from = s.tier;
        L.rider = s;
        s.state = `Đi thang: tầng ${from} → ${t}`; s.mode = 'wait';
        yield* this.moveLift(L, this.tierY(t));
        L.rider = null;
        s.tier = t; s.y = this.tierY(t);
        if (from !== t) this.token[from] = null;
        yield* this.travel(s, this.midCol, L.row, 'Rời thang nâng');
    }

    *inbound(s, k) {
        const L = this.lifts.in;
        if (s.tier !== k.t) yield* this.ride(s, L, k.t);
        else {
            yield* this.travel(s, this.midCol, L.row, 'Đến thang nhập');
            s.state = 'Chờ thang nâng'; s.mode = 'wait';
            yield* this.acquire(L, s);
        }
        s.state = 'Chờ hàng lên thang'; s.mode = 'wait';
        yield* this.moveLift(L, this.baseLiftY);
        const P = this.convIn.shift();
        k.pallet = P;
        P.hidden = false;
        while (!this.slide(P, 0)) yield;
        L.load = P;
        yield* this.moveLift(L, this.tierY(k.t));
        yield* this.travel(s, this.liftCol, L.row, 'Vào thang lấy hàng');
        L.load = null; s.load = P;
        yield* this.plate(s, true);
        yield* this.travel(s, this.midCol, L.row, 'Đưa hàng ra khỏi thang');
        L.owner = null;
        yield* this.travel(s, k.c, k.r, `Chở hàng vào ô C${k.c + 1}-H${k.r + 1}`);
        yield* this.plate(s, false);
        const slot = this.slot(k.t, k.c, k.r);
        slot.full = true; slot.res = false; slot.v = P.v;
        s.load = null; this.pallets.delete(P);
        k.done = true; s.trips++; this.counts.in++;
        this.finish(k.order);
        this.touch(k.t);
    }

    *outbound(s, k) {
        const L = this.lifts.out;
        if (s.tier !== k.t) { yield* this.ride(s, L, k.t); L.owner = null; }
        yield* this.travel(s, k.c, k.r, `Đến lấy hàng ô C${k.c + 1}-H${k.r + 1}`);
        const slot = this.slot(k.t, k.c, k.r);
        const P = { v: slot.v, line: 'out', d: 0, x: s.x, z: s.z, y: s.y + SUPPORT_Y, tier: k.t };
        slot.full = false; k.picked = true;
        this.touch(k.t);
        this.pallets.add(P);
        s.load = P; k.pallet = P;
        yield* this.plate(s, true);
        yield* this.travel(s, this.midCol, L.row, 'Chở hàng ra thang xuất');
        slot.res = false;
        s.state = 'Chờ thang nâng'; s.mode = 'wait';
        yield* this.acquire(L, s);
        yield* this.moveLift(L, this.tierY(k.t));
        yield* this.travel(s, this.liftCol, L.row, 'Đưa hàng vào thang');
        yield* this.plate(s, false);
        s.load = null; L.load = P; k.done = true; s.trips++;
        yield* this.travel(s, this.midCol, L.row, 'Rời thang nâng');
        L.owner = 'job';
        this.jobs.push(this.shipOut(L, P, k.order));
    }

    *shipOut(L, P, order) {
        yield* this.moveLift(L, this.baseLiftY);
        L.load = null; P.tier = 1;
        while (!this.slide(P, Math.min(this.edge, this.pathLen.out))) yield;
        L.owner = null;
        while (!this.slide(P, Math.max(this.edge, this.pathLen.out - 0.5))) yield;
        this.counts.out++;
        this.finish(order);
        yield* this.wait(1.2);
        this.pallets.delete(P);
    }

    finish(order) { if (order) { order.done = this.time; this.log.push(order); } }
    get pendingOrders() { return this.orders.length; }
    get isIdle() { return !this.orders.length && !this.queue.length && !this.jobs.length && this.shuttles.every((s) => !s.proc); }

    /** Vòng đời của xe: làm việc -> nhận việc kế tiếp hoặc vào làn đỗ, trả khóa tầng. */
    *life(s) {
        for (;;) {
            const k = s.task;
            yield* (k.type === 'in' ? this.inbound(s, k) : this.outbound(s, k));
            if (k.type === 'in') break; // đang nằm trong làn, không cản đường chính
            const alone = !this.shuttles.some((o) => o !== s && o.tier === s.tier);
            const next = alone ? this.pickTask(s) : null;
            if (!next) { yield* this.park(s); break; }
            this.begin(s, next);
        }
        this.release(s);
    }

    *park(s) {
        const spot = this.parkingLane(s.tier, s, s.c);
        s.spot = spot;
        if (spot) yield* this.travel(s, spot.c, spot.r, 'Vào làn đỗ');
        s.spot = null;
    }

    parkingLane(t, s, nearCol) {
        const { cols } = this.spec;
        let best = null, bestScore = Infinity;
        for (let c = 0; c < cols; c++) {
            this.bands.forEach((rows, b) => {
                if (!rows.length || this.laneBusy(t, c, b, s)) return;
                const r = rows[0];
                const score = Math.abs(c - nearCol) + (this.slot(t, c, r).full ? 6 : 0) + (s.tier ? Math.abs(this.aisleOf[r] - s.r) : 0);
                if (score < bestScore) { bestScore = score; best = { c, r }; }
            });
        }
        return best;
    }

    release(s) { for (let t = 1; t < this.token.length; t++) if (this.token[t] === s) this.token[t] = null; }

    // --------------------------------------------------- giới hạn số tầng ---
    /** Hủy việc đang làm và trả mọi tài nguyên về trạng thái hợp lệ. */
    abort(s) {
        const k = s.task;
        if (k?.order && !k.done) { delete k.order.start; this.orders.unshift(k.order); }
        for (const L of Object.values(this.lifts)) {
            if (L.rider === s) L.rider = null;
            if (L.owner === s) { L.owner = null; L.load = null; }
        }
        if (k && !k.done) {
            const slot = this.slot(k.t, k.c, k.r);
            slot.res = false;
            if (k.type === 'in') this.pallets.delete(k.pallet || this.convIn.pop());
            else if (k.picked) { this.pallets.delete(k.pallet); slot.full = true; this.touch(k.t); }
        }
        this.release(s);
        Object.assign(s, { proc: null, task: null, spot: null, load: null, plate: 0, v: 0, route: [], state: 'Chờ lệnh', mode: 'idle' });
    }

    /** Đặt xe vào một làn trống trong các tầng đang hoạt động. */
    reseat(s) {
        const tiers = Array.from({ length: this.maxTier }, (_, i) => i + 1);
        const load = (t) => this.shuttles.filter((o) => o !== s && o.tier === t && o.placed).length;
        // Ưu tiên tầng ít xe nhất, sau đó là tầng cao nhất để dễ nhìn thấy
        tiers.sort((a, b) => load(a) - load(b) || b - a);
        s.tier = 0; // không tự tính là đang chiếm làn
        for (const t of tiers) {
            const spot = this.parkingLane(t, s, Math.floor(this.spec.cols * (0.25 + 0.5 * (s.idx % 2))));
            if (!spot) continue;
            Object.assign(s, { tier: t, c: spot.c, r: spot.r, x: this.X(spot.c), z: this.Z(spot.r), y: this.tierY(t), axis: 'z', placed: true, idleSince: this.time + s.idx * 0.01 });
            return;
        }
    }

    /** Khi chỉ hiển thị N tầng đầu, xe chỉ làm việc trong N tầng đó nên luôn nhìn thấy được. */
    setMaxTier(n) {
        this.maxTier = Math.max(1, Math.min(this.spec.tiers, n));
        for (const s of this.shuttles) {
            if (s.tier > this.maxTier || (s.task && s.task.t > this.maxTier)) { this.abort(s); this.reseat(s); }
        }
    }
}
