require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mqtt = require('mqtt');
const bodyParser = require('body-parser');
const layout = require('./public/layout.json');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static('public'));

// Cấu hình giới hạn dung lượng để nhận bản vẽ (ảnh / PDF) dạng Base64
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ limit: '25mb', extended: true }));

// --- DỮ LIỆU BỘ NHỚ (khởi tạo từ layout thật) ---
let roomConfig = { ...layout.room };
let racksData = JSON.parse(JSON.stringify(layout.racks));
const tagsData = {}; // FIX: trước đây dùng mà chưa khai báo -> ReferenceError
// Hình học nhà kho (sàn + tường). null = dùng mặc định từ layout.json ở client
let layoutGeom = null;

io.on('connection', (socket) => {
    socket.emit('room_config_update', roomConfig);
    socket.emit('racks_updated', racksData);
    if (layoutGeom) socket.emit('layout_update', { room: roomConfig, ...layoutGeom, racks: racksData });

    // Đồng bộ TOÀN BỘ layout (kích thước, sàn, tường, kệ) khi AI phân tích hoặc nạp lại layout gốc
    socket.on('set_layout', (data) => {
        const { room, floor, walls, racks } = data || {};
        if (!room || [room.length, room.width, room.height].some(v => !(v > 0 && v < 500))) return;
        const okPt = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
        if (!Array.isArray(floor) || floor.length < 3 || floor.length > 500 || !floor.every(okPt)) return;
        if (!Array.isArray(walls) || walls.length > 500 || !walls.every(w => Array.isArray(w) && w.length === 4 && w.every(Number.isFinite))) return;
        if (!Array.isArray(racks) || racks.length > 200) return;
        roomConfig = { length: room.length, width: room.width, height: room.height };
        layoutGeom = { floor, walls };
        racksData = racks;
        socket.broadcast.emit('layout_update', { room: roomConfig, floor, walls, racks });
    });

    socket.on('update_room_config', (cfg) => {
        const { length, width, height } = cfg || {};
        if ([length, width, height].some(v => !(v > 0 && v < 500))) return;
        roomConfig = { length, width, height };
        io.emit('room_config_update', roomConfig);
    });

    socket.on('set_racks', (racks) => {
        if (!Array.isArray(racks) || racks.length > 200) return;
        racksData = racks;
        socket.broadcast.emit('racks_updated', racksData);
    });
});

// --- MQTT (thông tin đăng nhập lấy từ .env, không hard-code) ---
if (process.env.MQTT_HOST) {
    const client = mqtt.connect(`mqtts://${process.env.MQTT_HOST}`, {
        port: Number(process.env.MQTT_PORT) || 8883,
        username: process.env.MQTT_USER,
        password: process.env.MQTT_PASS,
        protocol: 'mqtts',
        rejectUnauthorized: true
    });
    client.on('connect', () => { console.log('✅ MQTT Connected'); client.subscribe('kho_thong_minh/tags/+'); });
    client.on('error', (e) => console.error('MQTT error:', e.message));
    client.on('message', (topic, message) => {
        try {
            const tagId = topic.split('/').pop();
            tagsData[tagId] = { distances: JSON.parse(message.toString()).distances, lastUpdated: Date.now() };
        } catch (e) { console.error('MQTT Message Error:', e.message); }
    });
} else {
    console.log('ℹ️ Chưa cấu hình MQTT_HOST trong .env -> bỏ qua MQTT');
}

setInterval(() => {
    if (Object.keys(tagsData).length > 0) io.emit('tags_update', tagsData);
}, 33);

// --- API TÍCH HỢP GEMINI AI ---
const FT_TO_M = 0.3048;
const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const r2 = (v) => Math.round(v * 100) / 100;
const clampInt = (v, lo, hi, def) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : def);

const LAYOUT_PROMPT = `Bạn là hệ thống thị giác máy tính đọc bản vẽ mặt bằng nhà kho (kho kệ truyền thống hoặc kho tự động).
QUY ƯỚC TỌA ĐỘ: mọi toạ độ là số từ 0.0 đến 1.0 và CHUẨN HOÁ THEO HỘP BAO NGOÀI CÙNG CỦA TƯỜNG NHÀ KHO
(KHÔNG phải theo cả bức ảnh; bỏ qua lề, logo, đường kích thước). x: 0 = mép trái, 1 = mép phải. z: 0 = mép trên, 1 = mép dưới.
Trả về:
1) length_m, width_m: kích thước tổng thể (mét) của nhà kho nếu đọc được từ các đường kích thước trên bản vẽ
   (đổi feet-inch sang mét: 1 ft = 0.3048 m). Không đọc được thì để null. length_m theo chiều ngang (x), width_m theo chiều dọc (z).
   est_length_m, est_width_m: LUÔN ước lượng kích thước tổng thể (mét) dựa vào vật chuẩn trên bản vẽ:
   ô pallet khoảng 1,2 m; dãy kệ đơn sâu khoảng 1,1 m; xe nâng dài khoảng 3 m; cửa hàng rộng khoảng 3-4 m.
2) floor: đa giác (≥3 điểm, theo thứ tự quanh chu vi) là đường bao sàn nhà kho.
3) walls: các đoạn tường [x1,z1,x2,z2] gồm tường bao ngoài và tường ngăn phòng chính (văn phòng, WC, cầu thang). Bỏ qua cửa đi (để hở khoảng trống).
   KHÔNG coi kệ, băng tải, xe nâng là tường.
4) racks: MỖI KHỐI KỆ LIÊN TỤC là MỘT phần tử, KHÔNG tách theo từng ô pallet. Với mỗi khối cho hộp bao
   x_min, z_min, x_max, z_max của toàn bộ khối. Không nhận diện văn phòng/WC/cầu thang/băng tải/xe nâng là kệ.
   Hai dãy kệ cách nhau một khoảng hở thì tách thành hai phần tử.
5) doors: mọi cửa trên tường bao ngoài, mỗi cửa là đoạn [x1,z1,x2,z2] nằm trên tường. kind = "cargo" nếu là cửa hàng/cửa cuốn/dock
   (rộng, xe nâng hoặc xe tải ra vào được), kind = "person" nếu là cửa đi cho người.
6) blocked: hộp bao các khu vực cố định không thể đặt kệ (văn phòng, WC, cầu thang, phòng kỹ thuật). Không có thì để mảng rỗng.
   KHÔNG đưa kệ, băng tải, xe nâng hay khoảng sàn trống vào đây.
Chỉ trả về JSON.`;

// Model chính và các model dự phòng khi Google quá tải (đổi được bằng biến GEMINI_MODELS, cách nhau dấu phẩy)
const GEMINI_MODELS = (process.env.GEMINI_MODELS || 'gemini-3.6-flash,gemini-3.8-flash,gemini-3.5-flash-lite')
    .split(',').map((s) => s.trim()).filter(Boolean);
const AI_TRIES = 2;              // số lần thử mỗi model khi lỗi tạm thời
const AI_CALL_MS = 40000;        // thời gian chờ tối đa một lần gọi
const AI_TOTAL_MS = 85000;       // tổng thời gian tối đa cho một bản vẽ
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Gọi Gemini và trả về dữ liệu JSON; tự thử lại rồi chuyển sang model dự phòng khi gặp lỗi tạm thời. */
async function askGemini(genAI, config, parts) {
    const deadline = Date.now() + AI_TOTAL_MS;
    let lastError = new Error('Chưa cấu hình model Gemini');
    for (const name of GEMINI_MODELS) {
        for (let i = 1; i <= AI_TRIES; i++) {
            const left = deadline - Date.now();
            if (left < 3000) throw lastError;
            try {
                const model = genAI.getGenerativeModel({ ...config, model: name }, { timeout: Math.min(AI_CALL_MS, left) });
                const result = await model.generateContent(parts);
                return JSON.parse(result.response.text());
            } catch (e) {
                lastError = e;
                console.error(`Gemini ${name}, lần ${i}: ${e.status || e.name} ${String(e.message).slice(0, 200)}`);
                if ([400, 401, 403].includes(e.status)) throw e;      // sai khóa hoặc file lỗi: thử lại cũng vô ích
                if (![500, 502, 503, 504].includes(e.status)) break;  // hết lượt, không có model, quá giờ...: đổi model
                if (i < AI_TRIES) await sleep(1500);
            }
        }
    }
    throw lastError;
}

/** Đổi lỗi kỹ thuật của Google thành câu dễ hiểu. */
function aiErrorMessage(e) {
    if ([500, 502, 503, 504].includes(e.status)) return 'AI của Google đang quá tải. Hãy thử lại sau vài phút.';
    if (e.status === 429) return 'Đã hết lượt dùng AI miễn phí hoặc gọi quá nhanh. Hãy thử lại sau.';
    if (e.status === 401 || e.status === 403 || /API key/i.test(e.message)) return 'Khóa GEMINI_API_KEY trên server không hợp lệ hoặc không có quyền.';
    if (e.status === 400) return 'AI không đọc được file này. Hãy thử lại bằng ảnh PNG hoặc JPG.';
    if (e.status === 404) return 'Không tìm thấy model Gemini đã cấu hình trên server.';
    if (/abort|timeout/i.test(`${e.name} ${e.message}`)) return 'AI phản hồi quá lâu. Hãy thử lại sau vài phút.';
    return 'AI chưa phân tích được bản vẽ này. Hãy thử lại hoặc dùng ảnh rõ hơn.';
}

/** Chọn kích thước kho: số người dùng nhập > số ghi trên bản vẽ > AI ước lượng. aspect = dài / rộng đo trên ảnh. */
function pickSize(ai, { userLength, userWidth, aspect }) {
    const ok = (v) => v >= 3 && v < 500;
    const read = ok(ai.length_m) && ok(ai.width_m), est = ok(ai.est_length_m) && ok(ai.est_width_m);
    const ratio = aspect > 0.05 && aspect < 20 ? aspect
        : read ? ai.length_m / ai.width_m : est ? ai.est_length_m / ai.est_width_m : 1.5;
    const cap = (v) => Math.min(499, Math.max(3, v));
    if (ok(userLength) && ok(userWidth)) return { L: userLength, W: userWidth, source: 'user' };
    if (ok(userLength)) return { L: userLength, W: cap(userLength / ratio), source: 'user' };
    if (ok(userWidth)) return { L: cap(userWidth * ratio), W: userWidth, source: 'user' };
    if (read) return { L: ai.length_m, W: ai.width_m, source: 'drawing' };
    if (ok(ai.length_m)) return { L: ai.length_m, W: cap(ai.length_m / ratio), source: 'drawing' };
    if (ok(ai.width_m)) return { L: cap(ai.width_m * ratio), W: ai.width_m, source: 'drawing' };
    // Giữ diện tích AI ước lượng nhưng nắn lại đúng tỷ lệ đo trên ảnh
    const area = est ? ai.est_length_m * ai.est_width_m : 500;
    return { L: cap(Math.sqrt(area * ratio)), W: cap(Math.sqrt(area / ratio)), source: 'estimate' };
}

app.post('/api/analyze-layout', async (req, res) => {
    try {
        const { imageBase64, userLength, userWidth, aspect } = req.body;

        if (!process.env.GEMINI_API_KEY) {
            return res.status(503).json({ success: false, message: "Server chưa cài GEMINI_API_KEY nên chưa dùng được nhận diện AI." });
        }
        if (typeof imageBase64 !== 'string') {
            return res.status(400).json({ success: false, message: "Thiếu ảnh bản vẽ." });
        }

        // Chấp nhận ảnh hoặc file PDF
        const m = imageBase64.match(/^data:(image\/[\w.+-]+|application\/pdf);base64,/);
        if (!m) return res.status(400).json({ success: false, message: "Chỉ nhận bản vẽ dạng ảnh hoặc PDF." });
        const mimeType = m[1];
        const base64Data = imageBase64.slice(m[0].length);

        const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
        const num = { type: "NUMBER" };
        const config = {
            systemInstruction: LAYOUT_PROMPT,
            generationConfig: {
                responseMimeType: "application/json",
                responseSchema: {
                    type: "OBJECT",
                    properties: {
                        length_m: { type: "NUMBER", nullable: true },
                        width_m: { type: "NUMBER", nullable: true },
                        est_length_m: { type: "NUMBER", nullable: true },
                        est_width_m: { type: "NUMBER", nullable: true },
                        doors: { type: "ARRAY", items: { type: "OBJECT", properties: { x1: num, z1: num, x2: num, z2: num, kind: { type: "STRING" } }, required: ["x1", "z1", "x2", "z2", "kind"] } },
                        blocked: { type: "ARRAY", items: { type: "OBJECT", properties: { x_min: num, z_min: num, x_max: num, z_max: num }, required: ["x_min", "z_min", "x_max", "z_max"] } },
                        floor: { type: "ARRAY", items: { type: "OBJECT", properties: { x: num, z: num }, required: ["x", "z"] } },
                        walls: { type: "ARRAY", items: { type: "OBJECT", properties: { x1: num, z1: num, x2: num, z2: num }, required: ["x1", "z1", "x2", "z2"] } },
                        racks: { type: "ARRAY", items: { type: "OBJECT", properties: { x_min: num, z_min: num, x_max: num, z_max: num }, required: ["x_min", "z_min", "x_max", "z_max"] } }
                    },
                    required: ["floor", "walls", "racks", "doors", "blocked"]
                }
            }
        };

        const aiData = await askGemini(genAI, config, [
            "Phân tích mặt bằng kho này: kích thước, đường bao sàn, tường, các khối kệ, cửa và khu vực cố định.",
            { inlineData: { data: base64Data, mimeType } }
        ]);

        const { L, W, source } = pickSize(aiData, { userLength, userWidth, aspect });
        const toX = (p) => r2(clamp01(p) * L);
        const toZ = (p) => r2(clamp01(p) * W);

        // Sàn: nếu AI không trả đủ đa giác thì dùng hình chữ nhật
        let floor = (aiData.floor || []).map(p => [toX(p.x), toZ(p.z)]);
        if (floor.length < 3) floor = [[0, 0], [L, 0], [L, W], [0, W]];

        // Tường: nếu AI không trả tường thì dựng tường theo cạnh của sàn
        let walls = (aiData.walls || [])
            .map(w => [toX(w.x1), toZ(w.z1), toX(w.x2), toZ(w.z2)])
            .filter(([x1, z1, x2, z2]) => Math.hypot(x2 - x1, z2 - z1) > 0.3);
        if (walls.length < 3) {
            walls = floor.map((p, i) => { const q = floor[(i + 1) % floor.length]; return [p[0], p[1], q[0], q[1]]; });
        }

        // Kệ: tính số cột/hàng từ KÍCH THƯỚC THẬT của hộp bao (không tin AI đếm)
        const CELL_X = 1.22, CELL_Z = 1.17, PITCH_Z = 1.55;
        const racks = (aiData.racks || []).map((r, i) => {
            const wReal = Math.abs(r.x_max - r.x_min) * L;
            const dReal = Math.abs(r.z_max - r.z_min) * W;
            const cols = clampInt(wReal / CELL_X, 1, 20, 2);
            const rows = clampInt(dReal / PITCH_Z, 1, 30, 4);
            const maxX = Math.max(0, L - cols * CELL_X);
            const maxZ = Math.max(0, W - rows * PITCH_Z);
            return {
                id: `rack_ai_${i + 1}`,
                cols, rows, tiers: 4, tierH: 1.5,
                cellX: CELL_X, cellZ: CELL_Z, pitchZ: PITCH_Z,
                x: r2(Math.min(maxX, Math.min(r.x_min, r.x_max) * L)),
                z: r2(Math.min(maxZ, Math.min(r.z_min, r.z_max) * W))
            };
        });

        // Hộp bao kệ gốc, cửa và khu vực cố định theo mét: dùng để tự thiết kế lại kho cho shuttle
        const box = (r) => {
            const x = toX(Math.min(r.x_min, r.x_max)), z = toZ(Math.min(r.z_min, r.z_max));
            return { x, z, l: r2(toX(Math.max(r.x_min, r.x_max)) - x), w: r2(toZ(Math.max(r.z_min, r.z_max)) - z) };
        };
        const big = (b) => b.l > 0.3 && b.w > 0.3;
        const original = (aiData.racks || []).map(box).filter(big);
        const blocked = (aiData.blocked || []).map(box).filter(big);
        const doors = (aiData.doors || []).map((d) => ({ x1: toX(d.x1), z1: toZ(d.z1), x2: toX(d.x2), z2: toZ(d.z2), kind: d.kind === 'person' ? 'person' : 'cargo' }))
            .filter((d) => Math.hypot(d.x2 - d.x1, d.z2 - d.z1) > 0.5);

        res.json({ success: true, room: { length: r2(L), width: r2(W) }, sizeSource: source, floor, walls, racks, original, blocked, doors });
    } catch (error) {
        console.error("Lỗi AI Gemini:", error);
        res.status(502).json({ success: false, message: aiErrorMessage(error) });
    }
});

// Trả lỗi dạng JSON khi file gửi lên quá lớn hoặc sai định dạng
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const tooBig = err.type === 'entity.too.large';
    res.status(err.status || 500).json({ success: false, message: tooBig ? "File quá lớn (tối đa khoảng 18 MB)." : "Yêu cầu không hợp lệ." });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log(`🚀 Server running on port ${PORT}`));
