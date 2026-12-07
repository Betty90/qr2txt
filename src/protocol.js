/*!
 * qr2txt 分帧协议 v1 —— specs/protocol.md 的唯一实现。
 * UMD：浏览器全局 QR2TXT / CommonJS module.exports。
 * 协议：text →(UTF-8)→ zlib(RFC1950, level 9) → 按 chunk 切片 → 每片独立 base64
 *      → 帧 JSON {"v":1,"i":..,"n":..,"gc":..,"d":..}；收集端按 i 入 Map（幂等/乱序容忍），
 *      收齐后逐帧解码拼接 → inflate → UTF-8 → CRC32 比对 gc。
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
  };
  const err = (code, message, extra) =>
    Object.assign({ ok: false, code: code, message: message }, extra || {});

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
      : ((typeof globalThis !== "undefined") && globalThis.pako);
    if (!p) throw err(E.ErrCorrupt, "未注入 zlib 且未找到全局 pako");
    return p;
  }
  const defaultDeflate = u8 => new Uint8Array(rootPako().deflate(u8, { level: 9 }));
  const defaultInflate = u8 => new Uint8Array(rootPako().inflate(u8));

  // ---------- 分帧 ----------
  function frame(text, opts) {
    if (typeof text !== "string" || text.length === 0)
      throw err(E.ErrEmptyText, "文本为空");
    let chunk = opts && opts.chunk ? opts.chunk : 800;
    if (!Number.isInteger(chunk) || chunk < 1)
      throw err(E.ErrFrameFormat, "chunk 必须为正整数");
    const comp = (_deflate || defaultDeflate)(new TextEncoder().encode(text));
    const gc = hex8(crc32(comp));
    const chunks = [];
    for (let i = 0; i < comp.length; i += chunk) chunks.push(comp.subarray(i, i + chunk));
    if (chunks.length > 9999) throw err(E.ErrTooMany, "超过最大帧数 9999");
    const frames = chunks.map((c, i) =>
      JSON.stringify({ v: 1, i: i, n: chunks.length, gc: gc, d: b64enc(c) }));
    return { frames: frames, n: chunks.length, gc: gc, chunk: chunk };
  }

  function decodeFrame(s) {
    let f;
    try { f = JSON.parse(s); }
    catch (e) { throw err(E.ErrFrameFormat, "帧不是合法 JSON"); }
    const bad = () => err(E.ErrFrameFormat, "帧字段非法或越界");
    if (!f || typeof f !== "object") throw bad();
    if (f.v !== 1)
      throw err(E.ErrVersion, "协议版本不匹配（需要 v=1，收到 v=" + f.v + "）");
    if (!Number.isInteger(f.i) || !Number.isInteger(f.n) ||
        f.i < 0 || f.n < 1 || f.i >= f.n || f.n > 9999 ||
        typeof f.gc !== "string" || !/^[0-9a-f]{8}$/.test(f.gc) ||
        typeof f.d !== "string") throw bad();
    return f;
  }

  // ---------- 收集器 ----------
  class Collector {
    constructor() { this.map = new Map(); this.n = null; this.gc = null; }

    add(s) {
      const f = decodeFrame(s);
      if (this.n !== null && (f.n !== this.n || f.gc !== this.gc))
        throw err(E.ErrFrameFormat, "帧组不一致（n 或 gc 与已收帧不同），疑似混入不同批次");
      this.n = f.n;
      this.gc = f.gc;
      const duplicate = this.map.has(f.i);
      if (!duplicate) this.map.set(f.i, f.d);
      return {
        ok: true, i: f.i, n: f.n, duplicate: duplicate,
        complete: this.map.size === f.n, have: this.map.size, missing: this._missing(),
      };
    }

    state() {
      return { n: this.n, have: this.map.size, missing: this.n !== null ? this._missing() : [] };
    }

    _missing() {
      const m = [];
      for (let i = 0; i < this.n; i++) if (!this.map.has(i)) m.push(i);
      return m;
    }

    merge() {
      if (this.n === null || this.map.size !== this.n)
        return err(E.ErrIncomplete, "未收齐全部帧", { missing: this.n !== null ? this._missing() : [] });
      const parts = [];
      for (let i = 0; i < this.n; i++) {
        try { parts.push(b64dec(this.map.get(i))); }
        catch (e) { return err(E.ErrBase64, "第 " + i + " 帧不是合法 base64", { frame: i }); }
      }
      const comp = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let off = 0;
      for (const p of parts) { comp.set(p, off); off += p.length; }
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
  }

  return {
    E: E, configure: configure, frame: frame, decodeFrame: decodeFrame,
    Collector: Collector, crc32: crc32, hex8: hex8, b64enc: b64enc, b64dec: b64dec,
  };
});
