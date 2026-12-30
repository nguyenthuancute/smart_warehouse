// ============================================================================
// SHUTTLE INFO: thẻ thông tin hiện ra khi bám theo một shuttle
//  - "Đang chạy": lấy trực tiếp từ mô phỏng (trạng thái, tốc độ, vị trí, hàng, quãng đường).
//  - "Catalogue": thông số của một mẫu xe thật, trùng với thông số mặc định trong equipment.js.
// Pin là số ước tính theo giờ chạy. Mô phỏng chưa cho xe dừng lại để sạc.
// ============================================================================
export const SHUTTLE_SPEC = {
    name: 'Craftsman, bản National Standard 1,5 tấn', url: 'https://www.craftsmanstorage.com/four-way-pallet-shuttle',
    hours: 8,          // catalogue ghi 8–10 giờ, lấy mức thấp
    rows: [
        ['Tải trọng', '1.500 kg'], ['Trọng lượng xe', '342 kg'], ['Dài × rộng × cao', '1.192 × 972 × 125 mm'],
        ['Tốc độ không tải / có tải', '1,6 / 1,2 m/s'], ['Gia tốc tối đa', '2 m/s²'], ['Đổi hướng 90°', '2,5 giây'], ['Nâng / hạ pallet', '1,5 giây'], ['Độ chính xác dừng', '±1 mm'],
        ['Loại pin', 'LiFePO4, 48 V / 45 Ah'], ['Thời gian chạy một lần sạc', '8–10 giờ'], ['Thời gian sạc đầy', '1,5 giờ'], ['Nhiệt độ làm việc', '-15 đến 45 °C']
    ]
};
const LOW = 0.2; // tới mức này coi như xe đã đi sạc đầy

/** Pin ước tính sau `run` giây chạy: mức pin 0–1, số giờ còn chạy trước khi phải sạc, số lần đã sạc. */
export function battery(run, hours = SHUTTLE_SPEC.hours) {
    const full = hours * 3600, cycle = full * (1 - LOW), used = run % cycle;
    return { level: 1 - used / full, left: (cycle - used) / 3600, charges: Math.floor(run / cycle) };
}

/** Vị trí của xe bằng chữ. Ô C-H cùng cách đánh số với dòng trạng thái. */
export function placeText(sim, s) {
    if (s.c === sim.liftCol) return `Tầng ${s.tier}, trong thang nâng`;
    if (s.c === sim.midCol) return `Tầng ${s.tier}, đầu kệ cạnh thang`;
    return `Tầng ${s.tier}, ô C${s.c + 1}-H${s.r + 1}`;
}

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 0) => v.toLocaleString('vi-VN', { minimumFractionDigits: d, maximumFractionDigits: d });

/** app: { stop() } */
export function initShuttleInfo(app) {
    const card = $('shuttle-info');
    $('si-spec').replaceChildren(...SHUTTLE_SPEC.rows.map(([k, v]) => {
        const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = k; dd.textContent = v; row.append(dt, dd);
        return row;
    }));
    Object.assign($('si-source'), { href: SHUTTLE_SPEC.url, textContent: SHUTTLE_SPEC.name });
    if (matchMedia('(max-width: 720px)').matches) $('si-more').open = false; // màn hình nhỏ: chừa chỗ nhìn xe
    $('si-close').onclick = () => app.stop();

    return {
        hide() { card.hidden = true; },
        /** b: xe đang bám { s, no, color (CSS), sim }, eq: thông số thiết bị đang dùng */
        show({ s, no, color, sim }, eq) {
            const pin = battery(s.run), max = s.load ? eq.shLoad : eq.shEmpty, pct = pin.level * 100;
            $('si-name').textContent = `Shuttle ${no}`;
            $('si-dot').style.background = color;
            $('si-state').textContent = s.state;
            $('si-speed').textContent = `${fmt(s.v, 2)} m/s (tối đa ${fmt(max, 1)})`;
            $('si-place').textContent = placeText(sim, s);
            $('si-load').textContent = s.load ? 'Đang chở 1 pallet' : 'Không';
            $('si-pin').textContent = `${fmt(pct, 1)}%`;
            $('si-bar').value = pct;
            $('si-bar').classList.toggle('low', pct <= 30);
            $('si-left').textContent = `Còn chạy khoảng ${fmt(pin.left, 1)} giờ thì cần sạc${pin.charges ? `. Đã sạc ${pin.charges} lần` : ''}.`;
            $('si-trips').textContent = fmt(s.trips);
            $('si-dist').textContent = s.dist < 1000 ? `${fmt(s.dist)} m` : `${fmt(s.dist / 1000, 2)} km`;
            $('si-busy').textContent = sim.time > 0 ? `${fmt(Math.min(1, s.busy / sim.time) * 100)}%` : '-';
            card.hidden = false;
        }
    };
}
