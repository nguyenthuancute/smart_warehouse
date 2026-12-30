// Ghi file Excel (.xlsx) nhiều trang tính, không cần thư viện ngoài. Hỗ trợ chữ, số, công thức, hàng tiêu đề và độ rộng cột.
const enc = new TextEncoder();
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function zip(files) {
    const parts = [], dir = [];
    let at = 0;
    const head = (sig, f, extra) => {
        const h = new DataView(new ArrayBuffer(sig === 0x04034b50 ? 30 : 46)), c = sig === 0x04034b50 ? 0 : 2;
        h.setUint32(0, sig, true);
        if (c) h.setUint16(4, 20, true);
        h.setUint16(4 + c, 20, true); h.setUint16(6 + c, 0x0800, true); h.setUint16(12 + c, 0x5821, true);
        h.setUint32(14 + c, f.crc, true); h.setUint32(18 + c, f.data.length, true); h.setUint32(22 + c, f.data.length, true); h.setUint16(26 + c, f.name.length, true);
        if (c) h.setUint32(42, extra, true);
        return new Uint8Array(h.buffer);
    };
    for (const [name, text] of files) {
        const f = { name: enc.encode(name), data: enc.encode(text) };
        f.crc = crc32(f.data);
        dir.push(head(0x02014b50, f, at), f.name);
        const h = head(0x04034b50, f);
        parts.push(h, f.name, f.data);
        at += h.length + f.name.length + f.data.length;
    }
    const size = dir.reduce((s, d) => s + d.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
    return new Blob([...parts, ...dir, new Uint8Array(e.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const col = (i) => (i >= 26 ? col(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

const STYLE = { bold: 1, int: 3, boldInt: 4, pct: 5 };

/**
 * sheets: [{ name, rows: [[...]], head: số hàng tiêu đề in đậm, widths: [...] }]
 * Mỗi ô là chữ, số, hoặc { v: giá trị, f: công thức không có dấu =, s: tên kiểu trong STYLE }.
 */
export function makeXlsx(sheets) {
    const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006';
    const cell = (v, r, c, bold) => {
        if (v === null || v === undefined || v === '') return '';
        const ref = `${col(c)}${r + 1}`;
        if (typeof v === 'object') {
            const style = STYLE[v.s] ?? 0;
            if (typeof v.v === 'number') return `<c r="${ref}" s="${style}">${v.f ? `<f>${esc(v.f)}</f>` : ''}<v>${v.v}</v></c>`;
            return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(v.v)}</t></is></c>`;
        }
        if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${bold ? 1 : Number.isInteger(v) ? 0 : 2}"><v>${v}</v></c>`;
        return `<c r="${ref}" t="inlineStr" s="${bold ? 1 : 0}"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    };
    const sheet = (s) => `${X}<worksheet xmlns="${M}"><sheetViews><sheetView workbookViewId="0">${s.head ? `<pane ySplit="${s.head}" topLeftCell="A${s.head + 1}" activePane="bottomLeft" state="frozen"/>` : ''}</sheetView></sheetViews><cols>${(s.widths || s.rows[0].map(() => 16)).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${s.rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c, r < (s.head || 0))).join('')}</row>`).join('')}</sheetData></worksheet>`;
    return zip([
        ['[Content_Types].xml', `${X}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
        ['_rels/.rels', `${X}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
        ['xl/workbook.xml', `${X}<workbook xmlns="${M}" xmlns:r="${R}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
        ['xl/_rels/workbook.xml.rels', `${X}<Relationships xmlns="${P}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
        ['xl/styles.xml', `${X}<styleSheet xmlns="${M}"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/><xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`],
        ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(s)])
    ]);
}
