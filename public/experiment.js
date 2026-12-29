// ============================================================================
// EXPERIMENT: chạy nhanh hai kho với cùng một danh sách lệnh, lặp nhiều lần và tính chỉ tiêu
//  Thời gian chờ   = bắt đầu xử lý - lúc lệnh đến
//  Thời gian chu kỳ = hoàn thành - bắt đầu xử lý
//  Thông lượng     = số pallet hoàn thành trong khoảng đo / số giờ đo
//  Bão hòa         = làm được dưới 95% nhu cầu và hàng chờ còn tiếp tục tăng
// ============================================================================
import { BlockSim } from './simulation.js';
import { ForkliftSim } from './forklift.js';
import { seeded } from './equipment.js';

const DT = 0.05;

/** Lệnh đến ngẫu nhiên theo quá trình Poisson, đan xen nhập và xuất. */
export function makeOrders(seed, rate, hours, inShare = 0.5) {
    const rnd = seeded(seed), out = [];
    for (let t = 0, id = 1; ; id++) {
        t += -Math.log(1 - rnd()) / (rate / 3600);
        if (t > hours * 3600) return out;
        out.push({ id, type: rnd() < inShare ? 'in' : 'out', t0: t });
    }
}

/** Nhiều cụm shuttle cùng nhận lệnh: giao cho cụm đang ít việc nhất. */
export class ShuttleFleet {
    constructor(sims) { this.sims = sims; }
    push(o) { this.sims.reduce((a, b) => (b.orders.length / b.shuttles.length < a.orders.length / a.shuttles.length ? b : a)).orders.push(o); }
    tick(dt) { for (const s of this.sims) s.tick(dt); }
    skip(t) { for (const s of this.sims) s.time = t; }
    get time() { return this.sims[0].time; }
    get isIdle() { return this.sims.every((s) => s.isIdle); }
    get pending() { return this.sims.reduce((n, s) => n + s.orders.length, 0); }
    get log() { return this.sims.flatMap((s) => s.log); }
    use() {
        const cars = this.sims.flatMap((s) => s.shuttles), lifts = this.sims.flatMap((s) => [s.lifts.in, s.lifts.out]);
        return { vehicle: sum(cars, 'busy') / cars.length, blocked: sum(cars, 'waiting') / cars.length, lift: sum(lifts, 'busy') / lifts.length };
    }
}
export class ForkliftFleet {
    constructor(sim) { this.sim = sim; }
    push(o) { this.sim.orders.push(o); }
    tick(dt) { this.sim.tick(dt); }
    skip(t) { this.sim.time = t; }
    get time() { return this.sim.time; }
    get isIdle() { return this.sim.isIdle; }
    get pending() { return this.sim.orders.length; }
    get log() { return this.sim.log; }
    use() { return { vehicle: sum(this.sim.trucks, 'busy') / this.sim.trucks.length, blocked: 0, lift: null }; }
}
const sum = (a, k) => a.reduce((s, x) => s + x[k], 0);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const T95 = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093];
/** Nửa bề rộng khoảng tin cậy 95% của trung bình. */
export function ci95(a) {
    if (a.length < 2) return 0;
    const m = mean(a), sd = Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
    return (T95[a.length - 1] ?? 1.96) * sd / Math.sqrt(a.length);
}

/** cfg.blocks: [{ spec, access }], cfg.model: kho truyền thống đã prepareTrad, cfg.eq, cfg.stock: { shuttle: [...], trad } */
export function buildFleet(kind, cfg, seed) {
    const rnd = seeded(seed * 7 + (kind === 'trad' ? 3 : 5));
    return kind === 'trad'
        ? new ForkliftFleet(new ForkliftSim(cfg.model, { eq: cfg.eq, rnd, auto: false, stock: cfg.stock.trad }))
        : new ShuttleFleet(cfg.blocks.map((b, i) => new BlockSim(b.spec, b.access, { eq: cfg.eq, rnd, auto: false, stock: cfg.stock.shuttle[i] })));
}

/** Một lần chạy. Generator: cứ một đoạn lại nhường để giao diện không bị đứng. */
export function* runOnce(kind, cfg, rate, seed) {
    const W = cfg.warmup * 3600, END = W + cfg.hours * 3600;
    const orders = makeOrders(seed, rate, cfg.warmup + cfg.hours, cfg.inShare);
    const fleet = buildFleet(kind, cfg, seed);
    let next = 0, u0 = null, q0 = 0, n = 0;
    while (fleet.time < END) {
        if (u0 === null && fleet.time >= W) { u0 = fleet.use(); q0 = fleet.pending; }
        while (next < orders.length && orders[next].t0 <= fleet.time) fleet.push(orders[next++]);
        if (fleet.isIdle) { // không có việc: nhảy thẳng tới lệnh kế tiếp
            const t = Math.min(END, next < orders.length ? orders[next].t0 : END, u0 === null ? W : END);
            if (t > fleet.time + DT) { fleet.skip(t); continue; }
        }
        fleet.tick(DT);
        if (++n % 2000 === 0) yield;
    }
    u0 = u0 || fleet.use();
    const u1 = fleet.use(), T = END - W, log = fleet.log.filter((o) => o.done > W && o.done <= END), arrived = orders.filter((o) => o.t0 > W).length;
    const resp = log.map((o) => o.done - o.t0).sort((a, b) => a - b), q1 = fleet.pending;
    return {
        kind, rate, seed, arrived: arrived / cfg.hours, throughput: log.length / cfg.hours, wait: mean(log.map((o) => o.start - o.t0)), cycle: mean(log.map((o) => o.done - o.start)),
        p95: resp.length ? resp[Math.min(resp.length - 1, Math.floor(resp.length * 0.95))] : 0, queue: q1, growth: q1 - q0,
        vehicle: (u1.vehicle - u0.vehicle) / T, blocked: (u1.blocked - u0.blocked) / T, lift: u1.lift === null ? null : (u1.lift - u0.lift) / T, log
    };
}

const KEYS = ['arrived', 'throughput', 'wait', 'cycle', 'p95', 'queue', 'growth', 'vehicle', 'blocked', 'lift'];
export function summarize(runs) {
    const s = { kind: runs[0].kind, rate: runs[0].rate, reps: runs.length };
    for (const k of KEYS) { const v = runs.map((r) => r[k]); s[k] = v[0] === null ? null : mean(v); s[`${k}CI`] = v[0] === null ? null : ci95(v); }
    s.saturated = s.throughput < 0.95 * s.arrived && s.growth > 0;
    return s;
}

/**
 * plan: { normal, peak, step, reps, maxPoints }. Chạy hai mức thực tế rồi tăng dần tới khi cả hai kho bão hòa.
 * hooks: { progress(text, share), stopped() }
 */
export async function runExperiment(cfg, plan, hooks) {
    const rows = [], runs = [], done = { trad: 0, shuttle: 0 };
    const rates = [...new Set([plan.normal, plan.peak])].sort((a, b) => a - b).map((rate) => ({ rate, tag: rate === plan.normal ? 'Bình thường' : 'Cao điểm' }));
    for (let i = 0; i < plan.maxPoints; i++) {
        const p = rates[i] || { rate: rates[rates.length - 1].rate + plan.step * (i - rates.length + 1), tag: 'Tăng tải' };
        for (const kind of ['trad', 'shuttle']) {
            if (done[kind] >= 2) continue;            // đã bão hòa ở 2 mức liền: không cần chạy thêm
            const set = [];
            for (let r = 1; r <= plan.reps; r++) {
                hooks.progress(`${p.rate} lệnh/giờ, ${kind === 'trad' ? 'kho truyền thống' : 'kho shuttle'}, lần ${r}/${plan.reps}`, (i + (kind === 'trad' ? 0 : 0.5) + (r - 1) / plan.reps / 2) / plan.maxPoints);
                const g = runOnce(kind, cfg, p.rate, r);
                let q;
                do { const t = performance.now(); do q = g.next(); while (!q.done && performance.now() - t < 30); await new Promise((ok) => setTimeout(ok)); if (hooks.stopped()) return { rows, runs, stopped: true }; } while (!q.done);
                set.push(q.value);
            }
            const s = { ...summarize(set), tag: p.tag };
            rows.push(s); runs.push(...set);
            done[kind] = s.saturated ? done[kind] + 1 : 0;
        }
        hooks.partial?.(rows);
        if (i >= rates.length - 1 && done.trad >= 2 && done.shuttle >= 2) break;
    }
    return { rows, runs, stopped: false };
}
/** Năng lực tối đa: thông lượng lớn nhất đo được; reached = đã thực sự chạm ngưỡng bão hòa. */
export function peakOf(rows, kind) {
    const r = rows.filter((q) => q.kind === kind);
    return r.length ? { value: Math.max(...r.map((q) => q.throughput)), reached: r.some((q) => q.saturated) } : null;
}
