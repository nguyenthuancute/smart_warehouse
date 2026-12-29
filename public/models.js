// ============================================================================
// MODELS: hình khối 3D (shuttle, pallet, thùng hàng, kệ, thang nâng, băng tải, xe nâng)
// Mỗi model gộp thành ít mesh nhất có thể để chạy mượt trên máy yếu.
// ============================================================================
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SUPPORT_Y, LIFT_UP, CONV_TOP, VARIANTS } from './simulation.js';

// ------------------------------------------------------------- tiện ích ---
function paint(geo, color) {
    const c = new THREE.Color(color), n = geo.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return geo;
}
/** Khối hộp có tâm (x, y, z). */
const bx = (w, h, d, x, y, z, color) => paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);
/** Hình trụ nằm dọc theo trục axis. */
function cyl(r, len, axis, x, y, z, color, seg = 18) {
    const g = new THREE.CylinderGeometry(r, r, len, seg);
    if (axis === 'x') g.rotateZ(Math.PI / 2);
    if (axis === 'z') g.rotateX(Math.PI / 2);
    return paint(g.translate(x, y, z), color);
}
const merge = (parts) => { const g = mergeGeometries(parts); parts.forEach((p) => p.dispose()); return g; };

const vc = (o = {}) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.1, ...o });
export const MAT = {
    solid: vc(),
    metal: vc({ roughness: 0.4, metalness: 0.35 }),
    shaft: new THREE.MeshStandardMaterial({ color: 0x2b8fd6, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide })
};

// ----------------------------------------------------- PALLET & THÙNG HÀNG ---
export const PALLET_H = 0.14;

/** Pallet gỗ 1×1 m: 7 nan mặt, 3 đà ngang, 9 gù, 3 nan đáy. */
function buildPalletGeometry() {
    const p = [];
    const tones = [0xc79a62, 0xb98a54, 0xc29560, 0xb28350];
    for (let i = 0; i < 7; i++) p.push(bx(0.125, 0.02, 1, -0.4375 + i * 0.1458, 0.13, 0, tones[i % 4]));
    for (const z of [-0.44, 0, 0.44]) {
        p.push(bx(1, 0.02, 0.11, 0, 0.11, z, 0xa87a49));
        for (const x of [-0.43, 0, 0.43]) p.push(bx(0.13, 0.08, 0.11, x, 0.06, z, 0x8f6538));
        p.push(bx(1, 0.02, 0.11, 0, 0.01, z, 0xa87a49));
    }
    return merge(p);
}

/** Một ảnh chứa 3 bề mặt: hông thùng carton | nắp thùng dán băng keo | hông thùng nhựa. */
function buildCargoTexture() {
    const S = 256, cv = document.createElement('canvas');
    cv.width = S * 3; cv.height = S;
    const g = cv.getContext('2d');
    const face = (i, base) => {
        g.fillStyle = base; g.fillRect(i * S, 0, S, S);
        g.strokeStyle = 'rgba(70,45,15,.75)'; g.lineWidth = 7; g.strokeRect(i * S + 3, 3, S - 6, S - 6);
    };
    // Hông thùng carton
    face(0, '#ffffff');
    g.fillStyle = 'rgba(120,85,40,.10)';
    for (let y = 8; y < S; y += 10) g.fillRect(6, y, S - 12, 3);
    g.fillStyle = 'rgba(214,180,120,.95)'; g.fillRect(S / 2 - 20, 0, 40, 74);           // băng keo gập xuống
    g.fillStyle = '#fbfbf7'; g.fillRect(28, 142, 104, 78);                                // nhãn mã vạch
    g.fillStyle = '#222';
    for (let x = 38, i = 0; x < 120; i++) { const w = [3, 5, 2, 6, 3, 2][i % 6]; g.fillRect(x, 152, w, 38); x += w + [3, 2, 4][i % 3]; }
    g.fillRect(38, 200, 60, 6);
    g.strokeStyle = '#5a4020'; g.lineWidth = 8; g.lineCap = 'round';                      // mũi tên "hướng lên"
    for (const x of [176, 214]) { g.beginPath(); g.moveTo(x, 214); g.lineTo(x, 156); g.moveTo(x - 13, 172); g.lineTo(x, 156); g.lineTo(x + 13, 172); g.stroke(); }
    // Nắp thùng carton
    face(1, '#ffffff');
    g.fillStyle = 'rgba(214,180,120,.95)'; g.fillRect(S, S / 2 - 20, S, 40);
    g.fillStyle = 'rgba(70,45,15,.55)'; g.fillRect(S, S / 2 - 2, S, 4);
    // Hông thùng nhựa
    face(2, '#ffffff');
    g.fillStyle = 'rgba(0,0,0,.16)';
    for (let i = 1; i < 6; i++) g.fillRect(2 * S + i * S / 6 - 4, 60, 8, S - 80);
    g.fillRect(2 * S + 8, 44, S - 16, 9);
    g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(2 * S + 88, 76, 80, 26);                   // tay cầm
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
}

/** Chồng thùng nx × ny × nz trong khối 1×1×1 (đáy ở y = 0). */
function buildCargoGeometry(nx, ny, nz, colors, plastic) {
    const p = [], gap = 0.012, W = 0.96;
    let k = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) for (let l = 0; l < nz; l++) {
        const w = W / nx, h = 1 / ny, d = W / nz;
        const b = new THREE.BoxGeometry(w - gap, h - gap, d - gap);
        const uv = b.attributes.uv;
        for (let f = 0; f < 6; f++) {                       // thứ tự mặt: +x -x +y -y +z -z
            const tile = plastic ? 2 : (f === 2 || f === 3 ? 1 : 0);
            for (let v = 0; v < 4; v++) uv.setX(f * 4 + v, (tile + uv.getX(f * 4 + v) * 0.98 + 0.01) / 3);
        }
        b.translate(-W / 2 + (i + 0.5) * w, (j + 0.5) * h, -W / 2 + (l + 0.5) * d);
        p.push(paint(b, colors[(k++ * 7 + j) % colors.length]));
    }
    return merge(p);
}

let cargoLib = null;
export function cargoAssets() {
    if (cargoLib) return cargoLib;
    const map = buildCargoTexture();
    const cargo = vc({ map, roughness: 0.8, metalness: 0 });
    const ghost = (m) => { const g = m.clone(); g.transparent = true; g.opacity = 0.28; g.depthWrite = false; return g; };
    const wood = vc({ roughness: 0.85, metalness: 0 });
    cargoLib = {
        pallet: buildPalletGeometry(),
        cargo: [
            buildCargoGeometry(2, 2, 2, [0xd2a566, 0xc99a5a, 0xdab074, 0xc39355], false),
            buildCargoGeometry(3, 3, 2, [0xdfc094, 0xd6b484, 0xe5caa2], false),
            buildCargoGeometry(2, 3, 2, [0x3f87c9, 0x4a94d6, 0x377bb8], true)
        ].slice(0, VARIANTS),
        mat: { wood, cargo, woodGhost: ghost(wood), cargoGhost: ghost(cargo) }
    };
    return cargoLib;
}

let liteLib = null;
function liteAssets() {
    if (!liteLib) {
        const { mat } = cargoAssets();
        liteLib = {
            mat, pallet: bx(1, PALLET_H, 1, 0, PALLET_H / 2, 0, 0xb98a54),
            cargo: [
                buildCargoGeometry(1, 1, 1, [0xd2a566], false), buildCargoGeometry(1, 1, 1, [0xdfc094], false), buildCargoGeometry(1, 1, 1, [0x3f87c9], true)
            ].slice(0, VARIANTS)
        };
    }
    return liteLib;
}

/** Kích thước hàng theo ô kệ: chừa khe hở với cột và tầng trên. */
export function loadSize(cellX, pitchZ, tierH) {
    return {
        w: Math.min(cellX - 0.17, 1.25), d: Math.min(pitchZ - 0.14, 1.25),
        h: Math.max(0.25, Math.min(1.5, tierH - SUPPORT_Y - PALLET_H - LIFT_UP - 0.2))
    };
}

export function createLoadMesh(variant, size) {
    const A = cargoAssets(), g = new THREE.Group();
    const base = new THREE.Mesh(A.pallet, A.mat.wood);
    base.scale.set(size.w, 1, size.d);
    const cargo = new THREE.Mesh(A.cargo[variant], A.mat.cargo);
    cargo.position.y = PALLET_H;
    cargo.scale.set(size.w * 0.98, size.h, size.d * 0.98);
    g.add(base, cargo);
    return g;
}

// ------------------------------------------------------------- XE SHUTTLE ---
export const SHUTTLE_COLORS = [0x00b894, 0x8b7bff, 0xff7a45, 0xff5c8a, 0x29b6f6, 0xffc53d];
export const shuttleColor = (i) => SHUTTLE_COLORS[i % SHUTTLE_COLORS.length];
export const cssColor = (hex) => '#' + hex.toString(16).padStart(6, '0');

const LED = { idle: 0x9aa4b2, move: 0x21e07a, loaded: 0x2aa8ff, turn: 0xffc107, wait: 0xff9f1a, lift: 0xffffff };

function numberTexture(n, color) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d');
    g.fillStyle = '#12161c'; g.fillRect(0, 0, 128, 128);
    g.strokeStyle = color; g.lineWidth = 8; g.strokeRect(6, 6, 116, 116);
    g.fillStyle = '#fff'; g.font = 'bold 74px Segoe UI, Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(n).padStart(2, '0'), 64, 69);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
}

export function createLabel(text, color) {
    const cv = document.createElement('canvas');
    cv.width = 320; cv.height = 96;
    const g = cv.getContext('2d');
    g.fillStyle = color; g.beginPath(); g.roundRect(6, 6, 308, 84, 22); g.fill();
    g.strokeStyle = '#fff'; g.lineWidth = 5; g.stroke();
    g.fillStyle = '#fff'; g.font = 'bold 44px Segoe UI, Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 160, 50, 290);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
    s.scale.set(1.5, 0.45, 1); s.renderOrder = 20;
    return s;
}

function wheel(axis) {
    const across = axis === 'x' ? 'z' : 'x'; // bánh lăn theo trục axis thì trục bánh nằm ngang
    const parts = [cyl(0.062, 0.05, across, 0, 0, 0, 0xe8742c), cyl(0.036, 0.056, across, 0, 0, 0, 0xd5dade, 12)];
    for (let i = 0; i < 3; i++) { // chấm bu lông để thấy rõ bánh đang quay
        const a = i * 2.094, u = Math.cos(a) * 0.022, v = Math.sin(a) * 0.022;
        parts.push(cyl(0.007, 0.062, across, across === 'z' ? u : 0, v, across === 'z' ? 0 : u, 0x23292f, 6));
    }
    return merge(parts);
}

/**
 * Xe 4-way shuttle: thân thép thấp, vỏ màu, 8 bánh (4 bánh chạy dọc + 4 bánh chạy ngang),
 * 2 bàn nâng, cảm biến 4 phía, cản va, dải đèn trạng thái, nút dừng khẩn, số xe.
 * Kích thước chuẩn 1×1 m, gốc ở mặt ray.
 */
export function createShuttle(number, color) {
    const css = cssColor(color), g = new THREE.Group();
    const p = [
        bx(0.9, 0.09, 0.84, 0, 0.085, 0, 0x2a3038),                    // khung gầm
        bx(0.92, 0.035, 0.86, 0, 0.145, 0, color),                      // vỏ trên
        bx(0.5, 0.012, 0.3, 0.08, 0.166, 0, 0x1b2027),                  // nắp khoang pin
        bx(0.012, 0.006, 0.24, 0.27, 0.174, 0, 0x59636f), bx(0.012, 0.006, 0.24, -0.11, 0.174, 0, 0x59636f)
    ];
    for (const s of [-1, 1]) {
        p.push(bx(0.03, 0.05, 0.6, s * 0.465, 0.075, 0, 0x14181d));     // cản va trước / sau
        p.push(bx(0.5, 0.05, 0.03, 0, 0.075, s * 0.435, 0x14181d));     // cản va hai bên
        for (let i = -2; i <= 2; i++) p.push(bx(0.034, 0.05, 0.055, s * 0.466, 0.075, i * 0.13, 0xffc71f)); // vạch cảnh báo
        for (const q of [-1, 1]) {
            p.push(bx(0.02, 0.028, 0.05, s * 0.462, 0.135, q * 0.33, 0x0b0d10)); // cảm biến đầu xe
            p.push(bx(0.05, 0.028, 0.02, q * 0.38, 0.135, s * 0.432, 0x0b0d10)); // cảm biến sườn
        }
    }
    p.push(cyl(0.03, 0.02, 'y', 0.38, 0.172, 0, 0xffd21f, 16), cyl(0.02, 0.03, 'y', 0.38, 0.19, 0, 0xe01b24, 16)); // dừng khẩn
    g.add(new THREE.Mesh(merge(p), MAT.metal));

    // Dải đèn trạng thái quanh xe
    const ledMat = new THREE.MeshBasicMaterial({ color: LED.idle });
    const led = [];
    for (const s of [-1, 1]) led.push(bx(0.008, 0.014, 0.52, s * 0.463, 0.112, 0, 0xffffff), bx(0.56, 0.014, 0.008, 0, 0.112, s * 0.433, 0xffffff));
    g.add(new THREE.Mesh(merge(led), ledMat));

    // Số xe trên nóc
    const num = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2), new THREE.MeshBasicMaterial({ map: numberTexture(number, css) }));
    num.rotation.x = -Math.PI / 2; num.position.set(-0.29, 0.168, 0);
    g.add(num);

    // Hai bàn nâng pallet
    const plates = new THREE.Mesh(merge([-1, 1].flatMap((s) => [
        bx(0.82, 0.02, 0.15, 0, 0.182, s * 0.29, 0xcfd6dc),
        bx(0.7, 0.006, 0.03, 0, 0.195, s * 0.29 - 0.035, 0x3a424b), bx(0.7, 0.006, 0.03, 0, 0.195, s * 0.29 + 0.035, 0x3a424b),
        cyl(0.025, 0.1, 'y', -0.32, 0.13, s * 0.29, 0x98a2ac, 10), cyl(0.025, 0.1, 'y', 0.32, 0.13, s * 0.29, 0x98a2ac, 10)
    ])), MAT.metal);
    g.add(plates);

    // Hai bộ bánh xe vuông góc
    const sets = { x: new THREE.Group(), z: new THREE.Group() };
    const gx = wheel('x'), gz = wheel('z');
    for (const a of [-1, 1]) for (const b of [-1, 1]) {
        const wx = new THREE.Mesh(gx, MAT.metal); wx.position.set(a * 0.33, 0.062, b * 0.45); sets.x.add(wx);
        const wz = new THREE.Mesh(gz, MAT.metal); wz.position.set(a * 0.485, 0.062, b * 0.33); sets.z.add(wz);
    }
    g.add(sets.x, sets.z);

    const label = createLabel(`Shuttle ${number}`, css);
    g.add(label);

    g.userData = { plates, sets, ledMat, label, roll: { x: 0, z: 0 }, lastRoll: 0 };
    return g;
}

/** Cập nhật chi tiết chuyển động của xe theo trạng thái mô phỏng. */
export function poseShuttle(g, s, time) {
    const u = g.userData;
    u.plates.position.y = s.plate * LIFT_UP;
    const d = s.roll - u.lastRoll; u.lastRoll = s.roll;
    u.roll[s.axis] += d / 0.062;
    for (const ax of ['x', 'z']) {
        const on = s.axis === ax;
        u.sets[ax].position.y += ((on ? 0 : 0.028) - u.sets[ax].position.y) * 0.2; // bộ bánh không dùng được nhấc lên
        for (const w of u.sets[ax].children) { if (ax === 'x') w.rotation.z = -u.roll.x; else w.rotation.x = u.roll.z; }
    }
    const blink = (s.mode === 'wait' || s.mode === 'turn') && Math.sin(time * 9) < 0;
    u.ledMat.color.setHex(blink ? 0x3a2f10 : LED[s.mode] ?? LED.idle);
}

// ------------------------------------------------------------ KỆ SHUTTLE ---
/** Hình một tầng kệ: cột, dầm, ray làn chứa, ray đường chính. Gốc y = 0 ở mặt ray. */
export function createTierGeometry(spec, { side, liftRows }) {
    const { cols, rows, aisles, cellX, pitchZ, tierH } = spec;
    const W = cols * cellX, D = rows * pitchZ;
    const X = (c) => (c + 0.5) * cellX - W / 2, Z = (r) => (r + 0.5) * pitchZ - D / 2;
    const p = [], POST = 0x3d6fb0, BEAM = 0x54616f, RAIL = 0xe8842a, MAIN = 0x2f9be6, LEDGE = 0xb9651c, DECK = 0x23577d;
    for (let r = 0; r <= rows; r++) {
        const z = r * pitchZ - D / 2;
        for (let c = 0; c <= cols; c++) p.push(bx(0.075, tierH, 0.075, c * cellX - W / 2, tierH / 2 - 0.15, z, POST));
        p.push(bx(W, 0.05, 0.05, 0, -0.105, z, BEAM));
    }
    const rx = cellX * 0.36, lx = cellX / 2 - 0.075, rz = pitchZ * 0.34;
    const spans = [-1, ...aisles, rows].slice(0, -1).map((a, i) => [a + 1, i < aisles.length ? aisles[i] : rows]).filter(([a, b]) => b > a);
    for (let c = 0; c < cols; c++) {
        for (const [a, b] of spans) {
            const len = (b - a) * pitchZ, z = ((a + b) / 2) * pitchZ - D / 2;
            for (const s of [-1, 1]) {
                p.push(bx(0.07, 0.05, len, X(c) + s * rx, -0.055, z, RAIL));                  // ray xe chạy
                p.push(bx(0.06, 0.02, len, X(c) + s * lx, SUPPORT_Y - 0.01, z, LEDGE));       // gờ đỡ pallet
            }
        }
    }
    // Các đường chính, kéo dài tới đường trung chuyển ở đầu kệ
    const mid = side < 0 ? -1 : cols;
    const x0 = Math.min(X(0), X(mid)) - cellX / 2, x1 = Math.max(X(cols - 1), X(mid)) + cellX / 2;
    for (const a of aisles) {
        p.push(bx(x1 - x0, 0.03, pitchZ * 0.94, (x0 + x1) / 2, -0.09, Z(a), DECK));
        for (const s of [-1, 1]) p.push(bx(x1 - x0, 0.05, 0.07, (x0 + x1) / 2, -0.055, Z(a) + s * rz, MAIN));
    }
    // Đường trung chuyển nối các đường chính với hai thang nâng
    const used = [...aisles, ...liftRows], lo = Math.min(...used), hi = Math.max(...used), len = (hi - lo + 1) * pitchZ, zc = (Z(lo) + Z(hi)) / 2;
    p.push(bx(cellX * 0.94, 0.028, len, X(mid), -0.092, zc, DECK));
    for (const q of [-1, 1]) p.push(bx(0.07, 0.05, len, X(mid) + q * rx, -0.056, zc, MAIN));
    for (const r of [lo, hi + 1]) for (const q of [-1, 1]) p.push(bx(0.075, tierH, 0.075, X(mid) + q * (cellX / 2 - 0.04), tierH / 2 - 0.15, r * pitchZ - D / 2, POST));
    return merge(p);
}

/** Kệ selective truyền thống: một dãy cao 1 tầng. */
export function createSelectiveTierGeometry(cols, cellX, depth, tierH) {
    const W = cols * cellX, p = [];
    for (let c = 0; c <= cols; c++) for (const s of [-1, 1]) p.push(bx(0.08, tierH, 0.08, c * cellX - W / 2, tierH / 2 - 0.15, s * (depth / 2 - 0.08), 0x34557e));
    for (const s of [-1, 1]) p.push(bx(W, 0.09, 0.05, 0, SUPPORT_Y - 0.05, s * (depth / 2 - 0.08), 0xe07a24));
    return merge(p);
}

/** Pallet xếp trong một tầng, dùng InstancedMesh để vẽ hàng trăm pallet nhẹ máy. */
export class TierLoads {
    constructor(capacity, size, lite = false) {
        const A = lite ? liteAssets() : cargoAssets(); // kho rất lớn: dùng hình đơn giản để không giật
        this.size = size;
        this.group = new THREE.Group();
        const mk = (geo, mat) => {
            const m = new THREE.InstancedMesh(geo, mat, Math.max(1, capacity));
            m.count = 0; m.frustumCulled = false;
            this.group.add(m);
            return m;
        };
        this.base = mk(A.pallet, A.mat.wood);
        this.cargo = A.cargo.map((g) => mk(g, A.mat.cargo));
    }
    /** items: [{x, y, z, v}] */
    set(items) {
        const M = new THREE.Matrix4(), s = this.size, n = this.cargo.map(() => 0);
        items.forEach((it, i) => {
            this.base.setMatrixAt(i, M.makeScale(s.w, 1, s.d).setPosition(it.x, it.y, it.z));
            this.cargo[it.v].setMatrixAt(n[it.v]++, M.makeScale(s.w * 0.98, s.h, s.d * 0.98).setPosition(it.x, it.y + PALLET_H, it.z));
        });
        this.base.count = items.length; this.base.instanceMatrix.needsUpdate = true;
        this.cargo.forEach((m, i) => { m.count = n[i]; m.instanceMatrix.needsUpdate = true; });
    }
    /** Làm mờ hàng để nhìn thấy xe bên trong khi bám theo shuttle. */
    ghost(on) {
        const m = cargoAssets().mat;
        this.base.material = on ? m.woodGhost : m.wood;
        this.cargo.forEach((c) => { c.material = on ? m.cargoGhost : m.cargo; });
    }
    dispose() { this.base.dispose(); this.cargo.forEach((c) => c.dispose()); }
}

// ----------------------------------------------- THANG NÂNG, BĂNG TẢI, XE NÂNG ---
export function createLift(cellX, pitchZ, height, isInbound) {
    const g = new THREE.Group(), w = cellX - 0.06, d = pitchZ - 0.06, C = isInbound ? 0x27ae60 : 0xe2574c;
    const p = [];
    for (const a of [-1, 1]) for (const b of [-1, 1]) p.push(bx(0.08, height, 0.08, a * w / 2, height / 2, b * d / 2, C));
    for (let y = 0.05; y <= height; y += Math.max(1.2, height / 5)) {
        for (const s of [-1, 1]) p.push(bx(w, 0.05, 0.05, 0, y, s * d / 2, C));
    }
    p.push(bx(w + 0.1, 0.1, d + 0.1, 0, height, 0, C), bx(0.45, 0.28, 0.4, 0, height + 0.18, 0, 0x3a424b)); // đầu máy kéo
    g.add(new THREE.Mesh(merge(p), MAT.solid));
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(w, height, d), MAT.shaft);
    shaft.position.y = height / 2;
    g.add(shaft);
    // Bàn nâng có ray dọc trục X để shuttle chạy vào và gờ đỡ pallet hai bên
    const rz = pitchZ * 0.34;
    const plat = new THREE.Mesh(merge([
        bx(w - 0.08, 0.06, d - 0.12, 0, -0.11, 0, 0xf1b90f),
        ...[-1, 1].flatMap((s) => [bx(w - 0.08, 0.05, 0.07, 0, -0.055, s * rz, 0x59636f), bx(w - 0.1, SUPPORT_Y + 0.08, 0.05, 0, SUPPORT_Y / 2 - 0.04, s * (pitchZ / 2 - 0.09), 0xd39e00)])
    ]), MAT.solid);
    g.add(plat);
    g.userData = { plat };
    return g;
}

/** Băng tải con lăn chạy dọc trục X, tâm ở giữa. */
export function createConveyor(len, width, withScanner) {
    const p = [], y = CONV_TOP;
    for (const s of [-1, 1]) {
        p.push(bx(len, 0.12, 0.06, 0, y - 0.07, s * width / 2, 0x4b5663));
        for (const e of [-1, 1]) p.push(bx(0.07, y - 0.1, 0.07, e * (len / 2 - 0.12), (y - 0.1) / 2, s * width / 2, 0x39424c));
    }
    const n = Math.max(3, Math.round(len / 0.17));
    for (let i = 0; i < n; i++) p.push(cyl(0.045, width - 0.06, 'z', -len / 2 + (i + 0.5) * len / n, y - 0.045, 0, 0xb8c2cb, 10));
    if (withScanner) { // cổng quét mã vạch
        const x = -len / 2 + len * 0.55, H = 2.3;
        for (const s of [-1, 1]) p.push(bx(0.12, H, 0.1, x, H / 2, s * (width / 2 + 0.12), 0xecf0f1));
        p.push(bx(0.14, 0.14, width + 0.34, x, H, 0, 0xecf0f1), bx(0.16, 0.05, width * 0.6, x, H - 0.09, 0, 0xe01b24));
    }
    return new THREE.Mesh(merge(p), MAT.solid);
}

/** Bàn chuyển hướng ở góc cua của băng tải. */
export function createTurntable(size) {
    const y = CONV_TOP;
    return new THREE.Mesh(merge([
        bx(size, 0.12, size, 0, y - 0.09, 0, 0x4b5663), cyl(size * 0.42, 0.03, 'y', 0, y - 0.02, 0, 0xb8c2cb, 28),
        bx(size * 0.5, y - 0.15, size * 0.5, 0, (y - 0.15) / 2, 0, 0x39424c)
    ]), MAT.solid);
}

/** Khung cửa kho. Trục X của nhóm là hướng đi vào trong kho. */
export function createGate(width, height, text, color) {
    const p = [], css = cssColor(color);
    for (const s of [-1, 1]) p.push(bx(0.22, height, 0.22, 0, height / 2, s * (width / 2 + 0.11), color));
    p.push(bx(0.24, 0.35, width + 0.44, 0, height + 0.17, 0, color), bx(0.05, 0.02, width, 0, 0.02, 0, 0xffd21f));
    const g = new THREE.Group();
    g.add(new THREE.Mesh(merge(p), MAT.solid));
    if (text) { const l = createLabel(text, css); l.scale.set(3.4, 1.02, 1); l.position.y = height + 1.1; g.add(l); }
    return g;
}

export function createForklift() {
    const p = [
        bx(1.25, 0.55, 0.95, -0.15, 0.55, 0, 0xf39c12), bx(0.45, 0.35, 0.95, -0.6, 0.95, 0, 0xd68910),
        bx(0.4, 0.12, 0.5, -0.2, 0.9, 0, 0x23292f), bx(0.95, 0.06, 0.95, -0.15, 2.0, 0, 0x23292f),
        bx(1.1, 0.05, 0.11, 1.1, 0.12, -0.24, 0x59636f), bx(1.1, 0.05, 0.11, 1.1, 0.12, 0.24, 0x59636f),
        bx(0.06, 0.5, 0.75, 0.58, 0.35, 0, 0x59636f)
    ];
    for (const s of [-1, 1]) {
        p.push(bx(0.08, 2.3, 0.08, 0.5, 1.2, s * 0.28, 0x39424c));
        p.push(bx(0.05, 1.15, 0.05, 0.28, 1.42, s * 0.43, 0x23292f), bx(0.05, 1.0, 0.05, -0.58, 1.5, s * 0.43, 0x23292f));
        p.push(cyl(0.24, 0.18, 'z', 0.28, 0.24, s * 0.45, 0x14181d), cyl(0.2, 0.18, 'z', -0.6, 0.2, s * 0.45, 0x14181d));
    }
    return new THREE.Mesh(merge(p), MAT.solid);
}

/** Xe nâng tầm cao đang làm việc: thân xe, cột nâng co giãn, càng nâng lên xuống. Hướng tới là trục X. */
export function createReachTruck() {
    const g = new THREE.Group(), body = [
        bx(1.2, 0.6, 0.95, -0.35, 0.55, 0, 0xf39c12), bx(0.45, 0.35, 0.95, -0.75, 1.0, 0, 0xd68910), bx(0.4, 0.12, 0.45, -0.35, 0.92, 0, 0x23292f), bx(0.95, 0.06, 0.95, -0.35, 2.1, 0, 0x23292f),
        bx(1.0, 0.12, 0.14, 0.6, 0.12, -0.42, 0x59636f), bx(1.0, 0.12, 0.14, 0.6, 0.12, 0.42, 0x59636f)
    ];
    for (const s of [-1, 1]) {
        body.push(bx(0.05, 1.2, 0.05, 0.08, 1.48, s * 0.43, 0x23292f), bx(0.05, 1.05, 0.05, -0.78, 1.58, s * 0.43, 0x23292f));
        body.push(cyl(0.12, 0.14, 'z', 1.0, 0.12, s * 0.42, 0x14181d), cyl(0.2, 0.18, 'z', -0.7, 0.2, s * 0.42, 0x14181d));
    }
    const mast = new THREE.Mesh(merge([-1, 1].map((s) => bx(0.09, 2.3, 0.09, 0.4, 1.15, s * 0.26, 0x39424c))), MAT.solid);
    const carriage = new THREE.Group();
    carriage.add(new THREE.Mesh(merge([
        bx(0.07, 0.5, 0.7, 0.52, 0.3, 0, 0x59636f), bx(1.05, 0.04, 0.1, 1.08, 0.04, -0.22, 0x8a949e), bx(1.05, 0.04, 0.1, 1.08, 0.04, 0.22, 0x8a949e)
    ]), MAT.solid));
    g.add(new THREE.Mesh(merge(body), MAT.solid), mast, carriage);
    g.userData = { carriage, mast };
    return g;
}

/** Kệ thường (tùy chỉnh). */
export function createStaticRackGeometry(l, w, h, tiers) {
    const p = [], th = h / tiers;
    const bays = Math.max(1, Math.round(l / 1.4));
    for (let i = 0; i <= bays; i++) for (const s of [-1, 1]) p.push(bx(0.08, h, 0.08, -l / 2 + 0.04 + i * (l - 0.08) / bays, h / 2, s * (w / 2 - 0.04), 0x4d5a68));
    for (let t = 0; t < tiers; t++) p.push(bx(l, 0.05, w, 0, 0.1 + t * th, 0, 0xe67e22));
    return merge(p);
}
