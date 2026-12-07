// tests/e2e.test.mjs —— QR 编解码端到端（AC3 T-QR / AC4 T-E2E / AC10 T-ENC）
// 运行：bun tests/e2e.test.mjs（或 node tests/e2e.test.mjs）
import zlib from "node:zlib";
import qrcodeLib from "../vendor/qrcode-generator.js";
import QR2TXTlib from "../src/protocol.js";
import pakoLib from "../vendor/pako.min.js";
import jsQR from "../vendor/jsQR.js";
import QRGEN from "../src/gencode.js";

import SCAN from "../src/scanlib.js";
globalThis.qrcode = qrcodeLib;
globalThis.QR2TXT = QR2TXTlib;
globalThis.pako = pakoLib;
globalThis.jsQR = jsQR;

const TESTS = [];
function t(name, fn) { TESTS.push({ name, fn }); }
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg ? msg + ": " : "") +
    "expected " + JSON.stringify(b) + ", got " + JSON.stringify(a));
}
function variedCJK(n) {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(0x4E00 + (i * 7919) % 20000);
  return s;
}

// drawQR 的无 canvas 等价物：QR 矩阵 → RGBA 像素（含 4 模块静区），即"屏幕/照片"的模拟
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
  return { data: data, size: size };
}
function scanQR(qr, scale) {   // 等价于手机扫码：像素 → jsQR → 帧字符串
  const px = qrToRGBA(qr, scale || 4, 4);
  const res = jsQR(px.data, px.size, px.size);
  if (!res) throw new Error("jsQR 识别失败");
  return res.data;
}

// ---------- T-QR（AC3） ----------
t("每帧 encode→像素→jsQR 解码内容一致，版本 ≤ 25", () => {
  const text = variedCJK(5000);
  const F = QRGEN.buildFrames(text);
  eq(F.frames.length, F.n, "帧数一致");
  F.frames.forEach((s, i) => {
    eq(scanQR(F.qrs[i]), s, "第 " + i + " 帧往返");
    if (F.versions[i] > 25) throw new Error("第 " + i + " 帧版本 " + F.versions[i] + " > 25");
  });
});

t("自适应分片结构自洽", () => {
  const F = QRGEN.buildFrames(variedCJK(2000));
  eq(F.frames.length, F.n);
  eq(Math.max.apply(null, F.versions) <= 25, true, "版本上限");
});

t("makeQR 超出版本上限会抛错", () => {
  let threw = false;
  try { QRGEN.makeQR("x".repeat(3000), 10); } catch (e) { threw = true; }
  eq(threw, true, "v10 容纳不下 3000 字节应抛错");
});

t("UTF-8 stringToBytes 已启用（中文帧可往返）", () => {
  const F = QRGEN.buildFrames("中文测试😀");
  eq(F.n >= 1, true);
  eq(scanQR(F.qrs[0]), F.frames[0], "中文单帧往返");
});

// ---------- T-E2E（AC4） ----------
t("5000 汉字：生成→模拟扫码（乱序+重复）→合并 == 原文", () => {
  const text = variedCJK(5000);
  const F = QRGEN.buildFrames(text);
  eq(F.n <= 9999, true, "帧数上限");
  const order = F.frames.map((_, i) => i).reverse();
  const c = new QR2TXT.Collector();
  for (const i of order) c.add(scanQR(F.qrs[i]));
  c.add(scanQR(F.qrs[0]));                 // 重复帧：幂等
  const r = c.merge();
  eq(r.ok, true, "merge ok");
  eq(r.text, text, "原文逐字节一致");
});

t("缺帧→补扫→合并（US4 流程）", () => {
  const text = variedCJK(3000);
  const F = QRGEN.buildFrames(text);
  const c = new QR2TXT.Collector();
  for (let i = 0; i < F.n; i++) { if (i === 3) continue; c.add(scanQR(F.qrs[i])); }
  eq(c.state().missing.join(","), "3", "缺第 3 帧");
  c.add(scanQR(F.qrs[3]));                 // PC 端重播该帧后补扫
  const r = c.merge();
  eq(r.ok, true, "补扫后 merge ok");
  eq(r.text, text, "原文一致");
});

// ---------- T-ENC（AC10：加密端到端） ----------
const PW = "口令-test-123";

t("加密端到端：500 字 → v2 帧 QR 往返 → mergeSecure == 原文", async () => {
  const text = variedCJK(500);
  const F = await QRGEN.buildFramesSecure(text, { password: PW });
  eq(F.frames.every(s => JSON.parse(s).v === 2), true, "全部 v2 帧");
  eq(F.frames.length, F.n, "帧数一致");
  const order = F.frames.map((_, i) => i).reverse();
  const c = new QR2TXT.Collector();
  for (const i of order) c.add(scanQR(F.qrs[i]));
  c.add(scanQR(F.qrs[0]));                 // 乱序 + 重复
  const r = await c.mergeSecure(PW);
  eq(r.ok, true, "mergeSecure ok");
  eq(r.text, text, "原文逐字节一致");
  // 错误口令（同一收集器重试）
  const bad = await c.mergeSecure("错误口令");
  eq(bad.code, "ErrPassword", "错误口令报 ErrPassword");
});

t("加密端到端：篡改密文帧 → mergeSecure 必败", async () => {
  const text = variedCJK(4000);
  const F = await QRGEN.buildFramesSecure(text, { password: PW });
  if (F.n < 3) throw new Error("fixture 需 ≥3 帧");
  const scanned = F.frames.map((_, i) => scanQR(F.qrs[i]));
  const f = JSON.parse(scanned[2]);
  f.d = f.d.slice(0, 8) + (f.d[8] === "A" ? "B" : "A") + f.d.slice(9);   // base64 合法篡改
  scanned[2] = JSON.stringify(f);
  const c = new QR2TXT.Collector();
  scanned.forEach(s => c.add(s));
  const r = await c.mergeSecure(PW);
  eq(r.ok, false, "必须失败");
  if (!["ErrPassword", "ErrBase64"].includes(r.code)) throw new Error("错误码不符: " + r.code);
});

// ---------- T-PHOTO（AC12：拍照级降质图识别，R23） ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function degradedPhoto(qrData, qrSize, photoW, photoH, qrFrac, seed) {
  const rnd = mulberry32(seed);
  const data = new Uint8ClampedArray(photoW * photoH * 4);
  for (let i = 0; i < photoW * photoH; i++) {
    const v = 135 + (rnd() * 24 - 12);          // 屏幕四周偏暗灰背景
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
  // 3×3 盒式轻模糊（失焦）+ ±12 噪声
  const src = data.slice();
  for (let y = 0; y < photoH; y++) for (let x = 0; x < photoW; x++) {
    let R = 0, G = 0, B = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= photoH || xx < 0 || xx >= photoW) continue;
      const o = (yy * photoW + xx) * 4;
      R += src[o]; G += src[o + 1]; B += src[o + 2]; n++;
    }
    const o = (y * photoW + x) * 4;
    data[o] = R / n; data[o + 1] = G / n; data[o + 2] = B / n;
  }
  for (let i = 0; i < data.length; i += 4) {
    const d = rnd() * 24 - 12;
    data[i] += d; data[i + 1] += d; data[i + 2] += d;
  }
  return { data: data, w: photoW, h: photoH };
}

t("T-PHOTO：QR 占 40% 宽模拟拍照 → SCAN 解码 == 原帧，旧单尺度失败（对照）", () => {
  const F = QRGEN.buildFrames(variedCJK(500));
  const qr = qrToRGBA(F.qrs[0], 8, 4);
  const ph = degradedPhoto(qr.data, qr.size, 3024, 4032, 0.40, 7);
  const oldPx = SCAN.areaDownscale(ph.data, ph.w, ph.h, 1600);
  eq(SCAN.decodeAt(oldPx.data, oldPx.w, oldPx.h), null, "旧管线（降 1600 无增强）应失败");
  eq(SCAN.decodeImageData(ph.data, ph.w, ph.h), F.frames[0], "多尺度+增强解码出原帧");
});
t("T-PHOTO：QR 占 22% 宽模拟拍照 → SCAN 解码 == 原帧", () => {
  const F = QRGEN.buildFrames(variedCJK(500));
  const qr = qrToRGBA(F.qrs[0], 8, 4);
  const ph = degradedPhoto(qr.data, qr.size, 3024, 4032, 0.22, 42);
  eq(SCAN.decodeImageData(ph.data, ph.w, ph.h), F.frames[0], "多尺度+增强解码出原帧");
});

// ---------- T-CAM（AC13：等大渲染与页号语义，R26） ----------
t("T-CAM：renderFit 等大渲染——全部帧同一边长且逐帧往返成立", () => {
  const F = QRGEN.buildFrames(variedCJK(3400));
  const target = QRGEN.fitSize(F.qrs, 4, 4);           // 模块×4 的显示基准
  const sizes = new Set();
  F.qrs.forEach((qr, i) => {
    const px = QRGEN.renderFit(qr, target, 4);
    sizes.add(px.size);
    const r = jsQR(px.data, px.size, px.size, { inversionAttempts: "dontInvert" });
    eq(r ? r.data : null, F.frames[i], "第 " + i + " 帧等大渲染往返");
  });
  eq(sizes.size, 1, "所有帧画布边长一致");
  const nat = F.qrs.map(q => (q.getModuleCount() + 8) * 4);
  eq(new Set(nat).size, 1, "零填充后全批自然尺寸一致（I9）；renderFit 往返在等比渲染下仍成立");
});

// ---------- T-PAD（AC14：传输级零填充，R29/R30） ----------
t("T-PAD：全批帧 d 等长 + 同一 QR 版本（尾帧与其它帧同构）", () => {
  const F = QRGEN.buildFrames(variedCJK(3400));
  const dLens = new Set(F.frames.map(s => JSON.parse(s).d.length));
  eq(dLens.size, 1, "全部帧 d 等长（零填充）");
  eq(new Set(F.versions).size, 1, "全批同一 QR 版本（含尾帧）");
});
t("T-PAD：v2 加密批次同样 d 等长（预留 GCM tag）", async () => {
  const F = await QRGEN.buildFramesSecure(variedCJK(2000), { password: "p" });
  const dLens = new Set(F.frames.map(s => JSON.parse(s).d.length));
  eq(dLens.size, 1, "v2 全部帧 d 等长");
});

// ---------- 运行器 ----------
let pass = 0, fail = 0;
(async () => {
  for (const tc of TESTS) {
    try { await tc.fn(); pass++; console.log("  ok  " + tc.name); }
    catch (e) { fail++; console.error("  FAIL " + tc.name + "\n      " + (e && e.message)); }
  }
  console.log("\n" + pass + " passed, " + fail + " failed");
  if (fail) process.exit(1);
})();
