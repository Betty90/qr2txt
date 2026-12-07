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

  // ---------- 分帧 ----------
  function frame(text, opts) {
    if (typeof text !== "string" || text.length === 0)
      throw err(E.ErrEmptyText, "文本为空");
    let chunk = opts && opts.chunk ? opts.chunk : 800;
    if (!Number.isInteger(chunk) || chunk < 1)
      throw err(E.ErrFrameFormat, "chunk 必须为正整数");
    const comp = (_deflate || defaultDeflate)(new TextEncoder().encode(text));
    // R29 传输级零填充：comp → n×chunk，全部帧 d 等长（zlib 流自带结束标记，接收端 inflate 忽略尾零）
    const n0 = Math.max(1, Math.ceil(comp.length / chunk));
    let stream = comp;
    if (n0 * chunk > comp.length) {
      stream = new Uint8Array(n0 * chunk);
      stream.set(comp);                               // 尾部保持 0x00
    }
    const gc = hex8(crc32(stream));                   // R30：gc = 填充后传输流的 CRC（未填充时即 comp）
    const chunks = [];
    for (let i = 0; i < stream.length; i += chunk) chunks.push(stream.subarray(i, i + chunk));
    if (chunks.length > 9999) throw err(E.ErrTooMany, "超过最大帧数 9999");
    const frames = chunks.map((c, i) =>
      JSON.stringify({ v: 1, i: i, n: chunks.length, gc: gc, d: b64enc(c) }));
    return { frames: frames, n: chunks.length, gc: gc, chunk: chunk, v: 1 };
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
    const n0 = Math.max(1, Math.ceil((comp.length + 16) / chunk));
    let stream = comp;
    const target = n0 * chunk - 16;                   // 明文目标长度
    if (target > comp.length) {
      stream = new Uint8Array(target);
      stream.set(comp);                               // 尾部保持 0x00
    }
    const salt = cryptoRandom(16);
    const iv = cryptoRandom(12);
    const key = await deriveKey(password, salt, ITER);
    const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: iv }, key, stream));
    const gc = hex8(crc32(stream));                   // R30：gc = 填充后明文的 CRC（spec §9.3）
    const es = b64enc(salt), ev = b64enc(iv);
    const chunks = [];
    for (let i = 0; i < ct.length; i += chunk) chunks.push(ct.subarray(i, i + chunk));
    if (chunks.length > 9999) throw err(E.ErrTooMany, "超过最大帧数 9999");
    const frames = chunks.map((c, i) =>
      JSON.stringify({ v: 2, i: i, n: chunks.length, gc: gc, d: b64enc(c), es: es, ev: ev, ek: ITER }));
    return { frames: frames, n: chunks.length, gc: gc, chunk: chunk, v: 2 };
  }

  function decodeFrame(s) {
    let f;
    try { f = JSON.parse(s); }
    catch (e) { throw err(E.ErrFrameFormat, "帧不是合法 JSON"); }
    const bad = () => err(E.ErrFrameFormat, "帧字段非法或越界");
    if (!f || typeof f !== "object") throw bad();
    if (f.v !== 1 && f.v !== 2)
      throw err(E.ErrVersion, "协议版本不匹配（支持 v=1、2，收到 v=" + f.v + "）");
    if (!Number.isInteger(f.i) || !Number.isInteger(f.n) ||
        f.i < 0 || f.n < 1 || f.i >= f.n || f.n > 9999 ||
        typeof f.gc !== "string" || !/^[0-9a-f]{8}$/.test(f.gc) ||
        typeof f.d !== "string") throw bad();
    if (f.v === 2) {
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
            (f.v === 2 && (f.es !== this.es || f.ev !== this.ev || f.ek !== this.ek))))
        throw err(E.ErrFrameFormat, "帧组不一致（v/n/gc/加密参数与已收帧不同），疑似混入不同批次");
      this.n = f.n; this.gc = f.gc; this.v = f.v;
      if (f.v === 2) { this.es = f.es; this.ev = f.ev; this.ek = f.ek; }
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

    /** v1 同步合并（对 v2 批次返回 ErrEncrypted）。 */
    merge() {
      if (this.n === null || this.map.size !== this.n)
        return err(E.ErrIncomplete, "未收齐全部帧",
                   { missing: this.n !== null ? this._missing() : [] });
      if (this.v === 2)
        return err(E.ErrEncrypted, "该批次为加密帧（v2），请使用 mergeSecure(密码)");
      const comp = this._concatParts();
      if (comp.code) return comp;                       // ErrBase64 透传
      let bytes;
      try { bytes = (_inflate || defaultInflate)(comp); }
      catch (e) { return err(E.ErrCorrupt, "解压失败：帧内容可能损坏"); }
      let text;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch (e) { return err(E.ErrCorrupt, "UTF-8 解码失败：帧内容损坏"); }
      if (hex8(crc32(comp)) !== this.gc)
        return err(E.ErrChecksum, "校验和不符：可能有帧内容识别错误");
      return { ok: true, text: text };
    }

    /** v2 异步合并（对 v1 批次返回 ErrEncrypted）。 */
    async mergeSecure(password) {
      if (this.n === null || this.map.size !== this.n)
        return err(E.ErrIncomplete, "未收齐全部帧",
                   { missing: this.n !== null ? this._missing() : [] });
      if (this.v !== 2)
        return err(E.ErrEncrypted, "该批次为明文帧（v1），请使用 merge()");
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
      let text;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch (e) { return err(E.ErrCorrupt, "UTF-8 解码失败：帧内容损坏"); }
      return { ok: true, text: text };
    }
  }

  return {
    E: E, configure: configure,
    frame: frame, frameSecure: frameSecure, decodeFrame: decodeFrame,
    Collector: Collector, mergeSupported: [1, 2],
    crc32: crc32, hex8: hex8, b64enc: b64enc, b64dec: b64dec,
  };
});
