// colorqr/proto/roundtrip.mjs —— P3：色层 QR 完整离线往返原型（M-C0，2026-12-31）
//
// 链路：真实 v24 帧基座 → 暗模块着色（2bit/暗模块）+ 同图参照块 → 相机损伤模拟
//       （双线性缩放 + WB + gamma + 4:2:0 色度 + 噪声）→ SCAN 梯子三档解基座
//       （命中档 location + version 反推模块网格）→ 中心采样判色 → 符号误码率
//
// 生产路径备忘（原型用生成端矩阵偷懒，真机版需）：
//   暗模块图 = 用解码出的帧串 + version + ECC + mask 重编码（QR mask 由规范罚分确定，
//   同输入同版本重编码结果与生成端一致）→ 得到与生成端逐位相同的模块矩阵。
//
// 运行：bun colorqr/proto/roundtrip.mjs
import qrcodeLib from "../../vendor/qrcode-generator.js";
import jsQR from "../../vendor/jsQR.js";
import QRGEN from "../../src/gencode.js";
import SCAN from "../../src/scanlib.js";
import QR2TXTlib from "../../src/protocol.js";
import pakoLib from "../../vendor/pako.min.js";

globalThis.qrcode = qrcodeLib; globalThis.jsQR = jsQR;
globalThis.QR2TXT = QR2TXTlib; globalThis.pako = pakoLib;
QRGEN.init();

function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; } }
function randBytes(n, seed) { const r = mulberry32(seed); const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (r() * 256) | 0; return b; }

// 暗色板（亮度 ≤0.3，jsQR 二值化安全）
const PAL = [[0, 0, 0], [180, 20, 20], [0, 110, 40], [0, 90, 181]];   // 0=黑 1=红 2=绿 3=蓝
const LUM = p => (0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]) / 255;

/** 渲染：QR（border=4）在左，右侧参照块列（K/R/G/B/白），全整数块。返回 {img, side, geo} */
function renderColorQR(qr, colorBits, qrPx) {
  const n = qr.getModuleCount();
  const k = qrPx / (n + 8);                       // border 4
  const patchW = Math.round(qrPx * 0.14), patchN = 5;
  const gap = Math.round(qrPx * 0.06);
  const margin = Math.round(qrPx * 0.08);         // 画布边距（满幅渲染会把码顶到图像边缘，jsQR 局部二值化崩）
  const side = qrPx + gap + patchW + margin * 2;
  const ox = margin, oy = margin;                 // QR 左上偏移
  const img = new Uint8ClampedArray(side * side * 4);
  for (let i = 0; i < img.length; i += 4) { img[i] = img[i + 1] = img[i + 2] = 255; img[i + 3] = 255; }
  // QR 暗模块着色
  let di = 0;
  const dark = [];
  for (let c = 0; c < n; c++) for (let r = 0; r < n; r++) {   // 注意 qrcode-generator 行列序：isDark(r,c)
    if (!qr.isDark(r, c)) continue;
    const ci = colorBits[di++] ?? 0;
    dark.push([r, c, ci]);
    const p = PAL[ci];
    for (let y = oy + Math.round((4 + r) * k); y < oy + Math.round((4 + r + 1) * k); y++)
      for (let x = ox + Math.round((4 + c) * k); x < ox + Math.round((4 + c + 1) * k); x++) {
        const o = (y * side + x) * 4;
        img[o] = p[0]; img[o + 1] = p[1]; img[o + 2] = p[2];
      }
  }
  // 参照块（右侧一列，纵向均布）
  const refs = [];
  const cellH = Math.floor(side / patchN);
  for (let t = 0; t < patchN; t++) {
    const p = t < 4 ? PAL[t] : [255, 255, 255];
    refs.push([margin + qrPx + gap + patchW / 2, cellH * t + cellH / 2]);
    for (let y = cellH * t + Math.round(cellH * 0.15); y < cellH * (t + 1) - Math.round(cellH * 0.15); y++)
      for (let x = margin + qrPx + gap; x < margin + qrPx + gap + patchW; x++) {
        const o = (y * side + x) * 4;
        img[o] = p[0]; img[o + 1] = p[1]; img[o + 2] = p[2];
      }
  }
  return { img, side, dark, refs };
}

/** 相机损伤：WB + gamma + 4:2:0 + 双线性缩放（scale<1 缩小）+ 噪声。scale=照片内QR/渲染QR。 */
function cameraChain(img, side, scale, seed) {
  const rnd = mulberry32(seed);
  const chain = (v, ch) => {
    let s = v * (ch === 0 ? 1.08 : ch === 2 ? 0.94 : 1.0);
    s = 255 * Math.pow(Math.max(0, s) / 255, 1 / 1.15);
    return s;
  };
  const src = new Float64Array(side * side * 3);
  for (let i = 0, j = 0; i < img.length; i += 4, j += 3) {
    src[j] = chain(img[i], 0); src[j + 1] = chain(img[i + 1], 1); src[j + 2] = chain(img[i + 2], 2);
  }
  // 4:2:0 色度
  for (let y = 0; y < side; y += 2) for (let x = 0; x < side; x += 2) {
    for (let ch = 1; ch <= 2; ch++) {
      let s = 0, c = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        if (y + dy < side && x + dx < side) { s += src[((y + dy) * side + x + dx) * 3 + ch]; c++; }
      }
      const m = s / c;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        if (y + dy < side && x + dx < side) src[((y + dy) * side + x + dx) * 3 + ch] = m;
      }
    }
  }
  // 双线性缩放
  const ns = Math.max(8, Math.round(side * scale));
  const out = new Float64Array(ns * ns * 3);
  for (let y = 0; y < ns; y++) for (let x = 0; x < ns; x++) {
    const fx = x / scale, fy = y / scale;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = Math.min(side - 1, ix + 1), ty = Math.min(side - 1, iy + 1);
    const wx = fx - ix, wy = fy - iy;
    for (let ch = 0; ch < 3; ch++) {
      const a = src[(iy * side + ix) * 3 + ch], b = src[(iy * side + tx) * 3 + ch],
            c2 = src[(ty * side + ix) * 3 + ch], d = src[(ty * side + tx) * 3 + ch];
      out[(y * ns + x) * 3 + ch] = a * (1 - wx) * (1 - wy) + b * wx * (1 - wy) + c2 * (1 - wx) * wy + d * wx * wy + (rnd() * 24 - 12);
    }
  }
  return { img: out, side: ns };
}

function runOnce(frameStr, colorBits, qrPx, scale, seed) {
  const m = QRGEN.makeQR(frameStr, 25);
  const qr = m.qr;
  const { img, side, dark, refs } = renderColorQR(qr, colorBits, qrPx);
  const cam = cameraChain(img, side, scale, seed);
  // RGBA 包装
  const js = new Uint8ClampedArray(cam.side * cam.side * 4);
  for (let i = 0, j = 0; j < cam.img.length; i += 4, j += 3) {
    js[i] = cam.img[j]; js[i + 1] = cam.img[j + 1]; js[i + 2] = cam.img[j + 2]; js[i + 3] = 255;
  }
  // 基座解码：SCAN 梯子同款三档（原尺寸 / ×0.7 / ×1.56 上采样）——命中档的 location
  // 即模块几何（生产路径：坐标按命中档回映原图）
  let hit = null, factor = 1;
  for (const how of ["orig", "down", "up"]) {
    let px, w2, h2;
    if (how === "down") {
      const t = Math.round(cam.side * 0.7);
      const d2 = SCAN.areaDownscale(js, cam.side, cam.side, t);
      px = d2.data; w2 = d2.w; h2 = d2.h;
    } else if (how === "up") {
      const nw = Math.round(cam.side * 1.56), nh = Math.round(cam.side * 1.56);
      const u = SCAN.bilinearUpscale(SCAN.boxBlur3(js, cam.side, cam.side), cam.side, cam.side, nw, nh);
      px = u.data; w2 = u.w; h2 = u.h;
    } else {
      px = new Uint8ClampedArray(js); w2 = cam.side; h2 = cam.side;
    }
    SCAN.enhance(px, w2, h2);
    const r = jsQR(px, w2, h2, { inversionAttempts: "attemptBoth" });
    if (r) { hit = r; factor = w2 / cam.side; break; }
  }
  if (!hit) return { base: false };
  const baseOk = hit.data === frameStr;
  // 几何：命中档坐标 ÷ factor 回原图；TL→TR 为 X、TL→BL 为 Y；N 由 version 推出
  const N = 17 + 4 * hit.version;
  const TL = hit.location.topLeftCorner, TR = hit.location.topRightCorner, BL = hit.location.bottomLeftCorner;
  const sampleMean = function (px, py, rad) {      // (2rad+1)² 均值采样
    let a = 0, b = 0, c = 0, cnt = 0;
    for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
      const x = Math.max(0, Math.min(cam.side - 1, Math.round(px + dx)));
      const y = Math.max(0, Math.min(cam.side - 1, Math.round(py + dy)));
      const o = (y * cam.side + x) * 3;
      a += cam.img[o]; b += cam.img[o + 1]; c += cam.img[o + 2]; cnt++;
    }
    return [a / cnt, b / cnt, c / cnt];
  };
  // 参照块采样（原型：位置已知；生产：QR 右侧扫描色块）
  const refCols = refs.map(function (rp) { return sampleMean(rp[0] * scale, rp[1] * scale, 4); });
  // 暗模块判色（3×3 均值）
  let symErr = 0, symTot = 0;
  const pitch = Math.hypot(TR.x - TL.x, TR.y - TL.y) / N / factor;   // 原图上每模块像素
  const rad = Math.max(0, Math.floor((pitch - 2) / 6));   // 单像素中心（pitch<8 时 rad=0）：噪声 ±12 ≪ 色间距 ~170，均值反而蹭邻模块
  for (let i = 0; i < dark.length; i++) {
    const rMod = dark[i][0], cMod = dark[i][1], ci = dark[i][2];
    const ux = (cMod + 0.5) / N, uy = (rMod + 0.5) / N;
    const px = (TL.x + (TR.x - TL.x) * ux + (BL.x - TL.x) * uy) / factor;
    const py = (TL.y + (TR.y - TL.y) * ux + (BL.y - TL.y) * uy) / factor;
    const m2 = sampleMean(px, py, rad);
    let best = 0, bd = 1e18;
    for (let k = 0; k < 4; k++) {
      const d = (m2[0] - refCols[k][0]) ** 2 + (m2[1] - refCols[k][1]) ** 2 + (m2[2] - refCols[k][2]) ** 2;
      if (d < bd) { bd = d; best = k; }
    }
    symTot++;
    if (best !== ci) symErr++;
  }
  return { base: baseOk, symErr, symTot };
}

// ===== 主实验 =====
const F = QRGEN.buildFramesFile(randBytes(9000, 42), { name: "c.bin" });
const frameStr = F.frames[0];
console.log("基座帧：v24 串长", frameStr.length, "字符\n");
console.log("缩放/尺寸 → 基座解出率 | 色层符号误码率（8 种子均值）");
const CONFIGS = [
  [500, 1.0, "500px 原生（4.1px/模块）"],
  [500, 0.8, "500px→照片 400px（3.3px/模块）"],
  [670, 0.75, "670px→照片 500px（4.2px/模块）"],
];
for (const [qrPx, scale, label] of CONFIGS) {
  let bOk = 0, err = 0, tot = 0;
  for (let s = 1; s <= 8; s++) {
    const bits = [];
    const rnd = mulberry32(s * 131);
    for (let i = 0; i < 7000; i++) bits.push((rnd() * 4) | 0);
    const r = runOnce(frameStr, bits, qrPx, scale, s * 97);
    if (r.base) bOk++;
    if (r.symTot) { err += r.symErr; tot += r.symTot; }
  }
  console.log("  " + label + "：基座 " + bOk + "/8 | 4色 SER " + (tot ? (err / tot * 100).toFixed(2) : "-") + "%");
  // 2 色变体（K/R，1bit/暗模块）：色间距不变但无可混淆邻近色
  let err2 = 0, tot2 = 0;
  for (let s = 1; s <= 8; s++) {
    const bits = [];
    const rnd = mulberry32(s * 131);
    for (let i = 0; i < 7000; i++) bits.push((rnd() * 2) | 0);
    const r = runOnce(frameStr, bits, qrPx, scale, s * 97);
    if (r.symTot) { err2 += r.symErr; tot2 += r.symTot; }
  }
  console.log("  " + label + "：2色 SER " + (tot2 ? (err2 / tot2 * 100).toFixed(2) : "-") + "%");
}
