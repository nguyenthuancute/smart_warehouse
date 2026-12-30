// ============================================================================
// COST: bảng "Chi phí chuyển đổi" từ kho truyền thống sang kho shuttle sau khi tối ưu
//
// Số lượng lấy từ phương án đang mở trên web. Đơn giá là giá tham khảo, người dùng sửa được.
//  - Khoản có link: lấy khoảng giá công khai (xem tháng 12/2026), chưa gồm VAT.
//  - Khoản "tạm đặt": chưa tìm được giá công khai, phải thay bằng báo giá thật.
// Mã nhóm theo bài báo: CAPEX = Cr + Ce + Cs + Ci + Co, vốn tăng thêm I0 = CAPEX - L0.
// ============================================================================
import { findAccess, storeRows, rackRect, pathLength, computeKpis, computeKpisFromOriginal } from './layout-io.js';
import { makeXlsx } from './xlsx.js';

const M = 1e6, GATE_MIN = 2.6; // bề rộng cửa tối thiểu cho hai băng tải (m)
export const GROUPS = { remove: 'Tháo bỏ', fix: 'Sửa kho', buy: 'Mua và lắp mới', other: 'Chi phí khác', sell: 'Bán lại (thu về)' };
export const CODES = { Cr: 'Kệ và đường ray', Ce: 'Thiết bị', Cs: 'Phần mềm', Ci: 'Cải tạo và tích hợp', Co: 'Lắp đặt, chạy thử, đào tạo, chi khác', L0: 'Thu từ bán thiết bị cũ' };

const TFV = ['Trang TFV: xe reach truck cũ 1,5 tấn bán lẻ 60–270 triệu; nơi thu mua thường trả thấp hơn', 'https://tfv.vn/xe-nang-cu/xe-nang-reach-truck'];
const NAVA = ['Navavina 2026: kệ Radio Shuttle 3,5–6 triệu/vị trí, chưa gồm VAT, vận chuyển, lắp đặt', 'https://navavina.com.vn/bao-gia-ke-kho-hang-2026/'];
const CHINA = ['Made-in-China: 22.000–30.000 USD/xe, tỷ giá 26.150; chưa gồm cước biển và thuế nhập khẩu', 'https://shcalin.en.made-in-china.com/product/cnBrljqoCDpI/China-Advanced-4-Way-Direction-Pallet-Shuttle-for-Automatic-Racking-System-Four-Way-Shuttle-Asrs-System.html'];
const VINA = (t) => [`Vinatech: ${t}; đọc từ kết quả tìm kiếm, trang hiện không còn bảng giá nên cần hỏi lại`, 'https://vinatechgroup.vn/robot-shuttle'];
const CONV = ['IndiaMART 60.000 INR/m và Maden 2.500–2.900 USD cho đoạn 1,5 m, đã quy đổi', 'https://m.indiamart.com/impcat/pallet-conveyors.html'];
const KTD = (t) => [`khotudong.com.vn: ${t}`, 'https://khotudong.com.vn/gia-lap-dat-nha-kho-thong-minh/'];

/**
 * [mã, nhóm việc, nhóm trong bài, tên khoản, việc phải làm, đơn vị, giá thấp, giá dùng, giá cao, nguồn]
 * Giá tính bằng đồng. of: khoản tính theo % của 'equip' (kệ + thiết bị mua mới) hoặc 'all' (mọi khoản chi đứng trước).
 */
const ITEMS = [
    ['demolish', 'remove', 'Ci', 'Tháo kệ cũ', 'Dỡ hàng, tháo toàn bộ kệ đang dùng', 'vị trí pallet', 0.06 * M, 0.12 * M, 0.2 * M],
    ['floor', 'fix', 'Ci', 'Xử lý nền dưới kệ mới', 'Kiểm tra sức chịu tải, mài phẳng, gia cố chỗ yếu', 'm²', 0.2 * M, 0.35 * M, 0.6 * M],
    ['gateNew', 'fix', 'Ci', 'Mở cửa hàng mới', 'Cắt tường, lắp cửa cuốn tại vị trí đề xuất', 'cửa', 50 * M, 90 * M, 150 * M],
    ['gateWide', 'fix', 'Ci', 'Mở rộng cửa hiện có', 'Mở lên ít nhất 2,6 m để đủ hai băng tải', 'cửa', 20 * M, 40 * M, 70 * M],
    ['power', 'fix', 'Ci', 'Điện và mạng', 'Tủ điện, đường cấp điện cho thang và băng tải, sóng Wi-Fi cho shuttle', 'gói', 60 * M, 120 * M, 250 * M],
    ['fire', 'fix', 'Ci', 'Chữa cháy', 'Chỉnh đầu phun theo kệ mới, làm lại hồ sơ thẩm duyệt', 'm²', 0.25 * M, 0.45 * M, 0.7 * M],
    ['rack', 'buy', 'Cr', 'Kệ shuttle và đường ray', 'Mua kệ mới theo phương án tối ưu', 'vị trí pallet', 3.5 * M, 4.75 * M, 6 * M, NAVA],
    ['shuttle', 'buy', 'Ce', 'Xe shuttle 4 chiều', 'Mua xe chạy trong kệ', 'xe', 575 * M, 655 * M, 785 * M, CHINA],
    ['lift', 'buy', 'Ce', 'Thang nâng', 'Một thang nhập, một thang xuất cho mỗi cụm kệ', 'thang', 200 * M, 350 * M, 500 * M, VINA('thang nâng 200–500 triệu')],
    ['conveyor', 'buy', 'Ce', 'Băng tải', 'Nối thang nâng với cửa hàng', 'm', 18 * M, 35 * M, 50 * M, CONV],
    ['scan', 'buy', 'Ce', 'Trạm cân và quét mã', 'Kiểm tra pallet trước khi lên thang', 'trạm', 60 * M, 120 * M, 200 * M],
    ['soft', 'buy', 'Cs', 'Phần mềm quản lý và điều khiển kho', 'Cài WMS và WCS, nối với hệ thống đang dùng', 'gói', 300 * M, 600 * M, 2000 * M, VINA('WMS/WCS 300 triệu – 2 tỷ')],
    ['design', 'other', 'Co', 'Thiết kế và quản lý dự án', 'Khảo sát, vẽ thiết kế, giám sát thi công', 'gói', 70 * M, 200 * M, 450 * M, KTD('thiết kế 20–150 triệu, quản lý dự án 50–300 triệu')],
    ['install', 'other', 'Co', 'Vận chuyển, lắp đặt, chạy thử', 'Tính theo % tiền mua kệ và thiết bị', '%', 0.08, 0.12, 0.15, null, 'equip'],
    ['train', 'other', 'Co', 'Đào tạo nhân viên', 'Hướng dẫn vận hành và xử lý sự cố', 'gói', 15 * M, 40 * M, 80 * M, KTD('đào tạo 15–80 triệu')],
    ['spare', 'other', 'Co', 'Dự phòng phát sinh', 'Tính theo % tổng các khoản chi ở trên', '%', 0.05, 0.1, 0.15, null, 'all'],
    ['sellRack', 'sell', 'L0', 'Bán kệ cũ', 'Thanh lý kệ đã tháo', 'vị trí pallet', 0.15 * M, 0.3 * M, 0.45 * M],
    ['sellFork', 'sell', 'L0', 'Bán xe nâng dư', 'Giữ 1 xe ở cửa để xếp dỡ xe tải, bán số còn lại', 'xe', 40 * M, 80 * M, 140 * M, TFV]
].map(([key, group, code, name, job, unit, lo, mid, hi, src, of]) => ({ key, group, code, name, job, unit, lo, mid, hi, src: src || null, of: of || null }));

/** Đếm số lượng từng khoản từ phương án đang mở. */
export function costQuantities(state, trad, eq) {
    const blocks = state.racks.filter((r) => r.type === 'shuttle'), gate = state.gate, known = !!state.original?.length;
    const kpi = known ? computeKpisFromOriginal(state, trad) : computeKpis(state.racks, trad);
    const access = blocks.map((r) => findAccess(r, state.racks, state.room, gate)), area = (r) => { const q = rackRect(r); return (q.x1 - q.x0) * (q.z1 - q.z0); };
    const round1 = (v) => Math.round(v * 10) / 10, footprint = round1(blocks.reduce((s, r) => s + area(r), 0));
    const positions = blocks.reduce((s, r) => s + r.cols * storeRows(r) * r.tiers, 0), trucks = eq.fkCount;
    const cargo = (state.doors || []).filter((d) => d.kind === 'cargo').length;
    return {
        qty: {
            demolish: kpi.trad.cap, sellRack: kpi.trad.cap, floor: footprint, fire: footprint, power: 1,
            gateNew: gate?.proposed ? 1 : 0, gateWide: gate && !gate.proposed && gate.width < GATE_MIN ? 1 : 0,
            rack: positions, shuttle: blocks.reduce((s, r) => s + r.shuttles, 0), lift: blocks.length * 2, scan: blocks.length,
            conveyor: round1(access.reduce((s, a) => s + pathLength(a.paths.in) + pathLength(a.paths.out), 0)),
            soft: 1, design: 1, install: 1, train: 1, spare: 1, sellFork: Math.max(0, trucks - 1)
        },
        info: { oldCap: kpi.trad.cap, newCap: positions, known, trucks, otherDoors: Math.max(0, cargo - (gate && !gate.proposed ? 1 : 0)) }
    };
}

/**
 * Tính bảng chi phí. prices: { mã: giá người dùng nhập (đồng, hoặc tỷ lệ với khoản %) }
 * Trả về từng khoản với thành tiền ở ba mức (thấp, dùng, cao) và các tổng.
 */
export function buildCost(qty, prices = {}) {
    const rows = [];
    for (const it of ITEMS) {
        if (!(qty[it.key] > 0)) continue;
        const own = Number.isFinite(prices[it.key]) && prices[it.key] >= 0, p = own ? [prices[it.key], prices[it.key], prices[it.key]] : [it.lo, it.mid, it.hi];
        const base = (k) => (it.of === 'equip' ? rows.filter((r) => r.code === 'Cr' || r.code === 'Ce') : rows).reduce((s, r) => s + r.amount[k], 0);
        rows.push({ ...it, own, qty: it.of ? null : qty[it.key], price: p[1], amount: p.map((v, k) => v * (it.of ? base(k) : qty[it.key])) });
    }
    const sum = (list) => [0, 1, 2].map((k) => list.reduce((s, r) => s + r.amount[k], 0));
    const capex = sum(rows.filter((r) => r.group !== 'sell')), back = sum(rows.filter((r) => r.group === 'sell'));
    // Trường hợp rẻ nhất: chi ít nhất và bán lại được giá nhất
    return { rows, capex, back, net: [capex[0] - back[2], capex[1] - back[1], capex[2] - back[0]], guess: rows.filter((r) => !r.own && !r.src).length };
}

/** Các trang tính Excel. Thành tiền và tổng là công thức, sửa đơn giá trong Excel thì tổng tự tính lại. */
export function costSheets(cost, info, room) {
    const at = 5, rows = cost.rows, line = (i) => at + i, R = (i) => `H${line(i)}`;
    const idx = (f) => rows.map((r, i) => (f(r) ? i : -1)).filter((i) => i >= 0), cells = (list) => list.map(R).join('+') || '0';
    const status = (r) => (r.own ? 'Bạn nhập' : r.src ? 'Giá tham khảo' : 'Tạm đặt, cần thay');
    const body = rows.map((r, i) => {
        const base = r.of === 'equip' ? idx((q) => q.code === 'Cr' || q.code === 'Ce') : idx(() => true).filter((k) => k < i);
        return [i + 1, GROUPS[r.group], r.name, r.job, r.of ? '' : r.qty, r.unit, { v: r.price, s: r.of ? 'pct' : 'int' }, { f: r.of ? `G${line(i)}*(${cells(base)})` : `E${line(i)}*G${line(i)}`, v: r.amount[1], s: 'int' }, r.code, status(r)];
    });
    const end = line(rows.length), total = (label, f, v) => ['', '', { v: label, s: 'bold' }, '', '', '', '', { f, v, s: 'boldInt' }];
    const pay = idx((r) => r.group !== 'sell'), sell = idx((r) => r.group === 'sell');
    const top = end + 1, codes = Object.keys(CODES).filter((c) => rows.some((r) => r.code === c));
    const plan = [
        ['Chi phí chuyển đổi từ kho truyền thống sang kho 4-way shuttle'],
        [`Kho ${fmt(room.length, 2)} × ${fmt(room.width, 2)} m, từ ${fmt(info.oldCap)} lên ${fmt(info.newCap)} vị trí pallet. Đơn vị: đồng, chưa gồm VAT.`],
        [],
        ['STT', 'Nhóm việc', 'Khoản', 'Việc phải làm', 'Số lượng', 'Đơn vị', 'Đơn giá', 'Thành tiền', 'Mã trong bài', 'Giá này là'],
        ...body, [],
        total('Tổng tiền cần chi (CAPEX)', cells(pay), cost.capex[1]),
        total('Thu từ bán thiết bị cũ (L0)', cells(sell), cost.back[1]),
        total('Còn phải bỏ ra (I0 = CAPEX - L0)', `H${top}-H${top + 1}`, cost.net[1]),
        [],
        ['', '', { v: 'Khoảng dao động của số tiền phải bỏ ra', s: 'bold' }],
        ['', '', 'Thấp nhất', '', '', '', '', { v: cost.net[0], s: 'int' }], ['', '', 'Cao nhất', '', '', '', '', { v: cost.net[2], s: 'int' }],
        ['', '', 'Hai số này tính lúc tải file, không tự đổi khi sửa đơn giá.'],
        [],
        ['', '', { v: 'Cộng theo mã trong bài', s: 'bold' }],
        ...codes.map((c) => ['', '', `${c}: ${CODES[c]}`, '', '', '', '', { f: `SUMIF(I${at}:I${end - 1},"${c}",H${at}:H${end - 1})`, v: rows.filter((r) => r.code === c).reduce((s, r) => s + r.amount[1], 0), s: 'int' }])
    ];
    const num = (r, v) => ({ v, s: r.of ? 'pct' : 'int' });
    const source = [['Khoản', 'Đơn vị', 'Giá thấp', 'Giá đang dùng', 'Giá cao', 'Trạng thái', 'Nguồn', 'Link'],
        ...rows.map((r) => [r.name, r.unit, num(r, r.lo), num(r, r.price), num(r, r.hi), status(r), r.src ? r.src[0] : 'Chưa có nguồn. Cần báo giá của nhà cung cấp hoặc nhà thầu.', r.src ? r.src[1] : ''])];
    const extra = [['Nội dung', 'Giá trị'], ['Vị trí pallet kho cũ', info.oldCap], ['Cách tính kho cũ', info.known ? 'Từ các dãy kệ đọc trên bản vẽ' : 'Bản vẽ chưa có kệ cũ, lấy theo kho truyền thống dùng để so sánh'],
        ['Vị trí pallet kho shuttle', info.newCap], ['Số xe nâng hiện có', info.trucks], ['Giữ nguyên', keepText(info)], ['Chưa tính', MISSING]];
    return [{ name: 'Chi phi chuyen doi', head: 4, rows: plan, widths: [6, 18, 36, 48, 11, 14, 16, 18, 13, 20] }, { name: 'Nguon gia', head: 1, rows: source, widths: [36, 14, 16, 16, 16, 20, 80, 60] }, { name: 'Thong tin kho', head: 1, rows: extra, widths: [28, 110] }];
}

const MISSING = 'VAT, cước biển và thuế nhập khẩu shuttle, doanh thu mất trong lúc dừng kho để thi công, tiền thuê chỗ gửi hàng tạm.';
const keepText = (info) => `nhà kho, mái và tường; 1 xe nâng ở cửa để xếp dỡ xe tải; pallet và hàng hóa${info.otherDoors ? `; ${info.otherDoors} cửa hàng còn lại` : ''}.`;

// ---------------------------------------------------------------- bảng popup ---
const $ = (id) => document.getElementById(id);
const fmt = (v, d = 0) => v.toLocaleString('vi-VN', { maximumFractionDigits: d });
const money = (v) => (Math.abs(v) >= 1e9 ? `${fmt(v / 1e9, 2)} tỷ` : `${fmt(v / M)} triệu`);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };

/** app: { state(), trad(), eq, prices, savePrices() } */
export function initCost(app) {
    const box = $('cost');
    let cost = null, info = null;

    function draw() {
        const c = costQuantities(app.state(), app.trad(), app.eq);
        info = c.info; cost = buildCost(c.qty, app.prices);
        $('cost-pay').textContent = `${money(cost.capex[1])} đồng`;
        $('cost-back').textContent = `${money(cost.back[1])} đồng`;
        $('cost-net').textContent = `${money(cost.net[1])} đồng`;
        $('cost-range').textContent = `Có thể từ ${money(cost.net[0])} đến ${money(cost.net[2])} đồng.`;
        const more = info.newCap - info.oldCap;
        $('cost-per').textContent = `Kho tăng từ ${fmt(info.oldCap)} lên ${fmt(info.newCap)} vị trí pallet${more > 0 ? `, tức khoảng ${money(cost.net[1] / more)} đồng cho mỗi vị trí tăng thêm` : ''}.`;
        $('cost-warn').textContent = [
            cost.guess ? `${cost.guess}/${cost.rows.length} khoản đang dùng giá tạm đặt. Hãy thay bằng báo giá thật trước khi đưa vào bài.` : '',
            info.known ? '' : 'Bản vẽ chưa có kệ cũ, nên số kệ phải tháo lấy theo kho truyền thống dùng để so sánh.'
        ].filter(Boolean).join(' ');
        $('cost-keep').textContent = `Giữ nguyên: ${keepText(info)}`;
        $('cost-missing').textContent = `Chưa tính: ${MISSING}`;
        const body = $('cost-rows'); body.replaceChildren();
        let group = null;
        for (const r of cost.rows) {
            if (r.group !== group) {
                group = r.group;
                const tr = el('tr', undefined, 'group'), th = el('th', GROUPS[group]), sum = el('td', fmt(cost.rows.filter((q) => q.group === group).reduce((s, q) => s + q.amount[1], 0) / M), 'num');
                th.colSpan = 3; th.scope = 'rowgroup'; tr.append(th, sum, el('td')); body.append(tr);
            }
            const tr = el('tr'), name = el('td', r.name), price = el('td', undefined, 'num'), input = el('input'), src = el('td', undefined, 'src'), k = r.of ? 0.01 : M;
            name.append(el('small', r.job));
            Object.assign(input, { type: 'number', min: 0, step: 'any', value: +(r.price / k).toFixed(4), id: `cost-${r.key}` });
            input.setAttribute('aria-label', `Đơn giá: ${r.name}`);
            input.addEventListener('change', () => {
                const v = parseFloat(input.value);
                if (Number.isFinite(v) && v >= 0) app.prices[r.key] = v * k; else delete app.prices[r.key]; // xóa trống: về giá ban đầu
                app.savePrices();
                setTimeout(() => { const at = document.activeElement?.id; draw(); if (at) ($(at) || $(`cost-${r.key}`)).focus(); }); // vẽ lại bảng nhưng không làm mất vị trí con trỏ
            });
            price.append(input, el('small', r.of ? '%' : `triệu/${r.unit}`));
            if (r.own) src.textContent = 'Bạn nhập';
            else if (r.src) { const a = el('a', new URL(r.src[1]).hostname.replace(/^www\.|^m\./, '')); Object.assign(a, { id: `cost-src-${r.key}`, href: r.src[1], target: '_blank', rel: 'noopener', title: r.src[0] }); src.append(a); } else src.append(el('span', 'Tạm đặt, cần thay', 'guess'));
            tr.append(name, el('td', r.of ? '–' : `${fmt(r.qty, 1)} ${r.unit}`), price, el('td', fmt(r.amount[1] / M), 'num'), src);
            body.append(tr);
        }
    }

    $('btn-cost').onclick = () => { draw(); box.showModal(); box.querySelector('.cost-body').scrollTop = 0; };
    $('cost-close').onclick = () => box.close();
    box.addEventListener('click', (e) => { if (e.target === box) box.close(); }); // bấm ra ngoài để đóng
    $('cost-reset').onclick = () => { for (const k of Object.keys(app.prices)) delete app.prices[k]; app.savePrices(); draw(); };
    $('cost-xlsx').onclick = () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(makeXlsx(costSheets(cost, info, app.state().room)));
        a.download = 'chi-phi-chuyen-doi-kho.xlsx';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    };
}

/** Lọc đơn giá đã lưu trong trình duyệt. */
export const readPrices = (o) => Object.fromEntries(ITEMS.filter((i) => Number.isFinite(o?.[i.key]) && o[i.key] >= 0).map((i) => [i.key, o[i.key]]));
