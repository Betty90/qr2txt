/*!
 * qr2txt 生成端核心 —— 分帧编排 + QR 编码 + 画布渲染。
 * 依赖（全局，加载顺序：pako → qrcode-generator → protocol.js → 本文件）：
 *   QR2TXT  —— src/protocol.js（协议 v1）
 *   qrcode  —— vendor/qrcode-generator.js（kazuhikoarase, MIT）
 * UMD：浏览器全局 QRGEN / CommonJS module.exports。
 * generator.template.html 与 tests/e2e.test.mjs 共用本实现（单一事实源）。
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
  root.QRGEN = mod;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  let inited = false;

  function rootQrcode() {
    const q = (typeof qrcode !== "undefined") ? qrcode
      : (typeof globalThis !== "undefined" && globalThis.qrcode);
    if (!q) throw new Error("qrcode-generator 未加载");
    return q;
  }
  function rootProtocol() {
    const p = (typeof QR2TXT !== "undefined") ? QR2TXT
      : (typeof globalThis !== "undefined" && globalThis.QR2TXT);
    if (!p) throw new Error("protocol.js (QR2TXT) 未加载");
    return p;
  }
  function init() {   // 一次性：默认 stringToBytes 按 charCode 截断，中文必须切 UTF-8 版
    if (inited) return;
    rootQrcode().stringToBytes = rootQrcode().stringToBytesFuncs["UTF-8"];
    inited = true;
  }

  /** 从 v1 递增试到 maxVersion，返回 {qr, version}；全部溢出则抛错。 */
  function makeQR(text, maxVersion) {
    init();
    const q = rootQrcode();
    for (let t = 1; t <= maxVersion; t++) {
      try {
        const qr = q(t, "L");          // ECC L：容量优先（R4/spec §2）
        qr.addData(text, "Byte");
        qr.make();
        return { qr: qr, version: t };
      } catch (e) { /* "code length overflow" → 试下一版本 */ }
    }
    throw new Error("帧内容超出 QR v" + maxVersion + " 容量");
  }

  /**
   * R4 自适应分片：协议分帧 → 逐帧 QR 编码；任一帧超 maxVersion 则 chunk 减半重切。
   * 返回 {frames, n, gc, chunk, qrs, versions, maxVersion}。
   * 协议层错误（ErrEmptyText/ErrTooMany 等）直接向上抛，不触发重切。
   */
  function buildFrames(text, opts) {
    opts = opts || {};
    const maxVersion = opts.maxVersion || 25;
    const protocol = rootProtocol();
    let chunk = opts.chunk || 800;
    let F = protocol.frame(text, { chunk: chunk });
    for (;;) {
      try {
        const made = F.frames.map(s => makeQR(s, maxVersion));
        return Object.assign({}, F, {
          qrs: made.map(m => m.qr),
          versions: made.map(m => m.version),
          maxVersion: maxVersion,
        });
      } catch (e) {
        if (chunk <= 50) throw new Error("分片过密：文本无法在 v" + maxVersion + " 内编码");
        chunk = Math.floor(chunk / 2);
        F = protocol.frame(text, { chunk: chunk });
      }
    }
  }

  /**
   * v2 加密分帧（异步，spec §9）：frameSecure + 自适应分片，语义同 buildFrames。
   * 返回 {frames(v=2), n, gc, chunk, v:2, qrs, versions, maxVersion}。
   */
  async function buildFramesSecure(text, opts) {
    opts = opts || {};
    const maxVersion = opts.maxVersion || 25;
    const protocol = rootProtocol();
    let chunk = opts.chunk || 800;
    let F = await protocol.frameSecure(text, { chunk: chunk, password: opts.password });
    for (;;) {
      try {
        const made = F.frames.map(s => makeQR(s, maxVersion));
        return Object.assign({}, F, {
          qrs: made.map(m => m.qr),
          versions: made.map(m => m.version),
          maxVersion: maxVersion,
        });
      } catch (e) {
        if (chunk <= 50) throw new Error("分片过密：文本无法在 v" + maxVersion + " 内编码");
        chunk = Math.floor(chunk / 2);
        F = await protocol.frameSecure(text, { chunk: chunk, password: opts.password });
      }
    }
  }

  /**
   * v3 文件分帧（spec §10）：frameFile + 自适应分片，语义同 buildFrames。
   * 返回 {frames(v=3), n, gc, chunk, v:3, name, size, fgc, qrs, versions, maxVersion}。
   */
  function buildFramesFile(bytes, opts) {
    opts = opts || {};
    const maxVersion = opts.maxVersion || 25;
    const protocol = rootProtocol();
    let chunk = opts.chunk || 800;
    let F = protocol.frameFile(bytes, { chunk: chunk, name: opts.name, mime: opts.mime });
    for (;;) {
      try {
        const made = F.frames.map(s => makeQR(s, maxVersion));
        return Object.assign({}, F, {
          qrs: made.map(m => m.qr),
          versions: made.map(m => m.version),
          maxVersion: maxVersion,
        });
      } catch (e) {
        if (chunk <= 50) throw new Error("分片过密：文件无法在 v" + maxVersion + " 内编码");
        chunk = Math.floor(chunk / 2);
        F = protocol.frameFile(bytes, { chunk: chunk, name: opts.name, mime: opts.mime });
      }
    }
  }

  /** v4 加密文件分帧（异步，spec §10）。语义同 buildFramesSecure。 */
  async function buildFramesFileSecure(bytes, opts) {
    opts = opts || {};
    const maxVersion = opts.maxVersion || 25;
    const protocol = rootProtocol();
    let chunk = opts.chunk || 800;
    let F = await protocol.frameFileSecure(bytes,
      { chunk: chunk, name: opts.name, mime: opts.mime, password: opts.password });
    for (;;) {
      try {
        const made = F.frames.map(s => makeQR(s, maxVersion));
        return Object.assign({}, F, {
          qrs: made.map(m => m.qr),
          versions: made.map(m => m.version),
          maxVersion: maxVersion,
        });
      } catch (e) {
        if (chunk <= 50) throw new Error("分片过密：文件无法在 v" + maxVersion + " 内编码");
        chunk = Math.floor(chunk / 2);
        F = await protocol.frameFileSecure(bytes,
          { chunk: chunk, name: opts.name, mime: opts.mime, password: opts.password });
      }
    }
  }

  /** QR 矩阵渲染到 canvas；border 为静区模块数（QR 规范 ≥4）。 */
  function drawQR(qr, canvas, scale, border) {
    const n = qr.getModuleCount();
    scale = scale || 6;
    border = border === undefined ? 4 : border;
    canvas.width = canvas.height = (n + border * 2) * scale;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#000000";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
      if (qr.isDark(r, c))
        ctx.fillRect((border + r) * scale, (border + c) * scale, scale, scale);
  }

  /**
   * 等大渲染（R26）：把任意版本的 QR 铺满固定边长 targetSize（模块按 k=targetSize/(n+2*border)
   * 比例缩放，整数像素块无抗锯齿）。返回纯 RGBA（bun/node 可测）。
   */
  function renderFit(qr, targetSize, border) {
    border = border === undefined ? 4 : border;
    const n = qr.getModuleCount();
    const k = targetSize / (n + border * 2);
    const data = new Uint8ClampedArray(targetSize * targetSize * 4);
    data.fill(255);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c)) continue;
      const x0 = Math.round((border + r) * k), x1 = Math.round((border + r + 1) * k);
      const y0 = Math.round((border + c) * k), y1 = Math.round((border + c + 1) * k);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const o = (y * targetSize + x) * 4;
        data[o] = data[o + 1] = data[o + 2] = 0;
      }
    }
    return { data: data, size: targetSize };
  }

  /** 等大渲染到 canvas（与 renderFit 同一套整数块数学）。 */
  function drawQRFit(qr, canvas, targetSize, border) {
    border = border === undefined ? 4 : border;
    const n = qr.getModuleCount();
    const k = targetSize / (n + border * 2);
    canvas.width = canvas.height = targetSize;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.fillStyle = "#000000";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c)) continue;
      const x = Math.round((border + r) * k);
      const y = Math.round((border + c) * k);
      const w = Math.round((border + r + 1) * k) - x;
      const h = Math.round((border + c + 1) * k) - y;
      ctx.fillRect(x, y, w, h);
    }
  }

  /** 一批帧的等大显示边长（最大帧的自然边长，scale = 每模块像素）。 */
  function fitSize(qrs, scale, border) {
    border = border === undefined ? 4 : border;
    let maxN = 0;
    for (const qr of qrs) maxN = Math.max(maxN, qr.getModuleCount());
    return (maxN + border * 2) * scale;
  }

  /**
   * 拼屏渲染（R39/R41）：K 码（g×g，g=√K）铺进 totalSize×totalSize，每码等比缩小为 1/g。
   * 纯 RGBA（bun/node 可测）；highlight 为格序号（0 起始）时画红框（跳转定位用）。
   */
  function renderGrid(qrs, totalSize, K, highlight) {
    const g = Math.max(1, Math.round(Math.sqrt(K)));
    const cell = Math.floor(totalSize / g);
    const data = new Uint8ClampedArray(totalSize * totalSize * 4);
    data.fill(255);
    const border = 4;
    const cnt = Math.min(qrs.length, K);
    for (let idx = 0; idx < cnt; idx++) {
      const qr = qrs[idx];
      const n = qr.getModuleCount();
      const gap = Math.max(3, Math.round(cell * 0.03));
      const k = (cell - gap * 2) / (n + border * 2);
      const ox = (idx % g) * cell + gap, oy = Math.floor(idx / g) * cell + gap;
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        if (!qr.isDark(r, c)) continue;
        const x0 = ox + Math.round((border + r) * k), x1 = ox + Math.round((border + r + 1) * k);
        const y0 = oy + Math.round((border + c) * k), y1 = oy + Math.round((border + c + 1) * k);
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const o = (y * totalSize + x) * 4;
          data[o] = data[o + 1] = data[o + 2] = 0;
        }
      }
    }
    if (typeof highlight === "number" && highlight >= 0 && highlight < cnt) {   // R39：跳转高亮
      const bw = Math.max(4, Math.round(cell * 0.035));
      const gx = (highlight % g) * cell, gy = Math.floor(highlight / g) * cell;
      const red = function (x, y) {
        if (x < 0 || y < 0 || x >= totalSize || y >= totalSize) return;
        const o = (y * totalSize + x) * 4;
        data[o] = 220; data[o + 1] = 30; data[o + 2] = 30;
      };
      for (let y = gy; y < gy + cell; y++) for (let t = 0; t < bw; t++) { red(gx + t, y); red(gx + cell - 1 - t, y); }
      for (let x = gx; x < gx + cell; x++) for (let t = 0; t < bw; t++) { red(x, gy + t); red(x, gy + cell - 1 - t); }
    }
    return { data: data, size: totalSize };
  }

  /** 拼屏渲染到 canvas（与 renderGrid 同一套数学；putImageData 保证与纯 RGBA 版逐字节一致）。 */
  function drawGrid(qrs, canvas, totalSize, K, highlight) {
    const px = renderGrid(qrs, totalSize, K, highlight);
    canvas.width = canvas.height = totalSize;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(totalSize, totalSize);
    img.data.set(px.data);
    ctx.putImageData(img, 0, 0);
  }

  /**
   * 矩形拼屏渲染（R49，M24）：cols×rows 铺进 W×H（方格 cell=min(W/cols,H/rows)，居中留白）。
   * 手机照片 4:3 / 视频流 16:9 是长方形——矩形网格贴满画幅，比方形网格多收 ~1/3 帧。
   * 纯 RGBA（bun/node 可测）；highlight 为格序号（0 起始，行优先）。
   */
  function renderGridRect(qrs, W, H, cols, rows, highlight) {
    const cell = Math.min(Math.floor(W / cols), Math.floor(H / rows));
    const data = new Uint8ClampedArray(W * H * 4);
    data.fill(255);
    const ox = (W - cell * cols) >> 1, oy = (H - cell * rows) >> 1;
    const border = 4;
    const cnt = Math.min(qrs.length, cols * rows);
    for (let idx = 0; idx < cnt; idx++) {
      const qr = qrs[idx];
      const n = qr.getModuleCount();
      const gap = Math.max(3, Math.round(cell * 0.03));
      const k = (cell - gap * 2) / (n + border * 2);
      const gx = ox + (idx % cols) * cell + gap, gy = oy + Math.floor(idx / cols) * cell + gap;
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        if (!qr.isDark(r, c)) continue;
        const x0 = gx + Math.round((border + r) * k), x1 = gx + Math.round((border + r + 1) * k);
        const y0 = gy + Math.round((border + c) * k), y1 = gy + Math.round((border + c + 1) * k);
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const o = (y * W + x) * 4;
          data[o] = data[o + 1] = data[o + 2] = 0;
        }
      }
    }
    if (typeof highlight === "number" && highlight >= 0 && highlight < cnt) {   // R39 同款红框
      const bw = Math.max(4, Math.round(cell * 0.035));
      const rx = ox + (highlight % cols) * cell, ry = oy + Math.floor(highlight / cols) * cell;
      const red = function (x, y) {
        if (x < 0 || y < 0 || x >= W || y >= H) return;
        const o = (y * W + x) * 4;
        data[o] = 220; data[o + 1] = 30; data[o + 2] = 30;
      };
      for (let y = ry; y < ry + cell; y++) for (let t = 0; t < bw; t++) { red(rx + t, y); red(rx + cell - 1 - t, y); }
      for (let x = rx; x < rx + cell; x++) for (let t = 0; t < bw; t++) { red(x, ry + t); red(x, ry + cell - 1 - t); }
    }
    return { data: data, width: W, height: H, cell: cell };
  }

  /** 矩形拼屏渲染到 canvas（与 renderGridRect 同一套数学）。 */
  function drawGridRect(qrs, canvas, W, H, cols, rows, highlight) {
    const px = renderGridRect(qrs, W, H, cols, rows, highlight);
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(W, H);
    img.data.set(px.data);
    ctx.putImageData(img, 0, 0);
  }

  return { init: init, makeQR: makeQR, buildFrames: buildFrames,
           buildFramesSecure: buildFramesSecure,
           buildFramesFile: buildFramesFile, buildFramesFileSecure: buildFramesFileSecure,
           drawQR: drawQR,
           renderFit: renderFit, drawQRFit: drawQRFit, fitSize: fitSize,
           renderGrid: renderGrid, drawGrid: drawGrid,
           renderGridRect: renderGridRect, drawGridRect: drawGridRect };
});
