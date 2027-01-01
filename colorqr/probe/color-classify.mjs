// colorqr/probe/color-classify.mjs —— P1/P2：4 色判色稳定性探针（可复现）
// 链路损伤模型：白平衡偏移(r×1.08, b×0.94) + gamma 1/1.15 + ±12 噪声
//               P2 追加 JPEG 4:2:0 色度减采样 + 双线性缩放
// 判定方式：同图参照色块标定（彩色码解码器最优条件）后最近邻分类
// 运行：bun colorqr/probe/color-classify.mjs
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; } }

// 暗模块调色板（亮度全部 ≤0.3：jsQR 二值化仍判"暗"，基座 QR 不被破坏）
const PAL = [[0, 0, 0], [180, 20, 20], [0, 110, 40], [0, 90, 181]];   // K/R/G/B

function chain(v, ch) {
  let s = v * (ch === 0 ? 1.08 : ch === 2 ? 0.94 : 1.0);
  return 255 * Math.pow(Math.max(0, s) / 255, 1 / 1.15);
}

/** 4:2:0 色度减采样近似：2×2 块的 Cb/Cr 取均值（亮度不动）。 */
function chroma420(img, w, h) {
  const out = Float64Array.from(img);
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    for (let ch = 1; ch <= 2; ch++) {
      let s = 0, c = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        if (y + dy < h && x + dx < w) { s += img[((y + dy) * w + x + dx) * 3 + ch]; c++; }
      }
      const m = s / c;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        if (y + dy < h && x + dx < w) out[((y + dy) * w + x + dx) * 3 + ch] = m;
      }
    }
  }
  return out;
}

function test(modPx, nMods, seed, scale, use420) {
  const rnd = mulberry32(seed);
  const side = nMods * modPx;
  const img = new Float64Array(side * side * 3);
  const truth = [];
  for (let r = 0; r < nMods; r++) for (let c = 0; c < nMods; c++) {
    const ci = (rnd() * 4) | 0; truth.push(ci);
    const p = PAL[ci];
    for (let y = r * modPx; y < (r + 1) * modPx; y++) for (let x = c * modPx; x < (c + 1) * modPx; x++) {
      const o = (y * side + x) * 3;
      img[o] = chain(p[0], 0); img[o + 1] = chain(p[1], 1); img[o + 2] = chain(p[2], 2);
    }
  }
  const shot = use420 ? chroma420(img, side, side) : img;
  const ns = Math.max(4, Math.round(side * scale));
  const scaled = new Float64Array(ns * ns * 3);
  for (let y = 0; y < ns; y++) for (let x = 0; x < ns; x++) {
    const fx = x / scale, fy = y / scale;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = Math.min(side - 1, ix + 1), ty = Math.min(side - 1, iy + 1);
    const wx = fx - ix, wy = fy - iy;
    for (let ch = 0; ch < 3; ch++) {
      const sa = shot[(iy * side + ix) * 3 + ch], sb = shot[(iy * side + tx) * 3 + ch],
            sc = shot[(ty * side + ix) * 3 + ch], sd = shot[(ty * side + tx) * 3 + ch];
      scaled[(y * ns + x) * 3 + ch] = sa * (1 - wx) * (1 - wy) + sb * wx * (1 - wy) + sc * (1 - wx) * wy + sd * wx * wy + (rnd() * 24 - 12);
    }
  }
  const refs = PAL.map(p => {           // 同图参照块（过同一链路，无噪声均值）
    let acc = [0, 0, 0], cnt = 0;
    for (let t = 0; t < 300; t++) { for (let ch = 0; ch < 3; ch++) acc[ch] += chain(p[ch], ch); cnt++; }
    return acc.map(v => v / cnt);
  });
  let ok = 0;
  for (let r = 0; r < nMods; r++) for (let c = 0; c < nMods; c++) {
    let acc = [0, 0, 0], cnt = 0;
    const y0 = Math.floor(r * modPx * scale), y1 = Math.max(y0 + 1, Math.floor((r + 1) * modPx * scale));
    const x0 = Math.floor(c * modPx * scale), x1 = Math.max(x0 + 1, Math.floor((c + 1) * modPx * scale));
    const q = Math.max(1, ((y1 - y0) / 4) | 0);
    for (let y = y0 + q; y < Math.max(y0 + q + 1, y1 - q); y++) for (let x = x0 + q; x < Math.max(x0 + q + 1, x1 - q); x++) {
      if (y >= ns || x >= ns) continue;
      const o = (y * ns + x) * 3;
      acc[0] += scaled[o]; acc[1] += scaled[o + 1]; acc[2] += scaled[o + 2]; cnt++;
    }
    const m = acc.map(v => v / Math.max(1, cnt));
    let best = 0, bd = 1e18;
    for (let k = 0; k < 4; k++) {
      const d = (m[0] - refs[k][0]) ** 2 + (m[1] - refs[k][1]) ** 2 + (m[2] - refs[k][2]) ** 2;
      if (d < bd) { bd = d; best = k; }
    }
    if (best === truth[r * nMods + c]) ok++;
  }
  return ok / (nMods * nMods);
}

console.log("P1（无压缩）：白平衡+gamma+噪声，同图标定");
for (const mp of [2, 3, 4, 5]) {
  console.log("  " + mp + "px/模块：", [1, 2, 3].map(s => (test(mp, 30, s, 1, false) * 100).toFixed(1) + "%").join(" / "));
}
console.log("P2（+4:2:0 色度 + 缩放0.75 + 噪声）：");
for (const mp of [2, 3, 4, 5]) {
  console.log("  " + mp + "px/模块：", [1, 2, 3].map(s => (test(mp, 30, s, 0.75, true) * 100).toFixed(1) + "%").join(" / "));
}
