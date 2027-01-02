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
  const GRID_G = [3, 2, 4, 5, 6];                   // R40/R44：网格假设（3×3 先试；5/6 为大网格拍照路径，探测失败自然跳过）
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
   * R44：拍照/截图有边距时求网格几何（行列暗像素投影 + 自相关定格距）。
   * ① 投影求暗区包围盒（网格内列暗密度 ≈ 模块密度，背景 ≈0）；
   * ② 静区+缝隙使投影呈周期性"暗峰-白缝"→ 对均值化剖面自相关求格距 p（相位即周期），
   *    g = round(len/p + 0.11)（0.11 = 边缘静区摊薄系数），原点 = 区间居中回推。
   * 满幅图（导出拼屏图）/无网格/非周期 → null → 走原满幅逻辑。
   */
  function gridBounds(data, w, h) {
    if (w * h > 32e6) return null;                       // 超大图防慢（12MP 在内）
    const colDark = new Float64Array(w), rowDark = new Float64Array(h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (data[(row + x) * 4] < 128) { colDark[x]++; rowDark[y]++; }
      }
    }
    function extent(arr, n) {
      let max = 0;
      for (let i = 0; i < n; i++) if (arr[i] > max) max = arr[i];
      if (max < n * 0.06) return null;                   // 峰值太稀：不像网格
      const th = max * 0.3;
      let a = -1, b = -1;
      for (let i = 0; i < n; i++) if (arr[i] >= th) { if (a < 0) a = i; b = i; }
      return a < 0 ? null : [a, b + 1];
    }
    const ex = extent(colDark, w), ey = extent(rowDark, h);
    if (!ex || !ey) return null;
    const gw = ex[1] - ex[0], gh = ey[1] - ey[0];
    if (gw < w * 0.3 || gh < h * 0.3) return null;       // 包围盒过小：当无网格（避免误伤单码图）
    /** 均值化剖面自相关：lag ∈ [len/7, len/1.6]（覆盖 g=2..6 基频）。
     *  周期信号自相关在 p 的**所有整数倍**处都有峰（倍频陷阱）——先找最大峰，
     *  再自大而小试除数 k：若 best/k 的分数 ≥ 0.8×最大分，则取基频 best/k。 */
    function bestLag(arr, a, b) {
      const len = b - a;
      let mean = 0;
      for (let i = a; i < b; i++) mean += arr[i];
      mean /= len;
      const lo = Math.max(2, Math.floor(len / 7)), hi = Math.floor(len / 1.6);
      const scoreAt = function (lag) {
        let s = 0, va = 0, vb = 0;
        for (let i = a; i + lag < b; i++) {
          const u = arr[i] - mean, v = arr[i + lag] - mean;
          s += u * v; va += u * u; vb += v * v;
        }
        return s / (Math.sqrt(va * vb) + 1e-9);
      };
      let bestL = 0, bestS = 0;
      for (let lag = lo; lag <= hi; lag++) {
        const score = scoreAt(lag);
        if (score > bestS) { bestS = score; bestL = lag; }
      }
      for (let k = 6; k >= 2; k--) {                     // 倍频消解：取满足分数的最小基频
        const cand = Math.round(bestL / k);
        if (cand >= lo && scoreAt(cand) >= 0.8 * bestS) { bestL = cand; break; }
      }
      return bestS >= 0.3 ? bestL : 0;                   // 周期性不足 → 非网格
    }
    const px = bestLag(colDark, ex[0], ex[1]), py = bestLag(rowDark, ey[0], ey[1]);
    if (!px || !py || Math.abs(px - py) / Math.max(px, py) > 0.12) return null;
    // 格数按轴独立：尾屏（末屏不满格）暗区非正方形，nx/ny 允许不等；空格解码自然失败
    const nx = Math.round(gw / px + 0.11), ny = Math.round(gh / py + 0.11);
    if (nx < 2 || nx > 8 || ny < 2 || ny > 8) return null;   // R49：矩形拼屏（列数最多 8）
    const ox = Math.round(ex[0] - (nx * px - gw) / 2), oy = Math.round(ey[0] - (ny * py - gh) / 2);
    return { x: Math.max(0, ox), y: Math.max(0, oy), cw: px, ch: py, gx: nx, gy: ny };
  }
  /**
   * 网格批解码（R40 + v2.7 修订 + R44）：
   * ① 网格几何（投影+自相关，拍照有边距时给出原点/格距/g）→ 直接按几何逐格解码；
   * ② 几何失败（满幅导出图/微信压缩图/疑难照片）→ 格尺寸探测（每个 g 只试首格
   *    原尺寸直解，命中即全格；干净拼屏图 <1s）；全败再兜底逐 g 全格。
   * 返回本图解出的全部帧字符串（去重）。
   */
  function decodeImageDataGrids(data, w, h, geoArg) {
    const out = [], seen = new Set();
    const push = function (t) {
      if (t && !seen.has(t)) { seen.add(t); out.push(t); return 1; }
      return 0;
    };
    const geo = geoArg || gridBounds(data, w, h);
    if (geo) {
      const runGeo = function () {
        let hits = 0;
        for (let cy = 0; cy < geo.gy; cy++) for (let cx = 0; cx < geo.gx; cx++) {
          const inset = Math.round(Math.min(geo.cw, geo.ch) * GRID_INSET);
          const x0 = geo.x + cx * geo.cw + inset, y0 = geo.y + cy * geo.ch + inset;
          const ccw = geo.cw - inset * 2, cch = geo.ch - inset * 2;
          if (ccw < 60 || cch < 60) continue;
          const cell = cropRGBA(data, w, h, x0, y0, ccw, cch);
          hits += push(decodeImageData(cell, ccw, cch));
        }
        return hits;
      };
      if (runGeo() >= 2) return out;                  // 几何命中 → 拼屏布局确定
      if (out.length === 0) return out;               // 几何确信但 0 帧：源格 <2.65px/模块（物理不可解），
                                                       // 探测/兜底/全图梯子同救不回（实测 97s 病理路径），早退
      out.length = 0; seen.clear();                   // 几何误判 → 回退旧路径重来
    }
    // ① 格尺寸探测：每个 g 试首格（原尺寸 + 拉伸直解，~几十 ms）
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
        hits += push(decodeImageData(cell, ccw, cch));
      }
      return hits;
    };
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
    // R44：几何先行——网格照片（拍照/截图有边距）跳过昂贵的全图多尺度梯子（实测省 4-8s/张）；
    // 单码图几何必然 null（单个 QR 的投影无周期性）→ 行为与旧管线完全一致。
    const geo = gridBounds(data, w, h);
    if (geo) {
      const grids = decodeImageDataGrids(data, w, h, geo);
      if (grids.length >= 2) return grids;
    }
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
    boxBlur3: boxBlur3,
    cropRGBA: cropRGBA,
    gridBounds: gridBounds,
  };
});
