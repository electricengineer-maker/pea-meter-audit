/**
 * PEA Barcode Engine:
 * 1. Audio feedback (Web Audio API) for rapid warehouse barcode scanning
 * 2. Code 128B SVG Barcode Generator (for printable meter stickers & testing)
 * 3. Camera BarcodeDetector API wrapper (Code 128, Code 39, EAN-13, QR, DataMatrix)
 */

let audioCtx = null;

function getAudioCtx() {
  if (!audioCtx && typeof window !== 'undefined') {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq, durationMs, type = 'sine', startOffset = 0, gainVal = 0.14) {
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(gainVal, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + durationMs / 1000);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationMs / 1000);
}

export function playFeedbackSound(outcome, enabled = true) {
  if (!enabled) return;
  try {
    if (outcome === 'MATCH') {
      playTone(1046.5, 90, 'sine', 0);
      playTone(1318.5, 130, 'sine', 0.08);
    } else if (outcome === 'CONFLICT') {
      playTone(620, 120, 'triangle', 0, 0.18);
      playTone(440, 220, 'triangle', 0.13, 0.18);
    } else if (outcome === 'DUPLICATE') {
      playTone(880, 75, 'square', 0, 0.08);
      playTone(880, 75, 'square', 0.11, 0.08);
    } else if (outcome === 'SURPLUS') {
      playTone(340, 180, 'sawtooth', 0, 0.12);
      playTone(260, 240, 'sawtooth', 0.18, 0.12);
    } else {
      playTone(220, 220, 'sawtooth', 0, 0.1);
    }
  } catch {
    // Audio playback blocked or unavailable
  }
}

// ==========================================
// Pure-JS Code 128B Barcode SVG Generator
// ==========================================

const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
];

export function renderCode128Svg(text, { height = 46, barWidth = 2, showText = true } = {}) {
  const clean = String(text || '').replace(/[^\x20-\x7e]/g, '');
  if (!clean) return '';

  const startCodeB = 104;
  const stopCode = 106;
  const codes = [startCodeB];
  let checksum = startCodeB;

  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i) - 32;
    codes.push(code);
    checksum += code * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(stopCode);

  let x = 10;
  const rects = [];
  for (const c of codes) {
    const pattern = CODE128_PATTERNS[c];
    for (let i = 0; i < pattern.length; i++) {
      const w = Number(pattern[i]) * barWidth;
      if (i % 2 === 0) {
        rects.push(`<rect x="${x}" y="4" width="${w}" height="${height}" fill="#111827"/>`);
      }
      x += w;
    }
  }

  const totalWidth = x + 10;
  const totalHeight = showText ? height + 24 : height + 8;
  const safeLabel = clean.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const labelSvg = showText
    ? `<text x="${totalWidth / 2}" y="${height + 19}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12" font-weight="600" fill="#111827">${safeLabel}</text>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="100%" height="${totalHeight}" style="background:#fff;border-radius:6px;">${rects.join('')}${labelSvg}</svg>`;
}

// ==========================================
// Camera Barcode Scanner (BarcodeDetector API)
// ==========================================

export class CameraBarcodeScanner {
  constructor(videoEl, onDetect, onError) {
    this.videoEl = videoEl;
    this.onDetect = onDetect;
    this.onError = onError;
    this.stream = null;
    this.rafId = null;
    this.detector = null;
    this.running = false;
    this.lastCode = '';
    this.lastTime = 0;
  }

  static isSupported() {
    return typeof window !== 'undefined' && 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
  }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('เบราว์เซอร์หรืออุปกรณ์นี้ไม่อนุญาตให้เข้าถึงกล้อง (ต้องเปิดผ่าน localhost หรือ HTTPS)');
    }
    if (!('BarcodeDetector' in window)) {
      throw new Error(
        'เบราว์เซอร์นี้ไม่รองรับ Native BarcodeDetector API แนะนำให้ใช้ Chrome / Edge บน Android หรือ Desktop หรือใช้เครื่องสแกนบาร์โค้ด USB/Bluetooth'
      );
    }

    const supportedFormats = await window.BarcodeDetector.getSupportedFormats();
    const preferred = ['code_128', 'code_39', 'ean_13', 'ean_8', 'itf', 'qr_code', 'data_matrix'].filter((f) =>
      supportedFormats.includes(f)
    );
    this.detector = new window.BarcodeDetector({
      formats: preferred.length ? preferred : supportedFormats,
    });

    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });

    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();
    this.running = true;
    this._loop();
  }

  async _loop() {
    if (!this.running) return;
    try {
      if (this.videoEl.readyState >= 2 && this.detector) {
        const barcodes = await this.detector.detect(this.videoEl);
        if (barcodes && barcodes.length > 0) {
          const code = (barcodes[0].rawValue || '').trim();
          const now = Date.now();
          if (code && (code !== this.lastCode || now - this.lastTime > 1800)) {
            this.lastCode = code;
            this.lastTime = now;
            this.onDetect(code, barcodes[0].format || 'barcode');
          }
        }
      }
    } catch (err) {
      if (this.onError) this.onError(err);
    }
    if (this.running) {
      this.rafId = requestAnimationFrame(() => setTimeout(() => this._loop(), 120));
    }
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
  }
}

export async function decodeBarcodeFromImageFile(file) {
  if (!('BarcodeDetector' in window)) {
    throw new Error('เบราว์เซอร์นี้ไม่รองรับการอ่านบาร์โค้ดจากรูปภาพ กรุณากรอก PEA No. ด้วยตนเอง');
  }
  const supportedFormats = await window.BarcodeDetector.getSupportedFormats();
  const preferred = ['code_128', 'code_39', 'ean_13', 'ean_8', 'itf', 'qr_code', 'data_matrix'].filter((f) =>
    supportedFormats.includes(f)
  );
  const detector = new window.BarcodeDetector({
    formats: preferred.length ? preferred : supportedFormats,
  });
  const bitmap = await createImageBitmap(file);
  try {
    const results = await detector.detect(bitmap);
    if (!results || results.length === 0) return null;
    return {
      rawValue: String(results[0].rawValue || '').trim(),
      format: results[0].format || 'barcode',
    };
  } finally {
    bitmap.close?.();
  }
}
