import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DragControls } from 'three/addons/controls/DragControls.js';

const socket = io();

// --- KHỞI TẠO SCENE THREE.JS ---
const container = document.getElementById('scene-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a2e);

const camera = new THREE.PerspectiveCamera(55, container.clientWidth / container.clientHeight, 0.1, 1000);
camera.position.set(28, 22, 28);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(container.clientWidth, container.clientHeight);
renderer.shadowMap.enabled = true;
container.appendChild(renderer.domElement);

const ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
scene.add(ambientLight);
const dirLight = new THREE.DirectionalLight(0xffffff, 0.95);
dirLight.position.set(20, 35, 25);
scene.add(dirLight);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.target.set(12, 2, 9);

const gridHelper = new THREE.GridHelper(200, 100, 0x535353, 0x323248);
scene.add(gridHelper);

// --- AXIS GIZMO ---
const axisContainer = document.getElementById('axis-container');
const axisScene = new THREE.Scene();
const axisCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
axisCamera.position.z = 2;
const axisRenderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
axisRenderer.setSize(axisContainer.clientWidth, axisContainer.clientHeight);
axisContainer.appendChild(axisRenderer.domElement);
axisScene.add(new THREE.AxesHelper(1));

// --- TRẠNG THÁI HỆ THỐNG ---
let roomMesh = null;
let roomConfig = { length: 24, width: 18, height: 8 };
let currentWarehouseMode = 'shuttle'; // 'shuttle' | 'traditional'
let simSpeed = 1;
let cameraFollowMode = 'overview'; // 'overview' | 'top' | 'shuttle1' | 'shuttle2'

// Các nhóm đối tượng 3D
const simulationGroup = new THREE.Group();
scene.add(simulationGroup);

const customRackGroup = new THREE.Group();
scene.add(customRackGroup);
const customRacksList = [];

// Danh sách đối tượng phục vụ lọc tầng & animation
let tieredMeshes = [];
let palletMeshes = [];
let shuttles = [];
let liftPlatforms = [];
let keyZones = {}; // Lưu tọa độ các khu vực để camera focus

// --- TẠO NHÃN CHỮ NỔI (SPRITE) CHO XE SHUTTLE ---
function createLabelSprite(text, bgColor) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = bgColor;
    ctx.beginPath();
    ctx.roundRect(16, 16, 224, 64, 16);
    ctx.fill();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 48);

    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({ map: texture, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(2.2, 0.85, 1);
    return sprite;
}

// --- VẼ KHUNG KHO ---
function createRoom3D(length, width, height) {
    if (roomMesh) scene.remove(roomMesh);
    const geometry = new THREE.BoxGeometry(length, height, width);
    const material = new THREE.MeshStandardMaterial({
        color: 0xaaaaaa,
        transparent: true,
        opacity: 0.06,
        side: THREE.DoubleSide
    });
    roomMesh = new THREE.Mesh(geometry, material);

    const edges = new THREE.EdgesGeometry(geometry);
    const lineMaterial = new THREE.LineBasicMaterial({ color: 0xe94560 });
    roomMesh.add(new THREE.LineSegments(edges, lineMaterial));

    // Sàn kho sáng màu giúp dễ quan sát vạch kẻ & pallet
    const floorGeo = new THREE.PlaneGeometry(length, width);
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x25273d, roughness: 0.8 });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -height / 2 + 0.01;
    roomMesh.add(floor);

    roomMesh.position.set(length / 2, height / 2, width / 2);
    scene.add(roomMesh);
    roomConfig = { length, width, height };
}

// --- TẠO 1 KHỐI PALLET + THÙNG HÀNG ---
function createPalletBox(x, y, z, tier, visible = true) {
    const group = new THREE.Group();
    // Đế pallet gỗ
    const base = new THREE.Mesh(
        new THREE.BoxGeometry(0.95, 0.12, 0.95),
        new THREE.MeshStandardMaterial({ color: 0x8d6e63 })
    );
    base.position.y = 0.06;
    group.add(base);

    // Kiện hàng carton
    const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.85, 0.65, 0.85),
        new THREE.MeshStandardMaterial({ color: 0xd7b889, roughness: 0.6 })
    );
    box.position.y = 0.44;
    const edges = new THREE.EdgesGeometry(box.geometry);
    box.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x9e7b4f })));
    group.add(box);

    group.position.set(x, y, z);
    group.visible = visible;
    group.userData = { tier, occupied: visible };
    simulationGroup.add(group);
    tieredMeshes.push(group);
    palletMeshes.push(group);
    return group;
}

// --- TẠO XE NÂNG (FORKLIFT) ---
function createForklift(x, z, rotY = 0) {
    const fl = new THREE.Group();
    const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.4, 1.0, 0.9),
        new THREE.MeshStandardMaterial({ color: 0xf39c12 })
    );
    body.position.set(0, 0.6, 0);
    fl.add(body);

    const cabin = new THREE.Mesh(
        new THREE.BoxGeometry(0.8, 0.9, 0.8),
        new THREE.MeshStandardMaterial({ color: 0x2c3e50 })
    );
    cabin.position.set(-0.1, 1.5, 0);
    fl.add(cabin);

    const mast = new THREE.Mesh(
        new THREE.BoxGeometry(0.15, 2.4, 0.7),
        new THREE.MeshStandardMaterial({ color: 0x34495e })
    );
    mast.position.set(0.8, 1.2, 0);
    fl.add(mast);

    fl.position.set(x, 0, z);
    fl.rotation.y = rotY;
    simulationGroup.add(fl);
    return fl;
}

// --- XÂY DỰNG MÔ HÌNH 1: KHO 4-WAY SHUTTLE PALLET (GIỐNG MẪU VINATECH) ---
function buildShuttleWarehouse() {
    clearSimulation();
    const tiers = 6;
    const tierH = 1.05;
    const cols = 10; // Trục X
    const rows = 8;  // Trục Z (có đường chính ở giữa row 3-4)
    const cellSize = 1.25;
    const startX = 4.5;
    const startZ = 2.5;
    const mainAisleZ = startZ + 4 * cellSize; // Đường chính chạy dọc trục X

    keyZones = {
        rack: new THREE.Vector3(startX + 5, 3, startZ + 4),
        shuttle: new THREE.Vector3(startX + 4, 2.5, mainAisleZ),
        aisle: new THREE.Vector3(startX + 5, 2.5, mainAisleZ),
        lift: new THREE.Vector3(startX - 1.2, 3, startZ + 2),
        conveyor: new THREE.Vector3(startX - 4, 1, startZ + 2),
        forklift: new THREE.Vector3(startX - 6.5, 1, startZ + 5)
    };

    const steelMat = new THREE.MeshStandardMaterial({ color: 0x95a5a6, metalness: 0.4 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0xe67e22 });

    // 1. Dựng hệ thống kệ mật độ cao (High-Density Racks)
    for (let r = 0; r <= rows; r++) {
        const zPos = startZ + r * cellSize + (r >= 4 ? cellSize : 0); // Chừa 1 làn cho Đường chính
        // Cột đứng
        for (let c = 0; c <= cols; c++) {
            const xPos = startX + c * cellSize;
            const pillar = new THREE.Mesh(
                new THREE.BoxGeometry(0.08, tiers * tierH, 0.08),
                steelMat
            );
            pillar.position.set(xPos, (tiers * tierH) / 2, zPos);
            simulationGroup.add(pillar);
        }

        // Thanh ray dẫn hướng theo từng tầng
        if (r < rows) {
            const laneZ = zPos + cellSize / 2;
            for (let t = 1; t <= tiers; t++) {
                const yPos = (t - 1) * tierH + 0.1;
                const rail = new THREE.Mesh(
                    new THREE.BoxGeometry(cols * cellSize, 0.06, cellSize * 0.85),
                    railMat
                );
                rail.position.set(startX + (cols * cellSize) / 2, yPos, laneZ);
                rail.userData = { tier: t };
                simulationGroup.add(rail);
                tieredMeshes.push(rail);

                // Xếp pallet ngẫu nhiên (tỷ lệ lấp đầy ~78%)
                for (let c = 0; c < cols; c++) {
                    const hasPallet = Math.random() > 0.22;
                    createPalletBox(
                        startX + c * cellSize + cellSize / 2,
                        yPos + 0.03,
                        laneZ,
                        t,
                        hasPallet
                    );
                }
            }
        }
    }

    // Đường ray chính (Main Aisle) chạy xuyên tâm ở giữa
    for (let t = 1; t <= tiers; t++) {
        const yPos = (t - 1) * tierH + 0.1;
        const mainRail = new THREE.Mesh(
            new THREE.BoxGeometry(cols * cellSize + 1.5, 0.08, cellSize * 0.9),
            new THREE.MeshStandardMaterial({ color: 0x3498db })
        );
        mainRail.position.set(startX + (cols * cellSize) / 2 - 0.5, yPos, mainAisleZ + cellSize / 2);
        mainRail.userData = { tier: t };
        simulationGroup.add(mainRail);
        tieredMeshes.push(mainRail);
    }

    // 2. Thang nâng Nhập (#5) & Thang nâng Xuất (#6)
    const liftPositions = [
        { x: startX - 0.9, z: startZ + 1.5, color: 0x00a8ff }, // Thang nhập
        { x: startX - 0.9, z: startZ + 6.8, color: 0x00a8ff }  // Thang xuất
    ];

    liftPositions.forEach((lp, idx) => {
        // Khung tháp thang nâng
        const towerH = tiers * tierH + 0.6;
        const frame = new THREE.Mesh(
            new THREE.BoxGeometry(1.3, towerH, 1.3),
            new THREE.MeshStandardMaterial({ color: lp.color, transparent: true, opacity: 0.25 })
        );
        frame.add(new THREE.LineSegments(
            new THREE.EdgesGeometry(frame.geometry),
            new THREE.LineBasicMaterial({ color: lp.color })
        ));
        frame.position.set(lp.x, towerH / 2, lp.z);
        simulationGroup.add(frame);

        // Bàn nâng màu vàng di chuyển lên xuống
        const platform = new THREE.Mesh(
            new THREE.BoxGeometry(1.15, 0.15, 1.15),
            new THREE.MeshStandardMaterial({ color: 0xf1c40f })
        );
        platform.position.set(lp.x, 1.2 + idx * 2, lp.z);
        simulationGroup.add(platform);
        liftPlatforms.push({ mesh: platform, minY: 0.6, maxY: tiers * tierH - 0.5, dir: idx === 0 ? 1 : -1 });

        // 3. Băng tải (Conveyor) nối từ thang nâng ra khu vực dock
        const conv = new THREE.Mesh(
            new THREE.BoxGeometry(3.8, 0.2, 1.1),
            new THREE.MeshStandardMaterial({ color: 0x7f8c8d })
        );
        conv.position.set(lp.x - 2.6, 0.6, lp.z);
        simulationGroup.add(conv);

        // Cổng quét mã vạch trên băng tải nhập
        if (idx === 0) {
            const scanner = new THREE.Mesh(
                new THREE.BoxGeometry(0.4, 1.2, 1.3),
                new THREE.MeshStandardMaterial({ color: 0xecf0f1 })
            );
            scanner.position.set(lp.x - 2.2, 1.2, lp.z);
            simulationGroup.add(scanner);
        }
    });

    // 4. Tủ điều khiển (#10) & 2 Xe nâng khu vực xuất/nhập
    const cabinet = new THREE.Mesh(
        new THREE.BoxGeometry(0.7, 1.8, 0.9),
        new THREE.MeshStandardMaterial({ color: 0xdcdde1 })
    );
    cabinet.position.set(startX - 1.2, 0.9, mainAisleZ + 0.6);
    simulationGroup.add(cabinet);

    createForklift(startX - 5.5, startZ + 1.5, 0);
    createForklift(startX - 5.5, startZ + 6.8, 0);

    // 5. Tạo 2 Robot 4-Way Shuttle (Xe 1 màu xanh ngọc, Xe 2 màu tím)
    const shuttleConfigs = [
        { name: 'Xe 1', color: 0x00b894, badge: '#00b894', tier: 3, z: mainAisleZ + cellSize / 2, x: startX + 2 },
        { name: 'Xe 2', color: 0x6c5ce7, badge: '#6c5ce7', tier: 4, z: mainAisleZ + cellSize / 2, x: startX + 8 }
    ];

    shuttleConfigs.forEach((cfg, idx) => {
        const bot = new THREE.Group();
        const chassis = new THREE.Mesh(
            new THREE.BoxGeometry(1.05, 0.22, 0.95),
            new THREE.MeshStandardMaterial({ color: cfg.color, metalness: 0.5 })
        );
        bot.add(chassis);

        // Pallet hàng đặt trên lưng shuttle
        const cargo = new THREE.Mesh(
            new THREE.BoxGeometry(0.8, 0.55, 0.8),
            new THREE.MeshStandardMaterial({ color: 0xeccc68 })
        );
        cargo.position.y = 0.38;
        bot.add(cargo);

        const label = createLabelSprite(cfg.name, cfg.badge);
        label.position.set(0, 1.35, 0);
        bot.add(label);

        const yLevel = (cfg.tier - 1) * tierH + 0.22;
        bot.position.set(cfg.x, yLevel, cfg.z);
        bot.userData = { tier: cfg.tier };
        simulationGroup.add(bot);
        tieredMeshes.push(bot);

        shuttles.push({
            mesh: bot,
            cargo,
            minX: startX + 0.6,
            maxX: startX + cols * cellSize - 0.6,
            mainZ: mainAisleZ + cellSize / 2,
            minZ: startZ + 0.6,
            maxZ: startZ + rows * cellSize + cellSize - 0.6,
            axis: 'x', // Di chuyển 4 hướng (trục X trên đường chính, trục Z rẽ vào lane)
            dir: idx === 0 ? 1 : -1,
            stepCounter: 0
        });
    });

    updateComparisonKPIs(cols * rows * tiers);
}

// --- XÂY DỰNG MÔ HÌNH 2: KHO TRUYỀN THỐNG (SELECTIVE RACK + LỐI ĐI XE NÂNG RỘNG) ---
function buildTraditionalWarehouse() {
    clearSimulation();
    const tiers = 4; // Xe nâng tầm cao thường khai thác 4 tầng
    const tierH = 1.25;
    const cols = 10;
    const rackRows = 4; // Chỉ đặt được 4 dãy kệ vì phải chừa lối đi xe nâng 3.4m
    const cellSize = 1.25;
    const startX = 5;
    const zPositions = [2.2, 3.6, 8.2, 9.6, 14.2]; // Cặp kệ đôi + lối đi rộng ở giữa

    keyZones = {
        rack: new THREE.Vector3(10, 2.5, 3.6),
        shuttle: new THREE.Vector3(10, 1.5, 6.0),
        aisle: new THREE.Vector3(10, 1.5, 6.0),
        lift: new THREE.Vector3(3, 1.5, 6.0),
        conveyor: new THREE.Vector3(3, 1.5, 11.8),
        forklift: new THREE.Vector3(8, 1.5, 6.0)
    };

    const steelMat = new THREE.MeshStandardMaterial({ color: 0x34495e });
    const beamMat = new THREE.MeshStandardMaterial({ color: 0xd35400 });

    zPositions.forEach((zPos, rIdx) => {
        for (let c = 0; c <= cols; c++) {
            const xPos = startX + c * cellSize;
            const pillar = new THREE.Mesh(
                new THREE.BoxGeometry(0.1, tiers * tierH, 0.1),
                steelMat
            );
            pillar.position.set(xPos, (tiers * tierH) / 2, zPos);
            simulationGroup.add(pillar);
        }

        for (let t = 1; t <= tiers; t++) {
            const yPos = (t - 1) * tierH + 0.15;
            const beam = new THREE.Mesh(
                new THREE.BoxGeometry(cols * cellSize, 0.08, 1.1),
                beamMat
            );
            beam.position.set(startX + (cols * cellSize) / 2, yPos, zPos);
            beam.userData = { tier: t };
            simulationGroup.add(beam);
            tieredMeshes.push(beam);

            for (let c = 0; c < cols; c++) {
                createPalletBox(
                    startX + c * cellSize + cellSize / 2,
                    yPos + 0.04,
                    zPos,
                    t,
                    Math.random() > 0.2
                );
            }
        }
    });

    // Vạch vàng phân làn lối đi xe nâng rộng
    [5.9, 11.9].forEach(aisleZ => {
        const aisleMark = new THREE.Mesh(
            new THREE.PlaneGeometry(cols * cellSize + 4, 2.8),
            new THREE.MeshStandardMaterial({ color: 0x34495e, side: THREE.DoubleSide })
        );
        aisleMark.rotation.x = -Math.PI / 2;
        aisleMark.position.set(startX + (cols * cellSize) / 2, 0.03, aisleZ);
        simulationGroup.add(aisleMark);
    });

    // Đặt 2 xe nâng hoạt động trong lối đi rộng
    createForklift(8, 5.9, 0);
    createForklift(13, 11.9, Math.PI);

    updateComparisonKPIs(cols * (rackRows + 1) * tiers);
}

function clearSimulation() {
    while (simulationGroup.children.length > 0) {
        simulationGroup.remove(simulationGroup.children[0]);
    }
    tieredMeshes = [];
    palletMeshes = [];
    shuttles = [];
    liftPlatforms = [];
}

function updateComparisonKPIs(activeCapacity) {
    // Tính toán tương đối giữa 2 mô hình trên cùng diện tích 24x18m
    const tradCap = 200;
    const shuttleCap = 480;
    document.getElementById('kpi-trad-cap').textContent = `${tradCap} pallets`;
    document.getElementById('kpi-shuttle-cap').textContent = `${shuttleCap} pallets (+140%)`;
    document.getElementById('kpi-trad-den').textContent = `45% diện tích`;
    document.getElementById('kpi-shuttle-den').textContent = `82% diện tích`;
}

// --- ANIMATION XE 4-WAY SHUTTLE & THANG NÂNG ---
function updateSimulationAnimation() {
    if (currentWarehouseMode !== 'shuttle') return;
    const dt = 0.03 * simSpeed;

    // 1. Thang nâng di chuyển lên xuống
    liftPlatforms.forEach(lift => {
        lift.mesh.position.y += lift.dir * dt * 0.8;
        if (lift.mesh.position.y >= lift.maxY) lift.dir = -1;
        if (lift.mesh.position.y <= lift.minY) lift.dir = 1;
    });

    // 2. Xe 4-Way Shuttle chạy 4 hướng (dọc đường chính X và rẽ vào lane Z)
    shuttles.forEach(s => {
        if (s.axis === 'x') {
            s.mesh.position.x += s.dir * dt * 1.6;
            if (s.mesh.position.x >= s.maxX || s.mesh.position.x <= s.minX) {
                s.dir *= -1;
                s.stepCounter++;
                // Cứ sau 1 lượt chạy đường chính thì rẽ 90 độ vào lane chứa hàng
                if (s.stepCounter % 2 === 0) {
                    s.axis = 'z';
                    s.dir = Math.random() > 0.5 ? 1 : -1;
                }
            }
        } else {
            s.mesh.position.z += s.dir * dt * 1.4;
            if (s.mesh.position.z >= s.maxZ || s.mesh.position.z <= s.minZ) {
                s.dir *= -1;
            }
            // Quay trở lại đường chính
            if (Math.abs(s.mesh.position.z - s.mainZ) < 0.08 && Math.random() < 0.05) {
                s.mesh.position.z = s.mainZ;
                s.axis = 'x';
                s.dir = Math.random() > 0.5 ? 1 : -1;
            }
        }
    });

    // 3. Camera bám theo Shuttle nếu người dùng chọn
    if (cameraFollowMode === 'shuttle1' && shuttles[0]) {
        const pos = shuttles[0].mesh.position;
        controls.target.lerp(pos, 0.1);
        camera.position.lerp(new THREE.Vector3(pos.x - 4, pos.y + 3.5, pos.z + 5), 0.08);
    } else if (cameraFollowMode === 'shuttle2' && shuttles[1]) {
        const pos = shuttles[1].mesh.position;
        controls.target.lerp(pos, 0.1);
        camera.position.lerp(new THREE.Vector3(pos.x + 4, pos.y + 3.5, pos.z + 5), 0.08);
    }
}

// --- KỆ HÀNG TÙY CHỈNH KÉO THẢ CHUỘT ---
const dragControls = new DragControls(customRacksList, camera, renderer.domElement);
dragControls.transformGroup = true;
dragControls.addEventListener('dragstart', () => { controls.enabled = false; });
dragControls.addEventListener('drag', (e) => { e.object.position.y = 0; });
dragControls.addEventListener('dragend', () => { controls.enabled = true; });

function addCustomRack3D(l, w, h, tiers) {
    const group = new THREE.Group();
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x444444 });
    const shelfMat = new THREE.MeshStandardMaterial({ color: 0xe67e22 });

    const pillarGeo = new THREE.BoxGeometry(0.1, h, 0.1);
    [[l/2 - 0.05, w/2 - 0.05], [-l/2 + 0.05, w/2 - 0.05], [l/2 - 0.05, -w/2 + 0.05], [-l/2 + 0.05, -w/2 + 0.05]].forEach(pos => {
        const pillar = new THREE.Mesh(pillarGeo, pillarMat);
        pillar.position.set(pos[0], h / 2, pos[1]);
        group.add(pillar);
    });

    const shelfGeo = new THREE.BoxGeometry(l, 0.05, w);
    for (let i = 1; i <= tiers; i++) {
        const shelf = new THREE.Mesh(shelfGeo, shelfMat);
        shelf.position.set(0, i * (h / tiers), 0);
        group.add(shelf);
    }

    const hitbox = new THREE.Mesh(new THREE.BoxGeometry(l, h, w), new THREE.MeshBasicMaterial({ visible: false }));
    hitbox.position.set(0, h / 2, 0);
    group.add(hitbox);

    group.position.set(roomConfig.length / 2, 0, roomConfig.width / 2);
    customRackGroup.add(group);
    customRacksList.push(group);
}

// --- SỰ KIỆN GIAO DIỆN (UI EVENTS) ---
// 1. Chuyển đổi chế độ Kho Truyền Thống vs Kho 4-Way Shuttle
const btnTrad = document.getElementById('btn-mode-trad');
const btnShuttle = document.getElementById('btn-mode-shuttle');

btnTrad.addEventListener('click', () => {
    currentWarehouseMode = 'traditional';
    btnTrad.classList.add('active');
    btnShuttle.classList.remove('active');
    cameraFollowMode = 'overview';
    buildTraditionalWarehouse();
});

btnShuttle.addEventListener('click', () => {
    currentWarehouseMode = 'shuttle';
    btnShuttle.classList.add('active');
    btnTrad.classList.remove('active');
    buildShuttleWarehouse();
});

// 2. Khám phá từng khu vực (1-6)
document.querySelectorAll('#explore-buttons .chip-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        cameraFollowMode = 'overview';
        const target = keyZones[btn.dataset.focus];
        if (target) {
            controls.target.copy(target);
            camera.position.set(target.x - 6, target.y + 5, target.z + 7);
        }
    });
});

// 3. Chuyển đổi Góc nhìn & Bám Shuttle
document.querySelectorAll('[data-cam]').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('[data-cam]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        cameraFollowMode = btn.dataset.cam;

        if (cameraFollowMode === 'overview') {
            controls.target.set(roomConfig.length / 2, 2, roomConfig.width / 2);
            camera.position.set(roomConfig.length + 4, 20, roomConfig.width + 8);
        } else if (cameraFollowMode === 'top') {
            controls.target.set(roomConfig.length / 2, 0, roomConfig.width / 2);
            camera.position.set(roomConfig.length / 2, 28, roomConfig.width / 2 + 0.1);
        }
    });
});

// 4. Lọc hiển thị theo Tầng (T1 - T6)
document.querySelectorAll('#tier-buttons .tier-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('#tier-buttons .tier-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const tierVal = btn.dataset.tier;

        tieredMeshes.forEach(mesh => {
            if (tierVal === 'all') {
                mesh.visible = mesh.userData.occupied !== undefined ? mesh.userData.occupied : true;
            } else {
                const maxT = parseInt(tierVal);
                const inTier = mesh.userData.tier <= maxT;
                mesh.visible = inTier && (mesh.userData.occupied !== undefined ? mesh.userData.occupied : true);
            }
        });
    });
});

// 5. Mô phỏng Nhập / Xuất Pallet ngẫu nhiên & Tốc độ
document.getElementById('btn-inbound').addEventListener('click', () => {
    const emptySlots = palletMeshes.filter(p => !p.userData.occupied);
    if (emptySlots.length > 0) {
        const slot = emptySlots[Math.floor(Math.random() * emptySlots.length)];
        slot.userData.occupied = true;
        slot.visible = true;
    }
});

document.getElementById('btn-outbound').addEventListener('click', () => {
    const fullSlots = palletMeshes.filter(p => p.userData.occupied);
    if (fullSlots.length > 0) {
        const slot = fullSlots[Math.floor(Math.random() * fullSlots.length)];
        slot.userData.occupied = false;
        slot.visible = false;
    }
});

document.querySelectorAll('#speed-buttons .tier-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('#speed-buttons .tier-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        simSpeed = parseFloat(btn.dataset.speed) || 1;
    });
});

// 6. Cấu hình kích thước kho & Kệ tùy chỉnh
['inpL', 'inpW', 'inpH'].forEach(id => {
    document.getElementById(id).addEventListener('change', () => {
        const l = parseFloat(document.getElementById('inpL').value) || 24;
        const w = parseFloat(document.getElementById('inpW').value) || 18;
        const h = parseFloat(document.getElementById('inpH').value) || 8;
        createRoom3D(l, w, h);
        socket.emit('update_room_config', { length: l, width: w, height: h });
    });
});

document.getElementById('btn-add-rack').addEventListener('click', () => {
    const l = parseFloat(document.getElementById('rackL').value) || 3;
    const w = parseFloat(document.getElementById('rackW').value) || 1.2;
    const h = parseFloat(document.getElementById('rackH').value) || 4;
    const t = parseInt(document.getElementById('rackT').value) || 4;
    addCustomRack3D(l, w, h, t);
});

// 7. Đóng/mở & kéo thả Floating Panel
document.querySelectorAll('.collapsible').forEach(coll => {
    coll.addEventListener('click', () => {
        coll.classList.toggle('active');
        const content = coll.nextElementSibling;
        content.style.maxHeight = (content.style.maxHeight && content.style.maxHeight !== 'fit-content')
            ? null : content.scrollHeight + 'px';
    });
});

const floatingPanel = document.getElementById('floating-panel');
const panelHeader = document.querySelector('.panel-header');
document.getElementById('btn-settings').addEventListener('click', () => { floatingPanel.style.display = 'flex'; });
document.getElementById('btn-close-panel').addEventListener('click', () => { floatingPanel.style.display = 'none'; });

let isDragging = false, startX, startY, initialX, initialY;
panelHeader.addEventListener('mousedown', (e) => {
    isDragging = true; startX = e.clientX; startY = e.clientY;
    initialX = floatingPanel.offsetLeft; initialY = floatingPanel.offsetTop;
});
document.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    floatingPanel.style.left = (initialX + e.clientX - startX) + 'px';
    floatingPanel.style.top = (initialY + e.clientY - startY) + 'px';
});
document.addEventListener('mouseup', () => { isDragging = false; });

// --- VÒNG LẶP RENDER & RESIZE ---
function animate() {
    requestAnimationFrame(animate);
    updateSimulationAnimation();
    controls.update();
    renderer.render(scene, camera);
    axisCamera.quaternion.copy(camera.quaternion);
    axisRenderer.render(axisScene, axisCamera);
}

const viewport = document.getElementById('viewport');
window.addEventListener('resize', () => {
    camera.aspect = viewport.clientWidth / viewport.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(viewport.clientWidth, viewport.clientHeight);
});

// Khởi chạy mặc định
createRoom3D(roomConfig.length, roomConfig.width, roomConfig.height);
buildShuttleWarehouse();
animate();
