import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
    clamp, round2, defaultLayout, makeShuttleRack, makeStaticRack, maxShuttles, MAX_RACKS,
    normalizeLayout, serializeLayout, parseCsv, CSV_TEMPLATE,
    footprint, rackCenter, rackRect, rackHeight, localSize, localRectToWorld, overlaps, insideRoom,
    findAccess, traditionalPlan, computeKpis, computeKpisFromOriginal, selectiveCells, storeRows, totalRows, planAisles, pathLength
} from './layout-io.js';
import { optimizeLayout } from './optimizer.js';
import { BlockSim, BASE_Y, SUPPORT_Y, CONV_TOP, VARIANTS } from './simulation.js';
import {
    createShuttle, poseShuttle, shuttleColor, cssColor, createTierGeometry, createSelectiveTierGeometry,
    createStaticRackGeometry, TierLoads, createLoadMesh, loadSize, createLift, createConveyor, createTurntable, createGate, createForklift, MAT
} from './models.js';

const $ = (id) => document.getElementById(id);
const socket = typeof io === 'function' ? io() : { emit() {}, on() {} };
const fmt = (v, d = 0) => v.toLocaleString('vi-VN', { maximumFractionDigits: d, minimumFractionDigits: 0 });

// ============================================================ SCENE THREE.JS ===
const viewport = $('viewport');
const container = $('scene-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a2e);
const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 2000);
camera.position.set(28, 22, 28);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
container.appendChild(renderer.domElement);
const canvas = renderer.domElement;

scene.add(new THREE.HemisphereLight(0xffffff, 0x59607a, 1.7));
const sun = new THREE.DirectionalLight(0xffffff, 1.9);
sun.position.set(20, 40, 28);
scene.add(sun);
const fillLight = new THREE.DirectionalLight(0xbcd4ff, 0.5);
fillLight.position.set(-20, 15, -20);
scene.add(fillLight);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.minDistance = 0.9;
controls.maxDistance = 600;
controls.maxPolarAngle = Math.PI * 0.495;

const grid = new THREE.GridHelper(200, 100, 0x535353, 0x2b2b42);
grid.position.y = -0.03;
scene.add(grid);

const axisContainer = $('axis-container');
const axisScene = new THREE.Scene();
const axisCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
const axisRenderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
axisRenderer.setSize(100, 100);
axisContainer.appendChild(axisRenderer.domElement);
axisScene.add(new THREE.AxesHelper(1));

// ================================================================ TRẠNG THÁI ===
const STORE_KEY = 'smart-warehouse-layout-v1';
let state = null;                     // { room, floor, walls, racks, doors?, gate?, original?, blocked?, auto? }
let trad = { aisle: 3, tiers: 4 };    // thông số kho truyền thống để so sánh
let mode = 'shuttle';                 // 'shuttle' | 'traditional'
let tierFilter = Infinity;            // hiển thị đến tầng nào (Infinity = tất cả)
let simSpeed = 1;
let autoRun = true;
let selectedId = null;                // kệ đang chọn
let underlay = null;                  // ảnh bản vẽ trải dưới sàn
let follow = null;                    // số thứ tự shuttle đang bám (từ 1)
const tradStats = { in: 0, out: 0 };

const views = new Map();              // id -> BlockView | StaticView
const tradViews = new Map();          // id -> TradView
const shuttleRacks = () => state.racks.filter((r) => r.type === 'shuttle');
const rackById = (id) => state.racks.find((r) => r.id === id);

function rackName(r) {
    const same = state.racks.filter((o) => o.type === r.type);
    return `${r.type === 'shuttle' ? 'Cụm shuttle' : 'Kệ thường'} ${same.indexOf(r) + 1}`;
}

function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ layout: JSON.parse(serializeLayout(state)), trad })); } catch { /* trình duyệt chặn lưu trữ */ }
}
function loadSaved() {
    try {
        const d = JSON.parse(localStorage.getItem(STORE_KEY));
        if (!d) return null;
        if (d.trad) trad = { aisle: clamp(+d.trad.aisle || 3, 1.5, 6), tiers: clamp(Math.round(d.trad.tiers) || 4, 1, 12) };
        return normalizeLayout(d.layout);
    } catch { return null; }
}

// ================================================================= NHÀ KHO ===
let roomGroup = null, oldDoors = null, newGate = null;
const wallMat = new THREE.MeshStandardMaterial({ color: 0x8899aa, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false });
const edgeMat = new THREE.LineBasicMaterial({ color: 0xe94560 });

function disposeTree(o) {
    o.traverse((n) => { if (n.geometry && !n.isInstancedMesh && !n.isSprite && !n.userData.shared) n.geometry.dispose(); });
}

function buildRoom() {
    if (roomGroup) { scene.remove(roomGroup); disposeTree(roomGroup); }
    roomGroup = new THREE.Group();
    const { length: L, width: W, height: H } = state.room;
    const geo = new THREE.ShapeGeometry(new THREE.Shape(state.floor.map(([x, z]) => new THREE.Vector2(x, z))));
    geo.rotateX(Math.PI / 2);
    roomGroup.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x30334d, roughness: 0.9, side: THREE.DoubleSide })));
    state.walls.forEach(([x1, z1, x2, z2]) => {
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 0.01) return;
        const g = new THREE.BoxGeometry(len, H, 0.12);
        const w = new THREE.Mesh(g, wallMat);
        w.position.set((x1 + x2) / 2, H / 2, (z1 + z2) / 2);
        w.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
        w.add(new THREE.LineSegments(new THREE.EdgesGeometry(g), edgeMat));
        roomGroup.add(w);
    });
    // Khu vực cố định (văn phòng, WC, cầu thang...) đọc từ bản vẽ
    (state.blocked || []).forEach((b) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(b.l, 2.6, b.w), new THREE.MeshStandardMaterial({ color: 0x9aa5b1, transparent: true, opacity: 0.35 }));
        m.position.set(b.x + b.l / 2, 1.3, b.z + b.w / 2);
        roomGroup.add(m);
    });
    // Cửa: kho cũ hiện mọi cửa trên bản vẽ, kho shuttle chỉ còn một cửa nhập/xuất chung
    oldDoors = new THREE.Group(); newGate = new THREE.Group();
    const put = (group, x, z, vertical, width, height, text, color) => {
        const g = createGate(width, Math.min(height, H - 0.4), text, color);
        g.position.set(x, 0, z);
        g.rotation.y = vertical ? 0 : Math.PI / 2;
        group.add(g);
    };
    (state.doors || []).forEach((d) => put(oldDoors, (d.x1 + d.x2) / 2, (d.z1 + d.z2) / 2, Math.abs(d.x2 - d.x1) < Math.abs(d.z2 - d.z1), Math.hypot(d.x2 - d.x1, d.z2 - d.z1), d.kind === 'cargo' ? 3 : 2.2, '', d.kind === 'cargo' ? 0xc9853a : 0x7f8ba3));
    if (state.gate) {
        const g = state.gate;
        put(newGate, g.x, g.z, g.axis === 'x', Math.max(g.width, 2.6), 3, 'Cửa nhập / xuất', 0x1f9d63);
        const f = createForklift(); // xe nâng giao nhận hàng ở ngoài cửa
        f.position.set(g.x - (g.axis === 'x' ? g.dir * 2.4 : 0), 0, g.z - (g.axis === 'z' ? g.dir * 2.4 : 0));
        f.rotation.y = g.axis === 'x' ? (g.dir > 0 ? 0 : Math.PI) : (g.dir > 0 ? -Math.PI / 2 : Math.PI / 2);
        newGate.add(f);
    }
    roomGroup.add(oldDoors, newGate);
    if (underlay) {
        const pic = new THREE.Mesh(new THREE.PlaneGeometry(L, W), new THREE.MeshBasicMaterial({ map: underlay, transparent: true, opacity: 0.9 }));
        pic.rotation.x = -Math.PI / 2;
        pic.position.set(L / 2, 0.012, W / 2);
        roomGroup.add(pic);
    }
    scene.add(roomGroup);
    grid.position.set(L / 2, -0.03, W / 2);
}

// =============================================================== CÁC LOẠI KỆ ===
const hitMat = new THREE.MeshBasicMaterial();

/** Phần chung: nhóm đặt tại tâm kệ, hộp bắt chuột và khung viền khi sắp xếp. */
class RackView {
    constructor(rack) {
        this.id = rack.id;
        this.group = new THREE.Group();
        const { w, d } = localSize(rack), h = rackHeight(rack);
        this.hit = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), hitMat);
        this.hit.position.y = h / 2;
        this.hit.visible = false;
        this.hit.userData.rackId = rack.id;
        this.outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 0.12, h + 0.12, d + 0.12)), new THREE.LineBasicMaterial({ color: 0x7f8ba3 }));
        this.outline.position.y = h / 2;
        this.outline.visible = false;
        this.group.add(this.hit, this.outline);
        this.place(rack);
        scene.add(this.group);
    }
    place(rack) {
        const c = rackCenter(rack);
        this.group.position.set(c.x, 0, c.z);
        this.group.rotation.y = rack.rot ? Math.PI / 2 : 0;
        this.group.updateMatrixWorld(true);
    }
    update() {}
    showTiers() {}
    dispose() { scene.remove(this.group); disposeTree(this.group); (this.loads || []).forEach((l) => l && l.dispose()); }
}

/** Kệ thường. */
class StaticView extends RackView {
    constructor(rack) {
        super(rack);
        const { l, w, h, tiers } = rack, th = h / tiers;
        this.group.add(new THREE.Mesh(createStaticRackGeometry(l, w, h, tiers), MAT.solid));
        const nx = Math.floor((l + 0.05) / 1.2), nz = Math.max(w >= 0.8 ? 1 : 0, Math.floor(w / 1.2));
        this.loads = [];
        if (nx * nz === 0 || th < 0.6) return;
        const px = l / nx, pz = w / nz, size = { w: Math.min(1.05, px - 0.12), d: Math.min(1.05, pz - 0.08), h: clamp(th - 0.34, 0.2, 1.3) };
        for (let t = 0; t < tiers; t++) {
            const items = [];
            for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
                const seed = (i * 7 + k * 5 + t * 3) % 10;
                if (seed < 7) items.push({ x: -l / 2 + (i + 0.5) * px, y: 0.125 + t * th, z: -w / 2 + (k + 0.5) * pz, v: seed % VARIANTS });
            }
            const tl = new TierLoads(nx * nz, size);
            tl.set(items);
            this.loads[t + 1] = tl;
            this.group.add(tl.group);
        }
    }
    showTiers(n) { this.loads.forEach((l, t) => { if (l) l.group.visible = t <= n; }); }
}

/** Cụm kệ 4-way shuttle: kệ, thang nâng, băng tải, xe và mô phỏng vận hành. */
class BlockView extends RackView {
    constructor(rack, access, firstNo, key, slots) {
        super(rack);
        this.key = key;
        this.spec = { ...rack };
        this.firstNo = firstNo;
        const sim = this.sim = new BlockSim(this.spec, access, { auto: autoRun, maxTier: tierFilter, slots });
        this.size = loadSize(rack.cellX, rack.pitchZ, rack.tierH);

        const tierGeo = createTierGeometry(rack, access);
        this.tiers = [null];
        this.loads = [null];
        this.seen = [0];
        for (let t = 1; t <= rack.tiers; t++) {
            const g = new THREE.Group();
            const frame = new THREE.Mesh(tierGeo, MAT.solid);
            frame.position.y = sim.tierY(t);
            const loads = new TierLoads(sim.capacity / rack.tiers, this.size, sim.capacity > 6000);
            g.add(frame, loads.group);
            this.group.add(g);
            this.tiers[t] = g; this.loads[t] = loads; this.seen[t] = 0;
        }

        this.lifts = {};
        const H = sim.tierY(rack.tiers) + rack.tierH;
        for (const name of ['in', 'out']) {
            const L = sim.lifts[name], x = sim.X(sim.liftCol), z = sim.Z(L.row);
            const lift = createLift(rack.cellX, rack.pitchZ, H, name === 'in');
            lift.position.set(x, 0, z);
            this.group.add(lift);
            this.lifts[name] = lift;
            // Băng tải đi theo từng đoạn của tuyến, có bàn chuyển hướng ở góc cua
            const path = sim.paths[name], width = Math.min(1, rack.pitchZ - 0.2);
            for (let i = 1; i < path.length; i++) {
                const [ax, az] = path[i - 1], [bx, bz] = path[i], full = Math.hypot(bx - ax, bz - az);
                const cut0 = i === 1 ? rack.cellX / 2 : width / 2, cut1 = i === path.length - 1 ? 0 : width / 2, len = full - cut0 - cut1;
                if (i < path.length - 1) { const t = createTurntable(width + 0.06); t.position.set(bx, 0, bz); this.group.add(t); }
                if (len < 0.15) continue;
                const k = (cut0 + len / 2) / full, conv = createConveyor(len, width, name === 'in' && len > 1.6 && i === path.length - 1);
                conv.position.set(ax + (bx - ax) * k, 0, az + (bz - az) * k);
                conv.rotation.y = Math.atan2(-(bz - az), bx - ax) + Math.PI;
                this.group.add(conv);
            }
            // Xe nâng chờ ở cuối băng tải nếu còn đủ chỗ (khi có cửa chung thì xe nâng đứng ngoài cửa)
            const [ex] = path[path.length - 1], a = ex + sim.side * 0.1, b = ex + sim.side * 2.9;
            const area = localRectToWorld(rack, Math.min(a, b), z - 0.6, Math.max(a, b), z + 0.6);
            if (!access.gated && insideRoom(area, state.room) && !state.racks.some((o) => o.id !== rack.id && overlaps(area, rackRect(o)))) {
                const f = createForklift();
                f.position.set(ex + sim.side * 1.85, 0, z);
                if (sim.side > 0) f.rotation.y = Math.PI;
                this.group.add(f);
                this.forklift = f;
            }
        }

        this.bots = sim.shuttles.map((s, i) => {
            const no = firstNo + i, color = shuttleColor(no - 1);
            const m = createShuttle(no, color);
            m.scale.set(this.size.w * 0.98, 1, this.size.d * 0.98);
            this.group.add(m);
            const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false });
            const strips = [0, 1, 2].map(() => new THREE.Mesh(new THREE.BoxGeometry(1, 0.015, 1), mat));
            const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.46, 32).rotateX(-Math.PI / 2), mat);
            [...strips, ring].forEach((o) => { o.renderOrder = 10; o.visible = false; this.group.add(o); });
            return { s, m, no, color, strips, ring, mat };
        });
        this.moving = new Map();
        this.update(0, 0);
    }

    showTiers(n, ghostTier) {
        for (let t = 1; t < this.tiers.length; t++) {
            this.tiers[t].visible = t <= n;
            this.loads[t].ghost(t === ghostTier);
        }
        this.shown = n;
    }

    refreshLoads() {
        const { sim } = this;
        for (let t = 1; t < this.tiers.length; t++) {
            if (this.seen[t] === sim.version[t]) continue;
            this.seen[t] = sim.version[t];
            const items = [], y = sim.tierY(t) + SUPPORT_Y;
            sim.slots[t].forEach((col, c) => col.forEach((s, r) => { if (s.full) items.push({ x: sim.X(c), y, z: sim.Z(r), v: s.v }); }));
            this.loads[t].set(items);
        }
    }

    update(dt, time) {
        const { sim } = this;
        if (dt > 0) sim.step(dt);
        this.refreshLoads();
        for (const name of ['in', 'out']) this.lifts[name].userData.plat.position.y = sim.lifts[name].y;

        // Pallet đang di chuyển
        for (const [p, m] of this.moving) if (!sim.pallets.has(p)) { this.group.remove(m); this.moving.delete(p); }
        for (const p of sim.pallets) {
            let m = this.moving.get(p);
            if (!m) { m = createLoadMesh(p.v, this.size); m.children.forEach((c) => { c.userData.shared = true; }); this.moving.set(p, m); this.group.add(m); }
            m.position.set(p.x, p.y, p.z);
            m.visible = !p.hidden;
        }

        for (const b of this.bots) {
            const { s, m } = b;
            m.position.set(s.x, s.y, s.z);
            poseShuttle(m, s, time);
            const lbl = m.userData.label;
            const near = follow === b.no;
            lbl.visible = !near;
            lbl.position.y = s.load ? SUPPORT_Y + 0.14 + this.size.h + 0.45 : 0.75;
            this.drawRoute(b);
        }
    }

    drawRoute({ s, strips, ring, mat, no }) {
        const { sim } = this, on = showRoute && s.route.length > 0 && (!follow || follow === no);
        mat.depthTest = follow === no; // nhìn gần: vạch nằm dưới xe; nhìn xa: hiện xuyên qua kệ
        const pts = [[s.x, s.z], ...s.route.map((p) => [sim.X(p.c), sim.Z(p.r)])];
        strips.forEach((m, i) => {
            m.visible = on && i < pts.length - 1;
            if (!m.visible) return;
            const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
            m.position.set((x0 + x1) / 2, s.y + 0.01, (z0 + z1) / 2);
            m.scale.set(Math.abs(x1 - x0) + 0.09, 1, Math.abs(z1 - z0) + 0.09);
        });
        ring.visible = on;
        if (on) { const e = pts[pts.length - 1]; ring.position.set(e[0], s.y + 0.02, e[1]); }
    }
}

/** Kho truyền thống dựng trên đúng phần diện tích của cụm shuttle tương ứng. */
class TradView extends RackView {
    constructor(rack, side, key, prev) {
        super(rack);
        this.key = key;
        const plan = this.plan = traditionalPlan(rack, trad.aisle);
        const cx = side * rack.cellX / 2, z0 = -plan.envD / 2;
        this.cx = cx; this.z0 = z0;
        const size = loadSize(rack.cellX, rack.pitchZ, rack.tierH);
        const geo = createSelectiveTierGeometry(plan.cols, rack.cellX, rack.pitchZ, rack.tierH);
        this.loads = [null]; this.tiers = [null]; this.slots = [null];
        for (let t = 1; t <= trad.tiers; t++) {
            const g = new THREE.Group(), y = BASE_Y + (t - 1) * rack.tierH;
            plan.rowsZ.forEach((z) => { const m = new THREE.Mesh(geo, MAT.solid); m.position.set(cx, y, z0 + z); g.add(m); });
            const cells = [];
            plan.rowsZ.forEach((z) => {
                for (let c = 0; c < plan.cols; c++) {
                    cells.push({ x: cx + (c + 0.5 - plan.cols / 2) * rack.cellX, y: y + SUPPORT_Y, z: z0 + z, v: Math.floor(Math.random() * VARIANTS), full: Math.random() < rack.fill });
                }
            });
            const old = prev && prev.slots[t];
            if (old && old.length === cells.length) cells.forEach((c, i) => { c.full = old[i].full; c.v = old[i].v; });
            const loads = new TierLoads(cells.length, size);
            loads.set(cells.filter((c) => c.full));
            g.add(loads.group);
            this.group.add(g);
            this.tiers[t] = g; this.loads[t] = loads; this.slots[t] = cells;
        }
        plan.aislesZ.forEach((z, i) => {
            const lane = new THREE.Mesh(new THREE.PlaneGeometry(plan.envW, Math.max(0.3, trad.aisle - 0.3)).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x4a4f36, roughness: 1 }));
            lane.position.set(cx, 0.02, z0 + z);
            this.group.add(lane);
            if (i < 2) {
                const f = createForklift();
                f.position.set(cx + (i ? 1 : -1) * plan.envW * 0.2, 0, z0 + z);
                if (i) f.rotation.y = Math.PI;
                this.group.add(f);
            }
        });
    }
    showTiers(n) { for (let t = 1; t < this.tiers.length; t++) this.tiers[t].visible = t <= n; }
    toggle(wantFull, maxT) {
        const pool = [];
        this.slots.forEach((cells, t) => { if (cells && t <= maxT) cells.forEach((c) => { if (c.full !== wantFull) pool.push([t, c]); }); });
        if (!pool.length) return false;
        const [t, c] = pool[Math.floor(Math.random() * pool.length)];
        c.full = wantFull;
        this.loads[t].set(this.slots[t].filter((x) => x.full));
        return true;
    }
}

/** Kho cũ dựng đúng vị trí các dãy kệ đọc từ bản vẽ. */
class OriginalView {
    constructor(key, tierH) {
        this.key = key;
        this.group = new THREE.Group();
        this.loads = [null]; this.tiers = [null]; this.slots = [null];
        const rows = state.original.map((o) => ({ o, ...selectiveCells(o) }));
        const total = rows.reduce((s, r) => s + r.n * r.deep, 0);
        const size = loadSize(1.2, 1.2, tierH);
        for (let t = 1; t <= trad.tiers; t++) {
            const g = new THREE.Group(), y = BASE_Y + (t - 1) * tierH, cells = [];
            for (const { o, n, deep, long, short, alongZ } of rows) {
                const cx = o.x + o.l / 2, cz = o.z + o.w / 2;
                const m = new THREE.Mesh(createSelectiveTierGeometry(n, long / n, Math.max(0.9, short), tierH), MAT.solid);
                m.position.set(cx, y, cz);
                if (alongZ) m.rotation.y = Math.PI / 2;
                g.add(m);
                for (let i = 0; i < n; i++) for (let k = 0; k < deep; k++) {
                    const a = ((i + 0.5) / n - 0.5) * long, b = ((k + 0.5) / deep - 0.5) * short;
                    cells.push({ x: cx + (alongZ ? b : a), y: y + SUPPORT_Y, z: cz + (alongZ ? a : b), v: Math.floor(Math.random() * VARIANTS), full: Math.random() < 0.7 });
                }
            }
            const loads = new TierLoads(total, size);
            loads.set(cells.filter((c) => c.full));
            g.add(loads.group);
            this.group.add(g);
            this.tiers[t] = g; this.loads[t] = loads; this.slots[t] = cells;
        }
        scene.add(this.group);
    }
    showTiers(n) { for (let t = 1; t < this.tiers.length; t++) this.tiers[t].visible = t <= n; }
    dispose() { scene.remove(this.group); disposeTree(this.group); this.loads.forEach((l) => l && l.dispose()); }
}
OriginalView.prototype.toggle = TradView.prototype.toggle;
const ORIGINAL = '__kho-cu';

// =========================================================== ĐỒNG BỘ CẢNH 3D ===
/** Dựng lại những kệ có thay đổi; kệ chỉ đổi vị trí thì giữ nguyên hàng và xe. */
function syncRacks() {
    const alive = new Set(state.racks.map((r) => r.id));
    for (const map of [views, tradViews]) for (const [id, v] of map) if (!alive.has(id) && !(id === ORIGINAL && state.original)) { v.dispose(); map.delete(id); }
    if (state.original) {
        for (const [id, v] of tradViews) if (id !== ORIGINAL) { v.dispose(); tradViews.delete(id); }
        const tierH = shuttleRacks()[0]?.tierH ?? 1.5, key = JSON.stringify([state.original, trad.tiers, tierH]), old = tradViews.get(ORIGINAL);
        if (!old || old.key !== key) { old?.dispose(); tradViews.set(ORIGINAL, new OriginalView(key, tierH)); }
    }
    let no = 1;
    for (const r of state.racks) {
        const { x, z, ...shape } = r;
        const old = views.get(r.id);
        if (r.type === 'static') {
            const key = JSON.stringify(shape);
            if (old && old.key === key) old.place(r);
            else { old?.dispose(); const v = new StaticView(r); v.key = key; views.set(r.id, v); }
            continue;
        }
        const access = findAccess(r, state.racks, state.room, state.gate);
        const key = JSON.stringify([shape, access, no]);
        if (old && old.key === key) old.place(r);
        else {
            const keep = old && old.spec.fill === r.fill ? old.sim.slots : null;
            const v = new BlockView(r, access, no, key, keep);
            old?.dispose();
            views.set(r.id, v);
        }
        no += r.shuttles;
        if (state.original) continue;
        const tk = JSON.stringify([shape, access.side, trad]);
        const oldT = tradViews.get(r.id);
        if (oldT && oldT.key === tk) oldT.place(r);
        else {
            const v = new TradView(r, access.side, tk, oldT && JSON.parse(oldT.key)[0].fill === r.fill ? oldT : null);
            oldT?.dispose();
            tradViews.set(r.id, v);
        }
    }
    if (follow && !findBot(follow)) stopFollow();
}

const blockViews = () => shuttleRacks().map((r) => views.get(r.id)).filter(Boolean);
const allBots = () => blockViews().flatMap((v) => v.bots.map((b) => ({ ...b, view: v })));
const findBot = (no) => allBots().find((b) => b.no === no);

function applyVisibility() {
    const isShuttle = mode === 'shuttle';
    let limit = tierFilter, ghostOf = null;
    const bot = isShuttle && follow ? findBot(follow) : null;
    if (bot) { // khi bám xe: ẩn các tầng phía trên và làm mờ hàng cùng tầng để nhìn rõ xe
        const level = Math.floor((bot.s.y - BASE_Y) / bot.view.spec.tierH + 0.02) + 1;
        limit = Math.min(limit, level);
        ghostOf = { view: bot.view, tier: level };
    }
    for (const r of state.racks) {
        const v = views.get(r.id), tv = tradViews.get(r.id);
        if (r.type === 'shuttle') {
            v.group.visible = isShuttle;
            v.showTiers(limit, ghostOf && ghostOf.view === v ? ghostOf.tier : 0);
            if (tv) { tv.group.visible = !isShuttle; tv.showTiers(tierFilter); }
        } else { v.group.visible = isShuttle || !state.original; v.showTiers(limit); }
    }
    const old = tradViews.get(ORIGINAL);
    if (old) { old.group.visible = !isShuttle; old.showTiers(tierFilter); }
    if (oldDoors) { oldDoors.visible = !isShuttle; newGate.visible = isShuttle; }
}

function refresh({ room = false } = {}) {
    if (room) buildRoom();
    if (!rackById(selectedId)) selectedId = state.racks[0]?.id ?? null;
    syncRacks();
    const top = maxTierNow();
    if (tierFilter !== Infinity && tierFilter > top) tierFilter = Infinity;
    blockViews().forEach((v) => v.sim.setMaxTier(tierFilter));
    applyVisibility();
    renderTierButtons();
    renderFollowButtons();
    renderKpis();
    renderConfig();
    renderRackList();
    updateOutlines();
    updateStatus();
    renderResult();
    save();
}

// ================================================================= CAMERA ===
let fly = null; // { t, dur, p0, p1, q0, q1 } – tính tương đối so với điểm neo
const anchor = new THREE.Vector3();
const tmp = new THREE.Vector3();
const ease = (t) => 1 - Math.pow(1 - t, 3);

function flyTo(pos, target, dur = 0.8) {
    fly = { t: 0, dur, p0: camera.position.clone().sub(anchor), p1: pos.clone().sub(anchor), q0: controls.target.clone().sub(anchor), q1: target.clone().sub(anchor) };
}

function overview(top = false) {
    const { length: L, width: W, height: H } = state.room;
    const c = new THREE.Vector3(L / 2, top ? 0 : H * 0.25, W / 2);
    const vh = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const usable = Math.max(0.35, (viewport.clientWidth - panelInset().x * 2) / viewport.clientHeight);
    if (top) {
        const d = Math.max(W / 2 / vh, L / 2 / (vh * usable)) * 1.12 + H;
        flyTo(new THREE.Vector3(c.x, d, c.z + 0.01), c);
    } else {
        // Lùi dần camera tới khi cả 8 góc nhà kho lọt vào khung nhìn
        const dir = new THREE.Vector3(0.5, 0.62, 0.72).normalize(), probe = new THREE.PerspectiveCamera(camera.fov, usable, 0.05, 5000), v = new THREE.Vector3();
        const corners = [0, L].flatMap((x) => [0, W].flatMap((z) => [0, H].map((y) => [x, y, z])));
        let d = Math.max(L, W) * 0.5;
        for (let i = 0; i < 80; i++, d *= 1.05) {
            probe.position.copy(c).addScaledVector(dir, d);
            probe.lookAt(c); probe.updateMatrixWorld();
            if (corners.every((q) => { v.set(...q).project(probe); return Math.abs(v.x) < 0.94 && Math.abs(v.y) < 0.94 && v.z < 1; })) break;
        }
        flyTo(c.clone().addScaledVector(dir, d), c);
    }
}

const botWorld = (b, out) => b.view.group.localToWorld(out.set(b.s.x, b.s.y + 0.12, b.s.z));

function startFollow(no) {
    const b = findBot(no);
    if (!b) return;
    if (mode !== 'shuttle') setMode('shuttle');
    follow = no;
    botWorld(b, anchor);
    controls.enablePan = false;
    // Đi vào gần xe; người dùng vẫn zoom / xoay tự do quanh xe
    fly = {
        t: 0, dur: 0.9, p0: camera.position.clone().sub(anchor), p1: new THREE.Vector3(-1.35, 1.9, 1.75),
        q0: controls.target.clone().sub(anchor), q1: new THREE.Vector3()
    };
    applyVisibility();
    markCamera();
}

function stopFollow() {
    if (!follow) return;
    follow = null;
    if (fly) { fly.p0.add(anchor); fly.p1.add(anchor); fly.q0.add(anchor); fly.q1.add(anchor); }
    anchor.set(0, 0, 0);
    controls.enablePan = true;
    applyVisibility();
    markCamera();
}

function setCamera(kind) {
    stopFollow();
    camKind = kind;
    overview(kind === 'top');
    markCamera();
}
let camKind = 'overview';

function markCamera() {
    document.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('active', !follow && b.dataset.cam === camKind));
    document.querySelectorAll('[data-follow]').forEach((b) => {
        const on = +b.dataset.follow === follow;
        b.classList.toggle('active', on);
        if (b.classList.contains('chip-btn')) b.style.cssText = on ? `background:${b.dataset.color};border-color:${b.dataset.color}` : `border-left:4px solid ${b.dataset.color}`;
    });
}

function zoomBy(f) {
    const off = tmp.copy(camera.position).sub(controls.target);
    const len = clamp(off.length() * f, controls.minDistance, controls.maxDistance);
    const goal = off.setLength(len).add(controls.target).clone();
    flyTo(goal, controls.target.clone(), 0.25);
}

function updateCamera(dt) {
    if (follow) {
        const b = findBot(follow);
        if (b) {
            const p = botWorld(b, tmp);
            camera.position.add(p).sub(anchor);
            controls.target.add(p).sub(anchor);
            anchor.copy(p);
        }
    }
    if (fly) {
        fly.t = Math.min(1, fly.t + dt / fly.dur);
        const k = ease(fly.t);
        camera.position.lerpVectors(fly.p0, fly.p1, k).add(anchor);
        controls.target.lerpVectors(fly.q0, fly.q1, k).add(anchor);
        if (fly.t >= 1) fly = null;
    }
    controls.update();
}
controls.addEventListener('start', () => { if (fly && !follow) fly = null; });
canvas.addEventListener('wheel', () => { if (fly && follow && fly.t > 0.5) fly = null; }, { passive: true });

/** Phần màn hình bị bảng điều khiển che, để căn hình vào vùng còn trống. */
function panelInset() {
    if (floatingPanel.style.display === 'none') return { x: 0, y: 0 };
    if (viewport.clientWidth <= 720) return { x: 0, y: floatingPanel.offsetHeight / 2 };
    const right = floatingPanel.offsetLeft + floatingPanel.offsetWidth;
    return { x: viewport.clientWidth > 900 && floatingPanel.offsetLeft < 80 ? right / 2 : 0, y: 0 };
}

function resize() {
    const w = viewport.clientWidth, h = viewport.clientHeight;
    if (!w || !h) return;
    const inset = panelInset();
    camera.aspect = w / h;
    camera.setViewOffset(w, h, -inset.x, inset.y, w, h);
    renderer.setSize(w, h);
}

// ========================================================= KÉO KỆ TRÊN SÀN ===
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let arrange = false;
let drag = null;

function castFrom(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
}

function pickRack(e) {
    castFrom(e);
    if (mode === 'traditional' && state.original) return null; // kho cũ giữ nguyên như bản vẽ
    const list = state.racks.map((r) => (mode === 'traditional' && r.type === 'shuttle' ? tradViews : views).get(r.id)?.hit).filter(Boolean);
    return ray.intersectObjects(list, false)[0] || null;
}

/** Kiểm tra vị trí đặt kệ: trong kho, không đè kệ khác, còn chỗ cho thang nâng. Trả về lý do nếu không hợp lệ. */
function placementProblem(r, others) {
    const rect = rackRect(r);
    if (!insideRoom(rect, state.room)) return 'Kệ nằm ngoài nhà kho';
    if (others.some((o) => overlaps(rect, rackRect(o)))) return 'Kệ đang đè lên kệ khác';
    const all = [...others, r];
    if (r.type === 'shuttle' && !findAccess(r, all, state.room, state.gate).ok) return 'Đầu kệ không còn chỗ cho thang nâng';
    const blocked = others.find((o) => o.type === 'shuttle' && findAccess(o, others, state.room, state.gate).ok && !findAccess(o, all, state.room, state.gate).ok);
    return blocked ? `Che mất thang nâng của ${rackName(blocked)}` : null;
}

function hint(text, bad = false) {
    const el = $('drag-hint');
    el.hidden = !text;
    el.textContent = text || '';
    el.classList.toggle('bad', bad);
}
const ARRANGE_HINT = 'Giữ chuột trái lên kệ để kéo. Phím R: xoay 90°, Delete: xóa, Esc: thoát.';

function setArrange(on) {
    arrange = on;
    $('chk-drag').checked = on;
    if (!on && drag) cancelDrag();
    canvas.style.cursor = '';
    hint(on ? ARRANGE_HINT : null);
    updateOutlines();
}

function updateOutlines() {
    for (const r of state.racks) {
        for (const v of [views.get(r.id), tradViews.get(r.id)]) {
            if (!v) continue;
            v.outline.visible = arrange;
            v.outline.material.color.setHex(drag?.rack === r && drag.problem ? 0xff4d4d : r.id === selectedId ? 0xffd34d : 0x7f8ba3);
        }
    }
}

function moveView(r) { views.get(r.id)?.place(r); tradViews.get(r.id)?.place(r); }

// Nghe ở phần tử cha, pha capture: chặn OrbitControls xoay camera khi đang kéo kệ
container.addEventListener('pointerdown', (e) => {
    if (!arrange || e.button !== 0 || drag) return;
    const hit = pickRack(e);
    if (!hit) return;
    const rack = rackById(hit.object.userData.rackId);
    if (follow) stopFollow();
    fly = null;
    selectRack(rack.id);
    // Mặt phẳng kéo đi qua đúng điểm bấm nên kệ luôn nằm dưới con trỏ
    dragPlane.constant = -hit.point.y;
    drag = { rack, id: e.pointerId, dx: rack.x - hit.point.x, dz: rack.z - hit.point.z, x0: rack.x, z0: rack.z, problem: null, moved: false };
    controls.enabled = false;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
}, true);

canvas.addEventListener('pointermove', (e) => {
    if (!arrange) return;
    if (!drag) { if (e.buttons === 0) canvas.style.cursor = pickRack(e) ? 'grab' : ''; return; }
    if (e.pointerId !== drag.id) return;
    castFrom(e);
    const p = ray.ray.intersectPlane(dragPlane, tmp);
    if (!p) return;
    const { rack } = drag, f = footprint(rack), { length: L, width: W } = state.room;
    const snap = (v) => Math.round(v * 10) / 10;
    rack.x = round2(clamp(snap(p.x + drag.dx), 0, Math.max(0, L - f.w)));
    rack.z = round2(clamp(snap(p.z + drag.dz), 0, Math.max(0, W - f.d)));
    drag.moved = drag.moved || rack.x !== drag.x0 || rack.z !== drag.z0;
    drag.problem = placementProblem(rack, state.racks.filter((o) => o !== rack));
    moveView(rack);
    updateOutlines();
    hint(drag.problem ? `${drag.problem}. Thả ra kệ sẽ về chỗ cũ.` : `${rackName(rack)}: X ${fmt(rack.x, 2)} m, Z ${fmt(rack.z, 2)} m`, !!drag.problem);
});

function endDrag() {
    const d = drag;
    drag = null;
    controls.enabled = true;
    canvas.style.cursor = '';
    if (canvas.hasPointerCapture(d.id)) canvas.releasePointerCapture(d.id);
    hint(ARRANGE_HINT);
    return d;
}
function cancelDrag() {
    const d = endDrag();
    d.rack.x = d.x0; d.rack.z = d.z0;
    moveView(d.rack);
    updateOutlines();
}
canvas.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.problem) {
        const why = drag.problem;
        cancelDrag();
        message('rack-status', `${why}, đã trả về vị trí cũ.`, 'error');
        return;
    }
    const d = endDrag();
    if (d.moved) { message('rack-status', ''); state.auto = false; refresh(); }
});
canvas.addEventListener('pointercancel', (e) => { if (drag && e.pointerId === drag.id) cancelDrag(); });

canvas.addEventListener('dblclick', (e) => { // nhấp đúp vào xe để bám theo
    if (mode !== 'shuttle' || arrange) return;
    castFrom(e);
    let best = null, bestD = Infinity;
    for (const b of allBots()) {
        const p = botWorld(b, new THREE.Vector3());
        if (ray.ray.distanceToPoint(p) < 0.8) { const d = p.distanceTo(camera.position); if (d < bestD) { bestD = d; best = b.no; } }
    }
    if (best) startFollow(best);
});

window.addEventListener('keydown', (e) => {
    if (!arrange || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'checkbox') return;
    if (e.key === 'Escape') { if (drag) cancelDrag(); else setArrange(false); return; }
    if (drag) return;
    if (e.key.toLowerCase() === 'r') rotateRack(selectedId);
    if (e.key === 'Delete') removeRack(selectedId);
});

function selectRack(id) {
    selectedId = id;
    renderConfig();
    renderRackList();
    updateOutlines();
}

function rotateRack(id) {
    const r = rackById(id);
    if (!r) return;
    const c = rackCenter(r), t = { ...r, rot: r.rot ? 0 : 1 }, f = footprint(t);
    t.x = round2(clamp(c.x - f.w / 2, 0, Math.max(0, state.room.length - f.w)));
    t.z = round2(clamp(c.z - f.d / 2, 0, Math.max(0, state.room.width - f.d)));
    const why = placementProblem(t, state.racks.filter((o) => o !== r));
    if (why) { message('rack-status', `Không xoay được: ${why.toLowerCase()}.`, 'error'); return; }
    Object.assign(r, t);
    state.auto = false;
    message('rack-status', '');
    refresh();
}

function removeRack(id) {
    const r = rackById(id);
    if (!r) return;
    const name = rackName(r);
    state.racks = state.racks.filter((o) => o.id !== id);
    state.auto = false;
    message('rack-status', `Đã xóa ${name}.`);
    refresh();
}

/** Tìm chỗ trống cho kệ mới, ưu tiên phía trước (gần camera) để không bị kệ khác che. */
function findSpot(r) {
    const f = footprint(r), { length: L, width: W } = state.room;
    for (let z = round2(W - f.d - 0.5); z >= 0; z = round2(z - 0.5)) {
        for (let x = 0.5; x <= L - f.w + 1e-6; x += 0.5) {
            const t = { ...r, x, z };
            if (!placementProblem(t, state.racks)) return t;
        }
    }
    return null;
}

function addRack(candidates) {
    if (state.racks.length >= MAX_RACKS) { message('rack-status', `Tối đa ${MAX_RACKS} kệ.`, 'error'); return; }
    for (const c of candidates) {
        const r = findSpot(c);
        if (!r) continue;
        state.racks.push(r);
        state.auto = false;
        selectedId = r.id;
        refresh();
        setArrange(true);
        message('rack-status', `Đã thêm ${rackName(r)}. Kéo trong khung 3D để đổi vị trí.`);
        return;
    }
    message('rack-status', 'Không còn chỗ trống đủ lớn. Hãy tăng kích thước kho hoặc dời bớt kệ.', 'error');
}

// ================================================================ GIAO DIỆN ===
let showRoute = true;

function message(id, text, kind = '') {
    const el = $(id);
    el.textContent = text;
    el.className = `status-msg ${kind}`;
}

const maxTierNow = () => (mode === 'traditional' && state.original ? trad.tiers : Math.max(1, ...state.racks.map((r) => (r.type === 'shuttle' && mode === 'traditional' ? trad.tiers : r.tiers))));

function setTier(n) {
    tierFilter = n;
    blockViews().forEach((v) => { v.sim.setMaxTier(n); });
    applyVisibility();
    renderTierButtons();
    updateStatus();
}

function renderTierButtons() {
    const bar = $('tier-buttons');
    bar.replaceChildren();
    for (let t = 0; t <= maxTierNow(); t++) {
        const b = document.createElement('button');
        b.className = 'tier-btn';
        b.textContent = t || 'Tất cả';
        b.dataset.tier = t || 'all';
        b.classList.toggle('active', (t || Infinity) === tierFilter);
        b.onclick = () => setTier(t || Infinity);
        bar.append(b);
    }
}

function renderFollowButtons() {
    const box = $('follow-buttons'), list = $('shuttle-status');
    box.replaceChildren(); list.replaceChildren();
    if (mode !== 'shuttle') {
        const p = document.createElement('p');
        p.className = 'hint'; p.textContent = 'Chuyển sang Kho 4-Way Shuttle để theo dõi từng xe.';
        list.append(p);
    } else {
        for (const b of allBots()) {
            const chip = document.createElement('button');
            chip.className = 'chip-btn'; chip.textContent = `Bám Shuttle ${b.no}`;
            chip.dataset.follow = b.no; chip.dataset.color = cssColor(b.color);
            chip.onclick = () => startFollow(b.no);
            box.append(chip);
            const row = document.createElement('button');
            row.className = 'sh-row'; row.dataset.follow = b.no; row.title = `Bám theo Shuttle ${b.no}`;
            const dot = document.createElement('i'); dot.style.background = cssColor(b.color);
            const txt = document.createElement('span'), name = document.createElement('b'), st = document.createElement('em'), lvl = document.createElement('span');
            name.textContent = `Shuttle ${b.no}`;
            txt.append(name, st); row.append(dot, txt, lvl);
            row.onclick = () => startFollow(b.no);
            row._st = st; row._lvl = lvl;
            list.append(row);
        }
    }
    markCamera();
}

function updateStatus() {
    let stored = 0, cap = 0, cin = 0, cout = 0, rate = 0;
    if (mode === 'shuttle') {
        for (const v of blockViews()) {
            const { sim } = v;
            stored += sim.stored(); cap += sim.capacity; cin += sim.counts.in; cout += sim.counts.out;
            if (sim.time > 60) rate += (sim.counts.in + sim.counts.out) / sim.time * 3600;
        }
        const bots = allBots();
        document.querySelectorAll('.sh-row').forEach((row) => {
            const b = bots.find((x) => x.no === +row.dataset.follow);
            if (!b) return;
            row._st.textContent = b.s.state;
            row._lvl.textContent = `Tầng ${b.s.tier}${b.s.load ? ' · có hàng' : ''}`;
        });
    } else {
        for (const v of tradViews.values()) for (const cells of v.slots) if (cells) { cap += cells.length; stored += cells.filter((c) => c.full).length; }
        cin = tradStats.in; cout = tradStats.out;
    }
    $('st-fill').textContent = cap ? `${fmt(stored / cap * 100)}%` : '-';
    $('st-fill').title = `${fmt(stored)} / ${fmt(cap)} pallet`;
    $('st-in').textContent = fmt(cin);
    $('st-out').textContent = fmt(cout);
    $('st-rate').textContent = rate ? fmt(rate) : '-';
}

function renderKpis() {
    const k = state.original ? computeKpisFromOriginal(state, trad) : computeKpis(state.racks, trad), pct = (v) => `${fmt(v * 100)}%`, has = k.zone > 0;
    const set = (id, v) => { $(id).textContent = has ? v : '-'; };
    set('kpi-trad-cap', fmt(k.trad.cap));
    set('kpi-shuttle-cap', `${fmt(k.shuttle.cap)} (${k.gain >= 0 ? '+' : ''}${fmt(k.gain * 100)}%)`);
    set('kpi-trad-den', pct(k.trad.density)); set('kpi-shuttle-den', pct(k.shuttle.density));
    set('kpi-trad-aisle', pct(k.trad.aisle)); set('kpi-shuttle-aisle', pct(k.shuttle.aisle));
    set('kpi-trad-m2', fmt(k.trad.perM2, 2)); set('kpi-shuttle-m2', fmt(k.shuttle.perM2, 2));
    $('kpi-aisle-label').textContent = k.whole ? 'Lối đi, khu chờ, khác' : 'Tỷ lệ lối đi';
    $('kpi-note').textContent = has && k.whole
        ? `Tính trên toàn bộ ${fmt(k.zone)} m² sàn kho. Kho truyền thống lấy vị trí kệ từ bản vẽ, tạm tính ${trad.tiers} tầng (chỉnh ở mục Cấu hình).`
        : has
        ? `Tính trên cùng ${fmt(k.zone)} m² khu kệ (gồm ô thang nâng, chưa gồm băng tải và kệ thường).`
        : 'Chưa có cụm kệ shuttle nào để so sánh.';
}

const currentBlock = () => { const r = rackById(selectedId); return r && r.type === 'shuttle' ? r : shuttleRacks()[0]; };

function renderConfig() {
    const { room } = state, r = currentBlock();
    const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
    set('inpL', room.length); set('inpW', room.width); set('inpH', room.height);
    set('tradAisle', trad.aisle); set('tradTiers', trad.tiers);
    $('block-config').hidden = !r;
    if (r) {
        $('cfg-block').replaceChildren(...shuttleRacks().map((o) => new Option(rackName(o), o.id, false, o === r)));
        set('cfgCols', r.cols); set('cfgRows', storeRows(r)); set('cfgTiers', r.tiers); set('cfgTierH', r.tierH);
        set('cfgCellX', r.cellX); set('cfgPitchZ', r.pitchZ); set('cfgShuttles', r.shuttles); set('cfgFill', Math.round(r.fill * 100));
        $('cfgShuttles').max = maxShuttles(r);
    }
    // Cảnh báo cấu hình không khả thi
    const warn = [];
    for (const o of state.racks) {
        const rect = rackRect(o), name = rackName(o);
        if (!insideRoom(rect, room)) warn.push(`${name} dài ${fmt(rect.x1 - rect.x0, 1)} × rộng ${fmt(rect.z1 - rect.z0, 1)} m, vượt ra ngoài kho.`);
        else if (o.type === 'shuttle' && !findAccess(o, state.racks, room, state.gate).ok) warn.push(`${name} không còn chỗ đặt thang nâng ở hai đầu.`);
        if (rackHeight(o) > room.height + 0.01) warn.push(`${name} cao ${fmt(rackHeight(o), 1)} m, vượt trần kho ${fmt(room.height, 1)} m.`);
        if (state.racks.some((q) => q !== o && overlaps(rect, rackRect(q)))) warn.push(`${name} đang đè lên kệ khác.`);
    }
    if (r && trad.tiers * r.tierH + 0.15 > room.height + 0.01) warn.push('Kho truyền thống có số tầng cao hơn trần kho.');
    message('cfg-warn', warn.slice(0, 3).join(' ') + (warn.length > 3 ? ` Và ${warn.length - 3} cảnh báo khác.` : ''), 'warn');
}

function renderRackList() {
    const box = $('rack-list');
    box.replaceChildren(...state.racks.map((r) => {
        const row = document.createElement('div');
        row.className = `rack-item${r.id === selectedId ? ' active' : ''}`;
        const info = document.createElement('div'), b = document.createElement('b'), s = document.createElement('span');
        b.textContent = rackName(r);
        s.textContent = r.type === 'shuttle' ? `${r.cols} cột × ${storeRows(r)} hàng × ${r.tiers} tầng` : `${fmt(r.l, 2)} × ${fmt(r.w, 2)} × ${fmt(r.h, 2)} m, ${r.tiers} tầng`;
        info.append(b, s);
        info.style.cursor = 'pointer';
        info.onclick = () => selectRack(r.id);
        const rot = document.createElement('button');
        rot.textContent = 'Xoay'; rot.onclick = () => { selectedId = r.id; rotateRack(r.id); };
        const del = document.createElement('button');
        del.textContent = 'Xóa'; del.className = 'del'; del.onclick = () => removeRack(r.id);
        row.append(info, rot, del);
        return row;
    }));
}

function setMode(m) {
    mode = m;
    if (m !== 'shuttle') stopFollow();
    $('btn-mode-trad').classList.toggle('active', m === 'traditional');
    $('btn-mode-shuttle').classList.toggle('active', m === 'shuttle');
    document.querySelectorAll('[data-focus="shuttle"],[data-focus="lift"],[data-focus="conveyor"]').forEach((b) => { b.disabled = m !== 'shuttle'; b.style.opacity = b.disabled ? 0.45 : ''; });
    message('io-status', '');
    refresh();
}
$('btn-mode-trad').onclick = () => setMode('traditional');
$('btn-mode-shuttle').onclick = () => setMode('shuttle');

// --- Góc nhìn ---
document.querySelectorAll('[data-cam]').forEach((b) => { b.onclick = () => setCamera(b.dataset.cam); });
$('btn-zoom-in').onclick = () => zoomBy(0.7);
$('btn-zoom-out').onclick = () => zoomBy(1 / 0.7);
$('chk-route').onchange = (e) => { showRoute = e.target.checked; };

document.querySelectorAll('#explore-buttons .chip-btn').forEach((btn) => {
    btn.onclick = () => {
        const r = currentBlock();
        if (!r) return;
        if (btn.dataset.focus === 'shuttle') { startFollow(views.get(r.id).firstNo); return; }
        stopFollow();
        camKind = null; markCamera();
        const v = views.get(r.id), { sim } = v, tv = tradViews.get(r.id), isT = mode === 'traditional';
        const H = rackHeight(r), a = r.aisles[Math.floor((r.aisles.length - 1) / 2)];
        if (isT && state.original) { overview(); return; }
        const near = sim.pathAt('in', sim.pathLen.in * 0.6), end = sim.pathAt('out', sim.pathLen.out), liftZ = (sim.Z(sim.lifts.in.row) + sim.Z(sim.lifts.out.row)) / 2;
        const spots = {
            rack: [0, H * 0.45, 0, Math.max(9, sim.W)],
            aisle: isT ? [tv.cx, 1, tv.z0 + tv.plan.aislesZ[0], 8] : [sim.X(sim.midCol), H * 0.8, sim.Z(a), 8],
            lift: [sim.X(sim.liftCol), H * 0.4, liftZ, Math.max(8, H * 1.3)],
            conveyor: [near[0], CONV_TOP, liftZ === near[1] ? liftZ : (liftZ + near[1]) / 2, 7],
            forklift: isT ? [tv.cx - tv.plan.envW * 0.2, 1, tv.z0 + tv.plan.aislesZ[0], 6] : [v.forklift ? v.forklift.position.x : end[0] + sim.side * (state.gate ? 1.5 : 0), 1, end[1], 7]
        };
        const [x, y, z, d] = spots[btn.dataset.focus];
        const target = v.group.localToWorld(new THREE.Vector3(x, y, z));
        const dir = v.group.localToWorld(new THREE.Vector3(x + sim.side * 0.75, y + 0.6, z + 0.55)).sub(target).normalize();
        flyTo(target.clone().addScaledVector(dir, d), target);
    };
});

// --- Nhập / xuất, tốc độ ---
function manualIO(type) {
    const word = type === 'in' ? 'nhập' : 'xuất';
    if (mode === 'traditional') {
        const ok = [...tradViews.values()].some((v) => v.toggle(type === 'in', tierFilter));
        if (ok) tradStats[type]++;
        message('io-status', ok ? `Đã ${word} 1 pallet.` : type === 'in' ? 'Kho đã đầy, không nhập thêm được.' : 'Kho đang trống, không còn hàng để xuất.', ok ? '' : 'error');
        updateStatus();
        return;
    }
    const list = blockViews().sort((a, b) => a.sim.queue.length - b.sim.queue.length);
    const v = list.find((b) => b.sim.enqueue(type));
    if (!v) { message('io-status', list.some((b) => b.sim.queue.length >= 20) ? 'Hàng chờ đã đủ 20 lệnh, đợi xe xử lý bớt.' : type === 'in' ? 'Các tầng đang hiển thị đã đầy.' : 'Các tầng đang hiển thị không còn hàng để xuất.', 'error'); return; }
    message('io-status', `Đã giao lệnh ${word}, xe sẽ làm ngay sau việc hiện tại.${simSpeed === 0 ? ' Mô phỏng đang dừng, hãy chọn tốc độ 1x để chạy.' : ''}`);
}
$('btn-inbound').onclick = () => manualIO('in');
$('btn-outbound').onclick = () => manualIO('out');
$('chk-auto').onchange = (e) => { autoRun = e.target.checked; blockViews().forEach((v) => { v.sim.auto = autoRun; }); };
document.querySelectorAll('#speed-buttons .tier-btn').forEach((btn) => {
    btn.onclick = () => {
        document.querySelectorAll('#speed-buttons .tier-btn').forEach((b) => b.classList.toggle('active', b === btn));
        simSpeed = parseFloat(btn.dataset.speed);
    };
});

// --- Cấu hình kho & kệ ---
const readNum = (id, lo, hi, def, int) => {
    const v = parseFloat($(id).value.replace(',', '.'));
    const n = Number.isFinite(v) ? clamp(int ? Math.round(v) : round2(v), lo, hi) : def;
    $(id).value = n;
    return n;
};

function keepInside() {
    for (const r of state.racks) {
        const f = footprint(r);
        r.x = round2(clamp(r.x, 0, Math.max(0, state.room.length - f.w)));
        r.z = round2(clamp(r.z, 0, Math.max(0, state.room.width - f.d)));
    }
}

function resizeRoom(L, W, H) {
    const kx = L / state.room.length, kz = W / state.room.width;
    state.floor = state.floor.map(([x, z]) => [round2(x * kx), round2(z * kz)]);
    state.walls = state.walls.map(([a, b, c, d]) => [round2(a * kx), round2(b * kz), round2(c * kx), round2(d * kz)]);
    const box = (b) => ({ x: round2(b.x * kx), z: round2(b.z * kz), l: round2(b.l * kx), w: round2(b.w * kz) });
    if (state.doors) state.doors = state.doors.map((d) => ({ ...d, x1: round2(d.x1 * kx), x2: round2(d.x2 * kx), z1: round2(d.z1 * kz), z2: round2(d.z2 * kz) }));
    if (state.gate) state.gate = { ...state.gate, x: round2(state.gate.x * kx), z: round2(state.gate.z * kz) };
    if (state.original) state.original = state.original.map(box);
    if (state.blocked) state.blocked = state.blocked.map(box);
    state.room = { length: L, width: W, height: H };
    if (state.auto && redesign()) return; // kho đang ở phương án tự tối ưu: tính lại theo kích thước mới
    keepInside();
}

['inpL', 'inpW', 'inpH'].forEach((id) => $(id).addEventListener('change', () => {
    const { room } = state;
    resizeRoom(readNum('inpL', 3, 499, room.length), readNum('inpW', 3, 499, room.width), readNum('inpH', 2, 60, room.height));
    refresh({ room: true });
    renderResult();
    if (!follow) overview(camKind === 'top');
    socket.emit('update_room_config', state.room);
}));

$('cfg-block').onchange = (e) => selectRack(e.target.value);
['cfgCols', 'cfgRows', 'cfgTiers', 'cfgTierH', 'cfgCellX', 'cfgPitchZ', 'cfgShuttles', 'cfgFill'].forEach((id) => $(id).addEventListener('change', () => {
    const r = currentBlock();
    if (!r) return;
    const before = findAccess(r, state.racks, state.room, state.gate), rect0 = rackRect(r);
    r.cols = readNum('cfgCols', 1, 100, r.cols, true);
    const store = readNum('cfgRows', 2, 56, storeRows(r), true);
    if (store !== storeRows(r)) { r.rows = totalRows(store); r.aisles = planAisles(r.rows); }
    state.auto = false;
    r.tiers = readNum('cfgTiers', 1, 12, r.tiers, true);
    r.tierH = readNum('cfgTierH', 0.8, 3, r.tierH);
    r.cellX = readNum('cfgCellX', 0.9, 2.5, r.cellX);
    r.pitchZ = readNum('cfgPitchZ', 0.9, 2.5, r.pitchZ);
    r.shuttles = readNum('cfgShuttles', 1, maxShuttles(r), r.shuttles, true);
    r.fill = readNum('cfgFill', 0, 100, r.fill * 100, true) / 100;
    if (before.gated) { // giữ nguyên đầu kệ phía cửa để băng tải không bị kéo dài
        const rect1 = rackRect(r), lowEnd = r.rot ? before.side > 0 : before.side < 0; // đầu có thang nâng nằm về phía tọa độ nhỏ
        if (!lowEnd) { if (r.rot) r.z = round2(r.z + rect0.z1 - rect1.z1); else r.x = round2(r.x + rect0.x1 - rect1.x1); }
    }
    keepInside();
    refresh();
}));
['tradAisle', 'tradTiers'].forEach((id) => $(id).addEventListener('change', () => {
    trad = { aisle: readNum('tradAisle', 1.5, 6, trad.aisle), tiers: readNum('tradTiers', 1, 12, trad.tiers, true) };
    refresh();
    renderResult();
}));

$('chk-drag').onchange = (e) => setArrange(e.target.checked);
$('btn-add-block').onclick = () => {
    const { id, x, z, ...base } = currentBlock() || makeShuttleRack();
    const small = (cols, rows, shuttles) => makeShuttleRack({ ...base, rot: 0, cols, rows, aisles: planAisles(rows), shuttles });
    addRack([makeShuttleRack(base), small(6, 5, 1), small(4, 5, 1), small(3, 3, 1)]);
};
$('btn-add-rack').onclick = () => {
    const o = { l: readNum('rackL', 0.5, 60, 3), w: readNum('rackW', 0.5, 20, 1.2), h: readNum('rackH', 0.5, 30, 4), tiers: readNum('rackT', 1, 12, 4, true) };
    addRack([makeStaticRack(o), makeStaticRack({ ...o, rot: 1 })]);
};

// ============================================================ FILE LAYOUT KHO ===
let drawing = null; // { dataUrl, isPdf, name, aspect }
let detected = null; // kết quả AI đọc bản vẽ: { room, floor, doors, original, blocked, sizeSource }
let job = 0;         // bỏ qua kết quả cũ khi người dùng đã chọn file khác

const wallsOf = (floor) => floor.map((p, i) => { const q = floor[(i + 1) % floor.length]; return [p[0], p[1], q[0], q[1]]; });

/** Thiết kế lại kho hiện tại thành phương án shuttle tối ưu. Trả về false nếu kho quá nhỏ. */
function redesign() {
    const b = currentBlock();
    const opt = b ? { tierH: b.tierH, cellX: b.cellX, pitchZ: b.pitchZ, fill: b.fill } : {};
    const best = optimizeLayout(state, opt);
    if (!best) return false;
    Object.assign(state, { floor: best.floor, walls: wallsOf(best.floor), racks: [best.rack], gate: best.gate, auto: true });
    selectedId = best.rack.id;
    return true;
}

/** Tóm tắt trước / sau khi tối ưu. */
function renderResult() {
    const box = $('optimize-result'), r = state.gate && shuttleRacks()[0];
    box.hidden = !r;
    if (!r) return;
    const k = state.original ? computeKpisFromOriginal(state, trad) : null, access = findAccess(r, state.racks, state.room, state.gate);
    const cap = shuttleRacks().reduce((s, o) => s + o.cols * storeRows(o) * o.tiers, 0), g = state.gate;
    const cargo = (state.doors || []).filter((d) => d.kind === 'cargo').length;
    const lines = [
        ['Sức chứa', k ? `${fmt(k.trad.cap)} → ${fmt(cap)} pallet` : `${fmt(cap)} pallet`],
        ['Kệ', `${r.cols} cột × ${storeRows(r)} hàng × ${r.tiers} tầng, ${r.aisles.length} đường chính`],
        ['Cửa hàng', access.gated ? `${cargo > 1 ? `${cargo} cửa → ` : ''}1 cửa nhập/xuất chung${g.proposed ? ' (vị trí đề xuất)' : ''}` : 'Kệ đã bị dời, băng tải chưa nối được về cửa chung'],
        ['Băng tải', `${fmt(pathLength(access.paths.in) + pathLength(access.paths.out), 1)} m, gồm 1 tuyến nhập và 1 tuyến xuất`]
    ];
    $('optimize-list').replaceChildren(...lines.flatMap(([a, b]) => { const t = document.createElement('dt'), d = document.createElement('dd'); t.textContent = a; d.textContent = b; return [t, d]; }));
    const notes = [];
    if (!g.proposed && g.width < 2.6) notes.push(`Cửa hiện rộng khoảng ${fmt(g.width, 1)} m, cần mở lên tối thiểu 2,6 m để đủ hai băng tải.`);
    notes.push(`Tính theo chiều cao kho ${fmt(state.room.height, 1)} m, mỗi tầng ${fmt(r.tierH, 2)} m, kệ cách tường 0,5 m. Đổi ở mục Cấu hình nếu khác thực tế.`);
    $('optimize-note').textContent = notes.join(' ');
}

function applyDesign(base, text, kind = '') {
    const height = state.room.height, prev = state;
    state = { racks: [], ...base, room: { length: base.room.length, width: base.room.width, height } };
    selectedId = null;
    if (!redesign()) {
        state = prev;
        selectedId = shuttleRacks()[0]?.id ?? state.racks[0]?.id ?? null;
        message('layout-status', `Kho ${fmt(base.room.length, 1)} × ${fmt(base.room.width, 1)} m quá nhỏ để đặt hệ thống shuttle. Hãy kiểm tra lại kích thước đã nhập.`, 'error');
        return;
    }
    const next = state;
    state = prev;
    if (mode !== 'shuttle') setMode('shuttle');
    applyLayout(next, text, kind);
}

/** Dựng lại từ kết quả AI, theo kích thước người dùng nhập (nếu có). */
function designFromDrawing() {
    const { L: uL, W: uW } = drawingSize(), d = detected, ratio = d.room.length / d.room.width;
    const L = clamp(uL || (uW ? uW * ratio : d.room.length), 3, 499), W = clamp(uW || (uL ? uL / ratio : d.room.width), 3, 499);
    const kx = L / d.room.length, kz = W / d.room.width, box = (b) => ({ x: b.x * kx, z: b.z * kz, l: b.l * kx, w: b.w * kz });
    const base = {
        room: { length: round2(L), width: round2(W) }, floor: d.floor.map(([x, z]) => [round2(x * kx), round2(z * kz)]),
        doors: d.doors.map((q) => ({ kind: q.kind, x1: q.x1 * kx, x2: q.x2 * kx, z1: q.z1 * kz, z2: q.z2 * kz })), blocked: d.blocked.map(box)
    };
    if (d.original.length) base.original = d.original.map(box);
    const guess = d.sizeSource === 'estimate' && !uL && !uW;
    applyDesign(base, `Đã đọc bản vẽ (${d.original.length} dãy kệ cũ, ${d.doors.length} cửa) và thiết kế lại kho ${fmt(L, 1)} × ${fmt(W, 1)} m cho shuttle.${guess ? ' Kích thước này do AI ước lượng, hãy nhập số thật ở trên để tính lại cho đúng.' : ''}`, guess ? 'warn' : '');
}

/** Không có AI: vẫn tối ưu được theo hình chữ nhật đúng tỷ lệ bản vẽ. */
function designWithoutAi(why) {
    const { L: uL, W: uW } = drawingSize(), ratio = drawing?.aspect;
    const L = uL || (uW && ratio ? uW * ratio : 0), W = uW || (uL && ratio ? uL / ratio : 0);
    if (!(L >= 3 && W >= 3)) { message('layout-status', `${why} Hãy nhập kích thước kho ở trên, hệ thống sẽ tối ưu luôn mà không cần AI.`, 'error'); return; }
    const l = round2(Math.min(L, 499)), w = round2(Math.min(W, 499));
    applyDesign({ room: { length: l, width: w }, floor: [[0, 0], [l, 0], [l, w], [0, w]] }, `${why} Đã tối ưu tạm theo kho chữ nhật ${fmt(l, 1)} × ${fmt(w, 1)} m, chưa có vị trí cửa và kệ cũ. Bấm "Đọc lại bằng AI" để thử lại.`, 'warn');
}

/** Đo tỷ lệ dài / rộng của khung tường trên ảnh (tìm các nét đậm dài nhất). */
function measureAspect(cv) {
    const k = Math.min(1, 700 / Math.max(cv.width, cv.height)), w = Math.max(1, Math.round(cv.width * k)), h = Math.max(1, Math.round(cv.height * k));
    const t = document.createElement('canvas'); t.width = w; t.height = h;
    const g = t.getContext('2d', { willReadFrequently: true }); g.drawImage(cv, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data, col = new Array(w).fill(0), row = new Array(h).fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (px[i] + px[i + 1] + px[i + 2] < 590) { col[x]++; row[y]++; } }
    const range = (a) => { const top = Math.max(...a) * 0.4; return [a.findIndex((v) => v >= top), a.length - 1 - [...a].reverse().findIndex((v) => v >= top)]; };
    const [x0, x1] = range(col), [y0, y1] = range(row);
    return x1 - x0 > 20 && y1 - y0 > 20 ? (x1 - x0) / (y1 - y0) : null;
}

function applyLayout(next, text, kind = '') {
    stopFollow();
    setArrange(false);
    if (underlay) { underlay.dispose(); underlay = null; }
    state = next;
    selectedId = shuttleRacks()[0]?.id ?? state.racks[0]?.id ?? null;
    tierFilter = Infinity;
    keepInside();
    refresh({ room: true });
    setCamera('overview');
    message('layout-status', text, kind);
    renderResult();
}

const readAs = (file, how) => new Promise((ok, no) => {
    const fr = new FileReader();
    fr.onload = () => ok(fr.result);
    fr.onerror = () => no(new Error('Không đọc được file.'));
    fr[how](file);
});

/** Thu nhỏ ảnh lớn trước khi gửi đi để tải nhanh hơn. */
async function shrinkImage(dataUrl, max = 2200) {
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('File ảnh bị hỏng hoặc không đúng định dạng.')); img.src = dataUrl; });
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0, cv.width, cv.height);
    return { dataUrl: cv.toDataURL('image/jpeg', 0.88), aspect: measureAspect(cv) };
}

async function openLayoutFile(file) {
    if (!file) return;
    const ext = file.name.toLowerCase().split('.').pop();
    $('drawing-box').hidden = true;
    drawing = null; detected = null; job++;
    try {
        if (file.size > 18 * 1024 * 1024) throw new Error('File quá lớn (tối đa 18 MB).');
        if (ext === 'json' || ext === 'csv' || ext === 'txt') {
            const text = await readAs(file, 'readAsText');
            let next;
            if (ext === 'json') {
                let raw;
                try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('File JSON bị lỗi cú pháp.'); }
                next = normalizeLayout(raw);
            } else next = parseCsv(text);
            const n = next.racks.filter((r) => r.type === 'shuttle').length;
            applyLayout(next, `Đã mở ${file.name}: kho ${fmt(next.room.length, 2)} × ${fmt(next.room.width, 2)} m, ${n} cụm shuttle, ${next.racks.length - n} kệ thường.`);
        } else if (ext === 'pdf' || /^image\/(png|jpeg|webp)$/.test(file.type)) {
            const isPdf = ext === 'pdf';
            const raw = await readAs(file, 'readAsDataURL');
            drawing = { isPdf, name: file.name, ...(isPdf ? { dataUrl: raw.replace(/^data:[^;,]*/, 'data:application/pdf'), aspect: null } : await shrinkImage(raw)) };
            $('aiLen').value = ''; $('aiWid').value = '';
            $('drawing-preview').hidden = isPdf;
            if (!isPdf) $('drawing-preview').src = drawing.dataUrl;
            $('btn-underlay').hidden = isPdf;
            $('drawing-box').hidden = false;
            analyzeDrawing(); // tự đọc bản vẽ và tối ưu ngay, không cần bấm thêm
        } else if (ext === 'xlsx' || ext === 'xls') throw new Error('Trong Excel, chọn Save As > CSV UTF-8 rồi tải file CSV đó lên.');
        else if (ext === 'dwg' || ext === 'dxf') throw new Error('Hãy xuất bản vẽ CAD ra PDF hoặc PNG rồi tải lên.');
        else throw new Error('Định dạng chưa hỗ trợ. Hãy dùng CSV, JSON, PNG, JPG hoặc PDF.');
    } catch (err) {
        message('layout-status', err.message, 'error');
    }
}

$('layoutUpload').onchange = (e) => { openLayoutFile(e.target.files[0]); e.target.value = ''; };
const dz = $('drop-zone');
['dragenter', 'dragover'].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
dz.addEventListener('drop', (e) => openLayoutFile(e.dataTransfer.files[0]));
['dragover', 'drop'].forEach((t) => window.addEventListener(t, (e) => e.preventDefault())); // thả trượt ra ngoài không làm mất trang

const drawingSize = () => ({ L: parseFloat($('aiLen').value) || 0, W: parseFloat($('aiWid').value) || 0 });

async function analyzeDrawing() {
    if (!drawing) return;
    const btn = $('btn-ai'), { L, W } = drawingSize(), mine = ++job;
    btn.disabled = true;
    message('layout-status', 'AI đang đọc bản vẽ rồi sẽ tự tối ưu kho cho shuttle, có thể mất tới một phút rưỡi...', 'busy');
    let why = null;
    try {
        const res = await fetch('/api/analyze-layout', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageBase64: drawing.dataUrl, aspect: drawing.aspect, userLength: L, userWidth: W })
        });
        const data = await res.json().catch(() => ({ success: false, message: `Server trả lỗi ${res.status}.` }));
        if (mine !== job) return;
        if (!data.success) throw new Error(data.message);
        const { floor, doors, original, blocked } = normalizeLayout({ room: data.room, floor: data.floor, doors: data.doors, original: data.original, blocked: data.blocked });
        detected = { room: data.room, floor, doors: doors || [], original: original || [], blocked: blocked || [], sizeSource: data.sizeSource };
        designFromDrawing();
    } catch (err) {
        if (mine !== job) return;
        why = err instanceof TypeError ? 'Không kết nối được server.' : err.message;
        designWithoutAi(why);
    } finally { if (mine === job) btn.disabled = false; }
}
$('btn-ai').onclick = analyzeDrawing;
['aiLen', 'aiWid'].forEach((id) => $(id).addEventListener('change', () => { // nhập kích thước thật: tính lại ngay, không gọi AI nữa
    if (!drawing || $('btn-ai').disabled) return;
    if (detected) designFromDrawing(); else designWithoutAi('Chưa có kết quả đọc bản vẽ.');
}));

$('btn-optimize').onclick = () => {
    const fixed = state.racks.filter((r) => r.type === 'static');
    if (!state.original && fixed.length) state.original = fixed.map((r) => { const q = rackRect(r); return { x: q.x0, z: q.z0, l: q.x1 - q.x0, w: q.z1 - q.z0 }; });
    if (!redesign()) { message('layout-status', 'Kho hiện tại quá nhỏ để đặt hệ thống shuttle.', 'error'); return; }
    if (mode !== 'shuttle') setMode('shuttle');
    setArrange(false);
    refresh({ room: true });
    setCamera('overview');
    message('layout-status', 'Đã thiết kế lại kho cho shuttle.');
    renderResult();
};
$('btn-see-old').onclick = () => setMode('traditional');
$('btn-see-new').onclick = () => setMode('shuttle');

$('btn-underlay').onclick = () => {
    if (!drawing || drawing.isPdf) return;
    const { L, W } = drawingSize();
    new THREE.TextureLoader().load(drawing.dataUrl, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        if (underlay) underlay.dispose();
        underlay = tex;
        if (L >= 3 && W >= 3) resizeRoom(Math.min(L, 499), Math.min(W, 499), state.room.height);
        refresh({ room: true });
        setCamera('top');
        setArrange(true);
        message('layout-status', `Đã trải bản vẽ lên sàn ${fmt(state.room.length, 2)} × ${fmt(state.room.width, 2)} m. Kéo kệ vào đúng vị trí trên bản vẽ.`);
    });
};

function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('btn-template').onclick = () => download('mau-layout-kho.csv', '\uFEFF' + CSV_TEMPLATE, 'text/csv;charset=utf-8');
$('btn-export').onclick = () => download('layout-kho.json', serializeLayout(state), 'application/json');
$('btn-reset').onclick = () => { job++; drawing = null; detected = null; $('btn-ai').disabled = false; $('drawing-box').hidden = true; trad = { aisle: 3, tiers: 4 }; applyLayout(defaultLayout(), 'Đã đưa kho về cấu hình mặc định.'); };
$('btn-sample').onclick = async () => {
    try {
        const res = await fetch('layout.json');
        if (!res.ok) throw new Error();
        const next = normalizeLayout(await res.json());
        applyLayout(next, `Đã mở kho mẫu ${fmt(next.room.length, 2)} × ${fmt(next.room.width, 2)} m với ${next.racks.length} cụm kệ.`);
    } catch { message('layout-status', 'Không tải được kho mẫu.', 'error'); }
};

// ============================================================== BẢNG ĐIỀU KHIỂN ===
const floatingPanel = $('floating-panel');
const panelHeader = document.querySelector('.panel-header');
document.querySelectorAll('.collapsible').forEach((c) => {
    c.tabIndex = 0;
    c.setAttribute('role', 'button');
    const sync = () => c.setAttribute('aria-expanded', c.classList.contains('active'));
    const toggle = () => { c.classList.toggle('active'); sync(); };
    c.addEventListener('click', toggle);
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    sync();
});
$('btn-settings').onclick = () => { floatingPanel.style.display = floatingPanel.style.display === 'none' ? 'flex' : 'none'; resize(); };
$('btn-close-panel').onclick = () => { floatingPanel.style.display = 'none'; resize(); };

let panelDrag = null;
panelHeader.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || viewport.clientWidth <= 720) return;
    panelDrag = { x: e.clientX - floatingPanel.offsetLeft, y: e.clientY - floatingPanel.offsetTop };
    panelHeader.setPointerCapture(e.pointerId);
});
panelHeader.addEventListener('pointermove', (e) => {
    if (!panelDrag) return;
    floatingPanel.style.left = clamp(e.clientX - panelDrag.x, 0, Math.max(0, viewport.clientWidth - floatingPanel.offsetWidth)) + 'px';
    floatingPanel.style.top = clamp(e.clientY - panelDrag.y, 0, viewport.clientHeight - 50) + 'px';
});
['pointerup', 'pointercancel'].forEach((t) => panelHeader.addEventListener(t, () => { if (panelDrag) { panelDrag = null; resize(); } }));

// ================================================================ VÒNG LẶP ===
let last = performance.now(), statusAt = 0, lastLevel = null;

function frame(now, forcedDt) {
    const dt = forcedDt ?? Math.min(0.1, (now - last) / 1000);
    last = now;
    if (mode === 'shuttle' && !drag) blockViews().forEach((v) => v.update(dt * simSpeed, now / 1000));
    updateCamera(dt);
    if (follow) {
        const b = findBot(follow), lv = b ? Math.floor((b.s.y - BASE_Y) / b.view.spec.tierH + 0.02) : null;
        if (lv !== lastLevel) { lastLevel = lv; applyVisibility(); }
    } else lastLevel = null;
    if (now - statusAt > 200) { statusAt = now; updateStatus(); }
    renderer.render(scene, camera);
    axisCamera.position.copy(camera.position).sub(controls.target).setLength(2.6);
    axisCamera.quaternion.copy(camera.quaternion);
    axisRenderer.render(axisScene, axisCamera);
}

// Khung 3D không bao giờ được cuộn (trình duyệt có thể tự cuộn khi chuyển tiêu điểm vào ô trong bảng)
for (const el of [viewport, $('app-container'), $('floating-panel')]) el.addEventListener('scroll', () => { el.scrollTop = 0; el.scrollLeft = 0; });
window.addEventListener('resize', resize);
state = loadSaved() || defaultLayout();
resize();
refresh({ room: true });
renderResult();
overview();
fly.t = 1;
renderer.setAnimationLoop((t) => frame(performance.now()));
