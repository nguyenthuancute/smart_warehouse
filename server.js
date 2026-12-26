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

const LAYOUT_PROMPT = `Bạn là hệ thống thị giác máy tính đọc bản vẽ mặt bằng kho 4-Way Shuttle.
QUY ƯỚC TỌA ĐỘ: mọi toạ độ là số từ 0.0 đến 1.0 và CHUẨN HOÁ THEO HỘP BAO NGOÀI CÙNG CỦA TƯỜNG NHÀ KHO
(KHÔNG phải theo cả bức ảnh; bỏ qua lề, logo, đường kích thước). x: 0 = mép trái, 1 = mép phải. z: 0 = mép trên, 1 = mép dưới.
Trả về:
1) length_m, width_m: kích thước tổng thể (mét) của nhà kho nếu đọc được từ các đường kích thước trên bản vẽ
   (đổi feet-inch sang mét: 1 ft = 0.3048 m). Không đọc được thì để null. length_m theo chiều ngang (x), width_m theo chiều dọc (z).
2) floor: đa giác (≥3 điểm, theo thứ tự quanh chu vi) là đường bao sàn nhà kho.
3) walls: các đoạn tường [x1,z1,x2,z2] gồm tường bao ngoài và tường ngăn phòng chính (văn phòng, WC, cầu thang). Bỏ qua cửa đi (để hở khoảng trống).
4) racks: MỖI KHỐI KỆ LIÊN TỤC là MỘT phần tử, KHÔNG tách theo từng ô pallet. Với mỗi khối cho hộp bao
   x_min, z_min, x_max, z_max của toàn bộ khối. Không nhận diện văn phòng/WC/cầu thang là kệ.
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

app.post('/api/analyze-layout', async (req, res) => {
    try {
        const { imageBase64, realWidth, realLength, userLength, userWidth } = req.body;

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
                        floor: { type: "ARRAY", items: { type: "OBJECT", properties: { x: num, z: num }, required: ["x", "z"] } },
                        walls: { type: "ARRAY", items: { type: "OBJECT", properties: { x1: num, z1: num, x2: num, z2: num }, required: ["x1", "z1", "x2", "z2"] } },
                        racks: { type: "ARRAY", items: { type: "OBJECT", properties: { x_min: num, z_min: num, x_max: num, z_max: num }, required: ["x_min", "z_min", "x_max", "z_max"] } }
                    },
                    required: ["floor", "walls", "racks"]
                }
            }
        };

        const aiData = await askGemini(genAI, config, [
            "Phân tích mặt bằng kho này: kích thước, đường bao sàn, tường và các khối kệ.",
            { inlineData: { data: base64Data, mimeType } }
        ]);

        // Kích thước thật: ưu tiên số người dùng nhập > số AI đọc từ bản vẽ > kích thước hiện tại
        const L = (userLength > 0 && userLength < 500) ? userLength
            : (aiData.length_m > 5 && aiData.length_m < 500) ? aiData.length_m : (realLength || 55.9);
        const W = (userWidth > 0 && userWidth < 500) ? userWidth
            : (aiData.width_m > 5 && aiData.width_m < 500) ? aiData.width_m : (realWidth || 20.4);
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

        res.json({ success: true, room: { length: r2(L), width: r2(W) }, floor, walls, racks });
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
