/**
 * PEA Electrical Meter Inventory Audit Engine
 * Encapsulates PEA engineering rules, dual-key barcode matching, calibration expiry checks,
 * system-vs-physical conflict detection, and KPI/breakdown calculations.
 */

export const SYSTEM_STATUS_CODES = {
  AVLB: { code: 'AVLB', label: 'คงคลังพร้อมจ่าย', badgeClass: 'badge-green', severity: 'ok' },
  CALB: { code: 'CALB', label: 'รอสอบเทียบ', badgeClass: 'badge-amber', severity: 'warning' },
  DMGD: { code: 'DMGD', label: 'ชำรุด/รอจำหน่าย', badgeClass: 'badge-red', severity: 'warning' },
  INST: { code: 'INST', label: 'ติดตั้งใช้งานแล้ว', badgeClass: 'badge-critical', severity: 'critical' },
  RETD: { code: 'RETD', label: 'จำหน่ายออกจากบัญชี', badgeClass: 'badge-critical', severity: 'critical' },
  RESV: { code: 'RESV', label: 'จองเบิก/ระหว่างโอน', badgeClass: 'badge-blue', severity: 'warning' },
  OTHER: { code: 'OTHER', label: 'สถานะอื่น ๆ', badgeClass: 'badge-gray', severity: 'ok' },
};

export const PHYSICAL_CONDITIONS = [
  { code: 'GOOD', label: 'ปกติ (พร้อมจ่าย)', short: 'ปกติ', color: 'green', shortcut: 'F1' },
  { code: 'DAMAGED', label: 'ชำรุด (แตก/ไหม้/เสีย)', short: 'ชำรุด', color: 'red', shortcut: 'F2' },
  { code: 'NO_SEAL', label: 'ซีล กฟภ. ขาด/ไม่มีซีล', short: 'ซีลขาด', color: 'amber', shortcut: 'F3' },
  { code: 'CAL_DUE', label: 'สงสัยคลาดเคลื่อน/รอสอบเทียบ', short: 'รอสอบเทียบ', color: 'amber', shortcut: 'F4' },
  { code: 'WRONG_LOC', label: 'ผิดคลัง/ผิดชั้นวาง', short: 'ผิดคลัง', color: 'purple', shortcut: 'F5' },
];

export const COLUMN_DEFINITIONS = [
  {
    key: 'peaNo',
    label: 'หมายเลขมิเตอร์ กฟภ. (PEA No.)',
    required: true,
    hints: ['pea_no', 'pea no', 'peano', 'meter_no', 'meter no', 'meterno', 'หมายเลขมิเตอร์', 'เลขที่มิเตอร์', 'เลขมิเตอร์', 'รหัสมิเตอร์', 'equipment'],
  },
  {
    key: 'serialNo',
    label: 'Serial No. ผู้ผลิต',
    required: false,
    hints: ['serial_no', 'serial no', 'serial', 's/n', 'sn', 'mfg_serial', 'หมายเลขเครื่อง', 'ซีเรียล'],
  },
  {
    key: 'materialCode',
    label: 'รหัสพัสดุ (Material Code)',
    required: false,
    hints: ['material_code', 'material', 'mat_code', 'รหัสพัสดุ', 'รหัสอุปกรณ์'],
  },
  {
    key: 'meterType',
    label: 'ประเภท/ขนาดมิเตอร์ (Type/Amp)',
    required: false,
    hints: ['meter_type', 'type', 'phase', 'spec', 'ประเภท', 'ขนาดมิเตอร์', 'พิกัด'],
  },
  {
    key: 'brandModel',
    label: 'ยี่ห้อ / รุ่น (Brand/Model)',
    required: false,
    hints: ['brand_model', 'brand', 'model', 'manufacturer', 'ยี่ห้อ', 'รุ่น'],
  },
  {
    key: 'systemStatus',
    label: 'สถานะในระบบ (System Status)',
    required: false,
    hints: ['system_status', 'status', 'สถานะ', 'สถานะระบบ', 'สถานะในระบบ'],
  },
  {
    key: 'storageLocation',
    label: 'คลัง / ชั้นวาง (Location/SLoc)',
    required: false,
    hints: ['storage_location', 'location', 'sloc', 'bin', 'rack', 'warehouse', 'คลัง', 'สถานที่เก็บ', 'ชั้นวาง'],
  },
  {
    key: 'mfgYear',
    label: 'ปีที่ผลิต (Mfg Year)',
    required: false,
    hints: ['mfg_year', 'mfg', 'manufacture_year', 'ปีผลิต', 'ปีที่ผลิต'],
  },
  {
    key: 'calYear',
    label: 'ปีสอบเทียบล่าสุด (Cal Year)',
    required: false,
    hints: ['cal_year', 'calibration_year', 'cal', 'ปีสอบเทียบ', 'สอบเทียบ'],
  },
  {
    key: 'unitPrice',
    label: 'มูลค่าต่อหน่วย (บาท)',
    required: false,
    hints: ['unit_price_thb', 'unit_price', 'price', 'value', 'cost', 'ราคา', 'มูลค่า'],
  },
  {
    key: 'remarks',
    label: 'หมายเหตุในตัวตั้ง (Remarks)',
    required: false,
    hints: ['remarks', 'remark', 'note', 'notes', 'หมายเหตุ'],
  },
];

export function autoMapColumns(headers) {
  const mapping = {};
  const usedCols = new Set();
  const normalizedHeaders = headers.map((h) => String(h || '').trim().toLowerCase());

  for (const def of COLUMN_DEFINITIONS) {
    let matchedIdx = -1;
    // Exact match first
    for (const hint of def.hints) {
      const idx = normalizedHeaders.findIndex((h, i) => !usedCols.has(i) && h === hint);
      if (idx !== -1) {
        matchedIdx = idx;
        break;
      }
    }
    // Partial contains match second
    if (matchedIdx === -1) {
      for (const hint of def.hints) {
        const idx = normalizedHeaders.findIndex((h, i) => !usedCols.has(i) && h.includes(hint));
        if (idx !== -1) {
          matchedIdx = idx;
          break;
        }
      }
    }
    mapping[def.key] = matchedIdx;
    if (matchedIdx !== -1) usedCols.add(matchedIdx);
  }
  return mapping;
}

export function normalizeCode(raw, settings = {}) {
  let s = String(raw || '').trim().toUpperCase();
  // Remove spaces, invisible control chars
  s = s.replace(/[\s\u200B-\u200D\uFEFF]/g, '');
  if (settings.stripPrefix && s.startsWith(settings.stripPrefix.toUpperCase())) {
    s = s.slice(settings.stripPrefix.length);
  }
  if (settings.ignoreLeadingZeros) {
    s = s.replace(/^0+(?=\d)/, '');
  }
  return s;
}

export function normalizeYearAD(rawYear) {
  const num = Number(String(rawYear || '').replace(/[^0-9]/g, ''));
  if (!num || num < 1950) return null;
  // Convert Buddhist Era (e.g. 2565 -> 2022)
  return num > 2400 ? num - 543 : num;
}

export function classifySystemStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toUpperCase();
  if (!s || s === 'AVLB' || s === 'ESTB' || s === 'UNRESTRICTED' || s.includes('พร้อมจ่าย') || s.includes('ปกติ')) {
    return SYSTEM_STATUS_CODES.AVLB;
  }
  if (s === 'INST' || s.includes('ติดตั้ง') || s.includes('ACTIVE')) {
    return SYSTEM_STATUS_CODES.INST;
  }
  if (s === 'RETD' || s.includes('จำหน่าย') || s.includes('ตัดบัญชี') || s.includes('SCRAP')) {
    return SYSTEM_STATUS_CODES.RETD;
  }
  if (s === 'DMGD' || s === 'DEF' || s.includes('ชำรุด') || s.includes('เสีย') || s.includes('ซ่อม')) {
    return SYSTEM_STATUS_CODES.DMGD;
  }
  if (s === 'CALB' || s.includes('สอบเทียบ') || s.includes('CAL')) {
    return SYSTEM_STATUS_CODES.CALB;
  }
  if (s === 'RESV' || s.includes('จอง') || s.includes('โอน')) {
    return SYSTEM_STATUS_CODES.RESV;
  }
  return { ...SYSTEM_STATUS_CODES.OTHER, label: rawStatus || 'ไม่ระบุ' };
}

export function simplifyMeterCategory(meterType) {
  const t = String(meterType || '').toUpperCase();
  if (t.includes('TOU') || t.includes('SMART') || t.includes('AMI') || t.includes('AMR')) {
    return 'Smart / TOU / AMI';
  }
  if (t.includes('CT') || t.includes('5(6)')) {
    return '3P4W (CT-Operated)';
  }
  if (t.includes('3P') || t.includes('3 เฟส') || t.includes('30(100)')) {
    return '3P4W Direct';
  }
  if (t.includes('1P') || t.includes('1 เฟส') || t.includes('5(15)') || t.includes('15(45)')) {
    return '1P2W Single Phase';
  }
  return meterType ? String(meterType) : 'ไม่ระบุประเภท';
}

export function checkCalibrationExpiry(meter, settings, currentYear = new Date().getFullYear()) {
  const calYearAD = normalizeYearAD(meter.calYear) || normalizeYearAD(meter.mfgYear);
  if (!calYearAD) return { expired: false, age: null, limit: null };

  const cat = simplifyMeterCategory(meter.meterType);
  const isElectronic = cat.includes('Smart') || cat.includes('CT');
  const limit = isElectronic ? Number(settings.electronicCalLimit || 6) : Number(settings.standardCalLimit || 10);
  const age = currentYear - calYearAD;
  return {
    expired: age > limit,
    age,
    limit,
    calYearAD,
  };
}

export function evaluateMeterAnomalies(meter, settings) {
  const sysMeta = classifySystemStatus(meter.systemStatus);
  const calCheck = checkCalibrationExpiry(meter, settings);
  const flags = [];

  if (sysMeta.code === 'INST' || sysMeta.code === 'RETD') {
    flags.push({
      code: 'SYSTEM_CONFLICT',
      level: 'critical',
      title: `สถานะระบบเป็น "${sysMeta.label}" แต่พบในคลัง`,
    });
  } else if (sysMeta.code === 'DMGD') {
    flags.push({
      code: 'SYSTEM_DAMAGED',
      level: 'warning',
      title: 'ระบบระบุชำรุด/รอจำหน่าย (ต้องแยกกอง)',
    });
  } else if (sysMeta.code === 'CALB') {
    flags.push({
      code: 'SYSTEM_CALB',
      level: 'warning',
      title: 'ระบบระบุรอสอบเทียบ (ห้ามจ่ายใช้งาน)',
    });
  } else if (sysMeta.code === 'RESV') {
    flags.push({
      code: 'SYSTEM_RESERVED',
      level: 'warning',
      title: 'ติดจองเบิก/ระหว่างโอนย้าย',
    });
  }

  if (calCheck.expired) {
    flags.push({
      code: 'CAL_EXPIRED',
      level: 'warning',
      title: `เกินกำหนดสอบเทียบ (${calCheck.age} ปี > เกณฑ์ ${calCheck.limit} ปี)`,
    });
  }

  if (meter.physicalCondition && meter.physicalCondition !== 'GOOD') {
    const cond = PHYSICAL_CONDITIONS.find((c) => c.code === meter.physicalCondition);
    flags.push({
      code: 'PHYSICAL_ISSUE',
      level: meter.physicalCondition === 'DAMAGED' ? 'critical' : 'warning',
      title: `สภาพหน้างาน: ${cond ? cond.label : meter.physicalCondition}`,
    });
  }

  return { sysMeta, calCheck, flags };
}

export function buildMasterRecords(rows, columnMapping, hasHeader = true) {
  const startIdx = hasHeader ? 1 : 0;
  const records = [];
  const seenPea = new Set();

  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i];
    const getVal = (key) => {
      const idx = columnMapping[key];
      return idx !== undefined && idx >= 0 && idx < row.length ? String(row[idx] || '').trim() : '';
    };

    const peaNo = getVal('peaNo');
    const serialNo = getVal('serialNo');
    if (!peaNo && !serialNo) continue;

    const primaryKey = peaNo || serialNo;
    if (seenPea.has(primaryKey)) continue;
    seenPea.add(primaryKey);

    const priceNum = Number(getVal('unitPrice').replace(/[^0-9.-]/g, ''));

    records.push({
      id: `m-${i}-${primaryKey}`,
      peaNo: primaryKey,
      serialNo,
      materialCode: getVal('materialCode'),
      meterType: getVal('meterType'),
      brandModel: getVal('brandModel'),
      systemStatus: getVal('systemStatus') || 'AVLB',
      storageLocation: getVal('storageLocation'),
      mfgYear: getVal('mfgYear'),
      calYear: getVal('calYear'),
      unitPrice: Number.isFinite(priceNum) && priceNum > 0 ? priceNum : 0,
      masterRemarks: getVal('remarks'),
      // Audit state
      scanned: false,
      scanCount: 0,
      firstScannedAt: null,
      lastScannedAt: null,
      matchedBy: null, // 'PEA_NO' | 'SERIAL_NO' | 'MANUAL'
      physicalCondition: 'GOOD',
      inspectorNote: '',
      actualLocation: '',
      missingResolution: '', // e.g., 'PENDING' | 'ISSUED_FIELD' | 'LOST'
    });
  }

  return records;
}

export function processScan(state, rawBarcode, options = {}) {
  const {
    physicalCondition = 'GOOD',
    inspectorNote = '',
    actualLocation = '',
    entryMethod = 'SCAN', // 'SCAN' | 'MANUAL' | 'PHOTO'
    suspectedType = '',
    brandModel = '',
    serialNo = '',
    settings = {},
  } = options;

  const trimmed = String(rawBarcode || '').trim();
  const normScanned = normalizeCode(trimmed, settings);
  if (!normScanned) {
    return { outcome: 'INVALID', message: 'บาร์โค้ดว่างเปล่า กรุณาสแกนหรือกรอกเลขใหม่' };
  }

  const now = new Date().toISOString();

  // 1. Search in master list by normalized PEA No. first, then Serial No.
  let matchedMaster = state.master.find((m) => normalizeCode(m.peaNo, settings) === normScanned);
  let matchedBy = entryMethod === 'MANUAL' ? 'MANUAL' : 'PEA_NO';
  if (!matchedMaster) {
    matchedMaster = state.master.find(
      (m) => m.serialNo && normalizeCode(m.serialNo, settings) === normScanned
    );
    if (matchedMaster) matchedBy = entryMethod === 'MANUAL' ? 'MANUAL_SERIAL' : 'SERIAL_NO';
  }

  if (matchedMaster) {
    const wasAlreadyScanned = matchedMaster.scanned;
    matchedMaster.scanned = true;
    matchedMaster.scanCount = (matchedMaster.scanCount || 0) + 1;
    if (!matchedMaster.firstScannedAt) matchedMaster.firstScannedAt = now;
    matchedMaster.lastScannedAt = now;
    if (!matchedMaster.matchedBy) matchedMaster.matchedBy = matchedBy;

    // Update condition if first scan OR explicitly non-GOOD inspection
    if (!wasAlreadyScanned || physicalCondition !== 'GOOD') {
      matchedMaster.physicalCondition = physicalCondition;
    }
    if (inspectorNote) matchedMaster.inspectorNote = inspectorNote;
    if (actualLocation) matchedMaster.actualLocation = actualLocation;

    const evalRes = evaluateMeterAnomalies(matchedMaster, settings);
    let outcome = 'MATCH';
    if (wasAlreadyScanned) {
      outcome = 'DUPLICATE';
    } else if (evalRes.flags.length > 0) {
      outcome = 'CONFLICT';
    }

    const logEntry = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: now,
      rawBarcode: trimmed,
      matchedPeaNo: matchedMaster.peaNo,
      matchedBy,
      entryMethod,
      outcome,
      physicalCondition: matchedMaster.physicalCondition,
      flags: evalRes.flags.map((f) => f.title),
      note: inspectorNote,
    };
    state.scanLogs.unshift(logEntry);

    return {
      outcome,
      meter: matchedMaster,
      matchedBy,
      entryMethod,
      evaluation: evalRes,
      logEntry,
    };
  }

  // 2. Not found in master -> Surplus (เกินบัญชี)
  const existingSurplus = state.surplus.find((s) => normalizeCode(s.barcode, settings) === normScanned);
  if (existingSurplus) {
    existingSurplus.scanCount += 1;
    existingSurplus.lastScannedAt = now;
    if (physicalCondition !== 'GOOD') existingSurplus.physicalCondition = physicalCondition;
    if (inspectorNote) existingSurplus.inspectorNote = inspectorNote;
    if (suspectedType) existingSurplus.suspectedType = suspectedType;
    if (brandModel) existingSurplus.brandModel = brandModel;

    const logEntry = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: now,
      rawBarcode: trimmed,
      matchedPeaNo: existingSurplus.barcode,
      matchedBy: 'SURPLUS_DUP',
      entryMethod,
      outcome: 'DUPLICATE',
      physicalCondition: existingSurplus.physicalCondition,
      flags: ['เกินบัญชี (สแกน/บันทึกซ้ำ)'],
      note: inspectorNote,
    };
    state.scanLogs.unshift(logEntry);

    return {
      outcome: 'DUPLICATE',
      surplusItem: existingSurplus,
      isSurplus: true,
      logEntry,
    };
  }

  const surplusItem = {
    id: `sur-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    barcode: trimmed,
    serialNo: serialNo || '',
    scanCount: 1,
    firstScannedAt: now,
    lastScannedAt: now,
    physicalCondition,
    suspectedType: suspectedType || '',
    brandModel: brandModel || '',
    entryMethod,
    inspectorNote: inspectorNote || (entryMethod === 'MANUAL' ? 'กรอก PEA No. เอง (ไม่พบในตัวตั้ง)' : 'ไม่พบในไฟล์ตัวตั้ง (เกินบัญชี)'),
    actualLocation,
  };
  state.surplus.unshift(surplusItem);

  const logEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    rawBarcode: trimmed,
    matchedPeaNo: trimmed,
    matchedBy: entryMethod === 'MANUAL' ? 'MANUAL_SURPLUS' : 'NONE',
    entryMethod,
    outcome: 'SURPLUS',
    physicalCondition,
    flags: ['เกินบัญชี / ไม่พบในตัวตั้ง'],
    note: inspectorNote,
  };
  state.scanLogs.unshift(logEntry);

  return {
    outcome: 'SURPLUS',
    surplusItem,
    logEntry,
  };
}

export function addManualMasterMeter(state, payload, settings = {}) {
  const peaNo = String(payload.peaNo || '').trim();
  const norm = normalizeCode(peaNo, settings);
  if (!norm) {
    return { outcome: 'INVALID', message: 'กรุณาระบุหมายเลข PEA No.' };
  }

  const existing = state.master.find((m) => normalizeCode(m.peaNo, settings) === norm);
  if (existing) {
    // If already in master, run normal manual match scan on it
    return processScan(state, peaNo, {
      physicalCondition: payload.physicalCondition || 'GOOD',
      inspectorNote: payload.inspectorNote || '',
      actualLocation: payload.actualLocation || '',
      entryMethod: 'MANUAL',
      settings,
    });
  }

  const now = new Date().toISOString();
  const markScanned = payload.markScanned !== false;
  const newMeter = {
    id: `m-manual-${Date.now()}-${peaNo}`,
    peaNo,
    serialNo: String(payload.serialNo || '').trim(),
    materialCode: String(payload.materialCode || '').trim(),
    meterType: String(payload.meterType || '').trim() || '1P2W 15(45)A',
    brandModel: String(payload.brandModel || '').trim(),
    systemStatus: String(payload.systemStatus || 'AVLB').trim(),
    storageLocation: String(payload.storageLocation || '').trim(),
    mfgYear: String(payload.mfgYear || '').trim(),
    calYear: String(payload.calYear || '').trim(),
    unitPrice: Number(payload.unitPrice || 0) || 0,
    masterRemarks: 'เพิ่ม PEA No. เข้าระบบด้วยตนเอง',
    scanned: markScanned,
    scanCount: markScanned ? 1 : 0,
    firstScannedAt: markScanned ? now : null,
    lastScannedAt: markScanned ? now : null,
    matchedBy: markScanned ? 'MANUAL_ADDED' : null,
    physicalCondition: payload.physicalCondition || 'GOOD',
    inspectorNote: String(payload.inspectorNote || '').trim(),
    actualLocation: String(payload.actualLocation || '').trim(),
    missingResolution: '',
  };

  state.master.unshift(newMeter);

  const evalRes = evaluateMeterAnomalies(newMeter, settings);
  const outcome = !markScanned ? 'ADDED' : evalRes.flags.length > 0 ? 'CONFLICT' : 'MATCH';

  if (markScanned) {
    state.scanLogs.unshift({
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: now,
      rawBarcode: peaNo,
      matchedPeaNo: peaNo,
      matchedBy: 'MANUAL_ADDED',
      entryMethod: 'MANUAL',
      outcome,
      physicalCondition: newMeter.physicalCondition,
      flags: evalRes.flags.map((f) => f.title),
      note: newMeter.inspectorNote || 'เพิ่มเข้าตัวตั้งและบันทึกตรวจนับด้วยตนเอง',
    });
  }

  return {
    outcome,
    meter: newMeter,
    matchedBy: 'MANUAL_ADDED',
    evaluation: evalRes,
    addedToMaster: true,
  };
}

export function computeAuditStats(state) {
  const master = state.master || [];
  const surplus = state.surplus || [];
  const settings = state.settings || {};

  let matchedClean = 0;
  let matchedWithAnomaly = 0;
  let scannedTotal = 0;
  let missingCount = 0;
  let totalMasterValue = 0;
  let scannedValue = 0;
  let missingValue = 0;
  let criticalConflictCount = 0;
  let calExpiredCount = 0;
  let physicalDefectCount = 0;

  const byCategoryMap = new Map();

  for (const m of master) {
    const val = Number(m.unitPrice || 0);
    totalMasterValue += val;
    const evalRes = evaluateMeterAnomalies(m, settings);
    const cat = simplifyMeterCategory(m.meterType);

    if (!byCategoryMap.has(cat)) {
      byCategoryMap.set(cat, { category: cat, master: 0, scanned: 0, missing: 0, anomaly: 0 });
    }
    const catRow = byCategoryMap.get(cat);
    catRow.master += 1;

    if (m.scanned) {
      scannedTotal += 1;
      scannedValue += val;
      catRow.scanned += 1;

      if (evalRes.flags.length > 0) {
        matchedWithAnomaly += 1;
        catRow.anomaly += 1;
      } else {
        matchedClean += 1;
      }

      if (evalRes.flags.some((f) => f.code === 'SYSTEM_CONFLICT')) criticalConflictCount += 1;
      if (evalRes.flags.some((f) => f.code === 'CAL_EXPIRED')) calExpiredCount += 1;
      if (evalRes.flags.some((f) => f.code === 'PHYSICAL_ISSUE')) physicalDefectCount += 1;
    } else {
      missingCount += 1;
      missingValue += val;
      catRow.missing += 1;
    }
  }

  const totalMaster = master.length;
  const progressPct = totalMaster > 0 ? Math.round((scannedTotal / totalMaster) * 1000) / 10 : 0;
  const cleanAccuracyPct = totalMaster > 0 ? Math.round((matchedClean / totalMaster) * 1000) / 10 : 0;
  const duplicateScanEvents = (state.scanLogs || []).filter((l) => l.outcome === 'DUPLICATE').length;

  return {
    totalMaster,
    scannedTotal,
    matchedClean,
    matchedWithAnomaly,
    missingCount,
    surplusCount: surplus.length,
    duplicateScanEvents,
    criticalConflictCount,
    calExpiredCount,
    physicalDefectCount,
    progressPct,
    cleanAccuracyPct,
    totalMasterValue,
    scannedValue,
    missingValue,
    byCategory: [...byCategoryMap.values()].sort((a, b) => b.master - a.master),
  };
}
