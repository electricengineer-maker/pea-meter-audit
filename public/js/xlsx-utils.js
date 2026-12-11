/**
 * Offline CSV / TSV / XLSX Parser & Multi-Sheet XLSX / UTF-8 BOM CSV Exporter
 * Supports Thai encoding auto-detection (UTF-8 & Windows-874 / TIS-620) for SAP/Excel CSV exports.
 */

const textDecoderUtf8 = new TextDecoder('utf-8', { fatal: false });
const textEncoderUtf8 = new TextEncoder();

export function decodeTextSmart(buffer) {
  const bytes = new Uint8Array(buffer);
  // Check UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  // Check UTF-16 LE / BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }

  // Try strict UTF-8 first
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Fallback to Thai Windows-874 (TIS-620) commonly exported by legacy Excel / SAP GUI in Thailand
    try {
      return new TextDecoder('windows-874').decode(bytes);
    } catch {
      return textDecoderUtf8.decode(bytes);
    }
  }
}

export function detectDelimiter(text) {
  const firstLines = text.split(/\r?\n/).slice(0, 5).filter((l) => l.trim().length > 0);
  if (firstLines.length === 0) return ',';
  const candidates = ['\t', ',', ';', '|'];
  let bestDelim = ',';
  let bestScore = -1;
  for (const d of candidates) {
    const counts = firstLines.map((line) => line.split(d).length - 1);
    const minCount = Math.min(...counts);
    const total = counts.reduce((a, b) => a + b, 0);
    const score = minCount > 0 ? total + minCount * 10 : total;
    if (score > bestScore && total > 0) {
      bestScore = score;
      bestDelim = d;
    }
  }
  return bestDelim;
}

export function parseDelimitedText(text, forcedDelimiter = null) {
  const clean = text.replace(/^\uFEFF/, '');
  const delimiter = forcedDelimiter || detectDelimiter(clean);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field.trim());
        if (row.some((cell) => cell !== '')) rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field.trim());
        if (row.some((cell) => cell !== '')) rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) rows.push(row);
  }

  return rows;
}

// ==========================================
// Pure-JS ZIP Reader for .xlsx (OpenXML)
// ==========================================

async function inflateRaw(compressedBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('เบราว์เซอร์ไม่รองรับ DecompressionStream กรุณาอัปโหลดเป็นไฟล์ .csv หรือใช้ Chrome/Edge/Safari รุ่นใหม่');
  }
  const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function readUInt16LE(view, offset) {
  return view.getUint16(offset, true);
}

function readUInt32LE(view, offset) {
  return view.getUint32(offset, true);
}

async function unzipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  // Locate End of Central Directory (PK\x05\x06)
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('ไฟล์ .xlsx ไม่ถูกต้อง (ไม่พบ ZIP Central Directory)');
  }

  const totalEntries = readUInt16LE(view, eocdOffset + 10);
  const cdOffset = readUInt32LE(view, eocdOffset + 16);

  const entries = new Map();
  let ptr = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (readUInt32LE(view, ptr) !== 0x02014b50) break;
    const compressionMethod = readUInt16LE(view, ptr + 10);
    const compressedSize = readUInt32LE(view, ptr + 20);
    const fileNameLen = readUInt16LE(view, ptr + 28);
    const extraLen = readUInt16LE(view, ptr + 30);
    const commentLen = readUInt16LE(view, ptr + 32);
    const localHeaderOffset = readUInt32LE(view, ptr + 42);

    const nameBytes = bytes.subarray(ptr + 46, ptr + 46 + fileNameLen);
    const fileName = textDecoderUtf8.decode(nameBytes);
    ptr += 46 + fileNameLen + extraLen + commentLen;

    if (fileName.endsWith('/')) continue;

    // Read local header to find exact start of compressed payload
    const localNameLen = readUInt16LE(view, localHeaderOffset + 26);
    const localExtraLen = readUInt16LE(view, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compressedSize);

    entries.set(fileName, {
      compressionMethod,
      rawSlice,
    });
  }

  return {
    async getText(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      let outBytes;
      if (entry.compressionMethod === 0) {
        outBytes = entry.rawSlice;
      } else if (entry.compressionMethod === 8) {
        outBytes = await inflateRaw(entry.rawSlice);
      } else {
        throw new Error(`ไม่รองรับวิธีบีบอัด ZIP method ${entry.compressionMethod}`);
      }
      return textDecoderUtf8.decode(outBytes);
    },
    listNames() {
      return [...entries.keys()];
    },
  };
}

function colRefToIndex(ref) {
  const letters = ref.replace(/[0-9]/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

export async function parseXlsxFile(arrayBuffer) {
  const zip = await unzipEntries(arrayBuffer);
  const parser = new DOMParser();

  // Parse shared strings
  const sharedStrings = [];
  const ssXml = await zip.getText('xl/sharedStrings.xml');
  if (ssXml) {
    const doc = parser.parseFromString(ssXml, 'application/xml');
    const sis = doc.getElementsByTagName('si');
    for (let i = 0; i < sis.length; i++) {
      const ts = sis[i].getElementsByTagName('t');
      let str = '';
      for (let j = 0; j < ts.length; j++) {
        str += ts[j].textContent || '';
      }
      sharedStrings.push(str);
    }
  }

  // Determine first worksheet path
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wbXml = await zip.getText('xl/workbook.xml');
  const relsXml = await zip.getText('xl/_rels/workbook.xml.rels');
  if (wbXml && relsXml) {
    const wbDoc = parser.parseFromString(wbXml, 'application/xml');
    const relsDoc = parser.parseFromString(relsXml, 'application/xml');
    const firstSheet = wbDoc.getElementsByTagName('sheet')[0];
    const rId = firstSheet?.getAttribute('r:id') || firstSheet?.getAttribute('id');
    if (rId) {
      const rels = relsDoc.getElementsByTagName('Relationship');
      for (let i = 0; i < rels.length; i++) {
        if (rels[i].getAttribute('Id') === rId) {
          const target = rels[i].getAttribute('Target') || '';
          sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^xl\//, '')}`;
          break;
        }
      }
    }
  }

  const sheetXml = await zip.getText(sheetPath) || (await zip.getText(zip.listNames().find((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))));
  if (!sheetXml) {
    throw new Error('ไม่พบข้อมูล Worksheet ในไฟล์ .xlsx');
  }

  const sheetDoc = parser.parseFromString(sheetXml, 'application/xml');
  const rowNodes = sheetDoc.getElementsByTagName('row');
  const rows = [];
  let maxCols = 0;

  for (let i = 0; i < rowNodes.length; i++) {
    const cells = rowNodes[i].getElementsByTagName('c');
    const rowArr = [];
    let fallbackCol = 0;
    for (let j = 0; j < cells.length; j++) {
      const cell = cells[j];
      const ref = cell.getAttribute('r');
      const colIdx = ref ? colRefToIndex(ref) : fallbackCol;
      fallbackCol = colIdx + 1;
      const type = cell.getAttribute('t') || '';

      let val = '';
      if (type === 's') {
        const vNode = cell.getElementsByTagName('v')[0];
        const idx = Number(vNode?.textContent ?? -1);
        val = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
      } else if (type === 'inlineStr') {
        const ts = cell.getElementsByTagName('t');
        for (let k = 0; k < ts.length; k++) val += ts[k].textContent || '';
      } else {
        const vNode = cell.getElementsByTagName('v')[0];
        val = vNode?.textContent ?? '';
      }

      rowArr[colIdx] = String(val).trim();
      if (colIdx + 1 > maxCols) maxCols = colIdx + 1;
    }
    if (rowArr.some((c) => c !== undefined && c !== '')) {
      rows.push(rowArr);
    }
  }

  return rows.map((r) => {
    const normalized = new Array(maxCols).fill('');
    for (let i = 0; i < maxCols; i++) normalized[i] = r[i] ?? '';
    return normalized;
  });
}

export async function parseTabularFile(file) {
  const name = (file.name || '').toLowerCase();
  const buffer = await file.arrayBuffer();
  if (name.endsWith('.xlsx')) {
    return await parseXlsxFile(buffer);
  }
  const text = decodeTextSmart(buffer);
  return parseDelimitedText(text);
}

// ==========================================
// CSV Exporter (UTF-8 with BOM for Excel)
// ==========================================

export function toCsvString(rows) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const str = cell === null || cell === undefined ? '' : String(cell);
          if (/[",\r\n]/.test(str)) {
            return `"${str.replace(/"/g, '""')}"`;
          }
          return str;
        })
        .join(',')
    )
    .join('\r\n');
}

export function downloadCsv(filename, rows) {
  const csv = '\uFEFF' + toCsvString(rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(filename, blob);
}

// ==========================================
// Pure-JS Multi-Sheet .xlsx Exporter (Store ZIP)
// ==========================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function indexToColRef(index) {
  let col = index + 1;
  let str = '';
  while (col > 0) {
    const rem = (col - 1) % 26;
    str = String.fromCharCode(65 + rem) + str;
    col = Math.floor((col - 1) / 26);
  }
  return str;
}

function buildWorksheetXml(rows) {
  const rowXmls = rows.map((row, rIdx) => {
    const rowNum = rIdx + 1;
    const isHeader = rIdx === 0;
    const cellXmls = row.map((val, cIdx) => {
      const ref = `${indexToColRef(cIdx)}${rowNum}`;
      const styleAttr = isHeader ? ' s="1"' : '';
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
      }
      const strVal = val === null || val === undefined ? '' : String(val);
      return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(strVal)}</t></is></c>`;
    });
    return `<row r="${rowNum}">${cellXmls.join('')}</row>`;
  });

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetData>${rowXmls.join('')}</sheetData>
</worksheet>`;
}

function createStoreZip(files) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = textEncoderUtf8.encode(file.name);
    const dataBytes = typeof file.content === 'string' ? textEncoderUtf8.encode(file.content) : file.content;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Store (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralChunks.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const cdSize = centralChunks.reduce((acc, c) => acc + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localChunks, ...centralChunks, eocd], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function downloadXlsx(filename, sheets) {
  const safeSheets = sheets.map((s, idx) => ({
    name: String(s.name || `Sheet${idx + 1}`).replace(/[\\/*?:[\]]/g, '').slice(0, 31),
    rows: s.rows || [],
  }));

  const overrideParts = safeSheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.workbook+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${overrideParts}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const sheetNodes = safeSheets
    .map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheetNodes}</sheets>
</workbook>`;

  const wbRelsNodes = safeSheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('');

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRelsNodes}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF74045F"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  const files = [
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: wbRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
    ...safeSheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: buildWorksheetXml(s.rows),
    })),
  ];

  const blob = createStoreZip(files);
  triggerDownload(filename, blob);
}

export function triggerDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1000);
}
