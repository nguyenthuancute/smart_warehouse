// ============================================================================
// SIMULATION: điều phối xe 4-way shuttle, thang nâng, băng tải cho MỘT cụm kệ
// Không phụ thuộc Three.js. Tọa độ theo trục riêng của cụm kệ (gốc ở tâm kệ).
//
// Quy tắc vận hành:
//  - Xe chỉ chạy trên ray: đường chính (dọc trục X) -> rẽ 90° vào làn chứa (dọc trục Z).
//  - Hàng xếp từ trong ra ngoài, lấy từ ngoài vào trong => xe chở hàng không đi xuyên pallet.
//  - Mỗi tầng chỉ có 1 xe được di chuyển tại một thời điểm (khóa tầng); xe chờ đỗ trong làn.
//  - Đổi tầng phải đi qua thang nâng.
// ============================================================================

export const BASE_Y = 0.15;     // cao độ mặt ray tầng 1
export const SUPPORT_Y = 0.24;  // pallet nằm cao hơn mặt ray để xe chui lọt bên dưới
export const LIFT_UP = 0.05;    // hành trình nâng của bàn nâng trên xe
export const CONV_TOP = 0.55;   // cao độ mặt băng tải

const ACC = 0.9, V_EMPTY = 1.6, V_LOAD = 1.2, V_LIFT = 0.9, V_CONV = 0.9;
export const VARIANTS = 3;

const shuffle = (a) => {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
};

export class BlockSim {
    constructor(spec, { side = -1, conv = 3.8, maxTier = Infinity, auto = true, slots = null } = {}) {
        this.spec = spec;
        this.side = side;
        this.conv = conv;
        this.auto = auto;
        this.dt = 0;
        this.time = 0;
        this.W = spec.cols * spec.cellX;
        this.D = spec.rows * spec.pitchZ;
        this.liftCol = side < 0 ? -1 : spec.cols;
        const k = Math.min(2, spec.aisleRow, spec.rows - 1 - spec.aisleRow);
        const mk = (name, row) => ({ name, row, y: CONV_TOP - SUPPORT_Y, owner: null, load: null, rider: null });
        this.lifts = { in: mk('in', spec.aisleRow - k), out: mk('out', spec.aisleRow + k) };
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
                load: null, proc: null, task: null, route: [], state: 'Chờ lệnh', mode: 'idle', idleSince: i * 0.01
            };
            this.shuttles.push(s);
            this.reseat(s);
        }
    }

    // ------------------------------------------------------------- tọa độ ---
    X(c) { return (c + 0.5) * this.spec.cellX - this.W / 2; }
    Z(r) { return (r + 0.5) * this.spec.pitchZ - this.D / 2; }
    tierY(t) { return BASE_Y + (t - 1) * this.spec.tierH; }
    /** Vị trí x trên băng tải, tính theo khoảng cách ra ngoài kể từ mép thang nâng. */
    convX(d) { return this.X(this.liftCol) + this.side * (this.spec.cellX / 2 + d); }

    // ---------------------------------------------------------- ô chứa hàng ---
    initSlots(prev) {
        const { tiers, cols, rows, aisleRow, fill } = this.spec;
        for (let t = 1; t <= tiers; t++) {
            this.slots[t] = [];
            for (let c = 0; c < cols; c++) {
                this.slots[t][c] = Array.from({ length: rows }, () => ({ full: false, res: false, v: Math.floor(Math.random() * VARIANTS) }));
            }
        }
        const sameShape = prev && prev.length === tiers + 1 && prev[1]?.length === cols && prev[1][0]?.length === rows;
        for (let t = 1; t <= tiers; t++) {
            for (let c = 0; c < cols; c++) {
                for (const lane of [-1, 1]) {
                    const cells = this.laneRows(lane).reverse(); // từ trong ra ngoài
                    if (sameShape) cells.forEach((r) => { this.slots[t][c][r].full = prev[t][c][r].full; this.slots[t][c][r].v = prev[t][c][r].v; });
                    else {
                        const want = cells.length * fill;
                        const n = Math.min(cells.length, Math.floor(want) + (Math.random() < want % 1 ? 1 : 0));
                        cells.slice(0, n).forEach((r) => { this.slots[t][c][r].full = true; });
                    }
                }
            }
        }
        if (aisleRow < 0) throw new Error('aisleRow');
    }

    /** Các hàng của một làn, sắp từ sát đường chính vào sâu bên trong. lane = -1 (phía trên) hoặc 1 (phía dưới). */
    laneRows(lane) {
        const { rows, aisleRow } = this.spec;
        const out = [];
        for (let r = aisleRow + lane; r >= 0 && r < rows; r += lane) out.push(r);
        return out;
    }
    slot(t, c, r) { return this.slots[t][c][r]; }
    touch(t) { this.version[t]++; }

    /** Ô trống sâu nhất còn đi tới được. */
    inTarget(t, c, lane) {
        let best = null;
        for (const r of this.laneRows(lane)) {
            const s = this.slot(t, c, r);
            if (s.full || s.res) break;
            best = r;
        }
        return best;
    }
    /** Pallet ngoài cùng của làn. */
    outTarget(t, c, lane) {
        for (const r of this.laneRows(lane)) {
            const s = this.slot(t, c, r);
            if (s.full) return s.res ? null : r;
            if (s.res) return null;
        }
        return null;
    }
    get capacity() { return this.spec.cols * (this.spec.rows - 1) * this.spec.tiers; }
    stored(maxT = this.spec.tiers) {
        let n = 0;
        for (let t = 1; t <= maxT; t++) for (const col of this.slots[t]) for (const s of col) if (s.full) n++;
        return n;
    }

    // ------------------------------------------------------------ giao việc ---
    laneBusy(t, c, lane, self) {
        const { aisleRow } = this.spec;
        return this.shuttles.some((o) => {
            if (o === self) return false;
            if (o.tier === t && o.c === c && Math.sign(o.r - aisleRow) === lane) return true;
            return !!o.task && o.task.t === t && o.task.c === c && Math.sign(o.task.r - aisleRow) === lane;
        });
    }

    findTarget(type, t, self) {
        const lanes = [];
        for (let c = 0; c < this.spec.cols; c++) for (const l of [-1, 1]) lanes.push([c, l]);
        for (const [c, l] of shuffle(lanes)) {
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
        const manual = this.queue.length > 0;
        if (manual) types = [...new Set(this.queue)];
        else if (this.auto) {
            const ratio = this.stored(this.maxTier) / (this.spec.cols * (this.spec.rows - 1) * this.maxTier);
            const goal = this.spec.fill;
            if (ratio < goal - 0.05) types = ['in', 'out'];
            else if (ratio > goal + 0.05) types = ['out', 'in'];
            else types = this.lastType === 'in' ? ['out', 'in'] : ['in', 'out'];
            types.sort((a, b) => (this.lifts[a].owner ? 1 : 0) - (this.lifts[b].owner ? 1 : 0));
        }
        if (!types.length) return null;
        // Ưu tiên ở lại tầng hiện tại; thỉnh thoảng đổi tầng, ưu tiên tầng chưa có xe
        const others = shuffle(Array.from({ length: this.maxTier }, (_, i) => i + 1).filter((t) => t !== s.tier && free(t)));
        others.sort((a, b) => this.shuttles.filter((o) => o.tier === a).length - this.shuttles.filter((o) => o.tier === b).length);
        const tiers = s.tier > this.maxTier ? others : Math.random() < 0.7 ? [s.tier, ...others] : [...others, s.tier];
        for (const type of types) {
            for (const t of tiers) {
                const task = this.findTarget(type, t, s);
                if (!task) continue;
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
        const cells = this.spec.cols * (this.spec.rows - 1) * this.maxTier;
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
            const task = this.pickTask(s);
            if (task) { this.begin(s, task); s.proc = this.life(s); } else { s.state = 'Chờ lệnh'; s.mode = 'idle'; }
        }
        for (const s of this.shuttles) {
            if (s.load) { s.load.x = s.x; s.load.z = s.z; s.load.y = s.y + SUPPORT_Y + LIFT_UP * s.plate; s.load.tier = s.tier; }
        }
    }

    // ---------------------------------------------------------- băng tải ---
    spawnInbound() {
        const p = { v: Math.floor(Math.random() * VARIANTS), x: this.convX(this.conv - 0.5), z: this.Z(this.lifts.in.row), y: CONV_TOP, tier: 1, free: false };
        this.convIn.push(p);
        this.pallets.add(p);
    }
    moveConveyor() {
        this.convIn.forEach((p, i) => {
            const d = 0.6 + i * 1.25;
            p.hidden = i > 0 && d > this.conv - 0.4;
            const goal = this.convX(Math.min(d, Math.max(0.3, this.conv - 0.5)));
            this.slide(p, goal);
        });
    }
    slide(p, goal) {
        const rem = goal - p.x, st = V_CONV * this.dt;
        p.x = Math.abs(rem) <= st ? goal : p.x + Math.sign(rem) * st;
        return p.x === goal;
    }

    // ------------------------------------------------- các bước vận hành ---
    *wait(sec) { for (let t = 0; t < sec; t += this.dt) yield; }

    /** Lộ trình theo ray: làn hiện tại -> đường chính -> làn đích (chỉ rẽ vuông góc). */
    planRoute(s, c, r) {
        const a = this.spec.aisleRow;
        const pts = s.c === c ? [{ c, r }] : [{ c: s.c, r: a }, { c, r: a }, { c, r }];
        let pc = s.c, pr = s.r;
        return pts.filter((p) => { const keep = p.c !== pc || p.r !== pr; if (keep) { pc = p.c; pr = p.r; } return keep; });
    }

    *travel(s, c, r, label) {
        s.route = this.planRoute(s, c, r);
        while (s.route.length) {
            const p = s.route[0];
            const axis = p.c !== s.c ? 'x' : 'z';
            if (axis !== s.axis) {           // dừng hẳn, đổi bộ bánh rồi mới rẽ
                s.mode = 'turn'; s.state = 'Đổi hướng 90°';
                yield* this.wait(0.45);
                s.axis = axis;
            }
            s.state = label; s.mode = s.load ? 'loaded' : 'move';
            const goal = axis === 'x' ? this.X(p.c) : this.Z(p.r);
            const vmax = s.load ? V_LOAD : V_EMPTY;
            s.v = 0;
            for (;;) {
                const rem = goal - s[axis];
                const dist = Math.abs(rem);
                s.v = Math.min(s.v + ACC * this.dt, vmax, Math.sqrt(2 * ACC * dist) + 0.03);
                const st = Math.min(dist, s.v * this.dt);
                s[axis] += Math.sign(rem) * st;
                s.roll += Math.sign(rem) * st;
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
            s.plate = Math.max(0, Math.min(1, s.plate + (up ? 1 : -1) * this.dt / 0.7));
            yield;
        }
    }

    *acquire(L, who) { while (L.owner !== null && L.owner !== who) yield; L.owner = who; }

    *moveLift(L, y) {
        while (L.y !== y) {
            const rem = y - L.y, st = V_LIFT * this.dt;
            L.y = Math.abs(rem) <= st ? y : L.y + Math.sign(rem) * st;
            if (L.load) L.load.y = L.y + SUPPORT_Y;
            if (L.rider) L.rider.y = L.y;
            if (L.y !== y) yield;
        }
    }

    /** Xe đi thang nâng sang tầng khác. */
    *ride(s, L, t) {
        const a = this.spec.aisleRow;
        yield* this.travel(s, this.liftCol, a, `Ra thang để sang tầng ${t}`);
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
        yield* this.travel(s, this.liftCol, a, 'Rời thang nâng');
    }

    *inbound(s, k) {
        const L = this.lifts.in, a = this.spec.aisleRow;
        if (s.tier !== k.t) yield* this.ride(s, L, k.t);
        else {
            yield* this.travel(s, this.liftCol, a, 'Đến thang nhập');
            s.state = 'Chờ thang nâng'; s.mode = 'wait';
            yield* this.acquire(L, s);
        }
        s.state = 'Chờ hàng lên thang'; s.mode = 'wait';
        yield* this.moveLift(L, this.baseLiftY);
        const P = this.convIn.shift();
        k.pallet = P;
        P.hidden = false;
        while (!this.slide(P, this.X(this.liftCol))) yield;
        L.load = P;
        yield* this.moveLift(L, this.tierY(k.t));
        yield* this.travel(s, this.liftCol, L.row, 'Vào thang lấy hàng');
        L.load = null; s.load = P;
        yield* this.plate(s, true);
        yield* this.travel(s, this.liftCol, a, 'Đưa hàng ra khỏi thang');
        L.owner = null;
        yield* this.travel(s, k.c, k.r, `Chở hàng vào ô C${k.c + 1}-H${k.r + 1}`);
        yield* this.plate(s, false);
        const slot = this.slot(k.t, k.c, k.r);
        slot.full = true; slot.res = false; slot.v = P.v;
        s.load = null; this.pallets.delete(P);
        k.done = true; this.counts.in++;
        this.touch(k.t);
    }

    *outbound(s, k) {
        const L = this.lifts.out, a = this.spec.aisleRow;
        if (s.tier !== k.t) { yield* this.ride(s, L, k.t); L.owner = null; }
        yield* this.travel(s, k.c, k.r, `Đến lấy hàng ô C${k.c + 1}-H${k.r + 1}`);
        const slot = this.slot(k.t, k.c, k.r);
        const P = { v: slot.v, x: s.x, z: s.z, y: s.y + SUPPORT_Y, tier: k.t };
        slot.full = false; k.picked = true;
        this.touch(k.t);
        this.pallets.add(P);
        s.load = P; k.pallet = P;
        yield* this.plate(s, true);
        yield* this.travel(s, this.liftCol, a, 'Chở hàng ra thang xuất');
        slot.res = false;
        s.state = 'Chờ thang nâng'; s.mode = 'wait';
        yield* this.acquire(L, s);
        yield* this.moveLift(L, this.tierY(k.t));
        yield* this.travel(s, this.liftCol, L.row, 'Đưa hàng vào thang');
        yield* this.plate(s, false);
        s.load = null; L.load = P; k.done = true;
        yield* this.travel(s, this.liftCol, a, 'Rời thang nâng');
        L.owner = 'job';
        this.jobs.push(this.shipOut(L, P));
    }

    *shipOut(L, P) {
        yield* this.moveLift(L, this.baseLiftY);
        L.load = null; P.tier = 1;
        while (!this.slide(P, this.convX(0.6))) yield;
        L.owner = null;
        while (!this.slide(P, this.convX(Math.max(0.6, this.conv - 0.5)))) yield;
        this.counts.out++;
        yield* this.wait(1.2);
        this.pallets.delete(P);
    }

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
        if (spot) yield* this.travel(s, spot.c, spot.r, 'Vào làn đỗ');
    }

    parkingLane(t, s, nearCol) {
        const { cols, aisleRow } = this.spec;
        let best = null, bestScore = Infinity;
        for (let c = 0; c < cols; c++) {
            for (const l of [-1, 1]) {
                if (this.laneBusy(t, c, l, s)) continue;
                const r = aisleRow + l;
                const score = Math.abs(c - nearCol) + (this.slot(t, c, r).full ? 6 : 0);
                if (score < bestScore) { bestScore = score; best = { c, r }; }
            }
        }
        return best;
    }

    release(s) { for (let t = 1; t < this.token.length; t++) if (this.token[t] === s) this.token[t] = null; }

    // --------------------------------------------------- giới hạn số tầng ---
    /** Hủy việc đang làm và trả mọi tài nguyên về trạng thái hợp lệ. */
    abort(s) {
        const k = s.task;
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
        Object.assign(s, { proc: null, task: null, load: null, plate: 0, v: 0, route: [], state: 'Chờ lệnh', mode: 'idle' });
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
