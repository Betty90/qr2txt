// tests/protocol.test.mjs — qr2txt 协议 v1 测试（specs/protocol.md §7 不变量 I1–I5）
// 运行：bun tests/protocol.test.mjs   （或 node tests/protocol.test.mjs）
import zlib from "node:zlib";
import QR2TXT from "../src/protocol.js";

QR2TXT.configure({
  deflate: (u8) => new Uint8Array(zlib.deflateSync(Buffer.from(u8), { level: 9 })),
  inflate: (u8) => new Uint8Array(zlib.inflateSync(Buffer.from(u8))),
});

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log("  ok  " + name); }
  catch (e) { fail++; console.error("  FAIL " + name + "\n      " + (e && e.message)); }
}
function eq(actual, expected, msg) {
  if (actual !== expected)
    throw new Error((msg ? msg + ": " : "") +
      "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}
function throwsCode(fn, code) {
  try { fn(); }
  catch (e) {
    if (!e || e.code !== code)
      throw new Error("expected " + code + ", got " + (e ? e.code + " (" + e.message + ")" : "no error object"));
    return;
  }
  throw new Error("expected error " + code + ", none thrown");
}

const enc = s => new TextEncoder().encode(s);

// ---------- T1: crc32 / base64 ----------
t("crc32 已知向量", () => {
  eq(QR2TXT.crc32(enc("123456789")), 0xCBF43926, "CRC-32/ISO-HDLC 标准校验向量");
  eq(QR2TXT.crc32(new Uint8Array(0)), 0);
});
t("base64 往返与严格性", () => {
  const u = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  eq(QR2TXT.b64dec(QR2TXT.b64enc(u)).join(), u.join(), "roundtrip");
  throwsCode(() => QR2TXT.b64dec("A"), "ErrBase64");      // 长度非 4 的倍数
  throwsCode(() => QR2TXT.b64dec("A=B="), "ErrBase64");   // padding 位置非法
  throwsCode(() => QR2TXT.b64dec("AB!C"), "ErrBase64");   // 非法字符
});

// ---------- fixtures ----------
function variedCJK(n) {   // 伪随机 CJK（低可压缩）：保证多帧、触发帧数上限
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(0x4E00 + (i * 7919) % 20000);
  return s;
}
const TEXTS = {
  one: "汉",
  mid: variedCJK(4000),          // ≈9 帧：乱序/缺帧/篡改用例
  big: variedCJK(10000),          // ≈23 帧
  emoji: "长度混合abc中文😀emoji\n换行\t制表",
  empty: "",
};
function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = (i * 7 + 3) % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- T2: frame / decodeFrame ----------
t("frame→decodeFrame 往返（多尺寸）", () => {
  for (const key of ["one", "mid", "big", "emoji"]) {
    const F = QR2TXT.frame(TEXTS[key]);
    eq(F.frames.length, F.n, key + " 帧数一致");
    F.frames.forEach((s, i) => {
      const f = QR2TXT.decodeFrame(s);
      eq(f.v, 1, key + " v"); eq(f.i, i, key + " i"); eq(f.n, F.n, key + " n"); eq(f.gc, F.gc, key + " gc");
    });
  }
});
t("帧字节预算 ≤1250（默认 chunk=800）", () => {
  for (const key of ["one", "mid", "big", "emoji"]) {
    for (const s of QR2TXT.frame(TEXTS[key]).frames)
      if (s.length > 1250) throw new Error(key + " 帧长 " + s.length + " 超预算");
  }
});
t("空文本 / 超限错误", () => {
  throwsCode(() => QR2TXT.frame(TEXTS.empty), "ErrEmptyText");
  throwsCode(() => QR2TXT.frame(variedCJK(30000), { chunk: 1 }), "ErrTooMany");
});
t("decodeFrame 非法输入", () => {
  throwsCode(() => QR2TXT.decodeFrame("not json"), "ErrFrameFormat");
  throwsCode(() => QR2TXT.decodeFrame('{"v":2,"i":0,"n":1,"gc":"00000000","d":"AA=="}'), "ErrVersion");
  throwsCode(() => QR2TXT.decodeFrame('{"v":1,"i":5,"n":5,"gc":"00000000","d":"AA=="}'), "ErrFrameFormat");
});

// ---------- T3: Collector ----------
function collect(frames, order, dupOf) {
  const c = new QR2TXT.Collector();
  const seq = order.map(i => frames[i]);
  if (dupOf !== undefined) seq.push(frames[dupOf]);
  let last = null;
  for (const s of seq) last = c.add(s);
  return { c, last };
}
t("乱序+重复 → 原文逐字节一致（I1/I2）", () => {
  for (const key of ["one", "mid", "emoji"]) {
    const F = QR2TXT.frame(TEXTS[key]);
    const { c } = collect(F.frames, shuffled(F.frames.map((_, i) => i)), 0);
    const r = c.merge();
    eq(r.ok, true, key + " merge ok");
    eq(r.text, TEXTS[key], key + " 文本一致");
  }
});
t("缺帧：complete=false 且 missing 精确（I3）", () => {
  const F = QR2TXT.frame(TEXTS.mid);
  const { c, last } = collect(F.frames, [1, 3, 5]);
  eq(last.complete, false, "complete");
  const want = F.frames.map((_, i) => i).filter(i => ![1, 3, 5].includes(i));
  eq(JSON.stringify(last.missing), JSON.stringify(want), "missing");
  eq(c.merge().code, "ErrIncomplete", "未收齐 merge");
});
t("篡改一帧 → merge 必败（I4）", () => {
  const F = QR2TXT.frame(TEXTS.mid);
  const f = JSON.parse(F.frames[2]);
  f.d = f.d.slice(0, -2) + "ZZ";
  const frames = F.frames.slice();
  frames[2] = JSON.stringify(f);
  const c = new QR2TXT.Collector();
  frames.forEach(s => c.add(s));
  const r = c.merge();
  eq(r.ok, false, "merge 必须失败");
  if (!["ErrBase64", "ErrCorrupt", "ErrChecksum"].includes(r.code))
    throw new Error("错误码不符: " + r.code);
});
t("混入不同批次（n 不一致）→ ErrFrameFormat", () => {
  const A = QR2TXT.frame("甲"), B = QR2TXT.frame(TEXTS.mid);
  const c = new QR2TXT.Collector();
  c.add(A.frames[0]);
  throwsCode(() => c.add(B.frames[0]), "ErrFrameFormat");
});
t("同帧数不同批次（gc 不一致）→ ErrFrameFormat", () => {
  const A = QR2TXT.frame("甲"), B = QR2TXT.frame("乙");
  const c = new QR2TXT.Collector();
  c.add(A.frames[0]);
  throwsCode(() => c.add(B.frames[0]), "ErrFrameFormat");
});
t("gc 与压缩流一致（I5）", () => {
  const F = QR2TXT.frame(TEXTS.mid);
  const parts = F.frames.map(s => QR2TXT.b64dec(QR2TXT.decodeFrame(s).d));
  const flat = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let off = 0;
  for (const p of parts) { flat.set(p, off); off += p.length; }
  eq(QR2TXT.hex8(QR2TXT.crc32(flat)), F.gc);
});

process.on("exit", () => {
  console.log("\n" + pass + " passed, " + fail + " failed");
  if (fail) process.exitCode = 1;
});
