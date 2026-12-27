// ============================================================================
// OPTIMIZER: tự thiết kế lại mặt bằng kho cho hệ thống 4-way shuttle
//
// Cách làm: thử mọi hướng đặt kệ, mọi khoảng sàn trống và mọi cửa hàng, rồi chọn phương án
//  1) chứa được nhiều pallet nhất, 2) nếu bằng nhau thì băng tải ngắn nhất.
// Ràng buộc: kệ nằm gọn trong sàn, cách tường CLEAR mét, làn sâu tối đa MAX_LANE pallet,
// không vượt trần, băng nhập và băng xuất đi chung MỘT cửa và không cắt nhau.
// ============================================================================
import {
    clamp, round2, makeShuttleRack, planAisles, storeRows, maxShuttles, rackRect, findAccess, accessRects, pathLength, overlaps
} from './layout-io.js';

export const CLEAR = 0.5;        // khoảng hở kệ – tường (m)
export const TOP_CLEAR = 0.35;   // khoảng hở kệ – trần (m)
export const GATE_WIDTH = 3.5;   // bề rộng cửa khi phải đề xuất cửa mới (m)

export const tiersFor = (height, tierH) => clamp(Math.floor((height - 0.15 - TOP_CLEAR) / tierH + 1e-6), 1, 12);

/** Gộp các tọa độ lệch nhau rất ít (sai số đọc bản vẽ) về cùng một giá trị. */
function snapper(values, tol = 0.35) {
    const v = [...values].sort((a, b) => a - b), groups = [];
    for (const x of v) {
        const g = groups[groups.length - 1];
        if (g && x - g[0] <= tol) g.push(x); else groups.push([x]);
    }
    const mean = groups.map((g) => round2(g.reduce((s, x) => s + x, 0) / g.length));
    return { list: mean, snap: (x) => mean.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a)) };
}

export function cleanFloor(floor) {
    const X = snapper(floor.map((p) => p[0])), Z = snapper(floor.map((p) => p[1]));
    const pts = floor.map(([x, z]) => [X.snap(x), Z.snap(z)]);
    const out = pts.filter((p, i) => { const q = pts[(i + 1) % pts.length]; return p[0] !== q[0] || p[1] !== q[1]; });
    return out.length >= 3 ? out : floor;
}

export function pointInside(poly, x, z) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, zi] = poly[i], [xj, zj] = poly[j];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
}

/** Hình chữ nhật nằm trọn trong đa giác sàn: tâm nằm trong và không cạnh nào cắt qua. */
export function rectInside(poly, q, e = 0.03) {
    const x0 = q.x0 + e, x1 = q.x1 - e, z0 = q.z0 + e, z1 = q.z1 - e;
    if (x1 <= x0 || z1 <= z0) return true;
    if (!pointInside(poly, (x0 + x1) / 2, (z0 + z1) / 2)) return false;
    return !poly.some(([ax, az], i) => {
        const [bx, bz] = poly[(i + 1) % poly.length], dx = bx - ax, dz = bz - az;
        let t0 = 0, t1 = 1;
        for (const [p, d] of [[-dx, ax - x0], [dx, x1 - ax], [-dz, az - z0], [dz, z1 - az]]) {
            if (p === 0) { if (d < 0) return false; continue; }
            const t = d / p;
            if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
            if (t0 > t1) return false;
        }
        return true;
    });
}

/** Biến một đoạn cửa trên bản vẽ thành cửa kho: gắn vào cạnh tường gần nhất. */
function doorToGate(poly, d) {
    const cx = (d.x1 + d.x2) / 2, cz = (d.z1 + d.z2) / 2, width = Math.hypot(d.x2 - d.x1, d.z2 - d.z1);
    let best = null;
    poly.forEach(([ax, az], i) => {
        const [bx, bz] = poly[(i + 1) % poly.length];
        const vertical = Math.abs(bx - ax) < 0.05, horizontal = Math.abs(bz - az) < 0.05;
        if (vertical === horizontal) return;
        const gap = vertical ? Math.abs(cx - ax) : Math.abs(cz - az);
        const along = vertical ? cz : cx, lo = Math.min(vertical ? az : ax, vertical ? bz : bx), hi = Math.max(vertical ? az : ax, vertical ? bz : bx);
        if (gap > 1.5 || along < lo - 0.5 || along > hi + 0.5) return;
        if (!best || gap < best.gap) best = { gap, vertical, at: vertical ? ax : az, lo, hi };
    });
    if (!best) return null;
    const w = clamp(width, 1, 12), half = Math.min(w, best.hi - best.lo) / 2;
    return gateOn(poly, best.vertical, best.at, clamp(best.vertical ? cz : cx, best.lo + half, best.hi - half), w, false);
}

function gateOn(poly, vertical, at, along, width, proposed) {
    const [x, z] = vertical ? [at, along] : [along, at];
    const plus = pointInside(poly, vertical ? x + 0.25 : x, vertical ? z : z + 0.25);
    // axis: trục vuông góc với tường; dir: hướng đi vào trong kho
    return { x: round2(x), z: round2(z), axis: vertical ? 'x' : 'z', dir: plus ? 1 : -1, width: round2(width), proposed };
}

/** Các vị trí có thể mở cửa khi bản vẽ không có cửa hàng nào dùng được. */
function proposeGates(poly) {
    const out = [];
    poly.forEach(([ax, az], i) => {
        const [bx, bz] = poly[(i + 1) % poly.length], len = Math.hypot(bx - ax, bz - az);
        const vertical = Math.abs(bx - ax) < 0.05;
        if (len < GATE_WIDTH + 1 || (!vertical && Math.abs(bz - az) >= 0.05)) return;
        for (const k of [0.5, 0.35, 0.65, 0.2, 0.8]) {
            const a = clamp(k * len, GATE_WIDTH / 2 + 0.3, len - GATE_WIDTH / 2 - 0.3);
            out.push(vertical ? gateOn(poly, true, ax, az + Math.sign(bz - az) * a, GATE_WIDTH, true) : gateOn(poly, false, az, ax + Math.sign(bx - ax) * a, GATE_WIDTH, true));
        }
    });
    return out;
}

const DOCKS = (cell) => [2.2, 3.2, 1.4].map((c) => c + 2 * cell); // khoảng dành cho thang nâng + băng tải trước cửa

function candidatesFor(poly, blocked, gate, o) {
    const uniq = (a) => [...new Set(a)].sort((p, q) => p - q);
    const xs = uniq([...poly.map((p) => p[0]), ...blocked.flatMap((b) => [b.x0, b.x1])]), zs = uniq([...poly.map((p) => p[1]), ...blocked.flatMap((b) => [b.z0, b.z1])]);
    const thin = (a) => (a.length <= 16 ? a : a.filter((_, i) => i % Math.ceil(a.length / 16) === 0 || i === a.length - 1));
    const X = thin(xs), Zs = thin(zs), list = [];
    for (const rot of [0, 1]) {
        const U = rot ? Zs : X, V = rot ? X : Zs, gu = rot ? gate.z : gate.x;
        for (const dir of [1, -1]) {                       // dir = 1: cửa ở đầu tọa độ nhỏ, kệ kéo dài về phía lớn
            for (const dock of DOCKS(o.cellX)) {
                const start = gu + dir * dock;
                for (const end of U) {
                    const cols = Math.min(100, Math.floor((dir * (end - start) - CLEAR) / o.cellX + 1e-6));
                    if (cols < 2) continue;
                    for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) {
                        const room = V[j] - V[i] - 2 * CLEAR, rows = Math.min(61, Math.floor(room / o.pitchZ + 1e-6));
                        if (rows < 3) continue;
                        const slack = room - rows * o.pitchZ, store = rows - planAisles(rows).length;
                        const u0 = dir > 0 ? start : start - cols * o.cellX;
                        for (const k of slack > 0.1 ? [0.5, 0, 1] : [0]) {
                            const v0 = V[i] + CLEAR + slack * k;
                            list.push({ cap: cols * store, rot, cols, rows, x: round2(rot ? v0 : u0), z: round2(rot ? u0 : v0), gate });
                        }
                    }
                }
            }
        }
    }
    return list;
}

/**
 * state: { room, floor, doors, blocked }, opt: { tierH, cellX, pitchZ, fill }
 * Trả về { rack, gate, conveyor, usedDoor } hoặc null khi kho quá nhỏ.
 */
export function optimizeLayout(state, opt = {}) {
    const o = { tierH: 1.5, cellX: 1.25, pitchZ: 1.25, fill: 0.7, ...opt };
    const poly = cleanFloor(state.floor), { room } = state;
    const tiers = tiersFor(room.height, o.tierH);
    const blocked = (state.blocked || []).map((b) => ({ x0: b.x, x1: b.x + b.l, z0: b.z, z1: b.z + b.w }));
    const fits = (q) => rectInside(poly, q) && !blocked.some((b) => overlaps(q, b));
    const doors = (state.doors || []).map((d) => ({ d, g: doorToGate(poly, d) })).filter((q) => q.g);
    const cargo = doors.filter((q) => q.d.kind !== 'person' && q.g.width >= 1.2).map((q) => q.g);

    const solve = (gates) => {
        const list = gates.flatMap((g) => candidatesFor(poly, blocked, g, o)).sort((a, b) => b.cap - a.cap);
        let best = null, checked = 0;
        for (const c of list) {
            if (best && (c.cap < best.cap || checked > 400)) break;
            const rack = makeShuttleRack({ id: 'cum-toi-uu', x: c.x, z: c.z, rot: c.rot, cols: c.cols, rows: c.rows, tiers, tierH: o.tierH, cellX: o.cellX, pitchZ: o.pitchZ, fill: o.fill });
            if (!fits(rackRect(rack))) continue;
            checked++;
            const access = findAccess(rack, [rack], room, c.gate);
            if (!access.ok || !access.gated || !accessRects(rack, access).every(fits)) continue;
            const conveyor = pathLength(access.paths.in) + pathLength(access.paths.out);
            // Bằng sức chứa thì chọn băng tải ngắn, thang nâng gần đường chính, cửa rộng
            const toAisle = Math.min(...rack.aisles.map((a) => Math.abs(a - (access.liftRows[0] + access.liftRows[1]) / 2)));
            const cost = conveyor + toAisle * 0.1 - c.gate.width * 0.05;
            if (!best || cost < best.cost - 1e-6) best = { cap: c.cap, rack, gate: c.gate, conveyor, cost };
        }
        return best;
    };

    const best = (cargo.length && solve(cargo)) || solve(proposeGates(poly));
    if (!best) return null;
    const { rack } = best, positions = rack.cols * storeRows(rack) * rack.tiers;
    rack.shuttles = clamp(Math.round(positions / 350), Math.min(2, maxShuttles(rack)), Math.min(4, maxShuttles(rack), Math.max(2, rack.tiers)));
    return { rack, gate: best.gate, conveyor: round2(best.conveyor), usedDoor: !best.gate.proposed, floor: poly };
}
