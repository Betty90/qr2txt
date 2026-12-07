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
    for (let s = 0; s < SCALES.length; s++) {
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
    return null;
  }

  return {
    SCALES: SCALES,
    areaDownscale: areaDownscale,
    enhance: enhance,
    decodeAt: decodeAt,
    decodeImageData: decodeImageData,
  };
});
