// ============================================================================
// LAYOUT-IO: đọc / kiểm tra / xuất file layout kho và các phép tính hình học
// Không phụ thuộc Three.js nên có thể kiểm thử độc lập.
//
// Hệ tọa độ: x = chiều dài kho, z = chiều rộng kho (mét), gốc ở góc trên-trái.
// Một cụm kệ shuttle: `rows` là TỔNG số hàng, trong đó các hàng `aisles` là đường chính.
// ============================================================================

export const MAX_RACKS = 60;
export const LIFT_DEPTH_MAX = 3.8; // chiều dài băng tải tối đa (m)

let uid = 0;
export const newId = (p = 'rack') => `${p}-${Date.now().toString(36)}-${(uid++).toString(36)}`;

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const round2 = (v) => Math.round(v * 100) / 100;

export const MAX_LANE = 8; // số pallet tối đa trong một làn, sâu hơn thì phải thêm đường chính

/** Chia đều đường chính sao cho mọi làn chứa không sâu quá MAX_LANE. Trả về vị trí các hàng làm đường chính. */
export function planAisles(rows) {
    let n = 1;
    while (Math.ceil((rows - n) / (2 * n)) > MAX_LANE && rows - n >= 2 * (n + 1) + 1) n++;
    const store = rows - n, lanes = 2 * n, out = [];
    const size = (i) => Math.floor(store / lanes) + (i < store % lanes ? 1 : 0);
    let r = 0;
    for (let i = 0; i < n; i++) { r += size(2 * i); out.push(r); r += 1 + size(2 * i + 1); }
    return out;
}
/** Tổng số hàng cần có để đủ `store` hàng chứa hàng. */
export function totalRows(store) {
    let n = 1;
    while (Math.ceil(store / (2 * n)) > MAX_LANE) n++;
    return store + n;
}
export const storeRows = (r) => r.rows - r.aisles.length;

function readAisles(o, rows) {
    const a = Array.isArray(o.aisles) ? o.aisles : Number.isFinite(o.aisleRow) ? [o.aisleRow] : null;
    const ok = a && a.length && a.every((v, i) => Number.isInteger(v) && v >= 1 && v <= rows - 2 && (i === 0 || v - a[i - 1] >= 3));
    return ok ? [...a] : planAisles(rows);
}

export function makeShuttleRack(o = {}) {
    const rows = clamp(Math.round(o.rows ?? 9), 3, 61);
    return {
        id: o.id ? String(o.id) : newId('cum'),
        type: 'shuttle',
        x: +(o.x ?? 9.5), z: +(o.z ?? 3.4),
        rot: o.rot ? 1 : 0,
        cols: clamp(Math.round(o.cols ?? 10), 1, 100),
        rows,
        aisles: readAisles(o, rows),
        tiers: clamp(Math.round(o.tiers ?? 6), 1, 12),
        tierH: clamp(+(o.tierH ?? 1.25), 0.8, 3),
        cellX: clamp(+(o.cellX ?? 1.25), 0.9, 2.5),
        pitchZ: clamp(+(o.pitchZ ?? 1.25), 0.9, 2.5),
        shuttles: clamp(Math.round(o.shuttles ?? 2), 1, 4),
        fill: clamp(+(o.fill ?? 0.7), 0, 1)
    };
}

export function makeStaticRack(o = {}) {
    return {
        id: o.id ? String(o.id) : newId('ke'),
        type: 'static',
        x: +(o.x ?? 1), z: +(o.z ?? 1),
        rot: o.rot ? 1 : 0,
        l: clamp(+(o.l ?? 3), 0.5, 60),
        w: clamp(+(o.w ?? 1.2), 0.5, 20),
        h: clamp(+(o.h ?? 4), 0.5, 30),
        tiers: clamp(Math.round(o.tiers ?? 4), 1, 12)
    };
}

export const maxShuttles = (r) => clamp(2 * r.cols - 1, 1, 4);

export function rectLayout(length, width, height) {
    return {
        room: { length, width, height },
        floor: [[0, 0], [length, 0], [length, width], [0, width]],
        walls: [[0, 0, length, 0], [length, 0, length, width], [length, width, 0, width], [0, width, 0, 0]]
    };
}

export function defaultLayout() {
    return { ...rectLayout(24, 18, 8), racks: [makeShuttleRack({ id: 'cum-1' })] };
}

// ---------------------------------------------------------------- HÌNH HỌC ---
/** Kích thước kệ theo trục riêng của nó (chưa xoay). */
export const localSize = (r) => (r.type === 'shuttle'
    ? { w: r.cols * r.cellX, d: r.rows * r.pitchZ }
    : { w: r.l, d: r.w });

/** Kích thước kệ trên mặt bằng (đã tính xoay 90°). */
export function footprint(r) {
    const { w, d } = localSize(r);
    return r.rot ? { w: d, d: w } : { w, d };
}

export const rackHeight = (r) => (r.type === 'shuttle' ? r.tiers * r.tierH + 0.15 : r.h);

export function rackCenter(r) {
    const f = footprint(r);
    return { x: r.x + f.w / 2, z: r.z + f.d / 2 };
}

/** Đổi hình chữ nhật theo trục riêng của kệ sang hình bao trên mặt bằng kho. */
export function localRectToWorld(r, x0, z0, x1, z1) {
    const c = rackCenter(r);
    // rotation.y = 90° : x' = z , z' = -x
    const pts = [[x0, z0], [x1, z1]].map(([x, z]) => (r.rot ? [c.x + z, c.z - x] : [c.x + x, c.z + z]));
    return {
        x0: Math.min(pts[0][0], pts[1][0]), x1: Math.max(pts[0][0], pts[1][0]),
        z0: Math.min(pts[0][1], pts[1][1]), z1: Math.max(pts[0][1], pts[1][1])
    };
}

const EPS = 0.011;
export const overlaps = (a, b) => a.x0 < b.x1 - EPS && b.x0 < a.x1 - EPS && a.z0 < b.z1 - EPS && b.z0 < a.z1 - EPS;
export const insideRoom = (a, room) => a.x0 >= -EPS && a.z0 >= -EPS && a.x1 <= room.length + EPS && a.z1 <= room.width + EPS;

export function rackRect(r) {
    const { w, d } = localSize(r);
    return localRectToWorld(r, -w / 2, -d / 2, w / 2, d / 2);
}

/** Đổi điểm / hướng trên mặt bằng kho sang trục riêng của kệ. */
export function worldToLocal(r, x, z) {
    const c = rackCenter(r), dx = x - c.x, dz = z - c.z;
    return r.rot ? [-dz, dx] : [dx, dz];
}
export function localToWorld(r, x, z) {
    const c = rackCenter(r);
    return r.rot ? [c.x + z, c.z - x] : [c.x + x, c.z + z];
}

const LINE_GAP = 1.25;   // khoảng cách giữa 2 băng tải nhập và xuất
const CONV_HALF = 0.5;   // nửa bề rộng băng tải

/** Tuyến băng tải từ hai thang nâng về cùng một cửa. Trả về null nếu không đi được. */
function gatePaths(r, side, gate) {
    const { w, d } = localSize(r), edge = w / 2 + 2 * r.cellX, X0 = side * (edge - r.cellX / 2);
    const [gx, gz] = worldToLocal(r, gate.x, gate.z);
    const endWall = r.rot ? gate.axis === 'z' : gate.axis === 'x';  // cửa nằm trên tường đối diện đầu kệ
    const Z = (row) => (row + 0.5) * r.pitchZ - d / 2, out = side * gx;
    if (endWall) {
        if (out - edge < 0.6) return null;
        const row = clamp(Math.floor((gz + d / 2) / r.pitchZ - 0.5), 0, r.rows - 2);
        const rows = [row, row + 1], za = Z(row), zb = Z(row + 1), off = gz - (za + zb) / 2;
        if (Math.abs(off) <= Math.max(0.65, (gate.width - r.pitchZ) / 2 - CONV_HALF)) {
            return { liftRows: rows, paths: { in: [[X0, za], [gx, za]], out: [[X0, zb], [gx, zb]] } };
        }
        if (out - edge < 0.7 + LINE_GAP + 0.6) return null;
        const near = side * (edge + 0.7), far = side * (edge + 0.7 + LINE_GAP), ga = gz - LINE_GAP / 2, gb = gz + LINE_GAP / 2;
        const xa = off < 0 ? near : far, xb = off < 0 ? far : near; // băng nằm phía cửa rẽ trước để không cắt nhau
        return { liftRows: rows, paths: { in: [[X0, za], [xa, za], [xa, ga], [gx, ga]], out: [[X0, zb], [xb, zb], [xb, gb], [gx, gb]] } };
    }
    if (out - LINE_GAP / 2 - edge < 0.55) return null;
    const top = gz < 0, rows = top ? [0, 1] : [r.rows - 2, r.rows - 1];
    const near = side * (out - LINE_GAP / 2), far = side * (out + LINE_GAP / 2);
    const x = top ? [near, far] : [far, near];
    return { liftRows: rows, paths: { in: [[X0, Z(rows[0])], [x[0], Z(rows[0])], [x[0], gz]], out: [[X0, Z(rows[1])], [x[1], Z(rows[1])], [x[1], gz]] } };
}

export const pathLength = (p) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);

/** Các ô chữ nhật (trên mặt bằng) mà thang nâng, đường trung chuyển và băng tải chiếm chỗ. */
export function accessRects(r, access) {
    const { w, d } = localSize(r), s = access.side;
    const used = [...r.aisles, ...access.liftRows], lo = Math.min(...used), hi = Math.max(...used);
    const band = (x0, x1, a, b) => localRectToWorld(r, Math.min(s * x0, s * x1), a * r.pitchZ - d / 2, Math.max(s * x0, s * x1), (b + 1) * r.pitchZ - d / 2);
    const out = [
        band(w / 2, w / 2 + r.cellX, lo, hi),
        band(w / 2 + r.cellX, w / 2 + 2 * r.cellX, Math.min(...access.liftRows), Math.max(...access.liftRows))
    ];
    for (const p of Object.values(access.paths)) {
        for (let i = 1; i < p.length; i++) {
            const [ax, az] = p[i - 1], [bx, bz] = p[i], h = CONV_HALF, alongX = az === bz;
            out.push(localRectToWorld(r, Math.min(ax, bx) - (alongX ? 0 : h), Math.min(az, bz) - (alongX ? h : 0), Math.max(ax, bx) + (alongX ? 0 : h), Math.max(az, bz) + (alongX ? h : 0)));
        }
    }
    return out;
}

/**
 * Chọn đầu kệ để đặt thang nâng và tuyến băng tải.
 * Có `gate`: cả băng nhập và băng xuất gom về cửa đó. Không có: băng tải chạy thẳng ra khoảng trống.
 */
export function findAccess(r, racks, room, gate = null) {
    const { w, d } = localSize(r), Z = (row) => (row + 0.5) * r.pitchZ - d / 2;
    const others = racks.filter((o) => o.id !== r.id).map(rackRect);
    const clear = (rects) => rects.every((q) => insideRoom(q, room) && !others.some((o) => overlaps(q, o)));
    const options = [];
    const first = racks.find((o) => o.type === 'shuttle');
    if (gate && (!first || first.id === r.id || !racks.some((o) => o.id === r.id))) {
        for (const side of [-1, 1]) {
            const g = gatePaths(r, side, gate);
            if (!g) continue;
            const acc = { side, ok: true, gated: true, ...g };
            if (clear(accessRects(r, acc))) options.push({ ...acc, score: 100 - pathLength(g.paths.in) - pathLength(g.paths.out) });
        }
    }
    if (!options.length) {
        const mid = r.aisles[Math.floor((r.aisles.length - 1) / 2)], liftRows = [mid - 1, mid + 1];
        for (const side of [-1, 1]) {
            const mk = (conv) => {
                const a = side * (w / 2 + 1.5 * r.cellX), b = side * (w / 2 + 2 * r.cellX + conv);
                return { side, liftRows, paths: { in: [[a, Z(liftRows[0])], [b, Z(liftRows[0])]], out: [[a, Z(liftRows[1])], [b, Z(liftRows[1])]] } };
            };
            let conv = 0.6;
            const ok = clear(accessRects(r, mk(conv)));
            while (ok && conv < LIFT_DEPTH_MAX && clear(accessRects(r, mk(round2(conv + 0.2))))) conv = round2(conv + 0.2);
            options.push({ ...mk(conv), ok, gated: false, score: ok ? 1 + conv : 0 });
        }
    }
    return options.reduce((a, b) => (b.score > a.score + 0.3 ? b : a));
}

// --------------------------------------------------------- CHỈ SỐ SO SÁNH ---
/** Bố trí kệ selective truyền thống trong đúng phần diện tích của một cụm shuttle. */
export function traditionalPlan(r, aisleW) {
    const { w, d } = localSize(r);
    const envW = w + r.cellX;
    const cols = Math.max(1, Math.floor(envW / r.cellX + 1e-6));
    let n = 1;
    while (n < 60 && (n + 1) * r.pitchZ + Math.ceil((n + 1) / 2) * aisleW <= d + 1e-6) n++;
    // Xếp: kệ – lối đi – kệ đôi – lối đi – ... (mỗi lối đi phục vụ 2 dãy kệ)
    const rowsZ = [], aislesZ = [];
    let z = 0;
    for (let i = 0; i < n; i++) {
        rowsZ.push(z + r.pitchZ / 2);
        z += r.pitchZ;
        if (i % 2 === 0) { aislesZ.push(z + aisleW / 2); z += aisleW; }
    }
    return { cols, rows: n, rowsZ, aislesZ, envW, envD: d };
}

export const polygonArea = (p) => Math.abs(p.reduce((s, [x, z], i) => { const [a, b] = p[(i + 1) % p.length]; return s + x * b - a * z; }, 0)) / 2;

/** Số vị trí pallet một tầng của dãy kệ truyền thống đọc từ bản vẽ (pallet 1,0 × 1,2 m). */
export function selectiveCells(o) {
    const long = Math.max(o.l, o.w), short = Math.min(o.l, o.w);
    return { n: Math.max(1, Math.floor(long / 1.2 + 0.25)), deep: Math.max(1, Math.round(short / 1.25)), long, short, alongZ: o.w > o.l };
}

/** So sánh kho cũ (đọc từ bản vẽ) với phương án shuttle, tính trên toàn bộ sàn kho. */
export function computeKpisFromOriginal(state, trad) {
    const zone = polygonArea(state.floor), k = { zone, whole: true, shuttle: { cap: 0, cell: 0 }, trad: { cap: 0, cell: 0 } };
    state.racks.filter((r) => r.type === 'shuttle').forEach((r) => {
        k.shuttle.cap += r.cols * storeRows(r) * r.tiers;
        k.shuttle.cell += r.cols * storeRows(r) * r.cellX * r.pitchZ;
    });
    state.original.forEach((o) => {
        const c = selectiveCells(o);
        k.trad.cap += c.n * c.deep * trad.tiers;
        k.trad.cell += o.l * o.w;
    });
    return finishKpis(k);
}

export function computeKpis(racks, trad) {
    const k = { shuttle: { cap: 0, cell: 0 }, trad: { cap: 0, cell: 0 }, zone: 0 };
    racks.filter((r) => r.type === 'shuttle').forEach((r) => {
        const cellA = r.cellX * r.pitchZ;
        const zone = ((r.cols + 1) * r.rows + 2) * cellA; // gồm cột trung chuyển và 2 ô thang nâng
        const store = r.cols * storeRows(r);
        const p = traditionalPlan(r, trad.aisle);
        k.zone += zone;
        k.shuttle.cap += store * r.tiers;
        k.shuttle.cell += store * cellA;
        k.trad.cap += p.cols * p.rows * trad.tiers;
        k.trad.cell += Math.min(zone, p.cols * p.rows * cellA);
    });
    return finishKpis(k);
}

function finishKpis(k) {
    for (const m of [k.shuttle, k.trad]) {
        m.density = k.zone ? m.cell / k.zone : 0;
        m.aisle = k.zone ? 1 - m.density : 0;
        m.perM2 = k.zone ? m.cap / k.zone : 0;
    }
    k.gain = k.trad.cap ? k.shuttle.cap / k.trad.cap - 1 : 0;
    return k;
}

// ------------------------------------------------------------ ĐỌC FILE JSON ---
const isPt = (p, n) => Array.isArray(p) && p.length === n && p.every(Number.isFinite);

/** Chuẩn hóa dữ liệu layout (file JSON, file CSV hoặc kết quả AI). Báo lỗi bằng tiếng Việt. */
export function normalizeLayout(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('File không đúng cấu trúc layout.');
    const room = raw.room || {};
    const L = +room.length, W = +room.width, H = +(room.height ?? 8);
    if (!(L >= 3 && L < 500 && W >= 3 && W < 500)) throw new Error('Thiếu kích thước kho (dài, rộng) hoặc giá trị nằm ngoài 3–500 m.');
    if (!(H >= 2 && H <= 60)) throw new Error('Chiều cao kho phải từ 2 đến 60 m.');
    const base = rectLayout(L, W, H);
    if (raw.floor !== undefined) {
        if (!Array.isArray(raw.floor) || raw.floor.length < 3 || raw.floor.length > 500 || !raw.floor.every((p) => isPt(p, 2))) {
            throw new Error('Mục "floor" phải có ít nhất 3 điểm dạng [x, z].');
        }
        base.floor = raw.floor;
    }
    if (raw.walls !== undefined) {
        if (!Array.isArray(raw.walls) || raw.walls.length > 500 || !raw.walls.every((w) => isPt(w, 4))) {
            throw new Error('Mục "walls" phải gồm các đoạn dạng [x1, z1, x2, z2].');
        }
        base.walls = raw.walls;
    }
    const list = raw.racks ?? [];
    if (!Array.isArray(list)) throw new Error('Mục "racks" phải là danh sách kệ.');
    if (list.length > MAX_RACKS) throw new Error(`Tối đa ${MAX_RACKS} kệ, file có ${list.length}.`);
    const seen = new Set();
    const racks = list.map((r, i) => {
        const where = `Kệ thứ ${i + 1}`;
        if (!r || !Number.isFinite(+r.x) || !Number.isFinite(+r.z)) throw new Error(`${where}: thiếu tọa độ x, z.`);
        const id = r.id && !seen.has(String(r.id)) ? String(r.id) : newId();
        seen.add(id);
        const isStatic = r.type === 'static' || !(r.cols && r.rows);
        if (isStatic) {
            if (!(+r.l > 0 && +r.w > 0)) throw new Error(`${where}: thiếu số cột/hàng hoặc kích thước dài/rộng.`);
            return makeStaticRack({ ...r, id });
        }
        if (!(+r.cols >= 1 && +r.rows >= 1)) throw new Error(`${where}: số cột và số hàng phải từ 1 trở lên.`);
        const cellX = +r.cellX || 1.25, pitchZ = +r.pitchZ || +r.cellZ || 1.25;
        // Khối quá mỏng, không đủ chỗ cho đường chính -> coi là kệ thường
        if (+r.rows < 3) {
            const tiers = +r.tiers || 4;
            return makeStaticRack({ id, x: r.x, z: r.z, rot: r.rot, l: r.cols * cellX, w: r.rows * pitchZ, h: tiers * (+r.tierH || 1.5), tiers });
        }
        const s = makeShuttleRack({ ...r, id, cellX, pitchZ, tiers: +r.tiers || 4, tierH: +r.tierH || 1.5, shuttles: +r.shuttles || 1 });
        s.shuttles = Math.min(s.shuttles, maxShuttles(s));
        return s;
    });
    const num = (o, keys) => o && keys.every((n) => Number.isFinite(o[n]));
    const extra = {};
    if (Array.isArray(raw.doors)) extra.doors = raw.doors.filter((o) => num(o, ['x1', 'z1', 'x2', 'z2'])).slice(0, 20).map((o) => ({ x1: o.x1, z1: o.z1, x2: o.x2, z2: o.z2, kind: o.kind === 'person' ? 'person' : 'cargo' }));
    if (num(raw.gate, ['x', 'z', 'width', 'dir']) && ['x', 'z'].includes(raw.gate.axis)) {
        extra.gate = { x: raw.gate.x, z: raw.gate.z, axis: raw.gate.axis, dir: raw.gate.dir < 0 ? -1 : 1, width: clamp(raw.gate.width, 1, 12), proposed: !!raw.gate.proposed };
    }
    for (const key of ['original', 'blocked']) { // original: kệ cũ đọc từ bản vẽ; blocked: văn phòng, WC, cầu thang...
        if (!Array.isArray(raw[key])) continue;
        const o = raw[key].filter((q) => num(q, ['x', 'z', 'l', 'w']) && q.l > 0.2 && q.w > 0.2).slice(0, 200).map((q) => ({ x: q.x, z: q.z, l: q.l, w: q.w }));
        if (o.length) extra[key] = o;
    }
    if (raw.auto === true) extra.auto = true;
    return { ...base, racks, ...extra };
}

export function serializeLayout(s) {
    const { room, floor, walls, racks, doors, gate, original, blocked, auto } = s;
    return JSON.stringify({ room, floor, walls, racks, doors, gate, original, blocked, auto }, null, 1);
}

// ------------------------------------------------------------- ĐỌC FILE CSV ---
export const CSV_TEMPLATE = [
    'loai,x,z,dai,rong,cao,so_cot,so_hang,so_tang,cao_moi_tang,so_shuttle',
    'kho,,,30,20,8,,,,,',
    'ke_shuttle,8,2,,,,12,8,5,1.4,2',
    'ke_thuong,8,15,6,1.2,4,,,3,,',
    'ke_thuong,16,15,6,1.2,4,,,3,,'
].join('\r\n');

const plain = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd')
    .toLowerCase().trim().replace(/[\s-]+/g, '_');

function splitLine(line, sep) {
    const out = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (q) {
            if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
        } else if (ch === '"') q = true;
        else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
}

/** CSV lưu từ Excel: nhận cả dấu phẩy, chấm phẩy, tab và số thập phân kiểu Việt Nam (1,25). */
export function parseCsv(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.replace(/[,;\t\s]/g, ''));
    if (lines.length < 2) throw new Error('File CSV chưa có dữ liệu.');
    const sep = [';', '\t', ','].find((c) => lines[0].includes(c)) || ',';
    const head = splitLine(lines[0], sep).map(plain);
    if (!head.includes('loai')) throw new Error('Dòng đầu của file CSV phải có cột "loai". Hãy tải file mẫu để xem cấu trúc.');
    let room = null;
    const racks = [];
    lines.slice(1).forEach((line, i) => {
        const cells = splitLine(line, sep);
        const at = `Dòng ${i + 2}`;
        const num = (name, def) => {
            const v = cells[head.indexOf(name)];
            if (head.indexOf(name) < 0 || v === undefined || v === '') return def;
            const n = Number(v.replace(',', '.'));
            if (!Number.isFinite(n)) throw new Error(`${at}: "${v}" ở cột ${name} không phải là số.`);
            return n;
        };
        const need = (name) => {
            const n = num(name);
            if (n === undefined) throw new Error(`${at}: thiếu giá trị cột ${name}.`);
            return n;
        };
        const kind = plain(cells[head.indexOf('loai')] || '');
        if (kind === 'kho') room = { length: need('dai'), width: need('rong'), height: num('cao', 8) };
        else if (kind === 'ke_shuttle') {
            racks.push({
                x: need('x'), z: need('z'), cols: need('so_cot'), rows: totalRows(Math.max(2, Math.round(need('so_hang')))),
                tiers: num('so_tang', 4), tierH: num('cao_moi_tang', 1.4), shuttles: num('so_shuttle', 1)
            });
        } else if (kind === 'ke_thuong') {
            racks.push({ type: 'static', x: need('x'), z: need('z'), l: need('dai'), w: need('rong'), h: num('cao', 4), tiers: num('so_tang', 3) });
        } else throw new Error(`${at}: loại "${cells[head.indexOf('loai')]}" không hợp lệ (dùng kho, ke_shuttle hoặc ke_thuong).`);
    });
    if (!room) throw new Error('File CSV thiếu dòng "kho" (kích thước nhà kho).');
    return normalizeLayout({ room, racks });
}
