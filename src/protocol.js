/*!
 * qr2txt 分帧协议 v1/v2 —— specs/protocol.md 的唯一实现。
 * UMD：浏览器全局 QR2TXT / CommonJS module.exports。
 *
 * v1：text →UTF-8→ zlib(RFC1950, level 9) → 按 chunk 切片 → 每片独立 base64
 *     → 帧 JSON {"v":1,"i","n","gc","d"}；收集端按 i 入 Map（幂等/乱序容忍），
 *     收齐后拼接 → inflate → UTF-8 → CRC32 比对 gc。（同步 API）
 * v2：在 comp 外加 AES-256-GCM（PBKDF2-HMAC-SHA256 口令派生密钥），
 *     帧 JSON {"v":2, …,"es","ev","ek"}。（异步 API：frameSecure / mergeSecure）
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
  root.QR2TXT = mod;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const E = {
    ErrEmptyText: "ErrEmptyText",
    ErrTooMany: "ErrTooMany",
    ErrFrameFormat: "ErrFrameFormat",
    ErrVersion: "ErrVersion",
    ErrIncomplete: "ErrIncomplete",
    ErrBase64: "ErrBase64",
    ErrCorrupt: "ErrCorrupt",
    ErrChecksum: "ErrChecksum",
    ErrCrypto: "ErrCrypto",
    ErrPassword: "ErrPassword",
    ErrEncrypted: "ErrEncrypted",
  };
  const err = (code, message, extra) =>
    Object.assign({ ok: false, code: code, message: message }, extra || {});

  const ITER = 200000;   // PBKDF2 迭代（spec §9.4）

  // ---------- CRC-32 (ISO-HDLC, 与 Python zlib.crc32 一致) ----------
  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let k = 0; k < 8; k++)
        crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  const hex8 = n => (n >>> 0).toString(16).padStart(8, "0");

  // ---------- 严格 base64（A-Za-z0-9+/ 与规范 padding） ----------
  const B64A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function b64enc(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out.push(B64A[b0 >> 2], B64A[((b0 & 3) << 4) | (b1 >> 4)]);
      out.push(i + 1 < bytes.length ? B64A[((b1 & 15) << 2) | (b2 >> 6)] : "=");
      out.push(i + 2 < bytes.length ? B64A[b2 & 63] : "=");
    }
    return out.join("");
  }
  function b64dec(s) {
    if (s.length === 0 || s.length % 4 !== 0)
      throw err(E.ErrBase64, "base64 长度非法");
    const out = [];
    for (let i = 0; i < s.length; i += 4) {
      const last = i + 4 === s.length;
      let pad = 0;
      const v = [];
      for (let k = 0; k < 4; k++) {
        const c = s[i + k];
        if (c === "=") {
          // "=" 只能出现在末组的第 3/4 位，且其后不得再出现数据字符
          if (!last || k < 2) throw err(E.ErrBase64, "padding 位置非法");
          pad++; v.push(0);
        } else {
          const x = B64A.indexOf(c);
          if (x < 0 || pad > 0) throw err(E.ErrBase64, "base64 含非法字符");
          v.push(x);
        }
      }
      const n = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
      out.push((n >> 16) & 0xFF);
      if (pad < 2) out.push((n >> 8) & 0xFF);
      if (pad < 1) out.push(n & 0xFF);
    }
    return new Uint8Array(out);
  }

  // ---------- zlib 注入（缺省用全局 pako） ----------
  let _deflate = null, _inflate = null;
  function configure(opt) {
    if (opt) {
      if (opt.deflate) _deflate = opt.deflate;
      if (opt.inflate) _inflate = opt.inflate;
    }
  }
  function rootPako() {
    const p = (typeof pako !== "undefined") ? pako
      : (typeof globalThis !== "undefined" && globalThis.pako);
    if (!p) throw err(E.ErrCorrupt, "未注入 zlib 且未找到全局 pako");
    return p;
  }
  const defaultDeflate = u8 => new Uint8Array(rootPako().deflate(u8, { level: 9 }));
  const defaultInflate = u8 => new Uint8Array(rootPako().inflate(u8));

  // ---------- WebCrypto（v2） ----------
  function subtle() {
    const c = (typeof crypto !== "undefined") ? crypto
      : (typeof globalThis !== "undefined" ? globalThis.crypto : null);
    if (!c || !c.subtle)
      throw err(E.ErrCrypto, "当前环境无 WebCrypto（浏览器需安全上下文；node/bun 需较新版本）");
    return c.subtle;
  }
  function cryptoRandom(n) {
    const c = (typeof crypto !== "undefined") ? crypto
      : (typeof globalThis !== "undefined" ? globalThis.crypto : null);
    if (!c || !c.getRandomValues)
      throw err(E.ErrCrypto, "当前环境无 crypto.getRandomValues");
    return c.getRandomValues(new Uint8Array(n));
  }
  async function deriveKey(password, salt, iterations) {
    const pw = new TextEncoder().encode(password);   // 口令不规范化（spec §9.4）
    const base = await subtle().importKey("raw", pw, { name: "PBKDF2" }, false, ["deriveKey"]);
    return subtle().deriveKey(
      { name: "PBKDF2", salt: salt, iterations: iterations, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  // ---------- 打包与文件公共件（spec §2/§10） ----------
  /** comp 零填充至 target 长度（target ≥ comp.length；相等则原样返回）。 */
  function padTo(comp, target) {
    if (target === comp.length) return comp;
    const s = new Uint8Array(target);
    s.set(comp);                                      // 尾部保持 0x00
    return s;
  }
  /**
   * 传输流打包（R29/R30 唯一实现）：零填充至 chunk 整数倍 → 等长切片 → 帧 JSON。
   * v3/v4 与 v1/v2 共用，保证全批 d 等长、同一 QR 版本（I9/I10）语义处处一致。
   */
  function packStream(comp, chunk, v, extra, gcVal) {
    const n0 = Math.max(1, Math.ceil(comp.length / chunk));
    const stream = padTo(comp, n0 * chunk);
    const gc = gcVal || hex8(crc32(stream));         // R30；v2/v4 传入明文 CRC（spec §9.3/§10）
    const chunks = [];
    for (let i = 0; i < stream.length; i += chunk) chunks.push(stream.subarray(i, i + chunk));
    if (chunks.length > 9999) throw err(E.ErrTooMany, "超过最大帧数 9999");
    const frames = chunks.map((c, i) => JSON.stringify(Object.assign(
      { v: v, i: i, n: chunks.length, gc: gc, d: b64enc(c) }, extra || {})));
    return { frames: frames, n: chunks.length, gc: gc, chunk: chunk, v: v };
  }
  /** 文件名规范化（spec §10.2）：取 basename、去控制字符，UTF-8 长度 1–200 字节。 */
  function normalizeName(raw) {
    if (typeof raw !== "string" || raw.length === 0)
      throw err(E.ErrFrameFormat, "文件名不能为空");
    let s = raw.replace(/[\\\/:]+/g, "/").split("/").pop().trim();
    s = s.replace(/[\x00-\x1f\x7f]/g, "_");
    const blen = new TextEncoder().encode(s).length;
    if (blen === 0 || blen > 200)
      throw err(E.ErrFrameFormat, "文件名长度非法（UTF-8 须 1–200 字节）");
    return s;
  }
  const EXT_MIME = {
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    zip: "application/zip", pdf: "application/pdf", txt: "text/plain", csv: "text/csv",
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    mp3: "audio/mpeg", mp4: "video/mp4",
  };
  function mimeOf(name) {
    const m = /\.([a-z0-9]+)$/i.exec(name);
    return (m && EXT_MIME[m[1].toLowerCase()]) || "application/octet-stream";
  }
  /** v3：manifest + 文件字节 → 复合流 → 既有打包管线（spec §10.1，帧格式不变）。 */
  function frameFile(bytes, opts) {
    const chunk = opts.chunk ? opts.chunk : 800;
    if (!Number.isInteger(chunk) || chunk < 1)
      throw err(E.ErrFrameFormat, "chunk 必须为正整数");
    if (!(bytes instanceof Uint8Array) || bytes.length === 0)
      throw err(E.ErrFrameFormat, "文件字节须为非空 Uint8Array");
    const name = normalizeName(opts.name);
    const comp = (_deflate || defaultDeflate)(compositeOf(bytes, name, opts.mime));
    const F = packStream(comp, chunk, 3, null);
    F.name = name; F.size = bytes.length; F.fgc = hex8(crc32(bytes));
    return F;
  }
  /** v4：复合流整体加密（文件名一并保密，spec §10.1）。 */
  async function frameFileSecure(bytes, opts) {
    opts = opts || {};
    const chunk = opts.chunk ? opts.chunk : 800;
    if (!Number.isInteger(chunk) || chunk < 1)
      throw err(E.ErrFrameFormat, "chunk 必须为正整数");
    if (!(bytes instanceof Uint8Array) || bytes.length === 0)
      throw err(E.ErrFrameFormat, "文件字节须为非空 Uint8Array");
    const password = opts.password;
    if (typeof password !== "string" || password.length === 0)
      throw err(E.ErrFrameFormat, "加密口令必须是非空字符串");
    const name = normalizeName(opts.name);
    const comp = (_deflate || defaultDeflate)(compositeOf(bytes, name, opts.mime));
    const target = Math.max(1, Math.ceil((comp.length + 16) / chunk)) * chunk - 16;
    const stream = padTo(comp, target);
    const salt = cryptoRandom(16);
    const iv = cryptoRandom(12);
    const key = await deriveKey(password, salt, ITER);
    const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: iv }, key, stream));
    const gc = hex8(crc32(stream));                   // R30：gc = 填充后明文的 CRC
    const F = packStream(ct, chunk, 4, { es: b64enc(salt), ev: b64enc(iv), ek: ITER }, gc);
    F.name = name; F.size = bytes.length; F.fgc = hex8(crc32(bytes));
    return F;
  }
  /** 复合流 = [u32 BE: manifestLen][manifest JSON UTF-8][file bytes]（spec §10.1）。 */
  function compositeOf(bytes, name, mime) {
    const m = { t: "file", name: name, size: bytes.length, fgc: hex8(crc32(bytes)) };
    if (typeof mime === "string" && mime) m.mime = mime;
    const mb = new TextEncoder().encode(JSON.stringify(m));
    const out = new Uint8Array(4 + mb.length + bytes.length);
    out[0] = (mb.length >>> 24) & 0xff; out[1] = (mb.length >>> 16) & 0xff;
    out[2] = (mb.length >>> 8) & 0xff; out[3] = mb.length & 0xff;
    out.set(mb, 4);
    out.set(bytes, 4 + mb.length);
    return out;
  }
  // ---------- 分帧 ----------
  function frame(text, opts) {
    if (typeof text !== "string" || text.length === 0)
      throw err(E.ErrEmptyText, "文本为空");
    let chunk = opts && opts.chunk ? opts.chunk : 800;
    if (!Number.isInteger(chunk) || chunk < 1)
      throw err(E.ErrFrameFormat, "chunk 必须为正整数");
    const comp = (_deflate || defaultDeflate)(new TextEncoder().encode(text));
    return packStream(comp, chunk, 1, null);          // R29 零填充在 packStream 内统一实现
  }

  /** v2：comp → AES-GCM → ct → 分帧（异步）。 */
  async function frameSecure(text, opts) {
    if (typeof text !== "string" || text.length === 0)
      throw err(E.ErrEmptyText, "文本为空");
    opts = opts || {};
    const password = opts.password;
    if (typeof password !== "string" || password.length === 0)
      throw err(E.ErrFrameFormat, "加密口令必须是非空字符串");
    let chunk = opts.chunk ? opts.chunk : 800;
    if (!Number.isInteger(chunk) || chunk < 1)
      throw err(E.ErrFrameFormat, "chunk 必须为正整数");
    const comp = (_deflate || defaultDeflate)(new TextEncoder().encode(text));
    // R29：加密前零填充——使 ct（= 明文 + 16B GCM tag）恰为 chunk 整数倍 → 全部帧 d 等长
    const target = Math.max(1, Math.ceil((comp.length + 16) / chunk)) * chunk - 16;
    const stream = padTo(comp, target);               // 明文目标长度（尾部 0x00）
    const salt = cryptoRandom(16);
    const iv = cryptoRandom(12);
    const key = await deriveKey(password, salt, ITER);
    const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: iv }, key, stream));
    const gc = hex8(crc32(stream));                   // R30：gc = 填充后明文的 CRC（spec §9.3）
    return packStream(ct, chunk, 2, { es: b64enc(salt), ev: b64enc(iv), ek: ITER }, gc);
  }

  function decodeFrame(s) {
    let f;
    try { f = JSON.parse(s); }
    catch (e) { throw err(E.ErrFrameFormat, "帧不是合法 JSON"); }
    const bad = () => err(E.ErrFrameFormat, "帧字段非法或越界");
    if (!f || typeof f !== "object") throw bad();
    if (f.v !== 1 && f.v !== 2 && f.v !== 3 && f.v !== 4)
      throw err(E.ErrVersion, "协议版本不匹配（支持 v=1–4，收到 v=" + f.v + "）");
    if (!Number.isInteger(f.i) || !Number.isInteger(f.n) ||
        f.i < 0 || f.n < 1 || f.i >= f.n || f.n > 9999 ||
        typeof f.gc !== "string" || !/^[0-9a-f]{8}$/.test(f.gc) ||
        typeof f.d !== "string") throw bad();
    if (f.v === 2 || f.v === 4) {
      // es/ev 此处仅做类型校验；字节长度在 mergeSecure 中严格校验（spec §9.7 精神：先结构后语义）
      if (typeof f.es !== "string" || typeof f.ev !== "string" ||
          !Number.isInteger(f.ek) || f.ek < 10000 || f.ek > 5000000) throw bad();
    }
    return f;
  }

  // ---------- 收集器（v1/v2 通用） ----------
  class Collector {
    constructor() {
      this.map = new Map();
      this.n = null;
      this.gc = null;
      this.v = null;
      this.es = null; this.ev = null; this.ek = null;
    }

    add(s) {
      const f = decodeFrame(s);
      if (this.n !== null && (
            f.n !== this.n || f.gc !== this.gc || f.v !== this.v ||
            ((f.v === 2 || f.v === 4) &&
             (f.es !== this.es || f.ev !== this.ev || f.ek !== this.ek))))
        throw err(E.ErrFrameFormat, "帧组不一致（v/n/gc/加密参数与已收帧不同），疑似混入不同批次");
      this.n = f.n; this.gc = f.gc; this.v = f.v;
      if (f.v === 2 || f.v === 4) { this.es = f.es; this.ev = f.ev; this.ek = f.ek; }
      const duplicate = this.map.has(f.i);
      if (!duplicate) this.map.set(f.i, f.d);
      return {
        ok: true, i: f.i, n: f.n, v: f.v, duplicate: duplicate,
        complete: this.map.size === f.n, have: this.map.size, missing: this._missing(),
      };
    }

    state() {
      return { n: this.n, have: this.map.size, v: this.v,
               missing: this.n !== null ? this._missing() : [] };
    }

    _missing() {
      const m = [];
      for (let i = 0; i < this.n; i++) if (!this.map.has(i)) m.push(i);
      return m;
    }

    _concatParts() {
      const parts = [];
      for (let i = 0; i < this.n; i++) {
        try { parts.push(b64dec(this.map.get(i))); }
        catch (e) { return err(E.ErrBase64, "第 " + i + " 帧不是合法 base64", { frame: i }); }
      }
      const buf = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let off = 0;
      for (const p of parts) { buf.set(p, off); off += p.length; }
      return buf;
    }

    /** v1/v3 同步合并（v2/v4 加密批次返回 ErrEncrypted）。 */
    merge() {
      if (this.n === null || this.map.size !== this.n)
        return err(E.ErrIncomplete, "未收齐全部帧",
                   { missing: this.n !== null ? this._missing() : [] });
      if (this.v === 2)
        return err(E.ErrEncrypted, "该批次为加密帧（v2），请使用 mergeSecure(密码)");
      if (this.v === 4)
        return err(E.ErrEncrypted, "该批次为加密文件帧（v4），请使用 mergeSecure(密码)");
      const comp = this._concatParts();
      if (comp.code) return comp;                       // ErrBase64 透传
      if (hex8(crc32(comp)) !== this.gc)
        return err(E.ErrChecksum, "校验和不符：可能有帧内容识别错误");
      let bytes;
      try { bytes = (_inflate || defaultInflate)(comp); }
      catch (e) { return err(E.ErrCorrupt, "解压失败：帧内容可能损坏"); }
      if (this.v === 3) return this._parseComposite(bytes);   // spec §10.1
      let text;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch (e) { return err(E.ErrCorrupt, "UTF-8 解码失败：帧内容损坏"); }
      return { ok: true, kind: "text", text: text };
    }

    /** v2/v4 异步合并（v1/v3 明文批次返回 ErrEncrypted）。 */
    async mergeSecure(password) {
      if (this.n === null || this.map.size !== this.n)
        return err(E.ErrIncomplete, "未收齐全部帧",
                   { missing: this.n !== null ? this._missing() : [] });
      if (this.v === 1)
        return err(E.ErrEncrypted, "该批次为明文帧（v1），请使用 merge()");
      if (this.v === 3)
        return err(E.ErrEncrypted, "该批次为明文文件帧（v3），请使用 merge()");
      if (typeof password !== "string" || password.length === 0)
        return err(E.ErrFrameFormat, "口令不能为空");
      const ct = this._concatParts();
      if (ct.code) return ct;
      let salt, iv;
      try { salt = b64dec(this.es); iv = b64dec(this.ev); }
      catch (e) { return err(E.ErrFrameFormat, "帧加密参数（es/ev）不是合法 base64"); }
      if (salt.length !== 16 || iv.length !== 12)
        return err(E.ErrFrameFormat, "盐/IV 长度非法（应为 16/12 字节）");
      let comp;
      try {
        const key = await deriveKey(password, salt, this.ek);
        comp = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: iv }, key, ct));
      } catch (e) {
        return err(E.ErrPassword, "解密失败：口令错误或密文损坏");
      }
      if (hex8(crc32(comp)) !== this.gc)
        return err(E.ErrChecksum, "校验和不符：解密后的数据损坏");
      let bytes;
      try { bytes = (_inflate || defaultInflate)(comp); }
      catch (e) { return err(E.ErrCorrupt, "解压失败：帧内容可能损坏"); }
      if (this.v === 4) return this._parseComposite(bytes);   // spec §10.1
      let text;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch (e) { return err(E.ErrCorrupt, "UTF-8 解码失败：帧内容损坏"); }
      return { ok: true, kind: "text", text: text };
    }

    /** 复合流解析（spec §10.1/§10.2）：manifest 校验 + fgc 文件级 CRC。 */
    _parseComposite(bytes) {
      if (bytes.length < 6) return err(E.ErrCorrupt, "复合流过短：文件内容损坏");
      const mlen = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
      if (mlen < 2 || mlen > 4096 || 4 + mlen > bytes.length)
        return err(E.ErrCorrupt, "manifest 长度非法：文件内容损坏");
      let m;
      try { m = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(4, 4 + mlen))); }
      catch (e) { return err(E.ErrCorrupt, "manifest 解析失败：文件内容损坏"); }
      if (!m || typeof m !== "object" || m.t !== "file" || typeof m.name !== "string" ||
          m.name.length === 0 || !Number.isInteger(m.size) || m.size < 0 ||
          !/^[0-9a-f]{8}$/.test(String(m.fgc)))
        return err(E.ErrCorrupt, "manifest 字段非法：文件内容损坏");
      const file = bytes.subarray(4 + mlen);
      if (m.size !== file.length) return err(E.ErrCorrupt, "文件大小与 manifest 不符");
      if (hex8(crc32(file)) !== m.fgc)
        return err(E.ErrChecksum, "文件校验和（fgc）不符：文件内容损坏");
      return {
        ok: true, kind: "file",
        file: { name: m.name, mime: (typeof m.mime === "string" && m.mime) ? m.mime : mimeOf(m.name),
                size: m.size, bytes: file },
      };
    }
  }

  return {
    E: E, configure: configure,
    frame: frame, frameSecure: frameSecure, frameFile: frameFile, frameFileSecure: frameFileSecure,
    decodeFrame: decodeFrame,
    Collector: Collector, mergeSupported: [1, 2, 3, 4],
    crc32: crc32, hex8: hex8, b64enc: b64enc, b64dec: b64dec,
  };
});
