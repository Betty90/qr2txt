// tests/e2e.test.mjs —— QR 编解码端到端（specs/acceptance.md AC3 T-QR / AC4 T-E2E）
// 运行：bun tests/e2e.test.mjs
import qrcodeLib from "../vendor/qrcode-generator.js";
import QR2TXTlib from "../src/protocol.js";
import pakoLib from "../vendor/pako.min.js";
import jsQR from "../vendor/jsQR.js";
import QRGEN from "../src/gencode.js";

globalThis.qrcode = qrcodeLib;
globalThis.QR2TXT = QR2TXTlib;
globalThis.pako = pakoLib;

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log("  ok  " + name); }
  catch (e) { fail++; console.error("  FAIL " + name + "\n      " + (e && e.message)); }
}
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

process.on("exit", () => {
  console.log("\n" + pass + " passed, " + fail + " failed");
  if (fail) process.exitCode = 1;
});
