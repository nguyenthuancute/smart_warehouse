// ============================================================================
// EQUIPMENT: thông số thiết bị dùng chung cho mô phỏng 3D và phần thí nghiệm
// src: 'catalogue' = lấy từ tài liệu nhà sản xuất, 'tạm đặt' = chưa có nguồn, cần đo hoặc hỏi nhà cung cấp
// ============================================================================
const Z = 'catalogue Zikoo / Craftsman', R = 'catalogue Raf Türk', H = 'catalogue Hyster 1,4–1,6 t', N = 'tạm đặt';

export const EQUIPMENT = [
    { group: 'Shuttle', items: [
        ['shEmpty', 'Tốc độ không tải (m/s)', 1.6, 0.1, 4, Z], ['shLoad', 'Tốc độ có tải (m/s)', 1.2, 0.1, 4, Z],
        ['shAccE', 'Gia tốc không tải (m/s²)', 2, 0.1, 4, R], ['shAccL', 'Gia tốc có tải (m/s²)', 0.3, 0.05, 4, R],
        ['shTurn', 'Đổi hướng 90° (s)', 2.5, 0, 20, 'catalogue Craftsman'], ['shJack', 'Nâng / hạ pallet (s)', 1.5, 0.1, 20, Z]
    ] },
    { group: 'Thang nâng và băng tải', items: [
        ['hoEmpty', 'Thang không tải (m/s)', 1, 0.05, 5, 'catalogue Zikoo H-bot'], ['hoLoad', 'Thang có tải (m/s)', 0.5, 0.05, 5, 'catalogue Zikoo H-bot'],
        ['hoSettle', 'Dừng và định vị thang (s)', 2, 0, 30, N], ['conv', 'Băng tải (m/s)', 0.3, 0.05, 3, N]
    ] },
    { group: 'Xe nâng', items: [
        ['fkCount', 'Số xe nâng', 2, 1, 12, N], ['fkEmpty', 'Chạy không tải (km/h)', 11, 1, 25, H], ['fkLoad', 'Chạy có tải (km/h)', 11, 1, 25, H],
        ['fkAcc', 'Gia tốc (m/s²)', 0.5, 0.1, 3, N], ['fkTurn', 'Rẽ 90° (s)', 2, 0, 20, N],
        ['fkUpL', 'Nâng có tải (m/s)', 0.37, 0.05, 2, H], ['fkUpE', 'Nâng không tải (m/s)', 0.63, 0.05, 2, H], ['fkDown', 'Hạ càng (m/s)', 0.55, 0.05, 2, H],
        ['fkHandle', 'Lấy hoặc đặt 1 pallet (s)', 15, 1, 120, N]
    ] }
];
const ALL = EQUIPMENT.flatMap((g) => g.items);
export const defaultEquipment = () => Object.fromEntries(ALL.map(([k, , v]) => [k, v]));
export function readEquipment(o) {
    const e = defaultEquipment();
    for (const [k, , , lo, hi] of ALL) if (Number.isFinite(o?.[k])) e[k] = Math.min(hi, Math.max(lo, k === 'fkCount' ? Math.round(o[k]) : o[k]));
    return e;
}

/** Bộ sinh số ngẫu nhiên có hạt giống: cùng hạt giống cho cùng kết quả, để thí nghiệm lặp lại được. */
export function seeded(seed) {
    let a = (seed * 2654435761) >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
