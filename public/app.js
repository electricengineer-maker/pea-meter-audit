import {
  parseTabularFile,
  parseDelimitedText,
  downloadCsv,
  downloadXlsx,
} from '/js/xlsx-utils.js';
import {
  playFeedbackSound,
  renderCode128Svg,
  CameraBarcodeScanner,
  decodeBarcodeFromImageFile,
} from '/js/barcode-utils.js';
import {
  COLUMN_DEFINITIONS,
  PHYSICAL_CONDITIONS,
  autoMapColumns,
  buildMasterRecords,
  processScan,
  addManualMasterMeter,
  normalizeCode,
  computeAuditStats,
  evaluateMeterAnomalies,
  simplifyMeterCategory,
  classifySystemStatus,
} from '/js/audit-engine.js';

const STORAGE_KEY = 'pea_meter_audit_state_v1';

function createDefaultState() {
  const today = new Date().toISOString().slice(0, 10);
  return {
    id: `audit-${today}-${Math.random().toString(36).slice(2, 6)}`,
    meta: {
      officeName: 'กฟจ.เชียงใหม่ (ตัวอย่าง)',
      warehouse: 'SLoc 1001 - คลังพัสดุมิเตอร์หลัก',
      docNo: `PEA-AUD-${today.replace(/-/g, '')}`,
      inspector: 'วิศวกรไฟฟ้าปฏิบัติการ แผนกมิเตอร์',
      auditDate: today,
    },
    settings: {
      ignoreLeadingZeros: false,
      stripPrefix: '',
      standardCalLimit: 10,
      electronicCalLimit: 6,
      soundEnabled: true,
      autoFocusScanner: true,
    },
    rawImport: null, // { fileName, rows, hasHeader, mapping }
    master: [],
    surplus: [],
    scanLogs: [],
  };
}

let state = loadState();
let activeTab = 'ALL'; // ALL | MATCHED | MISSING | SURPLUS | ANOMALY | LOGS
let activePhysicalCondition = 'GOOD';
let lastScanResult = null;
let cameraScanner = null;
let saveTimer = null;

// DOM Refs
const el = {
  sessionMetaDisplay: document.getElementById('sessionMetaDisplay'),
  kpiGrid: document.getElementById('kpiGrid'),
  masterDropzone: document.getElementById('masterDropzone'),
  masterFileInput: document.getElementById('masterFileInput'),
  masterStatusInfo: document.getElementById('masterStatusInfo'),
  btnRemapColumns: document.getElementById('btnRemapColumns'),
  barcodeInput: document.getElementById('barcodeInput'),
  btnScanSubmit: document.getElementById('btnScanSubmit'),
  chkSound: document.getElementById('chkSound'),
  chkAutoFocus: document.getElementById('chkAutoFocus'),
  conditionPills: document.getElementById('conditionPills'),
  actualLocationInput: document.getElementById('actualLocationInput'),
  inspectorNoteInput: document.getElementById('inspectorNoteInput'),
  scanFeedbackArea: document.getElementById('scanFeedbackArea'),
  cameraBox: document.getElementById('cameraBox'),
  cameraVideo: document.getElementById('cameraVideo'),
  cameraStatusText: document.getElementById('cameraStatusText'),
  btnToggleCamera: document.getElementById('btnToggleCamera'),
  btnStopCamera: document.getElementById('btnStopCamera'),
  engineeringBreakdown: document.getElementById('engineeringBreakdown'),
  auditTabs: document.getElementById('auditTabs'),
  searchInput: document.getElementById('searchInput'),
  filterCategory: document.getElementById('filterCategory'),
  filterSysStatus: document.getElementById('filterSysStatus'),
  auditTableHead: document.getElementById('auditTableHead'),
  auditTableBody: document.getElementById('auditTableBody'),
  tableSummaryCount: document.getElementById('tableSummaryCount'),
  printReportArea: document.getElementById('printReportArea'),
  modalBackdrop: document.getElementById('modalBackdrop'),
  modalTitle: document.getElementById('modalTitle'),
  modalBody: document.getElementById('modalBody'),
  modalFooter: document.getElementById('modalFooter'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatMoney(n) {
  return Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 0 });
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...createDefaultState(),
        ...parsed,
        meta: { ...createDefaultState().meta, ...(parsed.meta || {}) },
        settings: { ...createDefaultState().settings, ...(parsed.settings || {}) },
      };
    }
  } catch {
    // ignore corrupted storage
  }
  return createDefaultState();
}

function saveState() {
  try {
    // Store without huge rawImport rows if massive, keep up to 5000 rows safely
    const toStore = {
      ...state,
      rawImport: state.rawImport
        ? { ...state.rawImport, rows: (state.rawImport.rows || []).slice(0, 50) }
        : null,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toStore));
  } catch {
    // quota exceeded fallback
  }

  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: state.id,
        meta: state.meta,
        settings: state.settings,
        master: state.master,
        surplus: state.surplus,
        scanLogs: state.scanLogs.slice(0, 500),
      }),
    }).catch(() => {});
  }, 800);
}

// ==========================================
// Render Functions
// ==========================================

function renderAll() {
  const stats = computeAuditStats(state);
  renderSessionMeta();
  renderKpis(stats);
  renderMasterStatus();
  renderConditionPills();
  renderScanFeedback();
  renderEngineeringBreakdown(stats);
  renderCategoryFilterOptions();
  renderTabs(stats);
  renderTable();
}

function renderSessionMeta() {
  const m = state.meta;
  el.sessionMetaDisplay.innerHTML = `
    <span class="meta-pill">🏢 หน่วยงาน: <strong>${escapeHtml(m.officeName)}</strong></span>
    <span class="meta-pill">📦 คลังพัสดุ: <strong>${escapeHtml(m.warehouse)}</strong></span>
    <span class="meta-pill">📑 เลขที่ตรวจนับ: <strong class="mono">${escapeHtml(m.docNo)}</strong></span>
    <span class="meta-pill">👷 ผู้ตรวจ: <strong>${escapeHtml(m.inspector)}</strong></span>
    <span class="meta-pill">📅 วันที่: <strong>${escapeHtml(m.auditDate)}</strong></span>
  `;
  el.chkSound.checked = !!state.settings.soundEnabled;
  el.chkAutoFocus.checked = !!state.settings.autoFocusScanner;
}

function renderKpis(stats) {
  const hasValue = stats.totalMasterValue > 0;
  el.kpiGrid.innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label"><span>ตัวตั้งตามบัญชี (Master)</span><span>📋</span></div>
      <div class="kpi-value">${stats.totalMaster.toLocaleString()} <span style="font-size:14px;font-weight:600;">เครื่อง</span></div>
      <div class="kpi-sub">${hasValue ? `มูลค่ารวม ฿${formatMoney(stats.totalMasterValue)}` : 'ยังไม่ได้ระบุมูลค่าต่อหน่วย'}</div>
      <div class="progress-track"><div class="progress-fill" style="width:${stats.progressPct}%"></div></div>
      <div class="kpi-sub" style="margin-top:4px;">ความคืบหน้าการตรวจนับ <strong>${stats.progressPct}%</strong> (${stats.scannedTotal}/${stats.totalMaster})</div>
    </div>

    <div class="kpi-card kpi-green">
      <div class="kpi-label"><span>ตรวจพบตรงกัน & ปกติ</span><span>✅</span></div>
      <div class="kpi-value" style="color:var(--green);">${stats.matchedClean.toLocaleString()}</div>
      <div class="kpi-sub">ความถูกต้องสมบูรณ์ <strong>${stats.cleanAccuracyPct}%</strong> ของตัวตั้ง</div>
    </div>

    <div class="kpi-card kpi-amber">
      <div class="kpi-label"><span>ค้างตรวจ / ขาดบัญชี</span><span>⏳</span></div>
      <div class="kpi-value" style="color:var(--amber);">${stats.missingCount.toLocaleString()}</div>
      <div class="kpi-sub">${hasValue ? `มูลค่าคงค้าง ฿${formatMoney(stats.missingValue)}` : 'อยู่ในตัวตั้งแต่ยังไม่พบจากการสแกน'}</div>
    </div>

    <div class="kpi-card kpi-purple">
      <div class="kpi-label"><span>เกินบัญชี (ไม่พบในตัวตั้ง)</span><span>➕</span></div>
      <div class="kpi-value" style="color:var(--purple-badge);">${stats.surplusCount.toLocaleString()}</div>
      <div class="kpi-sub">พบตัวจริงในคลังแต่ไม่มีในไฟล์ตัวตั้ง</div>
    </div>

    <div class="kpi-card kpi-red">
      <div class="kpi-label"><span>ผิดปกติ / สถานะขัดแย้ง</span><span>🚨</span></div>
      <div class="kpi-value" style="color:var(--red);">${stats.matchedWithAnomaly.toLocaleString()}</div>
      <div class="kpi-sub">สถานะขัดแย้ง ${stats.criticalConflictCount} • เกินอายุสอบเทียบ ${stats.calExpiredCount} • สภาพชำรุด ${stats.physicalDefectCount}</div>
    </div>
  `;
}

function renderMasterStatus() {
  if (state.master.length === 0) {
    el.masterStatusInfo.innerHTML = 'ยังไม่มีข้อมูลตัวตั้ง — อัปโหลดไฟล์ Excel/CSV หรือกด <strong>"⚡ โหลดข้อมูลตัวอย่าง กฟภ."</strong>';
    el.btnRemapColumns.disabled = true;
    return;
  }
  const sourceName = state.rawImport?.fileName || 'ชุดข้อมูลปัจจุบัน';
  el.masterStatusInfo.innerHTML = `✅ โหลดตัวตั้งแล้ว: <strong>${escapeHtml(sourceName)}</strong> (${state.master.length.toLocaleString()} รายการ)`;
  el.btnRemapColumns.disabled = !state.rawImport?.rows?.length;
}

function renderConditionPills() {
  el.conditionPills.innerHTML = PHYSICAL_CONDITIONS.map((c) => {
    const active = activePhysicalCondition === c.code ? 'active' : '';
    return `<button type="button" class="cond-pill ${active}" data-code="${c.code}" data-color="${c.color}">
      [${c.shortcut}] ${escapeHtml(c.label)}
    </button>`;
  }).join('');

  el.conditionPills.querySelectorAll('.cond-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      activePhysicalCondition = btn.dataset.code;
      renderConditionPills();
      focusScannerIfAllowed();
    });
  });
}

function renderScanFeedback() {
  if (!lastScanResult) {
    el.scanFeedbackArea.innerHTML = `
      <div class="scan-feedback">
        <div style="font-size:13px; color:var(--text-muted);">
          พร้อมรับการสแกน — ยิงบาร์โค้ดด้วยเครื่องอ่าน USB หรือเปิดกล้องสแกนเพื่อเปรียบเทียบกับตัวตั้งทันที
        </div>
      </div>`;
    return;
  }

  const r = lastScanResult;
  if (r.outcome === 'INVALID') {
    el.scanFeedbackArea.innerHTML = `<div class="scan-feedback outcome-SURPLUS"><strong>❌ ${escapeHtml(r.message)}</strong></div>`;
    return;
  }

  if (r.outcome === 'SURPLUS') {
    el.scanFeedbackArea.innerHTML = `
      <div class="scan-feedback outcome-SURPLUS">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong style="color:var(--red);">🔴 เกินบัญชี! ไม่พบในข้อมูลตัวตั้ง</strong>
          <span class="badge badge-purple">SURPLUS</span>
        </div>
        <div class="mono" style="font-size:16px; font-weight:800; margin:4px 0;">${escapeHtml(r.surplusItem.barcode)}</div>
        <div style="font-size:12px; color:var(--text-muted);">บันทึกเข้ารายการเกินบัญชีแล้ว กรุณาตรวจสอบที่มาของมิเตอร์หรือใบส่งคืน</div>
      </div>`;
    return;
  }

  if (r.outcome === 'DUPLICATE') {
    const code = r.isSurplus ? r.surplusItem.barcode : r.meter.peaNo;
    const count = r.isSurplus ? r.surplusItem.scanCount : r.meter.scanCount;
    el.scanFeedbackArea.innerHTML = `
      <div class="scan-feedback outcome-DUPLICATE">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong style="color:var(--blue);">⚠️ สแกนซ้ำ (ครั้งที่ ${count})</strong>
          <span class="badge badge-blue">DUPLICATE</span>
        </div>
        <div class="mono" style="font-size:15px; font-weight:800; margin:4px 0;">${escapeHtml(code)}</div>
        <div style="font-size:12px; color:var(--text-muted);">
          ${r.isSurplus ? 'รายการเกินบัญชีนี้ถูกสแกนไปแล้ว' : `ตรวจพบครั้งแรกเมื่อ ${formatTime(r.meter.firstScannedAt)} • ระบบไม่นับยอดซ้ำ`}
        </div>
      </div>`;
    return;
  }

  const m = r.meter;
  const flags = r.evaluation?.flags || [];
  const isConflict = r.outcome === 'CONFLICT';
  const badgeText = isConflict ? '🚨 ตรงเลข แต่พบความผิดปกติ!' : '✅ ตรงตามบัญชี & สภาพปกติ';

  el.scanFeedbackArea.innerHTML = `
    <div class="scan-feedback outcome-${r.outcome}">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <strong style="color:${isConflict ? 'var(--amber)' : 'var(--green)'};">${badgeText}</strong>
        <span class="badge ${isConflict ? 'badge-amber' : 'badge-green'}">Match by ${escapeHtml(r.matchedBy)}</span>
      </div>
      <div class="mono" style="font-size:16px; font-weight:800; margin:4px 0;">PEA: ${escapeHtml(m.peaNo)} ${m.serialNo ? `| S/N: ${escapeHtml(m.serialNo)}` : ''}</div>
      <div style="font-size:12px; color:var(--text-muted);">
        ${escapeHtml(m.meterType || '-')} • ${escapeHtml(m.brandModel || '-')} • คลัง: ${escapeHtml(m.storageLocation || '-')}
      </div>
      ${flags.length > 0 ? `<ul style="margin:6px 0 0 18px; padding:0; font-size:12px; color:var(--red); font-weight:600;">
        ${flags.map((f) => `<li>${escapeHtml(f.title)}</li>`).join('')}
      </ul>` : ''}
    </div>`;
}

function renderEngineeringBreakdown(stats) {
  if (stats.totalMaster === 0) {
    el.engineeringBreakdown.innerHTML = '<div style="font-size:13px;color:var(--text-light);">ยังไม่มีข้อมูลสำหรับวิเคราะห์</div>';
    return;
  }

  const catHtml = stats.byCategory
    .map((c) => {
      const pct = c.master > 0 ? Math.round((c.scanned / c.master) * 100) : 0;
      return `
        <div class="mini-bar-row">
          <div style="font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(c.category)}">${escapeHtml(c.category)}</div>
          <div class="progress-track" style="margin:0;"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div class="mono" style="text-align:right; font-weight:700;">${c.scanned}/${c.master} ${c.anomaly > 0 ? `<span style="color:var(--red);">(!${c.anomaly})</span>` : ''}</div>
        </div>`;
    })
    .join('');

  el.engineeringBreakdown.innerHTML = `
    <div style="font-size:12px; font-weight:700; color:var(--text-muted); margin-bottom:8px;">สัดส่วนการตรวจนับแยกตามประเภทมิเตอร์</div>
    ${catHtml}
    <div style="margin-top:12px; padding-top:10px; border-top:1px solid var(--border); font-size:12px; display:grid; grid-template-columns:1fr 1fr; gap:6px;">
      <div>⚠️ สแกนซ้ำสะสม: <strong>${stats.duplicateScanEvents} ครั้ง</strong></div>
      <div>🔴 ขัดแย้งสถานะ (INST/RETD): <strong>${stats.criticalConflictCount} เครื่อง</strong></div>
      <div>⏱️ อายุสอบเทียบเกินเกณฑ์: <strong>${stats.calExpiredCount} เครื่อง</strong></div>
      <div>🔧 ชำรุด/ซีลขาด/ผิดคลัง: <strong>${stats.physicalDefectCount} เครื่อง</strong></div>
    </div>
  `;
}

function renderCategoryFilterOptions() {
  const categories = [...new Set(state.master.map((m) => simplifyMeterCategory(m.meterType)))].sort();
  const current = el.filterCategory.value;
  el.filterCategory.innerHTML = `<option value="ALL">ทุกประเภทมิเตอร์</option>` +
    categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (categories.includes(current)) el.filterCategory.value = current;
}

function renderTabs(stats) {
  const tabs = [
    { id: 'ALL', label: 'ทั้งหมด (ตัวตั้ง)', count: stats.totalMaster },
    { id: 'MATCHED', label: 'ตรงกัน', count: stats.scannedTotal },
    { id: 'MISSING', label: 'ค้างตรวจ / ขาดบัญชี', count: stats.missingCount },
    { id: 'SURPLUS', label: 'เกินบัญชี', count: stats.surplusCount },
    { id: 'ANOMALY', label: 'ผิดปกติ / ขัดแย้ง', count: stats.matchedWithAnomaly },
    { id: 'LOGS', label: 'ประวัติการสแกน', count: state.scanLogs.length },
  ];

  el.auditTabs.innerHTML = tabs
    .map(
      (t) => `<button class="tab-btn ${activeTab === t.id ? 'active' : ''}" data-tab="${t.id}">
        ${escapeHtml(t.label)} <span class="tab-count">${t.count}</span>
      </button>`
    )
    .join('');

  el.auditTabs.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      renderTabs(computeAuditStats(state));
      renderTable();
    });
  });
}

function getFilteredMasterRows() {
  const q = el.searchInput.value.trim().toLowerCase();
  const catFilter = el.filterCategory.value;
  const sysFilter = el.filterSysStatus.value;

  return state.master.filter((m) => {
    const evalRes = evaluateMeterAnomalies(m, state.settings);

    if (activeTab === 'MATCHED' && !m.scanned) return false;
    if (activeTab === 'MISSING' && m.scanned) return false;
    if (activeTab === 'ANOMALY' && (!m.scanned || evalRes.flags.length === 0)) return false;

    if (catFilter !== 'ALL' && simplifyMeterCategory(m.meterType) !== catFilter) return false;
    if (sysFilter !== 'ALL' && evalRes.sysMeta.code !== sysFilter) return false;

    if (q) {
      const hay = [
        m.peaNo,
        m.serialNo,
        m.materialCode,
        m.meterType,
        m.brandModel,
        m.storageLocation,
        m.inspectorNote,
        m.masterRemarks,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderTable() {
  const q = el.searchInput.value.trim().toLowerCase();

  if (activeTab === 'SURPLUS') {
    const rows = state.surplus.filter((s) =>
      !q || [s.barcode, s.inspectorNote, s.suspectedType, s.actualLocation].join(' ').toLowerCase().includes(q)
    );
    el.tableSummaryCount.textContent = `แสดง ${rows.length} รายการเกินบัญชี`;
    el.auditTableHead.innerHTML = `
      <tr>
        <th>บาร์โค้ดที่สแกนพบ</th>
        <th>จำนวนสแกน</th>
        <th>สภาพหน้างาน</th>
        <th>เวลาสแกนล่าสุด</th>
        <th>คลัง/หมายเหตุหน้างาน</th>
        <th>จัดการ</th>
      </tr>`;

    if (rows.length === 0) {
      el.auditTableBody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:28px; color:var(--text-light);">ไม่มีรายการมิเตอร์เกินบัญชี</td></tr>`;
      return;
    }

    el.auditTableBody.innerHTML = rows
      .map((s) => {
        const cond = PHYSICAL_CONDITIONS.find((c) => c.code === s.physicalCondition);
        return `
          <tr>
            <td data-label="บาร์โค้ด / PEA No." class="mono" style="font-weight:700;">${escapeHtml(s.barcode)}</td>
            <td data-label="จำนวนสแกน"><span class="badge badge-purple">${s.scanCount} ครั้ง</span></td>
            <td data-label="สภาพหน้างาน"><span class="badge badge-${cond?.color === 'green' ? 'green' : 'amber'}">${escapeHtml(cond?.short || s.physicalCondition)}</span></td>
            <td data-label="เวลาสแกนล่าสุด" class="mono">${formatTime(s.lastScannedAt)}</td>
            <td data-label="คลัง / หมายเหตุ">
              <input type="text" class="input-sm" style="width:100%; min-width:160px;" value="${escapeHtml(s.inspectorNote)}" data-surplus-note="${escapeHtml(s.id)}" />
            </td>
            <td data-label="จัดการ">
              <button class="btn btn-outline btn-sm" data-promote-surplus="${escapeHtml(s.id)}">➕ เข้าตัวตั้ง</button>
              <button class="btn btn-danger btn-sm" data-del-surplus="${escapeHtml(s.id)}">ลบ</button>
            </td>
          </tr>`;
      })
      .join('');

    el.auditTableBody.querySelectorAll('[data-surplus-note]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const item = state.surplus.find((x) => x.id === inp.dataset.surplusNote);
        if (item) {
          item.inspectorNote = inp.value;
          saveState();
        }
      });
    });

    el.auditTableBody.querySelectorAll('[data-del-surplus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.surplus = state.surplus.filter((x) => x.id !== btn.dataset.delSurplus);
        saveState();
        renderAll();
      });
    });

    el.auditTableBody.querySelectorAll('[data-promote-surplus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = state.surplus.find((x) => x.id === btn.dataset.promoteSurplus);
        if (item) openManualPeaModal('add', item.barcode);
      });
    });
    return;
  }

  if (activeTab === 'LOGS') {
    const logs = state.scanLogs.filter((l) =>
      !q || [l.rawBarcode, l.matchedPeaNo, l.outcome, l.note].join(' ').toLowerCase().includes(q)
    );
    el.tableSummaryCount.textContent = `แสดง ${logs.length} ประวัติการยิงบาร์โค้ด`;
    el.auditTableHead.innerHTML = `
      <tr>
        <th>เวลา</th>
        <th>รหัสที่สแกน</th>
        <th>จับคู่กับ PEA No.</th>
        <th>ผลการเทียบ</th>
        <th>สภาพ/ข้อสังเกต</th>
      </tr>`;

    if (logs.length === 0) {
      el.auditTableBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:28px; color:var(--text-light);">ยังไม่มีประวัติการสแกนในรอบนี้</td></tr>`;
      return;
    }

    const outcomeBadge = {
      MATCH: '<span class="badge badge-green">ตรงกัน</span>',
      CONFLICT: '<span class="badge badge-amber">พบความผิดปกติ</span>',
      DUPLICATE: '<span class="badge badge-blue">สแกนซ้ำ</span>',
      SURPLUS: '<span class="badge badge-red">เกินบัญชี</span>',
    };

    el.auditTableBody.innerHTML = logs
      .slice(0, 300)
      .map(
        (l) => `
        <tr>
          <td data-label="เวลา" class="mono">${formatTime(l.timestamp)}</td>
          <td data-label="รหัสที่สแกน/กรอก" class="mono" style="font-weight:700;">${escapeHtml(l.rawBarcode)}</td>
          <td data-label="จับคู่กับ PEA No." class="mono">${escapeHtml(l.matchedPeaNo)} <span style="font-size:11px;color:var(--text-light);">(${escapeHtml(l.matchedBy)})</span></td>
          <td data-label="ผลการเทียบ">${outcomeBadge[l.outcome] || escapeHtml(l.outcome)}</td>
          <td data-label="สภาพ / ข้อสังเกต" style="font-size:12px;">${(l.flags || []).map((f) => `<span class="badge badge-amber">${escapeHtml(f)}</span>`).join(' ')} ${escapeHtml(l.note || '')}</td>
        </tr>`
      )
      .join('');
    return;
  }

  // Master-based tabs: ALL, MATCHED, MISSING, ANOMALY
  const rows = getFilteredMasterRows();
  el.tableSummaryCount.textContent = `แสดง ${rows.length} จาก ${state.master.length} รายการตัวตั้ง`;

  el.auditTableHead.innerHTML = `
    <tr>
      <th>เลขมิเตอร์ กฟภ. / Serial</th>
      <th>ประเภท / ยี่ห้อ</th>
      <th>สถานะระบบ (ตัวตั้ง)</th>
      <th>ผลตรวจนับหน้างาน</th>
      <th>คลัง / ปีสอบเทียบ</th>
      <th>ความผิดปกติ / หมายเหตุวิศวกร</th>
      <th>จัดการ</th>
    </tr>`;

  if (rows.length === 0) {
    el.auditTableBody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--text-light);">ไม่พบรายการมิเตอร์ตามเงื่อนไขที่เลือก</td></tr>`;
    return;
  }

  el.auditTableBody.innerHTML = rows
    .slice(0, 500)
    .map((m) => {
      const { sysMeta, calCheck, flags } = evaluateMeterAnomalies(m, state.settings);
      const cond = PHYSICAL_CONDITIONS.find((c) => c.code === m.physicalCondition);

      let auditBadge = '<span class="badge badge-gray">⏳ ยังไม่ตรวจนับ</span>';
      if (m.scanned) {
        if (flags.length > 0) {
          auditBadge = `<span class="badge badge-amber">🚨 พบแล้ว (${m.scanCount}x) - มีข้อสังเกต</span>`;
        } else {
          auditBadge = `<span class="badge badge-green">✅ ตรงกัน (${m.scanCount}x)</span>`;
        }
      }

      const calText = calCheck.calYearAD
        ? `Cal: ${calCheck.calYearAD} (${calCheck.age} ปี${calCheck.expired ? ' ⚠️เกินเกณฑ์' : ''})`
        : m.mfgYear
          ? `Mfg: ${m.mfgYear}`
          : '-';

      const flagBadges = flags
        .map(
          (f) =>
            `<span class="badge ${f.level === 'critical' ? 'badge-critical' : 'badge-amber'}" style="margin:2px 2px 2px 0;">${escapeHtml(f.title)}</span>`
        )
        .join('');

      return `
        <tr>
          <td data-label="เลขมิเตอร์ กฟภ. / Serial">
            <div class="mono" style="font-weight:700;">${escapeHtml(m.peaNo)}</div>
            ${m.serialNo ? `<div class="mono" style="font-size:11px;color:var(--text-light);">S/N: ${escapeHtml(m.serialNo)}</div>` : ''}
            ${m.materialCode ? `<div class="mono" style="font-size:11px;color:var(--text-light);">Mat: ${escapeHtml(m.materialCode)}</div>` : ''}
          </td>
          <td data-label="ประเภท / ยี่ห้อ">
            <div style="font-weight:600;">${escapeHtml(m.meterType || '-')}</div>
            <div style="font-size:12px;color:var(--text-light);">${escapeHtml(m.brandModel || '-')}</div>
          </td>
          <td data-label="สถานะระบบ (ตัวตั้ง)"><span class="badge ${sysMeta.badgeClass}">${escapeHtml(sysMeta.label)}</span></td>
          <td data-label="ผลตรวจนับหน้างาน">
            <div>${auditBadge}</div>
            ${
              m.scanned
                ? `<div style="font-size:11px; color:var(--text-light); margin-top:3px;">สภาพ: <strong>${escapeHtml(cond?.short || m.physicalCondition)}</strong> • ${formatTime(m.firstScannedAt)} ${m.matchedBy ? `(${escapeHtml(m.matchedBy)})` : ''}</div>`
                : ''
            }
          </td>
          <td data-label="คลัง / ปีสอบเทียบ">
            <div style="font-size:12px;">${escapeHtml(m.storageLocation || '-')}</div>
            ${m.actualLocation ? `<div style="font-size:11px;color:var(--purple-badge);">พบจริง: ${escapeHtml(m.actualLocation)}</div>` : ''}
            <div style="font-size:11px;color:${calCheck.expired ? 'var(--red)' : 'var(--text-light)'};">${escapeHtml(calText)}</div>
          </td>
          <td data-label="ความผิดปกติ / หมายเหตุ" style="max-width:260px;">
            <div>${flagBadges || '<span style="font-size:12px;color:var(--text-light);">-</span>'}</div>
            ${m.inspectorNote ? `<div style="font-size:12px;margin-top:3px;">📝 ${escapeHtml(m.inspectorNote)}</div>` : ''}
            ${m.masterRemarks ? `<div style="font-size:11px;color:var(--text-light);">ตัวตั้ง: ${escapeHtml(m.masterRemarks)}</div>` : ''}
          </td>
          <td data-label="จัดการ" style="white-space:nowrap;">
            ${
              m.scanned
                ? `<button class="btn btn-outline btn-sm" data-edit-meter="${escapeHtml(m.id)}">แก้ไขสภาพ</button>
                   <button class="btn btn-danger btn-sm" data-unscan-meter="${escapeHtml(m.id)}" title="ยกเลิกการสแกนรายการนี้">ยกเลิก</button>`
                : `<button class="btn btn-primary btn-sm" data-manual-check="${escapeHtml(m.id)}">ตรวจรับมือ</button>`
            }
          </td>
        </tr>`;
    })
    .join('');

  el.auditTableBody.querySelectorAll('[data-manual-check]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.master.find((x) => x.id === btn.dataset.manualCheck);
      if (m) handleScanSubmit(m.peaNo);
    });
  });

  el.auditTableBody.querySelectorAll('[data-unscan-meter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.master.find((x) => x.id === btn.dataset.unscanMeter);
      if (m) {
        m.scanned = false;
        m.scanCount = 0;
        m.firstScannedAt = null;
        m.lastScannedAt = null;
        m.physicalCondition = 'GOOD';
        m.inspectorNote = '';
        saveState();
        renderAll();
      }
    });
  });

  el.auditTableBody.querySelectorAll('[data-edit-meter]').forEach((btn) => {
    btn.addEventListener('click', () => openEditMeterModal(btn.dataset.editMeter));
  });
}

// ==========================================
// Actions & Handlers
// ==========================================

function focusScannerIfAllowed() {
  if (
    state.settings.autoFocusScanner &&
    window.innerWidth > 768 &&
    !el.modalBackdrop.classList.contains('open')
  ) {
    el.barcodeInput.focus();
  }
}

function handleScanSubmit(overrideCode = null, extraOptions = {}) {
  const code = overrideCode !== null ? overrideCode : el.barcodeInput.value;
  if (overrideCode === null) el.barcodeInput.value = '';

  const res = processScan(state, code, {
    physicalCondition: extraOptions.physicalCondition || activePhysicalCondition,
    inspectorNote: extraOptions.inspectorNote !== undefined ? extraOptions.inspectorNote : el.inspectorNoteInput.value.trim(),
    actualLocation: extraOptions.actualLocation !== undefined ? extraOptions.actualLocation : el.actualLocationInput.value.trim(),
    entryMethod: extraOptions.entryMethod || 'SCAN',
    suspectedType: extraOptions.suspectedType || '',
    brandModel: extraOptions.brandModel || '',
    serialNo: extraOptions.serialNo || '',
    settings: state.settings,
  });

  lastScanResult = res;
  playFeedbackSound(res.outcome, state.settings.soundEnabled);

  // Clear one-shot inspector note after recording non-GOOD item
  if (res.outcome !== 'INVALID' && extraOptions.inspectorNote === undefined && el.inspectorNoteInput.value.trim()) {
    el.inspectorNoteInput.value = '';
  }

  saveState();
  renderAll();
  focusScannerIfAllowed();
}

async function handleMasterFile(file) {
  try {
    const rows = await parseTabularFile(file);
    if (!rows || rows.length < 2) {
      alert('ไฟล์ไม่มีข้อมูลเพียงพอ (ต้องมีอย่างน้อย 1 แถวหัวตารางและ 1 แถวข้อมูล)');
      return;
    }
    openColumnMappingModal(file.name, rows);
  } catch (err) {
    alert(`ไม่สามารถอ่านไฟล์ได้: ${err.message}`);
  }
}

async function loadDemoData() {
  try {
    const resp = await fetch('/samples/pea_master_sample.csv');
    const text = await resp.text();
    const rows = parseDelimitedText(text);
    const mapping = autoMapColumns(rows[0]);
    state.rawImport = { fileName: 'pea_master_sample.csv (ตัวอย่าง กฟภ.)', rows, hasHeader: true, mapping };
    state.master = buildMasterRecords(rows, mapping, true);
    state.surplus = [];
    state.scanLogs = [];
    lastScanResult = null;
    saveState();
    renderAll();
  } catch (err) {
    alert(`โหลดข้อมูลตัวอย่างไม่สำเร็จ: ${err.message}`);
  }
}

// ==========================================
// Modals
// ==========================================

function openModal(title, bodyHtml, footerHtml) {
  el.modalTitle.textContent = title;
  el.modalBody.innerHTML = bodyHtml;
  el.modalFooter.innerHTML = footerHtml;
  el.modalBackdrop.classList.add('open');
}

function closeModal() {
  el.modalBackdrop.classList.remove('open');
  focusScannerIfAllowed();
}

function openColumnMappingModal(fileName, rows) {
  let hasHeader = true;
  const headers = rows[0].map((h, i) => h || `Column ${i + 1}`);
  const mapping = autoMapColumns(headers);

  const previewRows = rows.slice(1, 5);
  const fieldsHtml = COLUMN_DEFINITIONS.map((def) => {
    const options = `<option value="-1">-- ไม่ใช้งาน / ไม่มี --</option>` +
      headers.map((h, idx) => `<option value="${idx}" ${mapping[def.key] === idx ? 'selected' : ''}>[${idx + 1}] ${escapeHtml(h)}</option>`).join('');
    return `
      <div class="field">
        <label>${escapeHtml(def.label)} ${def.required ? '<span style="color:var(--red)">*</span>' : ''}</label>
        <select data-map-key="${def.key}">${options}</select>
      </div>`;
  }).join('');

  const previewHtml = `
    <div style="margin-top:14px; overflow-x:auto; border:1px solid var(--border); border-radius:8px;">
      <table>
        <thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
        <tbody>${previewRows.map((r) => `<tr>${headers.map((_, i) => `<td class="mono" style="font-size:12px;">${escapeHtml(r[i] || '')}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`;

  openModal(
    `จับคู่คอลัมน์ตัวตั้ง: ${fileName} (${rows.length - 1} แถว)`,
    `
      <div style="margin-bottom:12px; display:flex; justify-content:space-between; align-items:center;">
        <label style="font-size:13px; font-weight:600;"><input type="checkbox" id="chkHasHeader" checked /> แถวแรกเป็นชื่อหัวตาราง (Header)</label>
        <span style="font-size:12px; color:var(--text-muted);">ระบบจับคู่คอลัมน์ให้อัตโนมัติ สามารถปรับแก้ได้</span>
      </div>
      <div class="form-grid">${fieldsHtml}</div>
      ${previewHtml}
    `,
    `
      <button class="btn btn-outline" id="btnCancelMap">ยกเลิก</button>
      <button class="btn btn-primary" id="btnConfirmMap">✅ ยืนยันนำเข้าตัวตั้ง</button>
    `
  );

  document.getElementById('btnCancelMap').onclick = closeModal;
  document.getElementById('btnConfirmMap').onclick = () => {
    hasHeader = document.getElementById('chkHasHeader').checked;
    const finalMapping = {};
    el.modalBody.querySelectorAll('[data-map-key]').forEach((sel) => {
      finalMapping[sel.dataset.mapKey] = Number(sel.value);
    });
    if (finalMapping.peaNo < 0 && finalMapping.serialNo < 0) {
      alert('กรุณาเลือกคอลัมน์ "หมายเลขมิเตอร์ กฟภ." หรือ "Serial No." อย่างน้อย 1 คอลัมน์');
      return;
    }
    state.rawImport = { fileName, rows, hasHeader, mapping: finalMapping };
    state.master = buildMasterRecords(rows, finalMapping, hasHeader);
    state.surplus = [];
    state.scanLogs = [];
    lastScanResult = null;
    saveState();
    closeModal();
    renderAll();
  };
}

function openPasteMasterModal() {
  openModal(
    'วางข้อมูลตัวตั้งจาก SAP / Excel',
    `
      <p style="font-size:13px; color:var(--text-muted); margin-top:0;">คัดลอกตารางจาก Excel หรือ SAP (รวมหัวคอลัมน์) แล้ววางลงในช่องด้านล่าง</p>
      <div class="field">
        <textarea id="pasteMasterArea" rows="10" class="mono" placeholder="PEA_No\tSerial_No\tMeter_Type\tSystem_Status\n6400112201\tMT202200101\t1P2W 5(15)A\tAVLB"></textarea>
      </div>
    `,
    `
      <button class="btn btn-outline" id="btnCancelPaste">ยกเลิก</button>
      <button class="btn btn-primary" id="btnConfirmPaste">ถัดไป: ตรวจสอบคอลัมน์</button>
    `
  );
  document.getElementById('btnCancelPaste').onclick = closeModal;
  document.getElementById('btnConfirmPaste').onclick = () => {
    const raw = document.getElementById('pasteMasterArea').value;
    const rows = parseDelimitedText(raw);
    if (rows.length < 2) {
      alert('กรุณาวางข้อมูลอย่างน้อย 2 แถว');
      return;
    }
    openColumnMappingModal('ข้อมูลที่วางจาก Clipboard', rows);
  };
}

function openBatchScanModal() {
  openModal(
    'นำเข้าชุดรหัสบาร์โค้ดแบบกลุ่ม (Batch Scan)',
    `
      <p style="font-size:13px; color:var(--text-muted); margin-top:0;">
        เหมาะสำหรับนำเข้าไฟล์ <code>.txt</code> จากเครื่อง Data Collector หรือวางรายการเลขมิเตอร์ที่สแกนไว้ (บรรทัดละ 1 รหัส)
      </p>
      <div style="margin-bottom:10px;">
        <input type="file" id="batchFileInput" accept=".txt,.csv" />
        <a href="/samples/pea_scanned_batch_sample.txt" download class="btn btn-outline btn-sm" style="margin-left:8px;">⬇️ ตัวอย่างชุดสแกน</a>
      </div>
      <div class="field">
        <textarea id="batchScanArea" rows="9" class="mono" placeholder="6400112201&#10;6400112202&#10;6500223301"></textarea>
      </div>
    `,
    `
      <button class="btn btn-outline" id="btnCancelBatch">ยกเลิก</button>
      <button class="btn btn-primary" id="btnRunBatch">⚡ ประมวลผลเปรียบเทียบทั้งหมด</button>
    `
  );

  document.getElementById('batchFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    document.getElementById('batchScanArea').value = await file.text();
  });

  document.getElementById('btnCancelBatch').onclick = closeModal;
  document.getElementById('btnRunBatch').onclick = () => {
    const lines = document
      .getElementById('batchScanArea')
      .value.split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    let last = null;
    for (const code of lines) {
      last = processScan(state, code, {
        physicalCondition: activePhysicalCondition,
        settings: state.settings,
      });
    }
    lastScanResult = last;
    saveState();
    closeModal();
    renderAll();
  };
}

function openEditMeterModal(meterId) {
  const m = state.master.find((x) => x.id === meterId);
  if (!m) return;

  openModal(
    `บันทึกสภาพทางวิศวกรรม: ${m.peaNo}`,
    `
      <div class="form-grid">
        <div class="field">
          <label>สภาพหน้างานจริง</label>
          <select id="editPhysCond">
            ${PHYSICAL_CONDITIONS.map(
              (c) => `<option value="${c.code}" ${m.physicalCondition === c.code ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
            ).join('')}
          </select>
        </div>
        <div class="field">
          <label>ชั้นวาง / ตำแหน่งที่พบจริง</label>
          <input type="text" id="editActualLoc" value="${escapeHtml(m.actualLocation || '')}" placeholder="เช่น Rack B-04" />
        </div>
      </div>
      <div class="field" style="margin-top:12px;">
        <label>หมายเหตุวิศวกรผู้ตรวจ</label>
        <textarea id="editNote" rows="3">${escapeHtml(m.inspectorNote || '')}</textarea>
      </div>
    `,
    `
      <button class="btn btn-outline" id="btnCancelEditMeter">ยกเลิก</button>
      <button class="btn btn-primary" id="btnSaveEditMeter">บันทึก</button>
    `
  );

  document.getElementById('btnCancelEditMeter').onclick = closeModal;
  document.getElementById('btnSaveEditMeter').onclick = () => {
    m.physicalCondition = document.getElementById('editPhysCond').value;
    m.actualLocation = document.getElementById('editActualLoc').value.trim();
    m.inspectorNote = document.getElementById('editNote').value.trim();
    saveState();
    closeModal();
    renderAll();
  };
}

function openSessionModal() {
  const m = state.meta;
  openModal(
    'ข้อมูลรอบตรวจนับมิเตอร์คงคลัง (กฟภ.)',
    `
      <div class="form-grid">
        <div class="field"><label>หน่วยงาน / การไฟฟ้า</label><input id="metaOffice" value="${escapeHtml(m.officeName)}" /></div>
        <div class="field"><label>รหัสคลังพัสดุ (SLoc)</label><input id="metaWh" value="${escapeHtml(m.warehouse)}" /></div>
        <div class="field"><label>เลขที่เอกสารตรวจนับ</label><input id="metaDoc" value="${escapeHtml(m.docNo)}" /></div>
        <div class="field"><label>ผู้ตรวจนับ / วิศวกร</label><input id="metaInspector" value="${escapeHtml(m.inspector)}" /></div>
        <div class="field"><label>วันที่ตรวจนับ</label><input type="date" id="metaDate" value="${escapeHtml(m.auditDate)}" /></div>
      </div>
    `,
    `
      <button class="btn btn-outline" id="btnCancelMeta">ยกเลิก</button>
      <button class="btn btn-primary" id="btnSaveMeta">บันทึก</button>
    `
  );
  document.getElementById('btnCancelMeta').onclick = closeModal;
  document.getElementById('btnSaveMeta').onclick = () => {
    state.meta.officeName = document.getElementById('metaOffice').value.trim() || '-';
    state.meta.warehouse = document.getElementById('metaWh').value.trim() || '-';
    state.meta.docNo = document.getElementById('metaDoc').value.trim() || '-';
    state.meta.inspector = document.getElementById('metaInspector').value.trim() || '-';
    state.meta.auditDate = document.getElementById('metaDate').value || m.auditDate;
    saveState();
    closeModal();
    renderAll();
  };
}

function openSettingsModal() {
  const s = state.settings;
  openModal(
    'ตั้งค่าเกณฑ์การตรวจสอบทางวิศวกรรม & บาร์โค้ด',
    `
      <div class="form-grid">
        <div class="field">
          <label>เกณฑ์อายุสอบเทียบ: มิเตอร์ทั่วไป (ปี)</label>
          <input type="number" id="setStdCal" min="1" max="30" value="${s.standardCalLimit}" />
        </div>
        <div class="field">
          <label>เกณฑ์อายุสอบเทียบ: TOU / Smart / CT (ปี)</label>
          <input type="number" id="setElecCal" min="1" max="30" value="${s.electronicCalLimit}" />
        </div>
        <div class="field">
          <label>ตัด Prefix บาร์โค้ดอัตโนมัติ (ถ้ามี)</label>
          <input type="text" id="setStripPrefix" value="${escapeHtml(s.stripPrefix)}" placeholder="เช่น PEA-" />
        </div>
        <div class="field" style="display:flex; align-items:end; padding-bottom:6px;">
          <label style="display:flex; align-items:center; gap:8px; margin:0; cursor:pointer;">
            <input type="checkbox" id="setIgnoreZeros" ${s.ignoreLeadingZeros ? 'checked' : ''} style="width:auto;" />
            ไม่สนใจเลขศูนย์นำหน้า (Strip Leading Zeros)
          </label>
        </div>
      </div>
    `,
    `
      <button class="btn btn-outline" id="btnCancelSet">ยกเลิก</button>
      <button class="btn btn-primary" id="btnSaveSet">บันทึกเกณฑ์</button>
    `
  );
  document.getElementById('btnCancelSet').onclick = closeModal;
  document.getElementById('btnSaveSet').onclick = () => {
    state.settings.standardCalLimit = Number(document.getElementById('setStdCal').value) || 10;
    state.settings.electronicCalLimit = Number(document.getElementById('setElecCal').value) || 6;
    state.settings.stripPrefix = document.getElementById('setStripPrefix').value.trim();
    state.settings.ignoreLeadingZeros = document.getElementById('setIgnoreZeros').checked;
    saveState();
    closeModal();
    renderAll();
  };
}

function openTestBarcodesModal() {
  const sampleItems = state.master.length > 0
    ? state.master.slice(0, 8)
    : [
        { peaNo: '6400112201', meterType: '1P2W 5(15)A', systemStatus: 'AVLB' },
        { peaNo: '6400112206', meterType: '1P2W 15(45)A', systemStatus: 'INST (ขัดแย้ง!)' },
        { peaNo: '6500223303', meterType: '3P4W 30(100)A', systemStatus: 'CALB' },
        { peaNo: '6600334401', meterType: '3P4W CT TOU', systemStatus: 'AVLB' },
      ];

  const cardsHtml = [...sampleItems, { peaNo: '6999887701', meterType: 'ตัวอย่างเกินบัญชี (Surplus)', systemStatus: 'SURPLUS' }]
    .map(
      (item) => `
      <div class="barcode-card">
        <div class="barcode-card-title">${escapeHtml(item.meterType || 'PEA Meter')} • ${escapeHtml(item.systemStatus || '')}</div>
        ${renderCode128Svg(item.peaNo)}
        <button class="btn btn-outline btn-sm" style="margin-top:6px; width:100%;" data-sim-scan="${escapeHtml(item.peaNo)}">
          ⚡ จำลองยิงสแกนเลขนี้
        </button>
      </div>`
    )
    .join('');

  openModal(
    'ฉลากบาร์โค้ด Code 128 (สำหรับพิมพ์ติดมิเตอร์หรือทดสอบสแกน)',
    `<p style="font-size:13px; color:var(--text-muted); margin-top:0;">สามารถใช้กล้องสแกนจากหน้าจอนี้ หรือคลิกปุ่ม "จำลองยิงสแกนเลขนี้" เพื่อทดสอบการเปรียบเทียบทันที</p>
     <div class="barcode-grid">${cardsHtml}</div>`,
    `<button class="btn btn-primary" id="btnCloseBarcodeModal">ปิด</button>`
  );

  document.getElementById('btnCloseBarcodeModal').onclick = closeModal;
  el.modalBody.querySelectorAll('[data-sim-scan]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleScanSubmit(btn.dataset.simScan);
      closeModal();
    });
  });
}

async function openSavedSessionsModal() {
  openModal('ประวัติรอบตรวจนับที่บันทึกไว้บนเครื่อง', '<p>กำลังโหลด...</p>', '<button class="btn btn-outline" id="btnCloseSess">ปิด</button>');
  document.getElementById('btnCloseSess').onclick = closeModal;

  try {
    const resp = await fetch('/api/sessions');
    const data = await resp.json();
    const sessions = data.sessions || [];
    if (sessions.length === 0) {
      el.modalBody.innerHTML = '<p style="color:var(--text-light);">ยังไม่มีประวัติรอบตรวจนับที่บันทึกไว้ในโฟลเดอร์ data/</p>';
      return;
    }
    el.modalBody.innerHTML = `
      <table>
        <thead><tr><th>เลขที่เอกสาร / หน่วยงาน</th><th>ตัวตั้ง / สแกน</th><th>อัปเดตล่าสุด</th><th>เปิดใช้งาน</th></tr></thead>
        <tbody>
          ${sessions
            .map(
              (s) => `
              <tr>
                <td><strong>${escapeHtml(s.meta?.docNo || s.id)}</strong><br/><span style="font-size:12px;color:var(--text-light);">${escapeHtml(s.meta?.officeName || '')}</span></td>
                <td class="mono">${s.masterCount} / ${s.scanCount}</td>
                <td style="font-size:12px;">${escapeHtml((s.updatedAt || '').slice(0, 19).replace('T', ' '))}</td>
                <td><button class="btn btn-primary btn-sm" data-load-sess="${escapeHtml(s.id)}">โหลดรอบนี้</button></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;

    el.modalBody.querySelectorAll('[data-load-sess]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = await fetch(`/api/sessions/${encodeURIComponent(btn.dataset.loadSess)}`);
        const loaded = await r.json();
        state = { ...createDefaultState(), ...loaded };
        lastScanResult = null;
        saveState();
        closeModal();
        renderAll();
      });
    });
  } catch {
    el.modalBody.innerHTML = '<p style="color:var(--red);">ไม่สามารถเชื่อมต่อ Backend API เพื่อดึงประวัติได้ (ยังใช้งานผ่าน LocalStorage ได้ปกติ)</p>';
  }
}

// ==========================================
// Exports & Print Report
// ==========================================

function buildExportRows() {
  const masterRows = [
    [
      'PEA_No',
      'Serial_No',
      'Material_Code',
      'Meter_Type',
      'Brand_Model',
      'System_Status',
      'Audit_Result',
      'Scan_Count',
      'Physical_Condition',
      'Storage_Location',
      'Actual_Location',
      'Cal_Year',
      'Anomaly_Flags',
      'Inspector_Note',
      'Unit_Price_THB',
    ],
  ];

  for (const m of state.master) {
    const { sysMeta, flags } = evaluateMeterAnomalies(m, state.settings);
    const cond = PHYSICAL_CONDITIONS.find((c) => c.code === m.physicalCondition);
    const resultLabel = !m.scanned
      ? 'ขาดบัญชี/ค้างตรวจนับ'
      : flags.length > 0
        ? 'พบตัวจริง (มีข้อสังเกต/ขัดแย้ง)'
        : 'ตรงตามบัญชี';

    masterRows.push([
      m.peaNo,
      m.serialNo,
      m.materialCode,
      m.meterType,
      m.brandModel,
      sysMeta.label,
      resultLabel,
      m.scanCount,
      m.scanned ? cond?.label || m.physicalCondition : '-',
      m.storageLocation,
      m.actualLocation,
      m.calYear || m.mfgYear,
      flags.map((f) => f.title).join('; '),
      m.inspectorNote || m.masterRemarks,
      m.unitPrice,
    ]);
  }
  return masterRows;
}

function handleExportXlsx() {
  const stats = computeAuditStats(state);
  const summaryRows = [
    ['หัวข้อรายงาน', 'รายละเอียด'],
    ['หน่วยงาน / การไฟฟ้า', state.meta.officeName],
    ['คลังพัสดุ', state.meta.warehouse],
    ['เลขที่เอกสารตรวจนับ', state.meta.docNo],
    ['ผู้ตรวจนับ', state.meta.inspector],
    ['วันที่ตรวจนับ', state.meta.auditDate],
    ['ยอดตัวตั้งทั้งหมด (เครื่อง)', stats.totalMaster],
    ['ตรวจพบตรงกัน & ปกติ (เครื่อง)', stats.matchedClean],
    ['ตรวจพบแต่มีข้อสังเกต/ขัดแย้ง (เครื่อง)', stats.matchedWithAnomaly],
    ['ค้างตรวจ / ขาดบัญชี (เครื่อง)', stats.missingCount],
    ['เกินบัญชี / ไม่พบในตัวตั้ง (เครื่อง)', stats.surplusCount],
    ['ร้อยละความคืบหน้า (%)', stats.progressPct],
  ];

  const surplusRows = [
    ['Barcode_Scanned', 'Scan_Count', 'Physical_Condition', 'First_Scanned', 'Inspector_Note'],
    ...state.surplus.map((s) => [s.barcode, s.scanCount, s.physicalCondition, s.firstScannedAt, s.inspectorNote]),
  ];

  downloadXlsx(`${state.meta.docNo || 'PEA_Meter_Audit'}.xlsx`, [
    { name: 'สรุปผลตรวจนับ', rows: summaryRows },
    { name: 'เปรียบเทียบตัวตั้ง', rows: buildExportRows() },
    { name: 'เกินบัญชี_Surplus', rows: surplusRows },
  ]);
}

function handlePrintReport() {
  const stats = computeAuditStats(state);
  const anomalies = state.master.filter((m) => m.scanned && evaluateMeterAnomalies(m, state.settings).flags.length > 0);
  const missing = state.master.filter((m) => !m.scanned);

  el.printReportArea.innerHTML = `
    <div class="print-header">
      <h2 style="margin:0;">รายงานผลการตรวจนับพัสดุมิเตอร์คงคลัง การไฟฟ้าส่วนภูมิภาค (กฟภ.)</h2>
      <p style="margin:4px 0 0;">
        หน่วยงาน: <strong>${escapeHtml(state.meta.officeName)}</strong> | คลัง: <strong>${escapeHtml(state.meta.warehouse)}</strong> |
        เลขที่: <strong>${escapeHtml(state.meta.docNo)}</strong> | วันที่: <strong>${escapeHtml(state.meta.auditDate)}</strong>
      </p>
    </div>

    <h4>1. สรุปภาพรวมผลการตรวจนับ</h4>
    <table class="print-table">
      <tr>
        <th>ยอดตัวตั้ง (เครื่อง)</th><th>ตรงกันและปกติ</th><th>พบข้อสังเกต/ขัดแย้ง</th><th>ค้างตรวจ/ขาดบัญชี</th><th>เกินบัญชี (Surplus)</th><th>ความคืบหน้า</th>
      </tr>
      <tr style="text-align:center; font-weight:bold;">
        <td>${stats.totalMaster}</td><td>${stats.matchedClean}</td><td>${stats.matchedWithAnomaly}</td><td>${stats.missingCount}</td><td>${stats.surplusCount}</td><td>${stats.progressPct}%</td>
      </tr>
    </table>

    <h4>2. รายการผิดปกติ / สถานะขัดแย้ง / ชำรุด (${anomalies.length} รายการ)</h4>
    <table class="print-table">
      <thead><tr><th>PEA No.</th><th>ประเภท</th><th>สถานะระบบ</th><th>สภาพจริง</th><th>รายละเอียดความผิดปกติ</th></tr></thead>
      <tbody>
        ${anomalies.length === 0 ? '<tr><td colspan="5" style="text-align:center;">- ไม่พบความผิดปกติ -</td></tr>' : anomalies.map((m) => {
          const ev = evaluateMeterAnomalies(m, state.settings);
          return `<tr><td>${escapeHtml(m.peaNo)}</td><td>${escapeHtml(m.meterType)}</td><td>${escapeHtml(ev.sysMeta.label)}</td><td>${escapeHtml(m.physicalCondition)}</td><td>${escapeHtml(ev.flags.map((f) => f.title).join('; '))}</td></tr>`;
        }).join('')}
      </tbody>
    </table>

    <h4>3. รายการค้างตรวจ / ขาดบัญชี (${missing.length} รายการ) & เกินบัญชี (${state.surplus.length} รายการ)</h4>
    <table class="print-table">
      <thead><tr><th>ประเภทส่วนต่าง</th><th>เลขมิเตอร์ / บาร์โค้ด</th><th>ประเภทมิเตอร์</th><th>คลัง/หมายเหตุ</th></tr></thead>
      <tbody>
        ${missing.map((m) => `<tr><td>ขาดบัญชี (Missing)</td><td>${escapeHtml(m.peaNo)}</td><td>${escapeHtml(m.meterType)}</td><td>${escapeHtml(m.storageLocation)}</td></tr>`).join('')}
        ${state.surplus.map((s) => `<tr><td>เกินบัญชี (Surplus)</td><td>${escapeHtml(s.barcode)}</td><td>-</td><td>${escapeHtml(s.inspectorNote)}</td></tr>`).join('')}
        ${missing.length === 0 && state.surplus.length === 0 ? '<tr><td colspan="4" style="text-align:center;">- ไม่มีส่วนต่างขาดหรือเกินบัญชี -</td></tr>' : ''}
      </tbody>
    </table>

    <div class="print-signatures">
      <div>___________________________<br/>(${escapeHtml(state.meta.inspector)})<br/>ผู้ตรวจนับ / วิศวกรไฟฟ้า</div>
      <div>___________________________<br/>(หัวหน้าแผนกมิเตอร์/พัสดุ)<br/>ผู้ตรวจสอบ</div>
      <div>___________________________<br/>(ผู้จัดการ การไฟฟ้าส่วนภูมิภาค)<br/>ผู้อนุมัติ</div>
    </div>
  `;

  window.print();
}

function openManualPeaModal(defaultTab = 'audit', prefillCode = '') {
  let mode = defaultTab; // 'audit' | 'add'

  const renderModalContent = () => {
    const condOptions = PHYSICAL_CONDITIONS.map(
      (c) => `<option value="${c.code}" ${activePhysicalCondition === c.code ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
    ).join('');

    if (mode === 'audit') {
      openModal(
        'กรอก / ค้นหาหมายเลข PEA No. ด้วยตนเอง (กรณีสแกนไม่ได้)',
        `
          <div style="display:flex; gap:8px; margin-bottom:14px;">
            <button type="button" class="btn btn-primary btn-sm" id="tabModeAudit" style="flex:1;">🔍 กรอกเลขเพื่อตรวจเทียบตัวตั้ง</button>
            <button type="button" class="btn btn-outline btn-sm" id="tabModeAdd" style="flex:1;">➕ เพิ่ม PEA No. ใหม่เข้าตัวตั้ง</button>
          </div>
          <div class="field">
            <label>พิมพ์หมายเลข PEA No. หรือ Serial No. (พิมพ์บางส่วนเพื่อค้นหามิเตอร์ค้างตรวจได้)</label>
            <input type="text" id="manualPeaInput" class="mono" value="${escapeHtml(prefillCode)}" placeholder="เช่น 6400112201 หรือพิมพ์ 4 ตัวท้าย 2201" autocomplete="off" />
            <div id="manualSuggestBox" class="match-suggest-list hidden"></div>
          </div>
          <div class="form-grid" style="margin-top:12px;">
            <div class="field">
              <label>สาเหตุที่สแกนไม่ได้</label>
              <select id="manualReason">
                <option value="บาร์โค้ดซีด/ฉีกขาด">บาร์โค้ดซีด/ฉีกขาด</option>
                <option value="ไม่มีสติ๊กเกอร์บาร์โค้ด">ไม่มีสติ๊กเกอร์บาร์โค้ด</option>
                <option value="อ่านเลขจากหน้าปัดมิเตอร์โดยตรง">อ่านเลขจากหน้าปัดมิเตอร์โดยตรง</option>
                <option value="กล้อง/เครื่องอ่านไม่จับภาพ">กล้อง/เครื่องอ่านไม่จับภาพ</option>
              </select>
            </div>
            <div class="field">
              <label>สภาพหน้างานจริง</label>
              <select id="manualCond">${condOptions}</select>
            </div>
            <div class="field">
              <label>ชั้นวาง / ตำแหน่งที่พบจริง</label>
              <input type="text" id="manualActualLoc" value="${escapeHtml(el.actualLocationInput.value.trim())}" placeholder="เช่น Rack A-01" />
            </div>
            <div class="field">
              <label>หมายเหตุเพิ่มเติม</label>
              <input type="text" id="manualNote" value="${escapeHtml(el.inspectorNoteInput.value.trim())}" placeholder="รายละเอียดเพิ่มเติม..." />
            </div>
          </div>
          <div style="margin-top:12px; padding:10px; border-radius:8px; background:var(--surface-alt); border:1px solid var(--border); font-size:12px;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-weight:600;">
              <input type="checkbox" id="chkAutoAddIfMissing" style="width:auto;" />
              หากเลขนี้ไม่พบในไฟล์ตัวตั้ง ให้เพิ่มเข้าบัญชีตัวตั้งทันที (แทนการบันทึกเป็นเกินบัญชี)
            </label>
          </div>
        `,
        `
          <button class="btn btn-outline" id="btnCancelManual">ยกเลิก</button>
          <button class="btn btn-primary" id="btnSubmitManualAudit">✅ บันทึกตรวจนับ PEA No.</button>
        `
      );

      const inp = document.getElementById('manualPeaInput');
      const suggestBox = document.getElementById('manualSuggestBox');

      const updateSuggestions = () => {
        const q = inp.value.trim().toLowerCase();
        if (!q) {
          const unscannedTop = state.master.filter((m) => !m.scanned).slice(0, 6);
          if (unscannedTop.length === 0) {
            suggestBox.classList.add('hidden');
            return;
          }
          suggestBox.classList.remove('hidden');
          suggestBox.innerHTML = unscannedTop
            .map(
              (m) => `<button type="button" class="match-suggest-item" data-pick-pea="${escapeHtml(m.peaNo)}">
                <span><strong class="mono">${escapeHtml(m.peaNo)}</strong> ${m.serialNo ? `<span class="mono" style="color:var(--text-light);font-size:11px;">(S/N: ${escapeHtml(m.serialNo)})</span>` : ''}</span>
                <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(m.meterType || '')} • ค้างตรวจ</span>
              </button>`
            )
            .join('');
        } else {
          const hits = state.master
            .filter(
              (m) =>
                m.peaNo.toLowerCase().includes(q) ||
                (m.serialNo && m.serialNo.toLowerCase().includes(q))
            )
            .slice(0, 8);
          if (hits.length === 0) {
            suggestBox.classList.add('hidden');
            return;
          }
          suggestBox.classList.remove('hidden');
          suggestBox.innerHTML = hits
            .map(
              (m) => `<button type="button" class="match-suggest-item" data-pick-pea="${escapeHtml(m.peaNo)}">
                <span><strong class="mono">${escapeHtml(m.peaNo)}</strong> ${m.serialNo ? `<span class="mono" style="color:var(--text-light);font-size:11px;">(${escapeHtml(m.serialNo)})</span>` : ''}</span>
                <span class="badge ${m.scanned ? 'badge-blue' : 'badge-amber'}">${m.scanned ? 'ตรวจแล้ว' : 'ค้างตรวจ'}</span>
              </button>`
            )
            .join('');
        }
        suggestBox.querySelectorAll('[data-pick-pea]').forEach((btn) => {
          btn.addEventListener('click', () => {
            inp.value = btn.dataset.pickPea;
            suggestBox.classList.add('hidden');
          });
        });
      };

      inp.addEventListener('input', updateSuggestions);
      updateSuggestions();
      setTimeout(() => inp.focus(), 50);

      document.getElementById('tabModeAdd').onclick = () => {
        prefillCode = inp.value.trim();
        mode = 'add';
        renderModalContent();
      };
      document.getElementById('btnCancelManual').onclick = closeModal;
      document.getElementById('btnSubmitManualAudit').onclick = () => {
        const code = inp.value.trim();
        if (!code) {
          alert('กรุณากรอกหมายเลข PEA No.');
          return;
        }
        const reason = document.getElementById('manualReason').value;
        const extraNote = document.getElementById('manualNote').value.trim();
        const combinedNote = extraNote ? `[กรอกเอง: ${reason}] ${extraNote}` : `[กรอกเอง: ${reason}]`;
        const cond = document.getElementById('manualCond').value;
        const loc = document.getElementById('manualActualLoc').value.trim();
        const autoAdd = document.getElementById('chkAutoAddIfMissing').checked;

        const norm = normalizeCode(code, state.settings);
        const exists = state.master.some(
          (m) => normalizeCode(m.peaNo, state.settings) === norm || (m.serialNo && normalizeCode(m.serialNo, state.settings) === norm)
        );

        if (!exists && autoAdd) {
          const res = addManualMasterMeter(
            state,
            {
              peaNo: code,
              physicalCondition: cond,
              actualLocation: loc,
              inspectorNote: combinedNote,
              markScanned: true,
            },
            state.settings
          );
          lastScanResult = res;
          playFeedbackSound(res.outcome, state.settings.soundEnabled);
          saveState();
          closeModal();
          renderAll();
          return;
        }

        handleScanSubmit(code, {
          physicalCondition: cond,
          actualLocation: loc,
          inspectorNote: combinedNote,
          entryMethod: 'MANUAL',
        });
        closeModal();
      };
    } else {
      openModal(
        'เพิ่มหมายเลข PEA No. ใหม่เข้าบัญชีตัวตั้ง',
        `
          <div style="display:flex; gap:8px; margin-bottom:14px;">
            <button type="button" class="btn btn-outline btn-sm" id="tabModeAudit" style="flex:1;">🔍 กรอกเลขเพื่อตรวจเทียบตัวตั้ง</button>
            <button type="button" class="btn btn-primary btn-sm" id="tabModeAdd" style="flex:1;">➕ เพิ่ม PEA No. ใหม่เข้าตัวตั้ง</button>
          </div>
          <div class="form-grid">
            <div class="field">
              <label>หมายเลขมิเตอร์ กฟภ. (PEA No.) *</label>
              <input type="text" id="addPeaNo" class="mono" value="${escapeHtml(prefillCode)}" placeholder="เช่น 6700112299" />
            </div>
            <div class="field">
              <label>Serial No. ผู้ผลิต (ถ้ามี)</label>
              <input type="text" id="addSerialNo" class="mono" placeholder="เช่น MT20249988" />
            </div>
            <div class="field">
              <label>ประเภท / ขนาดมิเตอร์</label>
              <select id="addMeterType">
                <option value="1P2W 5(15)A">1P2W 5(15)A</option>
                <option value="1P2W 15(45)A" selected>1P2W 15(45)A</option>
                <option value="1P2W Smart AMI">1P2W Smart AMI</option>
                <option value="3P4W 15(45)A">3P4W 15(45)A</option>
                <option value="3P4W 30(100)A">3P4W 30(100)A</option>
                <option value="3P4W CT 5(6)A TOU">3P4W CT 5(6)A TOU</option>
              </select>
            </div>
            <div class="field">
              <label>ยี่ห้อ / รุ่น</label>
              <input type="text" id="addBrandModel" placeholder="เช่น Mitus, Holley, Forth" />
            </div>
            <div class="field">
              <label>สถานะในระบบ</label>
              <select id="addSysStatus">
                <option value="AVLB">คงคลังพร้อมจ่าย (AVLB)</option>
                <option value="CALB">รอสอบเทียบ (CALB)</option>
                <option value="DMGD">ชำรุด/รอจำหน่าย (DMGD)</option>
                <option value="INST">ติดตั้งใช้งานแล้ว (INST)</option>
                <option value="RESV">จองเบิก/ระหว่างโอน (RESV)</option>
              </select>
            </div>
            <div class="field">
              <label>คลัง / ชั้นวาง</label>
              <input type="text" id="addStorageLoc" placeholder="เช่น SLoc 1001 / Rack A-01" />
            </div>
            <div class="field">
              <label>ปีผลิต / ปีสอบเทียบ (พ.ศ. หรือ ค.ศ.)</label>
              <input type="text" id="addCalYear" placeholder="เช่น 2024 หรือ 2567" />
            </div>
            <div class="field">
              <label>สภาพหน้างานจริง</label>
              <select id="addPhysCond">${condOptions}</select>
            </div>
          </div>
          <div class="field" style="margin-top:10px;">
            <label>หมายเหตุ</label>
            <input type="text" id="addNote" placeholder="เหตุผลการเพิ่มรายการ เช่น เพิ่มหน้างานเนื่องจากไม่มีในตัวตั้ง" />
          </div>
          <div style="margin-top:10px; font-size:13px;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-weight:600;">
              <input type="checkbox" id="addMarkScanned" checked style="width:auto;" />
              บันทึกว่าตรวจนับพบตัวจริงในคลังแล้วทันที
            </label>
          </div>
        `,
        `
          <button class="btn btn-outline" id="btnCancelAdd">ยกเลิก</button>
          <button class="btn btn-primary" id="btnConfirmAdd">➕ เพิ่ม PEA No. เข้าตัวตั้ง</button>
        `
      );

      setTimeout(() => document.getElementById('addPeaNo')?.focus(), 50);
      document.getElementById('tabModeAudit').onclick = () => {
        prefillCode = document.getElementById('addPeaNo').value.trim();
        mode = 'audit';
        renderModalContent();
      };
      document.getElementById('btnCancelAdd').onclick = closeModal;
      document.getElementById('btnConfirmAdd').onclick = () => {
        const peaNo = document.getElementById('addPeaNo').value.trim();
        if (!peaNo) {
          alert('กรุณาระบุหมายเลข PEA No.');
          return;
        }
        const res = addManualMasterMeter(
          state,
          {
            peaNo,
            serialNo: document.getElementById('addSerialNo').value.trim(),
            meterType: document.getElementById('addMeterType').value,
            brandModel: document.getElementById('addBrandModel').value.trim(),
            systemStatus: document.getElementById('addSysStatus').value,
            storageLocation: document.getElementById('addStorageLoc').value.trim(),
            calYear: document.getElementById('addCalYear').value.trim(),
            physicalCondition: document.getElementById('addPhysCond').value,
            inspectorNote: document.getElementById('addNote').value.trim(),
            markScanned: document.getElementById('addMarkScanned').checked,
          },
          state.settings
        );

        // Remove from surplus if promoted from surplus
        const norm = normalizeCode(peaNo, state.settings);
        state.surplus = state.surplus.filter((s) => normalizeCode(s.barcode, state.settings) !== norm);

        lastScanResult = res;
        playFeedbackSound(res.outcome === 'ADDED' ? 'MATCH' : res.outcome, state.settings.soundEnabled);
        saveState();
        closeModal();
        renderAll();
      };
    }
  };

  renderModalContent();
}

async function openMobileConnectModal() {
  openModal('เปิดใช้งานบนมือถือ', '<p>กำลังตรวจสอบลิงก์สำหรับเปิดบนมือถือ...</p>', '<button class="btn btn-primary" id="btnCloseMob">ปิด</button>');
  document.getElementById('btnCloseMob').onclick = closeModal;

  const isPublicHost = !['127.0.0.1', 'localhost'].includes(window.location.hostname);
  if (isPublicHost) {
    const publicUrl = window.location.origin;
    el.modalBody.innerHTML = `
      <p style="margin-top:0; font-size:13px; color:var(--text-muted);">
        ขณะนี้ระบบกำลังทำงานบนเซิร์ฟเวอร์จริง สามารถเปิดลิงก์ด้านล่างบนสมาร์ทโฟนได้ทันที (รองรับการสแกนกล้องสดผ่าน ${window.location.protocol === 'https:' ? 'HTTPS' : 'เบราว์เซอร์'}):
      </p>
      <div style="display:flex; justify-content:space-between; align-items:center; padding:10px 12px; border:1px solid var(--border); border-radius:8px; margin-bottom:10px; background:var(--surface-alt);">
        <strong class="mono">${escapeHtml(publicUrl)}</strong>
        <button class="btn btn-outline btn-sm" data-copy-url="${escapeHtml(publicUrl)}">คัดลอก</button>
      </div>
    `;
    el.modalBody.querySelectorAll('[data-copy-url]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await navigator.clipboard?.writeText(btn.dataset.copyUrl).catch(() => {});
        btn.textContent = 'คัดลอกแล้ว ✓';
      });
    });
    return;
  }

  try {
    const resp = await fetch('/api/network-info');
    const info = await resp.json();
    const urls = info.lanUrls || [];
    const urlsHtml = urls.length > 0
      ? urls.map((u) => `<div style="display:flex; justify-content:space-between; align-items:center; padding:8px 10px; border:1px solid var(--border); border-radius:8px; margin-bottom:6px; background:var(--surface-alt);">
          <strong class="mono">${escapeHtml(u)}</strong>
          <button class="btn btn-outline btn-sm" data-copy-url="${escapeHtml(u)}">คัดลอก</button>
        </div>`).join('')
      : `<p style="color:var(--amber);">ไม่พบ LAN IPv4 (เครื่องอาจรันแบบ localhost เท่านั้น)</p>`;

    el.modalBody.innerHTML = `
      <p style="margin-top:0; font-size:13px; color:var(--text-muted);">
        นำสมาร์ทโฟนเชื่อมต่อ <strong>Wi-Fi วงเดียวกัน</strong> กับเครื่องนี้ แล้วเปิด Browser (Chrome / Safari) ไปที่ลิงก์ด้านล่าง:
      </p>
      ${urlsHtml}
      <div style="margin-top:12px; padding:12px; border-radius:8px; background:var(--amber-bg); font-size:12px;">
        <strong>💡 คำแนะนำการใช้กล้องบนมือถือ:</strong>
        <ul style="margin:6px 0 0 18px; padding:0;">
          <li>การเปิดกล้องสด (Live Video) บน IP เครือข่ายทั่วไปที่ไม่ใช่ HTTPS อาจถูกเบราว์เซอร์บล็อกสิทธิ์กล้อง</li>
          <li>บนมือถือสามารถกดปุ่ม <strong>"📸 ถ่ายภาพ"</strong> เพื่อเปิดกล้องของมือถือถ่ายภาพบาร์โค้ดโดยตรง หรือใช้ปุ่ม <strong>"✍️ กรอก PEA No."</strong> ที่มีตัวช่วยค้นหาเลขท้ายได้ทันที</li>
        </ul>
      </div>
    `;
    el.modalBody.querySelectorAll('[data-copy-url]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await navigator.clipboard?.writeText(btn.dataset.copyUrl).catch(() => {});
        btn.textContent = 'คัดลอกแล้ว ✓';
      });
    });
  } catch {
    el.modalBody.innerHTML = '<p style="color:var(--red);">ไม่สามารถดึงข้อมูลเครือข่ายได้</p>';
  }
}

// ==========================================
// Event Bindings
// ==========================================

function bindEvents() {
  // Dropzone & File Input
  el.masterDropzone.addEventListener('click', () => el.masterFileInput.click());
  el.masterDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.masterDropzone.classList.add('dragover');
  });
  el.masterDropzone.addEventListener('dragleave', () => el.masterDropzone.classList.remove('dragover'));
  el.masterDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    el.masterDropzone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleMasterFile(file);
  });
  el.masterFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleMasterFile(file);
    e.target.value = '';
  });

  // Scanner input
  el.barcodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleScanSubmit();
    }
  });
  el.btnScanSubmit.addEventListener('click', () => handleScanSubmit());

  // Global F1-F5 shortcuts for physical condition pills
  window.addEventListener('keydown', (e) => {
    const idx = ['F1', 'F2', 'F3', 'F4', 'F5'].indexOf(e.key);
    if (idx !== -1) {
      e.preventDefault();
      activePhysicalCondition = PHYSICAL_CONDITIONS[idx].code;
      renderConditionPills();
      focusScannerIfAllowed();
    }
  });

  el.chkSound.addEventListener('change', () => {
    state.settings.soundEnabled = el.chkSound.checked;
    saveState();
  });
  el.chkAutoFocus.addEventListener('change', () => {
    state.settings.autoFocusScanner = el.chkAutoFocus.checked;
    saveState();
    focusScannerIfAllowed();
  });

  // Camera Scanner
  el.btnToggleCamera.addEventListener('click', async () => {
    if (cameraScanner?.running) {
      cameraScanner.stop();
      el.cameraBox.classList.add('hidden');
      el.btnToggleCamera.textContent = '📷 เปิดกล้องสแกน';
      return;
    }
    try {
      el.cameraBox.classList.remove('hidden');
      el.cameraStatusText.textContent = 'กำลังเปิดกล้อง...';
      cameraScanner = new CameraBarcodeScanner(
        el.cameraVideo,
        (code, format) => {
          el.cameraStatusText.textContent = `จับภาพได้: ${code} (${format})`;
          handleScanSubmit(code);
        },
        (err) => {
          el.cameraStatusText.textContent = `ข้อผิดพลาดกล้อง: ${err.message}`;
        }
      );
      await cameraScanner.start();
      el.cameraStatusText.textContent = 'กำลังส่องหาบาร์โค้ด (Code 128 / Code 39 / QR)...';
      el.btnToggleCamera.textContent = '⏹️ ปิดกล้อง';
    } catch (err) {
      el.cameraBox.classList.add('hidden');
      alert(err.message);
    }
  });

  el.btnStopCamera.addEventListener('click', () => {
    if (cameraScanner) cameraScanner.stop();
    el.cameraBox.classList.add('hidden');
    el.btnToggleCamera.textContent = '📷 เปิดกล้องสแกน';
  });

  // Header & Toolbar Buttons
  const headerActions = document.getElementById('headerActions');
  const mobileMenuBtn = document.getElementById('btnToggleMobileMenu');
  mobileMenuBtn?.addEventListener('click', () => {
    const isOpen = headerActions.classList.toggle('mobile-open');
    mobileMenuBtn.setAttribute('aria-expanded', String(isOpen));
  });

  document.getElementById('btnLoadDemo').addEventListener('click', loadDemoData);
  document.getElementById('btnManualPeaHeader').addEventListener('click', () => openManualPeaModal('audit'));
  document.getElementById('btnMobileConnect').addEventListener('click', openMobileConnectModal);
  document.getElementById('btnOpenManualPea').addEventListener('click', () => openManualPeaModal('audit'));
  document.getElementById('btnAddMasterDirect').addEventListener('click', () => openManualPeaModal('add'));
  document.getElementById('btnShowBarcodes').addEventListener('click', openTestBarcodesModal);
  document.getElementById('btnPasteMaster').addEventListener('click', openPasteMasterModal);
  document.getElementById('btnBatchScan').addEventListener('click', openBatchScanModal);

  // Mobile Photo Barcode Capture
  const photoInput = document.getElementById('photoBarcodeInput');
  document.getElementById('btnPhotoBarcode').addEventListener('click', () => photoInput.click());
  photoInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const detected = await decodeBarcodeFromImageFile(file);
      if (detected && detected.rawValue) {
        handleScanSubmit(detected.rawValue, { entryMethod: 'PHOTO' });
      } else {
        if (confirm('ไม่พบบาร์โค้ดที่ชัดเจนในภาพ ต้องการกรอกหมายเลข PEA No. ด้วยตนเองหรือไม่?')) {
          openManualPeaModal('audit');
        }
      }
    } catch (err) {
      alert(`${err.message}\nกำลังเปิดหน้าต่างกรอก PEA No. ด้วยตนเองให้ครับ`);
      openManualPeaModal('audit');
    }
  });

  // Mobile Sticky Bottom Dock
  document.getElementById('dockCameraBtn')?.addEventListener('click', () => {
    document.getElementById('scannerSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.btnToggleCamera.click();
  });
  document.getElementById('dockManualBtn')?.addEventListener('click', () => openManualPeaModal('audit'));
  document.getElementById('dockPhotoBtn')?.addEventListener('click', () => photoInput.click());
  document.getElementById('dockTableBtn')?.addEventListener('click', () => {
    document.getElementById('tableSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('btnRemapColumns').addEventListener('click', () => {
    if (state.rawImport?.rows) openColumnMappingModal(state.rawImport.fileName, state.rawImport.rows);
  });
  document.getElementById('btnEditSession').addEventListener('click', openSessionModal);
  document.getElementById('btnSettings').addEventListener('click', openSettingsModal);
  document.getElementById('btnSavedSessions').addEventListener('click', openSavedSessionsModal);
  document.getElementById('btnExportXlsx').addEventListener('click', handleExportXlsx);
  document.getElementById('btnExportCsv').addEventListener('click', () => {
    downloadCsv(`${state.meta.docNo || 'PEA_Meter_Audit'}.csv`, buildExportRows());
  });
  document.getElementById('btnPrintReport').addEventListener('click', handlePrintReport);

  document.getElementById('btnToggleDark').addEventListener('click', () => {
    document.body.classList.toggle('dark-mode');
  });

  document.getElementById('btnResetAudit').addEventListener('click', () => {
    if (!confirm('ยืนยันล้างผลการสแกนและรายการเกินบัญชีทั้งหมดในรอบนี้? (ข้อมูลตัวตั้งจะยังคงอยู่)')) return;
    state.master.forEach((m) => {
      m.scanned = false;
      m.scanCount = 0;
      m.firstScannedAt = null;
      m.lastScannedAt = null;
      m.physicalCondition = 'GOOD';
      m.inspectorNote = '';
      m.actualLocation = '';
    });
    state.surplus = [];
    state.scanLogs = [];
    lastScanResult = null;
    saveState();
    renderAll();
  });

  // Filters
  el.searchInput.addEventListener('input', renderTable);
  el.filterCategory.addEventListener('change', renderTable);
  el.filterSysStatus.addEventListener('change', renderTable);

  // Modal Close
  document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
  el.modalBackdrop.addEventListener('click', (e) => {
    if (e.target === el.modalBackdrop) closeModal();
  });
}

// Initialize
bindEvents();
renderAll();
focusScannerIfAllowed();
