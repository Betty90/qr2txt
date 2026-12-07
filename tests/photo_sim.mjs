// tests/photo_sim.mjs —— 受控实验：模拟"手机现场拍照"，对比当前单尺度降采样 vs 多尺度解码
// 运行：bun tests/photo_sim.mjs
import qrcodeLib from "../vendor/qrcode-generator.js";
import QR2TXTlib from "../src/protocol.js";
import pakoLib from "../vendor/pako.min.js";
import jsQR from "../vendor/jsQR.js";
import QRGEN from "../src/gencode.js";

globalThis.qrcode = qrcodeLib;
globalThis.QR2TXT = QR2TXTlib;
globalThis.pako = pakoLib;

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

// ---- 模拟照片：QR 贴入大幅面 + 灰背景 + 轻微失焦 + 噪声 ----
function simulatePhoto(qrData, qrSize, photoW, photoH, qrFrac) {
  const data = new Uint8ClampedArray(photoW * photoH * 4);
  for (let i = 0; i < photoW * photoH; i++) {
    const v = 135 + (Math.random() * 24 - 12);   // 屏幕四周偏暗的灰背景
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
function addNoise(data, amp) {
  for (let i = 0; i < data.length; i += 4) {
    const d = Math.random() * 2 * amp - amp;
    data[i] += d; data[i + 1] += d; data[i + 2] += d;
  }
}
function areaDownscale(data, w, h, maxSide) {   // ≈ canvas drawImage 的均值降采样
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
function tryDecode(px) {
  const r = jsQR(px.data, px.w, px.h, { inversionAttempts: "attemptBoth" });
  return r && r.data ? r.data : null;
}

const F = QRGEN.buildFrames(variedCJK(500));
const qr = qrToRGBA(F.qrs[0], 8, 4);
console.log("帧 QR: " + qr.size + "px（版本 v" + F.versions[0] + "，含静区）\n");

for (const [photoW, photoH, qrFrac, label] of [
  [3024, 4032, 0.40, "竖拍 12MP，QR 占 40% 宽"],
  [3024, 4032, 0.22, "竖拍 12MP，QR 占 22% 宽（拍了整屏）"],
  [4032, 3024, 0.55, "横拍，QR 占 55% 宽"],
]) {
  const ph = simulatePhoto(qr.data, qr.size, photoW, photoH, qrFrac);
  boxBlur(ph.data, ph.w, ph.h, 1);
  addNoise(ph.data, 12);
  const modPx = (photoW * qrFrac / 117).toFixed(1);
  const cur = areaDownscale(ph.data, ph.w, ph.h, 1600);
  const curMod = (Math.max(cur.w, cur.h) === 1600 ? (1600 * qrFrac / 117).toFixed(1) : modPx);
  const r1600 = tryDecode(cur);
  const res = {};
  for (const L of [9999, 2800, 1600, 900]) res[L === 9999 ? "native" : L] = !!tryDecode(areaDownscale(ph.data, ph.w, ph.h, L));
  console.log(`[${label}] 原图每模块 ${modPx}px → 降 1600 后每模块 ~${curMod}px`);
  console.log(`  当前实现（一律降 1600）: ${r1600 ? "✅ 识别" : "❌ 失败"}`);
  console.log(`  多尺度 native/2800/1600/900: ${res["native"] ? "✅" : "—"} / ${res[2800] ? "✅" : "—"} / ${res[1600] ? "✅" : "—"} / ${res[900] ? "✅" : "—"}\n`);
}
