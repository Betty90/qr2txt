// tests/photo_sim2.mjs —— 实验2：种子化随机（可复现）+ 对比度增强 + 干净大图对照
// 运行：bun tests/photo_sim2.mjs
import qrcodeLib from "../vendor/qrcode-generator.js";
import QR2TXTlib from "../src/protocol.js";
import pakoLib from "../vendor/pako.min.js";
import jsQR from "../vendor/jsQR.js";
import QRGEN from "../src/gencode.js";

globalThis.qrcode = qrcodeLib;
globalThis.QR2TXT = QR2TXTlib;
globalThis.pako = pakoLib;

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function variedCJK(n) {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(0x4E00 + (i * 7919) % 20000);
  return s;
}
function qrToRGBA(qr, scale, border) {
  const n = qr.getModuleCount();
  const size = (n + border * 2) * scale;
  const data = new Uint8ClampedArray(size * size * 4);
  data.fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.isDark(r, c)) continue;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const o = (((border + c) * scale + dy) * size + (border + r) * scale + dx) * 4;
      data[o] = data[o + 1] = data[o + 2] = 0;
    }
  }
  return { data, size };
}
function simulatePhoto(qrData, qrSize, photoW, photoH, qrFrac, rnd) {
  const data = new Uint8ClampedArray(photoW * photoH * 4);
  for (let i = 0; i < photoW * photoH; i++) {
    const v = 135 + (rnd() * 24 - 12);
    data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
  }
  const qw = Math.floor(photoW * qrFrac);
  const k = qw / qrSize;
  const ox = (photoW - qw) >> 1, oy = (photoH - qw) >> 1;
  for (let y = 0; y < qw; y++) for (let x = 0; x < qw; x++) {
    const sx = Math.min(qrSize - 1, (x / k) | 0), sy = Math.min(qrSize - 1, (y / k) | 0);
    const si = (sy * qrSize + sx) * 4, di = ((oy + y) * photoW + (ox + x)) * 4;
    data[di] = qrData[si]; data[di + 1] = qrData[si + 1]; data[di + 2] = qrData[si + 2];
  }
  return { data, w: photoW, h: photoH };
}
function boxBlur(data, w, h, r) {
  const src = data.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let R = 0, G = 0, B = 0, n = 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
      const o = (yy * w + xx) * 4;
      R += src[o]; G += src[o + 1]; B += src[o + 2]; n++;
    }
    const o = (y * w + x) * 4;
    data[o] = R / n; data[o + 1] = G / n; data[o + 2] = B / n;
  }
}
function addNoise(data, amp, rnd) {
  for (let i = 0; i < data.length; i += 4) {
    const d = rnd() * 2 * amp - amp;
    data[i] += d; data[i + 1] += d; data[i + 2] += d;
  }
}
function areaDownscale(data, w, h, maxSide) {
  const k = Math.min(1, maxSide / Math.max(w, h));
  if (k >= 1) return { data, w, h };
  const nw = Math.round(w * k), nh = Math.round(h * k);
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const x0 = Math.floor(x / k), x1 = Math.min(w, Math.ceil((x + 1) / k));
    const y0 = Math.floor(y / k), y1 = Math.min(h, Math.ceil((y + 1) / k));
    let R = 0, G = 0, B = 0, n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const o = (yy * w + xx) * 4;
      R += data[o]; G += data[o + 1]; B += data[o + 2]; n++;
    }
    const o = (y * nw + x) * 4;
    out[o] = R / n; out[o + 1] = G / n; out[o + 2] = B / n; out[o + 3] = 255;
  }
  return { data: out, w: nw, h: nh };
}
function enhance(data, w, h) {        // 灰度 + 2%~98% 分位线性拉伸
  const n = w * h;
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const g = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
    hist[g]++;
  }
  let lo = 0, hi = 255, acc = 0;
  const loT = n * 0.02, hiT = n * 0.98;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= loT) { lo = i; break; } }
  acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= hiT) { hi = i; break; } }
  if (hi - lo < 30) return;
  const k = 255 / (hi - lo);
  for (let i = 0; i < n; i++) {
    const g = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
    const v = Math.max(0, Math.min(255, Math.round((g - lo) * k)));
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
  }
}
function tryDecode(px) {
  const r = jsQR(px.data, px.w, px.h, { inversionAttempts: "attemptBoth" });
  return r && r.data ? r.data : null;
}

const F = QRGEN.buildFrames(variedCJK(500));
const qr = qrToRGBA(F.qrs[0], 8, 4);

// ---- 对照1：jsQR 对"干净超大图"是否本身就弱 ----
for (const s of [8, 16, 24, 34]) {
  const big = qrToRGBA(F.qrs[0], s, 4);
  console.log(`干净大图 scale=${s}（${big.size}px，模块 ${s}px）: ${tryDecode({ data: big.data, w: big.size, h: big.size }) ? "✅" : "❌"}`);
}
console.log("");

// ---- 对照2：三个拍照场景 × {当前实现, 多尺度增强} × 3 个随机种子 ----
const CASES = [
  [3024, 4032, 0.40, "QR 占 40% 宽"],
  [3024, 4032, 0.22, "QR 占 22% 宽（拍整屏）"],
  [4032, 3024, 0.55, "QR 占 55% 宽"],
];
for (const [photoW, photoH, qrFrac, label] of CASES) {
  const cur = [], multi = [];
  for (const seed of [7, 42, 2026]) {
    const rnd = mulberry32(seed);
    const ph = simulatePhoto(qr.data, qr.size, photoW, photoH, qrFrac, rnd);
    boxBlur(ph.data, ph.w, ph.h, 1);
    addNoise(ph.data, 12, rnd);
    // 当前实现：一律降 1600
    const p1600 = areaDownscale(ph.data, ph.w, ph.h, 1600);
    cur.push(!!tryDecode(p1600));
    // 候选实现：多尺度 + 每档灰度拉伸
    let ok = false;
    for (const L of [3200, 2400, 1800, 1300, 900]) {
      const px = areaDownscale(ph.data, ph.w, ph.h, L);
      enhance(px.data, px.w, px.h);
      if (tryDecode(px)) { ok = true; break; }
    }
    multi.push(ok);
  }
  console.log(`[${label}] 当前(降1600): ${cur.map(x => x ? "✅" : "❌").join(" ")}   多尺度+增强: ${multi.map(x => x ? "✅" : "❌").join(" ")}`);
}
