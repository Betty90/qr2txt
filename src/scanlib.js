/*!
 * qr2txt 扫描端解码核心 —— 相册/拍照图片的多尺度鲁棒解码（specs/requirements.md R23）。
 * 依赖：全局 jsQR（vendor/jsQR.js，加载顺序无关——调用时解析）。
 * UMD：浏览器全局 SCAN / CommonJS module.exports。
 * scanner.template.html 与 tests/e2e.test.mjs 共用本实现（单一事实源）。
 *
 * 设计依据（tests/photo_sim2.mjs 受控实验）：12MP 拍照中二维码占宽 22%/40% 时，
 * "一律降采样到 1600px"会把模块压进 jsQR 识别盲区（6/9 失败）；
 * 多档候选 + 灰度 2%~98% 分位拉伸后 9/9 通过。
 * 档位顺序为"先快后慢"：干净截图首档秒解；难照片才逐级付出高分辨率解码成本。
 * 大档（≥2400，对应拍照场景）只试正常极性；小档（截图可能是深色模式反色）正反都试。
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
  root.SCAN = mod;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const SCALES = [1600, 2400, 3200, 1300, 900];   // R23 档位（长边像素），先快后慢
  const UP_SCALES = [1600];                        // R23-UP：小图上采样目标（受控实验：抗混叠+×1.56 稳定解出；×2/更大模糊反而不稳）
  const GRID_G = [3, 2, 4];                       // R40：网格假设（3×3 先试：拼屏默认 K=9）
  const GRID_INSET = 0.05;                        // 各格内缩比例（避开邻码渗入）

  function rootJsQR() {
    const j = (typeof jsQR !== "undefined") ? jsQR
      : (typeof globalThis !== "undefined" && globalThis.jsQR);
    if (!j) throw new Error("jsQR 未加载");
    return j;
  }

  /** 均值降采样（≈ canvas drawImage 的默认行为）；k ≥ 1 时原样返回。 */
  function areaDownscale(data, w, h, maxSide) {
    const k = Math.min(1, maxSide / Math.max(w, h));
    if (k >= 1) return { data: data, w: w, h: h };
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
  /** 3×3 均值滤波（R23-UP 抗混叠预滤波）：锐利小模块在 ~2.5px/模块时混叠使 jsQR 失败，
   *  轻微模糊把模块边界变为灰渐变后可解（WebP 压缩天然具备此效果，截图无）。 */
  function boxBlur3(data, w, h) {
    const out = new Uint8ClampedArray(data.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        let sum = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
          sum += data[(yy * w + xx) * 4 + c]; n++;
        }
        out[o + c] = sum / n;
      }
    }
    return out;
  }
  /** 双线性上采样（R23-UP）：小图里的低阈值 QR 需要更高采样密度（canvas/浏览器同理）。 */
  function bilinearUpscale(data, w, h, nw, nh) {
    const out = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const sy = Math.min(h - 1, (y + 0.5) * h / nh - 0.5);
      const y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(h - 1, y0 + 1);
      const fy = sy - y0;
      for (let x = 0; x < nw; x++) {
        const sx = Math.min(w - 1, (x + 0.5) * w / nw - 0.5);
        const x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(w - 1, x0 + 1);
        const fx = sx - x0;
        const o = (y * nw + x) * 4;
        for (let c = 0; c < 4; c++) {
          const p00 = data[(y0 * w + x0) * 4 + c], p10 = data[(y0 * w + x1) * 4 + c];
          const p01 = data[(y1 * w + x0) * 4 + c], p11 = data[(y1 * w + x1) * 4 + c];
          out[o + c] = p00 * (1 - fx) * (1 - fy) + p10 * fx * (1 - fy) +
                       p01 * (1 - fx) * fy + p11 * fx * fy;
        }
      }
    }
    return { data: out, w: nw, h: nh };
  }

  /** 灰度 + 2%~98% 分位线性拉伸（就地修改）。全图低对比时跳过。 */
  function enhance(data, w, h) {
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

  /** 单次 jsQR 解码。 */
  function decodeAt(data, w, h, inversionAttempts) {
    const r = rootJsQR()(data, w, h, { inversionAttempts: inversionAttempts || "attemptBoth" });
    return r && r.data ? r.data : null;
  }

  /**
   * 多尺度解码（R23）：输入全分辨率 RGBA。
   * 逐档 [1600, 2400, 3200, 1300, 900]：均值降采样 → 分位拉伸 → jsQR，
   * 任一档成功即返回帧字符串；大档（≥2400）只试正常极性，小档正反都试。
   * 原图档（k≥1）先复制再增强，避免污染后续档位。全档失败返回 null。
   * 不会修改调用方传入的 data。
   */
  function decodeImageData(data, w, h) {
    let triedOriginal = false;
    for (let s = 0; s < SCALES.length; s++) {        // R23 降采样档（大图场景）
      const k = Math.min(1, SCALES[s] / Math.max(w, h));
      if (k >= 1) {                                   // 小图：该档=原图，只试一次
        if (triedOriginal) continue;
        triedOriginal = true;
      }
      let px = areaDownscale(data, w, h, SCALES[s]);
      if (px.data === data) {
        const copy = new Uint8ClampedArray(data);
        px = { data: copy, w: w, h: h };
      }
      enhance(px.data, px.w, px.h);
      const inv = SCALES[s] >= 2400 ? "dontInvert" : "attemptBoth";
      const text = decodeAt(px.data, px.w, px.h, inv);
      if (text) return text;
    }
    const m = Math.max(w, h);                        // R23-UP：小图上采样档
    if (m < SCALES[0]) {
      for (let t = 0; t < UP_SCALES.length; t++) {
        if (UP_SCALES[t] <= m) continue;
        const nw = Math.round(w * UP_SCALES[t] / m), nh = Math.round(h * UP_SCALES[t] / m);
        const up = bilinearUpscale(boxBlur3(data, w, h), w, h, nw, nh);
        enhance(up.data, up.w, up.h);
        const text = decodeAt(up.data, up.w, up.h, "attemptBoth");
        if (text) return text;
      }
    }

    // R23-MID：末档兜底——中等尺寸图（如 2× DPR 元素截图）全部既有档均为 k=1 原图，
    // 若原图有 CSS 放大插值伪影则全部失败；×0.7 均值降采样可消除伪影（真实工件实验：
    // 800×800 工件原图 ❌、×0.7=560 ✅；500/600/700 亦 ✅，取 0.7 兼顾速度与成功率）。
    if (w * h > 0) {
      const nw = Math.round(w * 0.7), nh = Math.round(h * 0.7);
      if (nw > 0 && nh > 0 && (nw !== w || nh !== h)) {
        const ds = areaDownscale(data, w, h, Math.max(nw, nh));
        enhance(ds.data, ds.w, ds.h);
        const text = decodeAt(ds.data, ds.w, ds.h, "attemptBoth");
        if (text) return text;
      }
    }
    return null;
  }

  /** RGBA 裁剪（R40 网格分格用）。 */
  function cropRGBA(data, w, h, x0, y0, cw, ch) {
    const out = new Uint8ClampedArray(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      const s = ((y0 + y) * w + x0) * 4;
      out.set(data.subarray(s, s + cw * 4), y * cw * 4);
    }
    return out;
  }

  /**
   * 网格批解码（R40 + v2.7 修订）：先做**格尺寸探测**——每个 g 只试首格原尺寸直解，
   * 命中的 g 直接跑全格（干净拼屏图 / 微信压缩 K=4 图 <1s）；全部探测失败（疑难照片）
   * 才回退为逐 g 全格扫描（原行为）。返回本图解出的全部帧字符串（去重）。
   */
  function decodeImageDataGrids(data, w, h) {
    const out = [], seen = new Set();
    const runGrid = function (g) {
      const cw = Math.floor(w / g), ch = Math.floor(h / g);
      if (cw < 80 || ch < 80) return 0;
      let hits = 0;
      for (let cy = 0; cy < g; cy++) for (let cx = 0; cx < g; cx++) {
        const inset = Math.round(Math.min(cw, ch) * GRID_INSET);
        const x0 = cx * cw + inset, y0 = cy * ch + inset;
        const x1 = (cx + 1) * cw - inset, y1 = (cy + 1) * ch - inset;
        const ccw = x1 - x0, cch = y1 - y0;
        if (ccw < 60 || cch < 60) continue;
        const cell = cropRGBA(data, w, h, x0, y0, ccw, cch);
        const t = decodeImageData(cell, ccw, cch);
        if (t && !seen.has(t)) { seen.add(t); out.push(t); hits++; }
      }
      return hits;
    };
    // ① 格尺寸探测：每个 g 试首格（原尺寸 + 拉伸直解，~几十 ms）
    for (let gi = 0; gi < GRID_G.length; gi++) {
      const g = GRID_G[gi];
      const cw = Math.floor(w / g), ch = Math.floor(h / g);
      if (cw < 80 || ch < 80) continue;
      const inset = Math.round(Math.min(cw, ch) * GRID_INSET);
      const x0 = inset, y0 = inset, ccw = cw - inset * 2, cch = ch - inset * 2;
      if (ccw < 60 || cch < 60) continue;
      const cell = cropRGBA(data, w, h, x0, y0, ccw, cch);
      const copy = new Uint8ClampedArray(cell);
      enhance(copy, ccw, cch);
      if (decodeAt(copy, ccw, cch, "attemptBoth")) {
        runGrid(g);
        if (out.length >= 2) return out;             // 探测命中且多帧 → 拼屏布局确定
      }
    }
    // ② 兜底：探测全败（疑难照片）→ 逐 g 全格（原 v2.7 行为）
    for (let gi = 0; gi < GRID_G.length; gi++) {
      if (runGrid(GRID_G[gi]) >= 2) break;
    }
    return out;
  }
  /**
   * 多码解码（R40）：整图单码快路径（原 decodeImageData）+ 网格批解码，合并去重。
   * 单码图：返回 [该帧]（行为与旧管线一致）；拼屏图：一图多帧。
   */
  function decodeImageDataMulti(data, w, h) {
    const out = [], seen = new Set();
    const single = decodeImageData(data, w, h);
    if (single) { seen.add(single); out.push(single); }
    const grids = decodeImageDataGrids(data, w, h);
    for (const t of grids) if (!seen.has(t)) { seen.add(t); out.push(t); }
    return out;
  }

  return {
    SCALES: SCALES,
    areaDownscale: areaDownscale,
    bilinearUpscale: bilinearUpscale,
    enhance: enhance,
    decodeAt: decodeAt,
    decodeImageData: decodeImageData,
    decodeImageDataGrids: decodeImageDataGrids,
    decodeImageDataMulti: decodeImageDataMulti,
    cropRGBA: cropRGBA,
  };
});
