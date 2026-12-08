// tests/protocol.test.mjs —— qr2txt 协议 v1/v2 测试
// v1：specs/protocol.md §7 不变量 I1–I5；v2：§9.6 不变量 I6–I8
// 运行：bun tests/protocol.test.mjs   （或 node tests/protocol.test.mjs）
import zlib from "node:zlib";
import QR2TXT from "../src/protocol.js";

QR2TXT.configure({
  deflate: (u8) => new Uint8Array(zlib.deflateSync(Buffer.from(u8), { level: 9 })),
  inflate: (u8) => new Uint8Array(zlib.inflateSync(Buffer.from(u8))),
});

const TESTS = [];
function t(name, fn) { TESTS.push({ name, fn }); }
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
async function rejectsCode(fn, code) {
  try { await fn(); }
  catch (e) {
    if (!e || e.code !== code)
      throw new Error("expected " + code + ", got " + (e ? e.code + " (" + e.message + ")" : "no error object"));
    return;
  }
  throw new Error("expected error " + code + ", none thrown");
}

const enc = s => new TextEncoder().encode(s);

// ---------- fixtures ----------
function variedCJK(n) {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(0x4E00 + (i * 7919) % 20000);
  return s;
}
const TEXTS = {
  one: "汉",
  mid: variedCJK(4000),
  big: variedCJK(10000),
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

// ---------- T1: crc32 / base64 ----------
t("crc32 已知向量", () => {
  eq(QR2TXT.crc32(enc("123456789")), 0xCBF43926, "CRC-32/ISO-HDLC 标准校验向量");
  eq(QR2TXT.crc32(new Uint8Array(0)), 0);
});
t("base64 往返与严格性", () => {
  const u = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  eq(QR2TXT.b64dec(QR2TXT.b64enc(u)).join(), u.join(), "roundtrip");
  throwsCode(() => QR2TXT.b64dec("A"), "ErrBase64");
  throwsCode(() => QR2TXT.b64dec("A=B="), "ErrBase64");
  throwsCode(() => QR2TXT.b64dec("AB!C"), "ErrBase64");
});

// ---------- T2: frame / decodeFrame（v1） ----------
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
t("帧字节预算 ≤1250（默认 chunk=800，v1/v2 均满足）", async () => {
  for (const key of ["one", "mid", "big", "emoji"]) {
    for (const s of QR2TXT.frame(TEXTS[key]).frames)
      if (s.length > 1250) throw new Error(key + " v1 帧长 " + s.length + " 超预算");
  }
  const F = await QR2TXT.frameSecure(TEXTS.mid, { password: "p" });
  for (const s of F.frames)
    if (s.length > 1250) throw new Error("v2 帧长 " + s.length + " 超预算");
});
t("空文本 / 超限错误", () => {
  throwsCode(() => QR2TXT.frame(TEXTS.empty), "ErrEmptyText");
  throwsCode(() => QR2TXT.frame(variedCJK(30000), { chunk: 1 }), "ErrTooMany");
});
t("decodeFrame 非法输入", () => {
  throwsCode(() => QR2TXT.decodeFrame("not json"), "ErrFrameFormat");
  throwsCode(() => QR2TXT.decodeFrame('{"v":5,"i":0,"n":1,"gc":"00000000","d":"AA=="}'), "ErrVersion");
  throwsCode(() => QR2TXT.decodeFrame('{"v":1,"i":5,"n":5,"gc":"00000000","d":"AA=="}'), "ErrFrameFormat");
  throwsCode(() => QR2TXT.decodeFrame('{"v":2,"i":0,"n":1,"gc":"00000000","d":"AA=="}'), "ErrFrameFormat"); // 缺 es/ev/ek
});

// ---------- T3: Collector（v1） ----------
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
  if (!["ErrBase64", "ErrCorrupt", "ErrChecksum"].includes(r.code)) throw new Error("错误码不符: " + r.code);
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

// ---------- T4: v2 口令加密（T-ENC，spec §9.6 I6–I8） ----------
const PW = "测试密码abc123";

t("frameSecure→mergeSecure 乱序+重复 → 原文一致（I6）", async () => {
  const text = variedCJK(500);
  const F = await QR2TXT.frameSecure(text, { password: PW });
  eq(F.frames.length, F.n, "帧数");
  const c = new QR2TXT.Collector();
  for (const i of shuffled(F.frames.map((_, i) => i))) c.add(F.frames[i]);
  c.add(F.frames[0]);                                  // 重复帧幂等
  const r = await c.mergeSecure(PW);
  eq(r.ok, true, "mergeSecure ok");
  eq(r.text, text, "原文逐字节一致");
});
t("v2 帧字段：v=2，es/ev/ek 齐全且默认迭代 200000", async () => {
  const F = await QR2TXT.frameSecure("汉", { password: PW });
  const f = QR2TXT.decodeFrame(F.frames[0]);
  eq(f.v, 2, "v");
  eq(typeof f.es, "string", "es");
  eq(typeof f.ev, "string", "ev");
  eq(f.ek, 200000, "ek");
});
t("错误口令 → ErrPassword，绝不输出文本（I7）", async () => {
  const F = await QR2TXT.frameSecure(variedCJK(2000), { password: "甲" });
  const c = new QR2TXT.Collector();
  F.frames.forEach(s => c.add(s));
  const r = await c.mergeSecure("乙");
  eq(r.ok, false, "必须失败");
  eq(r.code, "ErrPassword", "错误码");
  eq("text" in r, false, "不得携带 text 字段");
});
t("空口令/非字符串口令 → ErrFrameFormat", async () => {
  await rejectsCode(() => QR2TXT.frameSecure("汉", { password: "" }), "ErrFrameFormat");
  await rejectsCode(() => QR2TXT.frameSecure("汉", { password: null }), "ErrFrameFormat");
});
t("v1/v2 混批 → ErrFrameFormat", async () => {
  const A = await QR2TXT.frameSecure("甲乙丙", { password: PW });
  const B = QR2TXT.frame(TEXTS.mid);
  const c = new QR2TXT.Collector();
  c.add(A.frames[0]);
  throwsCode(() => c.add(B.frames[0]), "ErrFrameFormat");
});
t("v2 帧间 es 不一致 → ErrFrameFormat", async () => {
  const F = await QR2TXT.frameSecure(variedCJK(2000), { password: PW });
  if (F.n < 2) throw new Error("fixture 需 ≥2 帧");
  const frames = F.frames.slice();
  const f = JSON.parse(frames[1]);
  f.es = "AAAAAAAAAAAAAAAAAAAAAA";                     // 合法 b64(16B) 但与批次不一致
  frames[1] = JSON.stringify(f);
  const c = new QR2TXT.Collector();
  c.add(frames[0]);
  throwsCode(() => c.add(frames[1]), "ErrFrameFormat");
});
t("v2 批次误用同步 merge() → ErrEncrypted", async () => {
  const F = await QR2TXT.frameSecure("汉", { password: PW });
  const c = new QR2TXT.Collector();
  F.frames.forEach(s => c.add(s));
  eq(c.merge().code, "ErrEncrypted");
});
t("v1 批次误用 mergeSecure() → ErrEncrypted", async () => {
  const F = QR2TXT.frame(TEXTS.one);
  const c = new QR2TXT.Collector();
  F.frames.forEach(s => c.add(s));
  const r = await c.mergeSecure("x");
  eq(r.code, "ErrEncrypted");
});
t("篡改 v2 帧密文（base64 合法）→ mergeSecure 必败（I8）", async () => {
  const F = await QR2TXT.frameSecure(variedCJK(4000), { password: PW });
  if (F.n < 3) throw new Error("fixture 需 ≥3 帧");
  const frames = F.frames.slice();
  const f = JSON.parse(frames[2]);
  f.d = f.d.slice(0, 8) + (f.d[8] === "A" ? "B" : "A") + f.d.slice(9);
  frames[2] = JSON.stringify(f);
  const c = new QR2TXT.Collector();
  frames.forEach(s => c.add(s));
  const r = await c.mergeSecure(PW);
  eq(r.ok, false, "必须失败");
  if (!["ErrPassword", "ErrBase64"].includes(r.code)) throw new Error("错误码不符: " + r.code);
});

// ---------- 运行器 ----------
let pass = 0, fail = 0;
(async () => {
  for (const tc of TESTS) {
    try { await tc.fn(); pass++; console.log("  ok  " + tc.name); }
    catch (e) { fail++; console.error("  FAIL " + tc.name + "\n      " + (e && e.message)); }
  }
  console.log("\n" + pass + " passed, " + fail + " failed");
  if (fail) process.exit(1);
})();
