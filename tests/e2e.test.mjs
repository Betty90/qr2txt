// tests/e2e.test.mjs —— QR 编解码端到端（AC3 T-QR / AC4 T-E2E / AC10 T-ENC）
// 运行：bun tests/e2e.test.mjs（或 node tests/e2e.test.mjs）
import { readFileSync } from "node:fs";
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

// ---------- T-FILE（AC16：文件传输端到端，v3/v4，spec §10） ----------
function bytesEq(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function randBytes(n, seed) {   // 确定性伪随机（高熵/不可压缩样本）
  const a = new Uint8Array(n); let s = seed >>> 0;
  for (let i = 0; i < n; i++) { s = (s * 1664525 + 1013904223) >>> 0; a[i] = s >>> 24; }
  return a;
}
function mkZip(entries) {       // 最小合法 zip（stored 方法，无依赖）
  const enc = new TextEncoder();
  const out = [], central = []; let off = 0;
  for (const e of entries) {
    const nb = enc.encode(e.name), crc = QR2TXT.crc32(e.data) >>> 0;
    const lh = new Uint8Array(30 + nb.length), dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true);
    dv.setUint32(14, crc, true); dv.setUint32(18, e.data.length, true);
    dv.setUint32(22, e.data.length, true); dv.setUint16(26, nb.length, true);
    lh.set(nb, 30); out.push(lh, e.data);
    central.push({ nb: nb, crc: crc, size: e.data.length, off: off });
    off += lh.length + e.data.length;
  }
  let cenLen = 0;
  for (const c of central) cenLen += 46 + c.nb.length;
  const buf = new Uint8Array(off + cenLen + 22), bdv = new DataView(buf.buffer);
  let p = 0;
  for (const part of out) { buf.set(part, p); p += part.length; }
  for (const c of central) {
    bdv.setUint32(p, 0x02014b50, true); bdv.setUint16(p + 4, 20, true);
    bdv.setUint32(p + 16, c.crc, true); bdv.setUint32(p + 20, c.size, true);
    bdv.setUint32(p + 24, c.size, true); bdv.setUint16(p + 28, c.nb.length, true);
    p += 46 + c.nb.length;
  }
  bdv.setUint32(p, 0x06054b50, true); bdv.setUint16(p + 8, central.length, true);
  bdv.setUint16(p + 10, central.length, true); bdv.setUint32(p + 12, cenLen, true);
  bdv.setUint32(p + 16, off, true);
  return buf;
}
function mkPdf(body) {
  const s = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
            "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
            "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]" +
            "/Contents 4 0 R>>endobj\n4 0 obj<</Length " + body.length + ">>stream\n" +
            body + "\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
  return new TextEncoder().encode(s);
}

t("T-FILE：v3 明文文件端到端——高熵字节乱序+重复收集 → 字节级还原", async () => {
  const data = randBytes(3000, 0x51ab);
  const F = await QRGEN.buildFramesFile(data, { name: "报价 数据.bin" });
  eq(F.frames.every(s => JSON.parse(s).v === 3), true, "全部 v3 帧");
  const order = F.frames.map((_, i) => i).reverse();
  const c = new QR2TXT.Collector();
  order.forEach(i => c.add(F.frames[i]));
  c.add(F.frames[0]);                              // 重复帧
  const r = c.merge();
  eq(r.ok, true, "merge ok");
  eq(r.kind, "file", "kind=file");
  eq(r.file.name, "报价 数据.bin", "文件名一致");
  eq(r.file.size, data.length, "大小一致");
  eq(bytesEq(r.file.bytes, data), true, "文件字节级还原");
});

t("T-FILE：v4 加密文件端到端 + 错误口令 + merge() 拒绝", async () => {
  const data = randBytes(2048, 0x77e1);
  const F = await QRGEN.buildFramesFileSecure(data, { name: "机密.xlsx", password: PW });
  eq(F.frames.every(s => JSON.parse(s).v === 4), true, "全部 v4 帧");
  const c = new QR2TXT.Collector();
  F.frames.forEach(s => c.add(s));
  const r = await c.mergeSecure(PW);
  eq(r.ok, true, "mergeSecure ok");
  eq(r.kind, "file", "kind=file");
  eq(bytesEq(r.file.bytes, data), true, "字节级还原");
  const c2 = new QR2TXT.Collector();
  F.frames.forEach(s => c2.add(s));
  eq((await c2.mergeSecure("错误口令")).code, "ErrPassword", "错误口令必败");
  eq(c2.merge().code, "ErrEncrypted", "明文 merge() 拒 v4");
});

t("T-FILE：v3 全批 d 等长 + 同一 QR 版本（I10）", async () => {
  const F = await QRGEN.buildFramesFile(randBytes(2600, 0x1234), { name: "a.bin" });
  if (F.n < 3) throw new Error("fixture 需 ≥3 帧");
  eq(new Set(F.frames.map(s => JSON.parse(s).d.length)).size, 1, "全部帧 d 等长");
  eq(new Set(F.versions).size, 1, "全部帧同一 QR 版本");
});

t("T-FILE：文件名规范化（路径剥离）与非法名拒绝", async () => {
  const data = randBytes(100, 0x9);
  const F = await QRGEN.buildFramesFile(data, { name: "C:\\Users\\betty\\报价单.xlsx" });
  const c = new QR2TXT.Collector();
  F.frames.forEach(s => c.add(s));
  const r = c.merge();
  eq(r.ok, true, "merge ok");
  eq(r.file.name, "报价单.xlsx", "路径被剥离");
  let threw = null;
  try { await QRGEN.buildFramesFile(data, { name: "" }); } catch (e) { threw = e.code || e.message; }
  if (!/ErrFrameFormat|文件名/.test(threw)) throw new Error("空文件名未拒绝: " + threw);
  threw = null;
  try { await QRGEN.buildFramesFile(data, { name: "x".repeat(201) }); } catch (e) { threw = e.code || e.message; }
  if (!/ErrFrameFormat|文件名/.test(threw)) throw new Error("超长文件名未拒绝: " + threw);
});

t("T-FILE：真实容器样本（xlsx/zip/pdf/docx）逐字节往返", async () => {
  const xlsx = mkZip([
    { name: "[Content_Types].xml", data: new TextEncoder().encode('<?xml version="1.0"?><Types/>') },
    { name: "xl/workbook.xml", data: new TextEncoder().encode('<workbook sheets="1"/>') },
  ]);
  const docx = mkZip([{ name: "word/document.xml", data: new TextEncoder().encode("<doc/>") }]);
  const zip = mkZip([{ name: "a.txt", data: new TextEncoder().encode("hello 世界") }]);
  const pdf = mkPdf("BT /F1 12 Tf 10 50 Td (hi) Tj ET");
  for (const [name, bytes] of [["表.xlsx", xlsx], ["归档.zip", zip], ["说明.pdf", pdf], ["文.docx", docx]]) {
    const F = await QRGEN.buildFramesFile(bytes, { name: name });
    const c = new QR2TXT.Collector();
    F.frames.forEach(s => c.add(s));
    const r = c.merge();
    eq(r.ok, true, name + " merge ok");
    eq(r.file.name, name, name + " 文件名一致");
    eq(bytesEq(r.file.bytes, bytes), true, name + " 字节级还原");
  }
});

t("T-FILE：篡改 v3 帧 → merge 必败；混批 → ErrFrameFormat", async () => {
  const data = randBytes(2600, 0xfeed);
  const F = await QRGEN.buildFramesFile(data, { name: "t.bin" });
  if (F.n < 3) throw new Error("fixture 需 ≥3 帧");
  const scanned = F.frames.slice();
  const f = JSON.parse(scanned[2]);
  f.d = QR2TXT.b64enc(QR2TXT.b64dec(f.d).map(x => x ^ 0x55));   // base64 合法的字节篡改
  scanned[2] = JSON.stringify(f);
  const c = new QR2TXT.Collector();
  scanned.forEach(s => c.add(s));
  const r = c.merge();
  eq(r.ok, false, "篡改必败");
  if (!["ErrChecksum", "ErrCorrupt"].includes(r.code)) throw new Error("错误码不符: " + r.code);
  const mixed = new QR2TXT.Collector();
  mixed.add(F.frames[0]);
  const textF = QRGEN.buildFrames(variedCJK(300));
  let mixedErr = null;
  try { mixed.add(textF.frames[0]); } catch (e) { mixedErr = e.code || e.message; }
  if (!/ErrFrameFormat|不一致/.test(mixedErr)) throw new Error("混批未拒绝: " + mixedErr);
});

t("T-FILE：merge() 文本路径零变化（kind 字段增补）", () => {
  const text = variedCJK(300);
  const F = QRGEN.buildFrames(text);
  const c = new QR2TXT.Collector();
  F.frames.forEach(s => c.add(s));
  const r = c.merge();
  eq(r.ok, true, "v1 merge ok");
  eq(r.kind, "text", "kind=text");
  eq(r.text, text, "原文一致");
});

t("T-FILE：decodeFrame 拒未知版本（前向保护）", () => {
  const bad = JSON.stringify({ v: 5, i: 0, n: 1, gc: "00000000", d: "AAAA" });
  let code = null;
  try { QR2TXT.decodeFrame(bad); } catch (e) { code = e.code; }
  eq(code, "ErrVersion", "v5 被拒");
});


t("T-SCAN-UP：小图（<1600px）里低于 jsQR 阈值的 QR → 上采样档救回（R23-UP）", () => {
  const F = QRGEN.buildFramesFile(randBytes(300, 0x11), { name: "小.bin" });   // 1 帧
  eq(F.n, 1, "fixture 应为单帧");
  const px = QRGEN.renderFit(F.qrs[0], 320, 4);       // 320px QR（v24 ≈ 2.56px/模块）
  const W = 1024, H = 453;                            // 模拟 headless 小截图
  const img = new Uint8ClampedArray(W * H * 4).fill(255);
  const ox = Math.round((W - 320) / 2), oy = Math.round((H - 320) / 2);
  for (let y = 0; y < 320; y++) for (let x = 0; x < 320; x++) {
    const s = (y * 320 + x) * 4, d = ((oy + y) * W + (ox + x)) * 4;
    img[d] = px.data[s]; img[d + 1] = px.data[s + 1]; img[d + 2] = px.data[s + 2];
  }
  const t = SCAN.decodeImageData(img, W, H);
  eq(t !== null, true, "上采样档必须解出 320px QR");
  if (t) eq(t, F.frames[0], "帧字符串一致");
});

t("T-SCAN-MID：2× DPR 元素截图（真实工件 fixtures/stage2x-800.png）→ ×0.7 末档兜底（R23-MID）", () => {
  // 真实工件：headless 2× DPR 元素截图（800×800，画布 CSS 2× 放大插值伪影）。
  // 原尺寸档与全部 SCALES 档（对 800px 图均为 k=1）都失败；×0.7 均值降采样后可解。
  // 合成精确 ×2 无法复现（浏览器非整数设备像素映射所致），故用真实截图作回归夹具。
  const data = readFixturePng("stage2x-800.png");
  eq(jsQR(data.data, 800, 800, { inversionAttempts: "attemptBoth" }), null,
     "fixture 前置：原尺寸档应失败（否则用例无效）");
  const t = SCAN.decodeImageData(data.data, 800, 800);
  eq(t !== null, true, "×0.7 兜底档必须解出");
  if (t) eq(JSON.parse(t).v, 4, "工件为 v4 帧");
});

// ---------- T-GRID（AC20/AC21：拼屏多码，R39-R41，spec §3.11） ----------
t("T-GRID：renderGrid 拼屏渲染 + SCAN 多码解码逐格全收（K=9，全屏尺寸）", () => {
  const F = QRGEN.buildFramesFile(randBytes(7000, 0x3311), { name: "拼.bin" });  // ≥9 帧
  if (F.n < 9) throw new Error("fixture 需 ≥9 帧，实际 " + F.n);
  const K = 9;
  const frames = F.qrs.slice(0, K);
  const grid = QRGEN.renderGrid(frames, 1500, K);     // 全屏拼屏（每码 ≈500px，≥3.9px/模块）
  const got = SCAN.decodeImageDataMulti(grid.data, 1500, 1500);
  const want = new Set(F.frames.slice(0, K));
  let hit = 0;
  for (const g of got) if (want.has(g)) hit++;
  eq(hit, K, "单图逐格全收（K 帧）");
});

t("T-GRID：K=4 拼屏 + 单码图行为零变化", () => {
  const F = QRGEN.buildFramesFile(randBytes(2600, 0x4422), { name: "拼.bin" });
  if (F.n < 4) throw new Error("fixture 需 ≥4 帧，实际 " + F.n);
  const grid = QRGEN.renderGrid(F.qrs.slice(0, 4), 800, 4);
  const got = SCAN.decodeImageDataMulti(grid.data, 800, 800);
  const want = new Set(F.frames.slice(0, 4));
  eq(got.filter(g => want.has(g)).length, 4, "K=4 全收");
  // 单码图：multi 与单码路径结果一致（不多不少）
  const single = QRGEN.renderFit(F.qrs[0], 400, 4);
  const m = SCAN.decodeImageDataMulti(single.data, 400, 400);
  eq(m.length, 1, "单码图仍只解出 1 帧");
  eq(m[0], F.frames[0], "帧字符串一致");
});

// ---------- T-GRID2（AC22：大网格拍照模式，R43-R45，spec §3.12） ----------
t("T-GRID2：K=36 大网格（6×6，每码 500px）→ SCAN 多码解码逐格全收", () => {
  const F = QRGEN.buildFramesFile(randBytes(28000, 0x5533), { name: "大.bin" });  // ≥36 帧
  if (F.n < 36) throw new Error("fixture 需 ≥36 帧，实际 " + F.n);
  const K = 36;
  const grid = QRGEN.renderGrid(F.qrs.slice(0, K), 3000, K);   // 导出拼屏图同尺寸（500px/码）
  const got = SCAN.decodeImageDataMulti(grid.data, 3000, 3000);
  const want = new Set(F.frames.slice(0, K));
  let hit = 0;
  for (const g of got) if (want.has(g)) hit++;
  eq(hit, K, "6×6 单图逐格全收（36 帧）");
});

t("T-GRID2：K=25 大网格（5×5）全收 + 拍照缩放（4032 照片占 90%）仍全收", () => {
  const F = QRGEN.buildFramesFile(randBytes(20000, 0x6644), { name: "大.bin" });  // ≥25 帧
  if (F.n < 25) throw new Error("fixture 需 ≥25 帧，实际 " + F.n);
  const K = 25;
  const grid = QRGEN.renderGrid(F.qrs.slice(0, K), 2500, K);
  const got = SCAN.decodeImageDataMulti(grid.data, 2500, 2500);
  const want = new Set(F.frames.slice(0, K));
  eq(got.filter(g => want.has(g)).length, K, "5×5 原尺寸全收");
  // 拍照模拟：4032×3024 照片、网格占满 90% + 轻噪声（手机拍照后格 ≈570px/545px）
  const photo = degradedGrid(grid, 2500, 4032, 3024, 0.9, 12345);
  const got2 = SCAN.decodeImageDataMulti(photo.data, 4032, 3024);
  let hit2 = 0;
  for (const g of got2) if (want.has(g)) hit2++;
  eq(hit2, K, "拍照占 90% 后仍 5×5 全收");
});

function degradedGrid(grid, gridSide, photoW, photoH, frac, seed) {
  const rnd = mulberry32(seed);
  const gw = Math.min(Math.round(photoW * frac), Math.round(photoH * frac)), gh = gw;   // 正方形网格保持正方形（拍照构图）
  const x0 = (photoW - gw) >> 1, y0 = (photoH - gh) >> 1;
  const out = new Uint8ClampedArray(photoW * photoH * 4);
  for (let i = 0; i < out.length; i += 4) { out[i] = out[i + 1] = out[i + 2] = 200; out[i + 3] = 255; }
  for (let y = 0; y < gh; y++) {
    const sy = Math.min(gridSide - 1, (y * gridSide / gh) | 0);
    for (let x = 0; x < gw; x++) {
      const sx = Math.min(gridSide - 1, (x * gridSide / gw) | 0);
      const si = (sy * gridSide + sx) * 4, di = ((y0 + y) * photoW + x0 + x) * 4;
      const nz = (rnd() * 20 - 10) | 0;
      out[di] = grid.data[si] + nz; out[di + 1] = grid.data[si + 1] + nz; out[di + 2] = grid.data[si + 2] + nz; out[di + 3] = 255;
    }
  }
  return { data: out, width: photoW, height: photoH };
}


t("T-GRID2：源格物理阈值回归——331px/格（2.65px/模块，1080p 全屏 3×3 等效）拍照 9/9", () => {
  const F = QRGEN.buildFramesFile(randBytes(9000, 42), { name: "r.bin" });
  if (F.n < 9) throw new Error("fixture 需 ≥9 帧，实际 " + F.n);
  const K = 9, side = 331 * 3;
  const grid = QRGEN.renderGrid(F.qrs.slice(0, K), side, K);
  const photo = degradedGrid(grid, side, 4032, 3024, 0.88, 7);
  const want = new Set(F.frames.slice(0, K));
  const got = SCAN.decodeImageDataMulti(photo.data, 4032, 3024);
  eq(got.filter(g => want.has(g)).length, K, "331px 源格 = 可解下界，拍照全收");
});

// ---------- T-DENS（AC23：v40 密度模式，R46/R47，spec §3.13） ----------
t("T-DENS：高密档帧数 ÷2.5 + 等长同版本 + 660px 往返字节级还原", async () => {
  const data = randBytes(30000, 0x7d21);
  const F25 = await QRGEN.buildFramesFile(data, { name: "密.bin" });
  const F40 = await QRGEN.buildFramesFile(data, { name: "密.bin", maxVersion: 40, chunk: 4000 });
  eq(F25.n >= 30, true, "标准档基线 ≥30 帧");
  eq(F40.n * 2 <= F25.n, true, "高密帧数 ≤ 标准档 ÷2（实测 " + F25.n + "→" + F40.n + " = ×" + (F25.n / F40.n).toFixed(2) + "）");
  eq(F40.versions.every(v => v <= 40), true, "版本 ≤40（实际 v" + Math.max(...F40.versions) + "）");
  eq(new Set(F40.versions).size, 1, "全批同一 QR 版本（I10 继承）");
  eq(F40.frames.every(s => JSON.parse(s).d.length === JSON.parse(F40.frames[0]).d.length), true, "全批 d 等长");
  // 660px 渲染解码往返（乱序）
  const order = F40.frames.map((_, i) => i).sort(() => Math.random() - 0.5);
  const c = new QR2TXT.Collector();
  let ok = 0;
  for (const i of order) {
    const img = QRGEN.renderFit(F40.qrs[i], 660, 4);
    // 加 70px 白边距（真实显示/照片里码四周有背景；满幅顶边触发 jsQR 边缘二值化缺陷）
    const PAD = 70, W = 660 + PAD * 2;
    const padded = new Uint8ClampedArray(W * W * 4);
    for (let k = 0; k < padded.length; k += 4) { padded[k] = padded[k+1] = padded[k+2] = 255; padded[k+3] = 255; }
    for (let y = 0; y < 660; y++) for (let x = 0; x < 660; x++) {
      const so = (y * 660 + x) * 4, to = ((y + PAD) * W + x + PAD) * 4;
      padded[to] = img.data[so]; padded[to+1] = img.data[so+1]; padded[to+2] = img.data[so+2]; padded[to+3] = 255;
    }
    const s = SCAN.decodeImageData(padded, W, W);
    if (s) { c.add(s); ok++; }
  }
  eq(ok, F40.n, "660px 全部解出（" + ok + "/" + F40.n + "）");
  const r = c.merge();
  eq(r.ok, true, "merge ok");
  eq(bytesEq(r.file.bytes, data), true, "文件字节级还原");
});


// ---------- T-RECT（AC24：矩形拼屏，R49/R50，spec §3.14） ----------
t("T-RECT：3×4 矩形拼屏贴满 4:3 照片（12 帧全收，vs 方形 3×3 只能 9）", () => {
  const F = QRGEN.buildFramesFile(randBytes(10000, 0x9a1b), { name: "矩.bin" });
  if (F.n < 12) throw new Error("fixture 需 ≥12 帧，实际 " + F.n);
  const K = 12, cols = 4, rows = 3;
  const grid = QRGEN.renderGridRect(F.qrs.slice(0, K), 2000, 1500, cols, rows, -1);   // 4:3
  const got = SCAN.decodeImageDataMulti(grid.data, 2000, 1500);
  const want = new Set(F.frames.slice(0, K));
  eq(got.filter(g => want.has(g)).length, K, "3×4 满幅 12 帧全收");
});

t("T-RECT：2×4 导出式满幅（微信压缩 1080 长边）几何路径全收", () => {
  const F = QRGEN.buildFramesFile(randBytes(7000, 0x2b3c), { name: "矩.bin" });
  if (F.n < 8) throw new Error("fixture 需 ≥8 帧，实际 " + F.n);
  const K = 8, cols = 4, rows = 2;
  const grid = QRGEN.renderGridRect(F.qrs.slice(0, K), 2160, 1080, cols, rows, -1);   // 原图/直拍等效（格 540px；微信压缩 1080 会压到 270px 不可解——同方形 K≥9 规则）
  const got = SCAN.decodeImageDataMulti(grid.data, 2160, 1080);
  const want = new Set(F.frames.slice(0, K));
  eq(got.filter(g => want.has(g)).length, K, "2×4 满幅（格 540px）几何路径全收");
});
t("T-DENS：高密帧 500px 不可解（阈值回归：≥600px/帧）", async () => {
  const data = randBytes(30000, 0x7d21);
  const F40 = await QRGEN.buildFramesFile(data, { name: "密.bin", maxVersion: 40, chunk: 4000 });
  const img = QRGEN.renderFit(F40.qrs[0], 500, 4);
  const s = SCAN.decodeImageData(img.data, 500, 500);
  eq(s === null, true, "500px（2.7px/模块）解不出 = 物理阈值锚点");
});


function readFixturePng(name) {          // 最小 PNG 读取（8-bit RGBA，pako 解 IDAT + 反滤波）
  const buf = readFileSync(new URL("fixtures/" + name, import.meta.url));
  let off = 8, w = 0, h = 0, idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString("ascii", off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") { w = body.readUInt32BE(0); h = body.readUInt32BE(4); }
    if (type === "IDAT") idat.push(body);
    off += 12 + len;
  }
  const raw = pakoLib.inflate(concat(idat));
  const stride = w * 4, out = new Uint8Array(w * h * 4);   // PNG 反滤波需 mod-256 回绕（勿用 Clamped）
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c); };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[y * stride + x - 4] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? out[(y - 1) * stride + x - 4] : 0;
      out[y * stride + x] = (row[x] + (f === 1 ? a : f === 2 ? b : f === 3 ? ((a + b) >> 1) : f === 4 ? paeth(a, b, c) : 0)) & 0xff;
    }
  }
  return { data: out, w: w, h: h };
}
function concat(arrs) {
  const total = arrs.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of arrs) { out.set(p, o); o += p.length; }
  return out;
}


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
