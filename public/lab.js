// ============================================================================
// LAB: màn hình "Thí nghiệm so sánh" - nhập kịch bản và thông số thiết bị, chạy, xem biểu đồ, xuất Excel
// ============================================================================
import { EQUIPMENT, readEquipment, defaultEquipment } from './equipment.js';
import { findAccess, storeRows } from './layout-io.js';
import { tradModel, prepareTrad } from './forklift.js';
import { runExperiment, peakOf } from './experiment.js';
import { makeXlsx } from './xlsx.js';

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 0) => v.toLocaleString('vi-VN', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const NAME = { trad: 'Kho truyền thống', shuttle: 'Kho shuttle' }, INK = { trad: 'var(--c-trad)', shuttle: 'var(--c-shuttle)' };
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const secs = (s) => (s < 90 ? `${fmt(s)} giây` : `${fmt(s / 60, 1)} phút`);

// ---------------------------------------------------------------- biểu đồ ---
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attr, text) => { const e = document.createElementNS(NS, tag); for (const k in attr) e.setAttribute(k, attr[k]); if (text !== undefined) e.textContent = text; return e; };
function niceStep(max, n = 5) { const raw = max / n, p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw); }

/** Biểu đồ đường: x = nhu cầu, mỗi kho một đường; điểm rỗng = đã bão hòa. */
function lineChart(box, rows, { value, unit, ideal, digits = 0 }) {
    const W = 560, H = 270, L = 46, R = 122, T = 14, B = 40;
    const xs = [...new Set(rows.map((r) => r.rate))], xmax = Math.max(...xs) * 1.02, ymax0 = Math.max(1, ...rows.map(value)), st = niceStep(ymax0 * 1.05), ymax = Math.ceil(ymax0 * 1.05 / st) * st;
    const X = (v) => L + v / xmax * (W - L - R), Y = (v) => T + (1 - Math.min(v, ymax) / ymax) * (H - T - B);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', class: 'lab-chart' });
    for (let v = 0; v <= ymax + 1e-9; v += st) { s.append(svg('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: 'grid' }), svg('text', { x: L - 8, y: Y(v) + 4, class: 'tick', 'text-anchor': 'end' }, fmt(v, 1))); }
    const sx = niceStep(xmax, 6);
    for (let v = 0; v <= xmax; v += sx) s.append(svg('text', { x: X(v), y: H - B + 18, class: 'tick', 'text-anchor': 'middle' }, fmt(v)));
    s.append(svg('text', { x: L + (W - L - R) / 2, y: H - 4, class: 'tick', 'text-anchor': 'middle' }, 'Nhu cầu (lệnh/giờ)'));
    if (ideal) { const m = Math.min(xmax, ymax); s.append(svg('line', { x1: X(0), y1: Y(0), x2: X(m), y2: Y(m), class: 'ideal' }), svg('text', { x: X(m) - 6, y: Y(m) + 12, class: 'tick', 'text-anchor': 'end' }, 'Đáp ứng đủ')); }
    const ends = [];
    for (const kind of ['trad', 'shuttle']) {
        const pts = rows.filter((r) => r.kind === kind).sort((a, b) => a.rate - b.rate);
        if (!pts.length) continue;
        s.append(svg('path', { d: pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.rate).toFixed(1)} ${Y(value(p)).toFixed(1)}`).join(''), class: 'line', stroke: INK[kind] }));
        for (const p of pts) s.append(svg('circle', { cx: X(p.rate), cy: Y(value(p)), r: 4.5, stroke: p.saturated ? INK[kind] : 'var(--lab-surface)', 'stroke-width': 2, fill: p.saturated ? 'var(--lab-surface)' : INK[kind] }));
        const e = pts[pts.length - 1];
        ends.push({ kind, x: X(e.rate), y: Y(value(e)), text: `${fmt(value(e), digits)} ${unit}` });
    }
    if (ends.length === 2 && Math.abs(ends[0].y - ends[1].y) < 32) { const [a, b] = ends[0].y < ends[1].y ? ends : [ends[1], ends[0]], c = (a.y + b.y) / 2; a.ly = c - 17; b.ly = c + 17; }
    for (const e of ends) {
        const y = Math.max(T + 8, Math.min(H - B - 12, e.ly ?? e.y)), x = W - R + 14;
        s.append(svg('line', { x1: e.x + 6, y1: e.y, x2: x - 4, y2: y, stroke: INK[e.kind], class: 'lead' }), svg('text', { x, y, class: 'end-name' }, NAME[e.kind]), svg('text', { x, y: y + 14, class: 'tick' }, e.text));
    }
    const cross = svg('line', { y1: T, y2: H - B, class: 'cross', visibility: 'hidden' }), hit = svg('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'transparent' });
    s.append(cross, hit);
    const tip = el('div', '', 'lab-tip'); tip.hidden = true;
    const move = (ev) => {
        const b = s.getBoundingClientRect(), px = (ev.clientX - b.left) / b.width * W, rate = xs.reduce((a, q) => (Math.abs(X(q) - px) < Math.abs(X(a) - px) ? q : a));
        cross.setAttribute('x1', X(rate)); cross.setAttribute('x2', X(rate)); cross.setAttribute('visibility', 'visible');
        tip.replaceChildren(el('b', `${fmt(rate)} lệnh/giờ`), ...rows.filter((r) => r.rate === rate).map((r) => { const d = el('div', `${NAME[r.kind]}: ${fmt(value(r), Math.max(1, digits))} ${unit}${r.saturated ? ' (quá tải)' : ''}`); d.style.setProperty('--k', INK[r.kind]); return d; }));
        tip.hidden = false;
        tip.style.left = `${Math.min(X(rate) / W * b.width + 10, b.width - 200)}px`; tip.style.top = '8px';
    };
    hit.addEventListener('pointermove', move);
    s.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
    box.replaceChildren(s, tip);
}

// ---------------------------------------------------------------- màn hình ---
/** app: { state(), trad(), eq, setEquipment(eq) } */
export function initLab(app) {
    let result = null, running = false, stop = false;
    const eqBox = $('lab-eq');
    const fillEq = () => {
        eqBox.replaceChildren(...EQUIPMENT.map((g) => {
            const d = el('fieldset'); d.append(el('legend', g.group));
            for (const [k, label, def, lo, hi, src] of g.items) {
                const l = el('label'), t = el('span', label), n = el('small', src === 'tạm đặt' ? 'tạm đặt, cần thay' : src, src === 'tạm đặt' ? 'guess' : ''), i = el('input');
                Object.assign(i, { type: 'number', min: lo, max: hi, step: 'any', value: app.eq[k], id: `eq-${k}` });
                i.addEventListener('change', () => { app.setEquipment(readEquipment({ ...app.eq, [k]: parseFloat(i.value) })); i.value = app.eq[k]; n.textContent = app.eq[k] === def ? (src === 'tạm đặt' ? 'tạm đặt, cần thay' : src) : 'bạn nhập'; n.className = app.eq[k] === def && src === 'tạm đặt' ? 'guess' : ''; stale(); });
                if (app.eq[k] !== def) { n.textContent = 'bạn nhập'; n.className = ''; }
                t.append(n); l.append(t, i); d.append(l);
            }
            return d;
        }));
    };
    const note = (text, kind = '') => { $('lab-note').textContent = text; $('lab-note').className = `status-msg ${kind}`; };
    const stale = () => { if (result && !running) note('Thông số đã đổi. Bấm Chạy thí nghiệm để tính lại.', 'warn'); };
    const num = (id, lo, hi, int) => { const v = parseFloat($(id).value), n = Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo)); $(id).value = int ? Math.round(n) : n; return +$(id).value; };
    ['lab-normal', 'lab-peak', 'lab-step', 'lab-hours', 'lab-reps', 'lab-fill', 'lab-stock'].forEach((id) => $(id).addEventListener('change', stale));
    $('lab-eq-reset').onclick = () => { app.setEquipment(defaultEquipment()); fillEq(); stale(); };

    function open() { fillEq(); $('lab').hidden = false; describe(); $('lab-run').focus(); }
    function close() { stop = true; $('lab').hidden = true; }
    $('btn-lab').onclick = open;
    $('lab-close').onclick = close;
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('lab').hidden) close(); });

    /** Gom cấu hình hiện tại của kho thành đầu vào thí nghiệm. */
    function setup() {
        const state = app.state(), trad = app.trad(), blocks = state.racks.filter((r) => r.type === 'shuttle');
        if (!blocks.length) throw new Error('Kho chưa có cụm kệ shuttle nào.');
        const access = blocks.map((r) => findAccess(r, state.racks, state.room, state.gate));
        if (access.some((a) => !a.ok)) throw new Error('Có cụm shuttle chưa đủ chỗ cho thang nâng. Hãy dời kệ rồi chạy lại.');
        const model = prepareTrad(tradModel(state, trad));
        if (!model.reach) throw new Error('Xe nâng không vào được kệ nào của kho truyền thống. Hãy tăng bề rộng lối đi hoặc kiểm tra kích thước kho.');
        const caps = blocks.map((r) => r.cols * storeRows(r) * r.tiers), capS = caps.reduce((a, b) => a + b, 0), capT = model.reach * model.tiers;
        const fill = num('lab-fill', 5, 95) / 100, same = $('lab-stock').value === 'same';
        const total = Math.round(same ? Math.min(capT, capS) * fill : capS * fill);
        return {
            cfg: { blocks: blocks.map((r, i) => ({ spec: { ...r }, access: access[i] })), model, eq: { ...app.eq }, inShare: 0.5, warmup: 0.5, hours: num('lab-hours', 0.5, 24), stock: { trad: Math.round(same ? total : capT * fill), shuttle: caps.map((c) => Math.round(total * c / capS)) } },
            info: { capS, capT, missed: model.cells.length - model.reach, cars: blocks.reduce((s, r) => s + r.shuttles, 0), lifts: blocks.length * 2, trucks: app.eq.fkCount }
        };
    }
    function describe() {
        try {
            const { info, cfg } = setup();
            $('lab-setup').textContent = `Kho truyền thống: ${fmt(info.capT)} vị trí, ${info.trucks} xe nâng, tồn đầu ${fmt(cfg.stock.trad)} pallet. Kho shuttle: ${fmt(info.capS)} vị trí, ${info.cars} shuttle, ${info.lifts} thang nâng, tồn đầu ${fmt(cfg.stock.shuttle.reduce((a, b) => a + b, 0))} pallet.${info.missed ? ` Có ${info.missed} vị trí xe nâng không vào được nên không tính.` : ''}`;
            $('lab-setup').className = 'hint';
        } catch (e) { $('lab-setup').textContent = e.message; $('lab-setup').className = 'status-msg error'; }
    }
    ['lab-fill', 'lab-stock'].forEach((id) => $(id).addEventListener('change', describe));
    eqBox.addEventListener('change', describe);

    $('lab-run').onclick = async () => {
        if (running) { stop = true; return; }
        let s;
        try { s = setup(); } catch (e) { note(e.message, 'error'); return; }
        const normal = num('lab-normal', 1, 2000), peak = Math.max(normal, num('lab-peak', 1, 2000)), plan = { normal, peak, step: num('lab-step', 1, 500), reps: num('lab-reps', 1, 20, true), maxPoints: 14 };
        $('lab-peak').value = peak;
        running = true; stop = false; result = null;
        $('lab-run').textContent = 'Dừng'; $('lab-xlsx').disabled = true; $('lab-bar').hidden = false;
        try {
            const r = await runExperiment(s.cfg, plan, {
                progress: (t, k) => { note(`Đang chạy ${t}`, 'busy'); $('lab-bar').value = Math.min(1, k); },
                partial: (rows) => draw(rows, s), stopped: () => stop
            });
            if (r.rows.length) { result = { ...r, plan, ...s }; draw(r.rows, s); $('lab-xlsx').disabled = false; }
            note(r.stopped ? 'Đã dừng giữa chừng. Kết quả dưới đây chưa đầy đủ.' : `Đã chạy xong ${r.runs.length} lượt, mỗi lượt ${fmt(s.cfg.hours, 1)} giờ kho.`, r.stopped ? 'warn' : '');
        } catch (e) { note(`Không chạy được: ${e.message}`, 'error'); } finally { running = false; $('lab-run').textContent = 'Chạy thí nghiệm'; $('lab-bar').hidden = true; }
    };

    function draw(rows, { info }) {
        if (!rows.length) return;
        $('lab-empty').hidden = true; $('lab-out').hidden = false;
        lineChart($('lab-thr'), rows, { value: (r) => r.throughput, unit: 'pallet/giờ', ideal: true });
        lineChart($('lab-wait'), rows, { value: (r) => r.wait / 60, unit: 'phút', digits: 1 });
        const t = peakOf(rows, 'trad'), q = peakOf(rows, 'shuttle');
        if (t && q) {
            const say = (p) => `${p.reached ? '' : 'ít nhất '}${fmt(p.value)} pallet/giờ`, gap = q.value / t.value - 1, both = t.reached && q.reached;
            $('lab-say').textContent = `Kho truyền thống xử lý tối đa ${say(t)}, kho shuttle ${say(q)}${both ? `, ${Math.abs(gap) < 0.05 ? 'gần như ngang nhau' : `shuttle ${gap > 0 ? 'cao hơn' : 'thấp hơn'} ${fmt(Math.abs(gap) * 100)}%`}` : ''}.`;
            $('lab-per').textContent = `Tính trên mỗi xe: ${fmt(t.value / info.trucks)} pallet/giờ cho một xe nâng, ${fmt(q.value / info.cars)} pallet/giờ cho một shuttle. Vinatech công bố 12–15 lượt/giờ với xe nâng và 30–40 với shuttle.${t.value / info.trucks > 15 || q.value / info.cars > 40 ? ' Thông số đang dùng cho kết quả cao hơn mức này, cần chỉnh lại bằng số đo thực tế.' : ''}`;
        }
        const body = $('lab-rows');
        body.replaceChildren(...rows.map((r) => {
            const tr = el('tr'), ci = (k, d = 0, m = 1) => `${fmt(r[k] * m, d)}${r.reps > 1 ? ` ± ${fmt(r[`${k}CI`] * m, d)}` : ''}`, name = el('td', NAME[r.kind]);
            name.style.setProperty('--k', INK[r.kind]); name.className = 'who';
            tr.append(el('td', `${fmt(r.rate)} (${r.tag.toLowerCase()})`), name, el('td', ci('throughput', 1)), el('td', secs(r.cycle)), el('td', secs(r.wait)), el('td', secs(r.p95)), el('td', `${fmt(r.vehicle * 100)}%`), el('td', r.lift === null ? '–' : `${fmt(r.lift * 100)}%`), el('td', r.saturated ? 'Quá tải' : 'Đáp ứng đủ', r.saturated ? 'over' : ''));
            return tr;
        }));
    }

    $('lab-xlsx').onclick = () => {
        if (!result) return;
        const { rows, runs, cfg, plan, info } = result, r2 = (v) => (v === null ? '' : Math.round(v * 100) / 100), yes = (b) => (b ? 'Có' : 'Không');
        const sum = [['Mức nhu cầu', 'Nhu cầu đặt (lệnh/giờ)', 'Kho', 'Số lần lặp', 'Nhu cầu thực đến (lệnh/giờ)', 'Thông lượng (pallet/giờ)', '± KTC 95%', 'Chu kỳ TB (giây)', '± KTC 95%', 'Chờ TB (giây)', '± KTC 95%', 'P95 tổng thời gian (giây)', 'Mức sử dụng xe (%)', 'Xe đứng chờ thang (%)', 'Mức sử dụng thang (%)', 'Lệnh chờ cuối kỳ', 'Bão hòa'],
            ...rows.map((r) => [r.tag, r.rate, NAME[r.kind], r.reps, r2(r.arrived), r2(r.throughput), r2(r.throughputCI), r2(r.cycle), r2(r.cycleCI), r2(r.wait), r2(r.waitCI), r2(r.p95), r2(r.vehicle * 100), r.lift === null ? '' : r2(r.blocked * 100), r.lift === null ? '' : r2(r.lift * 100), r2(r.queue), yes(r.saturated)])];
        const each = [['Nhu cầu đặt (lệnh/giờ)', 'Kho', 'Lần chạy (hạt giống)', 'Nhu cầu thực đến', 'Thông lượng', 'Chu kỳ TB (giây)', 'Chờ TB (giây)', 'P95 (giây)', 'Sử dụng xe (%)', 'Sử dụng thang (%)', 'Lệnh chờ cuối kỳ'],
            ...runs.map((r) => [r.rate, NAME[r.kind], r.seed, r2(r.arrived), r2(r.throughput), r2(r.cycle), r2(r.wait), r2(r.p95), r2(r.vehicle * 100), r.lift === null ? '' : r2(r.lift * 100), r.queue])];
        const logs = [['Kho', 'Mã lệnh', 'Loại', 'Lúc đến (giây)', 'Bắt đầu xử lý (giây)', 'Hoàn thành (giây)', 'Chờ (giây)', 'Chu kỳ (giây)'],
            ...runs.filter((r) => r.rate === plan.peak && r.seed === 1).flatMap((r) => [...r.log].sort((a, b) => a.id - b.id).map((o) => [NAME[r.kind], o.id, o.type === 'in' ? 'Nhập' : 'Xuất', r2(o.t0), r2(o.start), r2(o.done), r2(o.start - o.t0), r2(o.done - o.start)]))];
        const par = [['Thông số', 'Giá trị', 'Nguồn'],
            ['Vị trí pallet kho truyền thống', info.capT, 'cấu hình trên web'], ['Vị trí pallet kho shuttle', info.capS, 'cấu hình trên web'], ['Số shuttle', info.cars, 'cấu hình trên web'], ['Số thang nâng', info.lifts, 'cấu hình trên web'],
            ['Tồn đầu kho truyền thống (pallet)', cfg.stock.trad, 'tính từ tỷ lệ lấp đầy'], ['Tồn đầu kho shuttle (pallet)', cfg.stock.shuttle.reduce((a, b) => a + b, 0), 'tính từ tỷ lệ lấp đầy'],
            ['Thời gian khởi động bỏ qua (giờ)', cfg.warmup, 'thiết lập thí nghiệm'], ['Thời gian đo mỗi lần (giờ)', cfg.hours, 'thiết lập thí nghiệm'], ['Tỷ lệ lệnh nhập', cfg.inShare, 'thiết lập thí nghiệm'], ['Kiểu lệnh đến', 'Poisson', 'thiết lập thí nghiệm'],
            ...EQUIPMENT.flatMap((g) => g.items.map(([k, label, def, , , src]) => [`${g.group}: ${label}`, cfg.eq[k], cfg.eq[k] === def ? src : 'người dùng nhập']))];
        const a = document.createElement('a');
        a.href = URL.createObjectURL(makeXlsx([
            { name: 'Tong hop', head: 1, rows: sum, widths: [14, 14, 18, 10, 16, 16, 10, 14, 10, 14, 10, 16, 14, 16, 16, 14, 10] }, { name: 'Tung lan chay', head: 1, rows: each, widths: each[0].map(() => 17) },
            { name: 'Nhat ky cao diem', head: 1, rows: logs, widths: logs[0].map(() => 19) }, { name: 'Thong so', head: 1, rows: par, widths: [46, 14, 34] }]));
        a.download = 'ket-qua-thi-nghiem-kho.xlsx';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    };
}
