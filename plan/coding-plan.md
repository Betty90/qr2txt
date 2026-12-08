# qr2txt 实现计划（Implementation Plan）

> **For Claude / 执行者:** 本计划逐任务执行，节奏按 `skill://executing-plans`（检查点式推进）。每个任务遵循 TDD：先写失败测试 → 跑并确认失败 → 最小实现 → 跑到绿 → 提交。规格冲突时先改 `specs/`，再改代码。

**Goal:** 在 Windows 7/10/11 PC 与 iOS / Android / 鸿蒙手机之间，通过多张二维码离线传输长文本并在手机上完整还原。

**Architecture:** 双端都是**零安装单文件网页**（`dist/`），由 `tools/build.py` 将三方库与共享协议库内联进 HTML 模板组装而成。核心是 `src/protocol.js`——分帧协议 v1（`specs/protocol.md`）的唯一实现，两端复用：zlib 压缩 → 按字节分片 → 每帧自描述 JSON（`v/i/n/gc/d`）→ QR byte 模式；扫描端按帧号 Map 累积（乱序/重复幂等），收齐后拼接、解压、CRC32 终验。

**Tech Stack:** 纯 ES2020 前端，无框架、无构建依赖。vendor 三库（均 MIT，随仓库内联）：`qrcode-generator`（kazuhikoarase，QR 生成；改用原因：nayuki 仓库 JS 版仅有 TypeScript 源、无编译产物可引）、`jsQR`（QR 解码）、`pako`（zlib）。开发期测试：bun/node（协议单测）+ 本机无头 Chromium（端到端）。构建脚本 Python 3.6+（用户 Windows 上可复跑）。

---

## 0. 仓库结构（最终形态）

```
qr2txt/
├── README.md                     # M5: 使用说明 + 平台验收 checklist
├── specs/                         # SDD 规格三件套（已随 M0 落盘）
│   ├── requirements.md
│   ├── protocol.md                # 协议 v1 —— 唯一权威
│   └── acceptance.md
├── plan/coding-plan.md            # 本文件
├── src/
│   ├── protocol.js                # 协议唯一实现（UMD：全局 + CommonJS）
│   ├── gencode.js                 # 生成端核心（分帧编排/QR 编码/渲染，模板与 e2e 共用）
│   ├── generator.template.html    # PC 生成器源码模板
│   └── scanner.template.html      # 手机扫描端源码模板
├── vendor/                        # 内联用三方库（MIT）
│   ├── qrcode-generator.js
│   ├── jsQR.js
│   └── pako.min.js
├── tools/
│   └── build.py                   # 模板 + vendor + protocol → dist 单文件
├── tests/
│   ├── protocol.test.mjs          # bun/node 协议单测（开发主循环）
│   ├── protocol.test.html         # 浏览器版同一套用例（用户可双击自验）
│   └── e2e.test.html              # QR 编解码 + 生成器/扫描端逻辑端到端
└── dist/                          # 交付物（构建产物，随仓库提交）
    ├── qr2txt-generator.html      # PC 用（Win7/10/11 浏览器打开）
    └── qr2txt-scanner.html        # 手机用（iOS/Android/鸿蒙）
```

## 1. 里程碑总览

| 里程碑 | 内容 | 关键产出 | 验证方式 | 对应验收 |
|---|---|---|---|---|
| M0 | SDD 基线 | specs 三件套 + 本计划 + git 仓库 | 文档评审（用户） | — |
| M1 | 协议库（TDD） | `src/protocol.js` + 两个单测 | bun 全绿 + 浏览器版全绿 | AC1 AC2 |
| M2 | PC 生成器 | `generator.template.html` + vendor 三库 | e2e 页无头断言 | AC3(半) |
| M3 | 手机扫描端 | `scanner.template.html` | e2e 页无头断言 | AC4(半) |
| M4 | 构建与端到端 | `build.py` + `dist/` + `e2e.test.html` | 无头 Chromium 全绿 | AC3 AC4 AC5 |
| M5 | 交付 | `README.md` + 验收执行 | 用户平台矩阵回填 | AC6 AC7 AC8 |

依赖关系：M1 是地基（M2/M3 都 import 它）；M2 与 M3 相互独立可并行；M4 汇合；M5 收尾。

---

## 2. M0 —— SDD 基线（已完成）

- [x] `specs/requirements.md`、`specs/protocol.md`、`specs/acceptance.md`、本计划落盘
- [x] `git init` + 初始提交

---

## 3. M1 —— 协议库 `src/protocol.js`（先测试后实现）

### Task 1.1 测试骨架

**Files:** Create `tests/protocol.test.mjs`

**Step 1** 写迷你断言框架 + 用例占位：

```js
import zlib from "node:zlib";
import QR2TXT from "../src/protocol.js";   // UMD → CommonJS default

QR2TXT.configure({
  deflate: (u8) => new Uint8Array(zlib.deflateSync(Buffer.from(u8), {level: 9})),
  inflate: (u8) => new Uint8Array(zlib.inflateSync(Buffer.from(u8))),
});

let pass = 0, fail = 0;
export function t(name, fn) {
  try { fn(); pass++; console.log("  ok  " + name); }
  catch (e) { fail++; console.error("  FAIL " + name + "\n      " + e.message); }
}
export function eq(actual, expected, msg) {
  if (actual !== expected)
    throw new Error((msg ? msg + ": " : "") + "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}
export function throwsCode(fn, code) {
  try { fn(); } catch (e) { eq(e.code, code, "error code"); return; }
  throw new Error("expected error " + code + ", none thrown");
}
process.on("exit", () => {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
});
```

**Step 2** Run: `bun tests/protocol.test.mjs` → 预期失败（`Cannot find module '../src/protocol.js'`）。

**Step 3** Commit: `git add tests/ && git commit -m "test: protocol test harness (red)"`

### Task 1.2 CRC32 与 base64

**Step 1** 失败测试（追加到 `protocol.test.mjs`）：

```js
t("crc32 已知向量", () => {
  const enc = s => new TextEncoder().encode(s);
  eq(QR2TXT.crc32(enc("123456789")), 0xCBF43926, "CRC-32/ISO-HDLC 标准向量");
  eq(QR2TXT.crc32(new Uint8Array(0)), 0);
});
t("base64 往返与严格性", () => {
  const u = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  eq(QR2TXT.b64dec(QR2TXT.b64enc(u)).join(), u.join(), "roundtrip");
  throwsCode(() => QR2TXT.b64dec("A"), "ErrBase64");       // 长度非 4 倍数
  throwsCode(() => QR2TXT.b64dec("A=B="), "ErrBase64");    // padding 位置错
  throwsCode(() => QR2TXT.b64dec("AB!C"), "ErrBase64");    // 非法字符
});
```

**Step 2** Run 确认红 → **Step 3** 在 `src/protocol.js` 实现（UMD 骨架 + 完整实现）：

```js
(function (root, factory) {
  const mod = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
  root.QR2TXT = mod;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const E = {
    ErrEmptyText: "ErrEmptyText", ErrTooMany: "ErrTooMany",
    ErrFrameFormat: "ErrFrameFormat", ErrVersion: "ErrVersion",
    ErrIncomplete: "ErrIncomplete", ErrBase64: "ErrBase64",
    ErrCorrupt: "ErrCorrupt", ErrChecksum: "ErrChecksum",
  };
  const err = (code, message, extra) => Object.assign({code, message}, extra || {});

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let k = 0; k < 8; k++)
        crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  const B64A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function b64enc(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i],
            b1 = i + 1 < bytes.length ? bytes[i + 1] : 0,
            b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out.push(B64A[b0 >> 2], B64A[((b0 & 3) << 4) | (b1 >> 4)]);
      out.push(i + 1 < bytes.length ? B64A[((b1 & 15) << 2) | (b2 >> 6)] : "=");
      out.push(i + 2 < bytes.length ? B64A[b2 & 63] : "=");
    }
    return out.join("");
  }
  function b64dec(s) {
    if (s.length === 0 || s.length % 4 !== 0) throw err(E.ErrBase64, "base64 长度非法");
    const out = [];
    for (let i = 0; i < s.length; i += 4) {
      const last = i + 4 === s.length;
      let pad = 0;
      const v = [];
      for (let k = 0; k < 4; k++) {
        const c = s[i + k];
        if (c === "=") {
          if (!last || k < 2 || pad > k - 2) throw err(E.ErrBase64, "padding 位置非法");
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

  const hex8 = n => n.toString(16).padStart(8, "0");

  // zlib 注入（缺省 pako）
  let _deflate = null, _inflate = null;
  function configure(opt) {
    if (opt) { if (opt.deflate) _deflate = opt.deflate; if (opt.inflate) _inflate = opt.inflate; }
  }
  const defaultDeflate = u8 => new Uint8Array(rootPako().deflate(u8, {level: 9}));
  const defaultInflate = u8 => new Uint8Array(rootPako().inflate(u8));
  function rootPako() {
    const p = typeof pako !== "undefined" ? pako : (typeof globalThis !== "undefined" && globalThis.pako);
    if (!p) throw err(E.ErrCorrupt, "未注入 zlib 且未找到全局 pako");
    return p;
  }

  function frame(text, opts) {
    if (typeof text !== "string" || text.length === 0)
      throw err(E.ErrEmptyText, "文本为空");
    const chunk = opts && opts.chunk ? opts.chunk : 800;
    const comp = (_deflate || defaultDeflate)(new TextEncoder().encode(text));
    const gc = hex8(crc32(comp));
    const chunks = [];
    for (let i = 0; i < comp.length; i += chunk) chunks.push(comp.subarray(i, i + chunk));
    if (chunks.length > 9999) throw err(E.ErrTooMany, "超过最大帧数 9999");
    const frames = chunks.map((c, i) =>
      JSON.stringify({v: 1, i: i, n: chunks.length, gc: gc, d: b64enc(c)}));
    return {frames: frames, n: chunks.length, gc: gc, chunk: chunk};
  }

  function decodeFrame(s) {
    let f;
    try { f = JSON.parse(s); } catch (e) { throw err(E.ErrFrameFormat, "帧不是合法 JSON"); }
    const bad = () => err(E.ErrFrameFormat, "帧字段非法或越界");
    if (!f || typeof f !== "object") throw bad();
    if (f.v !== 1) throw err(E.ErrVersion, "协议版本不匹配（需要 v=1，收到 v=" + f.v + "）");
    if (!Number.isInteger(f.i) || !Number.isInteger(f.n) ||
        f.i < 0 || f.n < 1 || f.i >= f.n || f.n > 9999 ||
        typeof f.gc !== "string" || !/^[0-9a-f]{8}$/.test(f.gc) ||
        typeof f.d !== "string") throw bad();
    return f;
  }

  class Collector {
    constructor() { this.map = new Map(); this.n = null; this.gc = null; }
    add(s) {
      const f = decodeFrame(s);
      if (this.n !== null && (f.n !== this.n || f.gc !== this.gc))
        throw err(E.ErrFrameFormat, "帧组不一致（n 或 gc 与已收帧不同），疑似混入不同批次");
      this.n = f.n; this.gc = f.gc;
      const duplicate = this.map.has(f.i);
      if (!duplicate) this.map.set(f.i, f.d);
      return {ok: true, i: f.i, n: f.n, duplicate: duplicate,
              complete: this.map.size === f.n, have: this.map.size, missing: this._missing()};
    }
    state() {
      return {n: this.n, have: this.map.size, missing: this.n ? this._missing() : []};
    }
    _missing() {
      const m = [];
      for (let i = 0; i < this.n; i++) if (!this.map.has(i)) m.push(i);
      return m;
    }
    merge() {
      if (this.n === null || this.map.size !== this.n)
        return err(E.ErrIncomplete, "未收齐全部帧", {missing: this._missing()});
      const parts = [];
      for (let i = 0; i < this.n; i++) {
        try { parts.push(b64dec(this.map.get(i))); }
        catch (e) { return err(E.ErrBase64, "第 " + i + " 帧不是合法 base64", {frame: i}); }
      }
      const len = parts.reduce((a, p) => a + p.length, 0);
      const comp = new Uint8Array(len);
      let off = 0;
      for (const p of parts) { comp.set(p, off); off += p.length; }
      let bytes;
      try { bytes = (_inflate || defaultInflate)(comp); }
      catch (e) { return err(E.ErrCorrupt, "解压失败：帧内容可能损坏"); }
      let text;
      try { text = new TextDecoder("utf-8", {fatal: true}).decode(bytes); }
      catch (e) { return err(E.ErrCorrupt, "UTF-8 解码失败：帧内容损坏"); }
      if (hex8(crc32(comp)) !== this.gc)
        return err(E.ErrChecksum, "校验和不符：可能有帧内容识别错误");
      return {ok: true, text: text};
    }
  }

  return {E: E, configure: configure, frame: frame, decodeFrame: decodeFrame,
          Collector: Collector, crc32: crc32, b64enc: b64enc, b64dec: b64dec};
});
```

**Step 4** Run: `bun tests/protocol.test.mjs` → 2 组全绿。
**Step 5** Commit: `feat(protocol): crc32 + strict base64`

### Task 1.3 frame() / decodeFrame() 往返

**Step 1** 失败测试：

```js
const TEXTS = {
  one: "汉", mid: "汉".repeat(500), big: "汉".repeat(10000),
  emoji: "长度混合abc中文😀emoji\n换行\t制表", empty: "",
};
function shuffled(arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = (i * 7 + 3) % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }

t("frame→decodeFrame 往返（多尺寸）", () => {
  for (const key of ["one", "mid", "big", "emoji"]) {
    const F = QR2TXT.frame(TEXTS[key]);
    eq(F.n, F.frames.length, key + " 帧数");
    F.frames.forEach((s, i) => {
      const f = QR2TXT.decodeFrame(s);
      eq(f.i, i, key + " 帧号"); eq(f.n, F.n, key + " 总数"); eq(f.gc, F.gc, key + " gc");
    });
  }
});
t("空文本/超限错误", () => {
  throwsCode(() => QR2TXT.frame(TEXTS.empty), "ErrEmptyText");
  throwsCode(() => QR2TXT.frame("x".repeat(1024 * 1024), {chunk: 1}), "ErrTooMany");
});
t("decodeFrame 非法输入", () => {
  throwsCode(() => QR2TXT.decodeFrame("not json"), "ErrFrameFormat");
  throwsCode(() => QR2TXT.decodeFrame('{"v":2,"i":0,"n":1,"gc":"00000000","d":"AA=="}'), "ErrVersion");
  throwsCode(() => QR2TXT.decodeFrame('{"v":1,"i":5,"n":5,"gc":"00000000","d":"AA=="}'), "ErrFrameFormat");
});
```

**Step 2** 红 → **Step 3**（Task 1.2 已含实现，跑绿即可）→ **Step 4** 绿 → **Step 5** Commit: `feat(protocol): frame/decodeFrame + tests`

### Task 1.4 Collector：乱序 / 重复 / 缺帧 / 篡改

**Step 1** 失败测试：

```js
function collect(frames, order, dupOf) {
  const c = new QR2TXT.Collector();
  const seq = order.map(i => frames[i]);
  if (dupOf !== undefined) seq.push(frames[dupOf]);   // 重复扫一帧
  let last = null;
  for (const s of seq) last = c.add(s);
  return {c, last};
}
t("乱序+重复 → 原文逐字节一致（不变量 I1/I2）", () => {
  for (const key of ["one", "mid", "emoji"]) {
    const F = QR2TXT.frame(TEXTS[key]);
    const {c} = collect(F.frames, shuffled(F.frames.map((_, i) => i)), 0);
    const r = c.merge();
    eq(r.ok, true, key + " merge ok"); eq(r.text, TEXTS[key], key + " 文本一致");
  }
});
t("缺帧：complete=false 且 missing 精确（I3）", () => {
  const F = QR2TXT.frame(TEXTS.mid);
  const {c, last} = collect(F.frames, [1, 3, 5]);
  eq(last.complete, false); eq(JSON.stringify(last.missing), "[0,2,4,6,7,8,9,10,11,12,13]");
  const r = c.merge();
  eq(r.code, "ErrIncomplete");
});
t("篡改一帧 → merge 必败（I4）", () => {
  const F = QR2TXT.frame(TEXTS.mid);
  const i = 2;
  const f = JSON.parse(F.frames[i]);
  f.d = f.d.slice(0, -2) + "ZZ";     // 破坏 base64/内容
  const frames = F.frames.slice(); frames[i] = JSON.stringify(f);
  const c = new QR2TXT.Collector();
  frames.forEach(s => c.add(s));
  const r = c.merge();
  eq(r.ok, undefined ?? false, "merge 必须失败");   // ok 字段不存在或 false
  if (!["ErrBase64", "ErrCorrupt", "ErrChecksum"].includes(r.code)) throw new Error("错误码不符: " + r.code);
});
t("gc 与压缩流一致（I5）", () => {
  const F = QR2TXT.frame(TEXTS.mid);
  // 逐帧解出字节拼回压缩流再比 crc（走 b64dec）
  let all = [];
  for (const s of F.frames) all.push(QR2TXT.b64dec(QR2TXT.decodeFrame(s).d));
  const flat = [].concat(...all.map(Array.from));
  eq(QR2TXT.hexOf ? QR2TXT.hexOf(flat) : undefined, undefined);  // 占位：见 Step 3
});
```

> 注：最后一例在实现时改为直接断言 `hex8(crc32(flat)) === F.gc`，把 `hex8` 也导出为 `QR2TXT.hex8`（实现里补一行 export，同步更新 `specs/protocol.md` §6 接口表——**这是 SDD 演进的第一个实例**）。

**Step 2** 红 → **Step 3** 实现/导出补齐 → **Step 4** 绿 → **Step 5** Commit: `feat(protocol): Collector semantics + tests`

### Task 1.5 浏览器版同一套用例

**Files:** Create `tests/protocol.test.html`

- 内联 `<!--@vendor/pako.min.js-->`、`<!--@src/protocol.js-->` 占位符（构建前用 `<script src>` 相对路径直连 `../vendor/pako.min.js`、`../src/protocol.js`，保证不构建也能跑）；
- 复用 Task 1.2–1.4 用例（把 `.mjs` 里的用例体拷进 `<script>`，注入 `configure` 用 pako 而不是 node:zlib）；
- 页面顶部大字显示 `PASS (n) / FAIL (n)`，`document.title` 同步——供无头驱动与用户双击自验。

**Run:** 浏览器打开 `tests/protocol.test.html`（开发期我用无头 Chromium 断言 title 含 PASS）。
**Commit:** `test(protocol): browser test page`

---

## 4. M2 —— PC 生成器 `src/generator.template.html`

### Task 2.1 vendor 三库入库

```bash
mkdir -p vendor
curl -fsSL -o vendor/qrcode-generator.js https://unpkg.com/qrcode-generator@1.4.4/qrcode.js
curl -fsSL -o vendor/jsQR.js       https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js
curl -fsSL -o vendor/pako.min.js   https://cdn.jsdelivr.net/npm/pako@2.1.0/dist/pako.min.js
grep -L "MIT" vendor/*.js          # 期望空输出：三个文件均含 MIT 许可声明
grep -l "</script" vendor/*.js     # 期望空输出：内联安全
```

**Commit:** `chore(vendor): inline qrcodegen/jsQR/pako (MIT)`

### Task 2.2 生成器：分帧编排 + QR 渲染（核心逻辑）

**DOM 契约**（模板内 id 固定，供 e2e 断言）：

```
#txt textarea | #file input(.txt) | #btnGen button | #stats span
#stage canvas | #badge span("i/n") | #gcInfo span
#btnPlay/#btnPause/#btnPrev/#btnNext button | #frameNo input(number) | #btnGo button
#speed input(range 500..2000, step 100) | #btnExport button | #btnFull button
```

**核心算法（完整代码进模板）：**

```js
// 启动时执行一次：qrcode-generator 默认 stringToBytes 按 charCode 截断，中文必须换 UTF-8 版
qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];

function makeQR(text, maxVersion) {             // 从 v1 递增试到 maxVersion，返回 {qr, version}
  for (let t = 1; t <= maxVersion; t++) {
    try {
      const qr = qrcode(t, "L");
      qr.addData(text, "Byte");
      qr.make();
      return {qr: qr, version: t};
    } catch (e) { /* "code length overflow" → 试下一版本 */ }
  }
  throw new Error("帧内容超出 QR v" + maxVersion + " 容量");
}
function buildFrames(text) {                    // R4 自适应分片：任一帧超 v25 → chunk 减半重切
  let chunk = 800;
  for (;;) {
    const F = QR2TXT.frame(text, {chunk});
    try {
      const made = F.frames.map(s => makeQR(s, 25));
      return Object.assign(F, {qrs: made.map(m => m.qr), versions: made.map(m => m.version)});
    } catch (e) {
      if (chunk <= 50) throw new Error("分片过密");
      chunk = Math.floor(chunk / 2);
    }
  }
}
function drawQR(qr, canvas, scale, border) {    // 静区 4 模块（QR 规范）；isDark(row, col)
  const n = qr.getModuleCount();
  canvas.width = canvas.height = (n + border * 2) * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
    if (qr.isDark(r, c))
      ctx.fillRect((border + r) * scale, (border + c) * scale, scale, scale);
}
```

**状态机：** `INPUT → GENERATED →（PLAYING | STEPPING）`；`#btnGen` 触发 `buildFrames`，`#stats` 显示 `n 帧 · 版本 ≤ maxV · 全文 CRC gc`；当前帧渲染进 `#stage`（scale 自适应窗口，模块 ≥ 6px）。

**验证：** 临时在 `tests/e2e.test.html` 加断言：5000 汉字 → `F.n` 与规格一致、版本 ≤ 25、jsQR 解回帧串相等。
**Commit:** `feat(generator): adaptive framing + QR rendering`

### Task 2.3 轮播与控制

- `setInterval`（间隔取 `#speed.value`，默认 800ms）顺序播帧，尾帧回绕；播/停切换按钮态；
- `#btnPrev/#btnNext` 步进；`#btnGo` 跳 `#frameNo`（= 重播指定帧，支撑 US4）；
- `#btnFull` 调 `requestFullscreen()`；角标 `#badge` 大字号常显 `i/n`（R6）。

**验证：** 无头浏览器断言按钮存在 + 点击后 badge 文本变化。
**Commit:** `feat(generator): slideshow controls`

### Task 2.4 导出 PNG

`#btnExport` 逐帧 `canvas.toBlob` → `<a download="qr2txt-frame-i-of-n.png">`（click 触发下载；浏览器多文件下载需用户点一次"允许"——写进 README）。

**Commit:** `feat(generator): export all frames as PNG`

---

## 5. M3 —— 手机扫描端 `src/scanner.template.html`

**DOM 契约：**

```
#album input(file multiple accept=image/*)          US3
#btnCam button(仅 isSecureContext 时显示) + #camWrap(video + 处理 canvas 隐藏)
#bar progress | #have span("n/N") | #missing span  R11
#result pre | #btnCopy | #btnSave | #crcBadge      US5/R12/R13
```

### Task 3.1 相册批量模式（离线主路径）

```js
async function scanFiles(files) {
  for (const f of files) {
    const url = URL.createObjectURL(f);
    try {
      const img = await loadImage(url);
      const hit = jsQR(toImageData(img).data, img.naturalWidth, img.naturalHeight);
      if (hit && hit.data) onFrame(hit.data, f.name);
    } finally { URL.revokeObjectURL(url); }
  }
}
function onFrame(text, src) {                  // 收帧统一入口（相机/相册共用）
  let st;
  try { st = collector.add(text); }
  catch (e) { toast(e.code + "：" + e.message + (src ? "（" + src + "）" : "")); return; }
  updateProgress(st);                          // n/N、进度条、missing 列表
  if (st.complete) { stopAll(); renderResult(collector.merge()); }
}
```

`renderResult`：merge 结果 `ok:false` → 红色错误条显示 code 人话；`ok:true` → 原文进 `#result`，`#crcBadge` 绿色 "CRC ✓"，启用复制/下载。

**验证：** e2e 无头：把 Task 2.2 生成的帧渲染成 canvas → `canvas.toDataURL` 当图片输入 → 断言合并成功。
**Commit:** `feat(scanner): album batch mode + merge UI`

### Task 3.2 相机实时模式（US2）

```js
async function startCam() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {facingMode: {ideal: "environment"}, width: {ideal: 1280}, height: {ideal: 720}}
  });
  video.srcObject = stream; await video.play();
  const tick = () => {
    if (!camOn) return;
    cctx.drawImage(video, 0, 0, c.width, c.height);        // c = 离屏 canvas（视频帧像素）
    const d = cctx.getImageData(0, 0, c.width, c.height);
    const r = jsQR(d.data, c.width, c.height);             // 同一帧不重复处理：仅当 r.data 变化才 onFrame
    if (r && r.data && r.data !== lastData) { lastData = r.data; onFrame(r.data, null); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
```

- 仅 `window.isSecureContext` 时显示 `#btnCam`（R9；file:// 下自动隐藏，README 说明 HTTPS 托管一次即可启用）；
- 收齐 → `stream.getTracks().forEach(t => t.stop())`；
- `navigator.vibrate?.(200)` + 提示音（R14，Web API 可用时）。

**Commit:** `feat(scanner): live camera mode`

### Task 3.3 结果操作

`#btnCopy`: `navigator.clipboard.writeText`（file:// 属安全上下文，可用；失败回退 `execCommand("copy")`）。`#btnSave`: Blob + `<a download="qr2txt-还原文本.txt">`。

**Commit:** `feat(scanner): copy & save result`

---

## 6. M4 —— 构建与端到端

### Task 4.1 `tools/build.py`

- 读 `src/*.template.html`，把 `<!--@vendor/...-->`、`<!--@src/protocol.js-->` 占位符替换为文件内容；
- 断言：无残留占位符；产物内 `qrcode-generator`/`jsQR`/`pako`/`QR2TXT` 各出现且仅内联一次；
- 语法基线 Python 3.6（Windows 7 用户可复跑）；
- 输出 `dist/qr2txt-generator.html`、`dist/qr2txt-scanner.html`，打印字节数。

**Run:** `python3 tools/build.py` → 两个产物生成。
**Commit:** `build: single-file dist assembly`

### Task 4.2 `tests/e2e.test.html`（T-QR / T-E2E 用例组）

页面内完成：多尺寸文本 → `buildFrames` → 逐帧 `drawQR` → `jsQR` 解码 → **乱序 + 重复一帧** 喂 Collector → `merge()` → 断言原文一致；同时断言 max version ≤ 25。结果写 `window.__E2E = {pass, fail, details}`。

### Task 4.3 无头联调（执行者用本机浏览器工具）

- 打开 `tests/e2e.test.html` → 等 `window.__E2E` → 断言 `fail === 0`；
- 打开 `tests/protocol.test.html` → title 含 PASS；
- 打开 `dist/qr2txt-scanner.html`（file://）→ 用 Node 端读 AC4 帧图喂入相册流程函数 → 断言原文一致（AC5）。

**全部绿后 Commit:** `test(e2e): full roundtrip green`

---

## 7. M5 —— 交付

### Task 5.1 `README.md`

- 两端使用步骤（含截图位）；微信发图→存相册→批量识别流程；
- 平台矩阵 checklist（AC6/AC7/AC8，回填 `specs/acceptance.md` 状态表）；
- HTTPS 一次性托管指引（GitHub Pages 拖拽上传；说明页面纯静态、解码在手机本地、文本不出设备）；
- FAQ：iOS 相册权限、Win7 浏览器版本、多文件下载"允许"提示、打印建议（每页 ≤ 2 帧、留静区）。

### Task 5.2 用户手工验收

用户在 Win7/10/11 + 三类手机执行 AC6–AC8，回填状态表；开放问题 Q1/Q2 关闭。

## 8. M6 —— 口令加密 v2（规格增量：specs/protocol.md §9）

| 任务 | 产出 | 验证 |
|---|---|---|
| 6.1 规格增量 | protocol §9 / requirements §3.4 / acceptance AC9-AC10 / 本节 | 文档一致 |
| 6.2 红测试 | protocol.test.*（测试框架 async 化 + T-ENC 用例组） | 新用例全部失败 |
| 6.3 实现 | protocol.js：frameSecure/mergeSecure、decodeFrame 收 v2、Collector v 一致性 | 12 + 新用例全绿 |
| 6.4 生成端集成 | gencode.buildFramesSecure + 生成器密码框（可选） | e2e T-ENC |
| 6.5 扫描端集成 | 扫描器密码框 + mergeSecure + 错误口令重试 | 无头驱动加密流 |
| 6.6 交付 | 重建 dist/hosting + README/验收表回填 | 全量回归 + 无头绿 |

加密参数（与 protocol §9 一致）：PBKDF2-HMAC-SHA256（盐 16B、IV 12B、迭代 200000）+ AES-256-GCM，走 `globalThis.crypto.subtle`（浏览器/node/bun 通用，无需注入）。

## 9. M7 —— 交付包（规格增量：requirements §3.5 / acceptance AC11）

| 任务 | 产出 | 验证 |
|---|---|---|
| 7.1 规格增量 | requirements §3.5（R20–R22）/ acceptance AC11 / 本节 | 文档一致 |
| 7.2 构建升级 | build.py：PWA 输出 hosting→docs（GitHub Pages 网页上选 main / `/docs` 即启用，无需手工搬运）；新增打包段产出 deliver/qr2txt-delivery.zip | AC11 自动校验 |
| 7.3 交付说明 | src/guide.html（zip 内为 `START-HERE.html`，ASCII 名规避 Win7 解压中文乱码；内容为中文使用说明） | 无头打开断言 |
| 7.4 README 同步 | docs/ 路径、交付章节、测试计数更新 | 评审 |
| 7.5 交付 | AC11 全绿 → 提交 → Finder 定位交付包并给出分设备导入指引 | 用户执行 AC6–AC8 |

zip 结构（固定，R22 清单断言的依据）：

```
qr2txt/
├── START-HERE.html        ← src/guide.html（中文使用说明）
├── qr2txt-generator.html  ← dist/（逐字节一致断言）
├── qr2txt-scanner.html    ← dist/（逐字节一致断言）
├── docs/                  ← PWA 部署集（index/双端页/manifest/sw/图标）
└── BUILD-INFO.txt          ← 构建时间 + git 提交 + 协议版本
```

## 10. M8 —— 相册拍照识别鲁棒性（缺陷修复增量：requirements §3.6）

缺陷来源：真机报告——微信传输的本地 html + 现场拍照选图后未收集。
受控实验（tests/photo_sim2.mjs）：旧"一律降 1600"在 12MP 拍照场景 6/9 失败；多尺度+增强 9/9。

| 任务 | 产出 | 验证 |
|---|---|---|
| 8.1 规格增量 | requirements §3.6（R23–R25）/ acceptance AC12 / 本节 | 文档一致 |
| 8.2 scanlib | src/scanlib.js：均值降采样 + 灰度分位拉伸 + jsQR 多档（3200…900）早退出 | e2e T-PHOTO 红→绿 |
| 8.3 扫描端集成 | 模板：全分辨率取像素 → SCAN；逐文件状态；微信提示条；camHint 给在线地址 | 无头回归 |
| 8.4 交付 | build.py 内联 scanlib → 重建 → push（Pages 自动更新） | 用户复测 |

## 11. M9 —— 尾帧丢失修复（缺陷增量：requirements §3.7）

缺陷：微信浏览器逐帧扫码 8 帧批次"始终缺 7"。根因（排除了时序/尺寸/分辨率假设后定位）：
**编号语义错位**——扫描器缺帧列表显示 0 起始协议索引（"缺 7"= 第 8 页），生成器跳转框是 1 起始页号，
用户重播"第 7 页"（已收集的索引 6），真正的第 8 页从未被重播。上采样重试假设经探针证伪，不采用。

| 任务 | 产出 | 验证 |
|---|---|---|
| 9.1 规格增量 | requirements §3.7（R26–R28）/ acceptance AC13 / 本节 | 文档一致 |
| 9.2 红测试 | e2e T-CAM：renderFit 等大往返 | 失败（未实现） |
| 9.3 实现 | gencode.renderFit/drawQRFit/fitSize；生成器等大显示与导出；扫描器页号语义 + 相机门控移除 + 状态行 | e2e 全绿 + 无头断言 |
| 9.4 交付 | 重建 → 推送 → 复测指引（强调：缺第 p 页就在跳转框输 p） | 用户复测 |

---
## 12. M10 —— 传输级零填充（缺陷增量：requirements §3.8）

真机证据：等大显示 + 新扫描器下，前 7 页正常、第 8 页相机状态行持续"未识别到二维码"。
根因：尾 chunk 短 → 低版本 QR 的稀疏图案在相机链路（对焦/掩模/识别）上与密集 v24 帧行为不同。
根治：comp（v2 为加密前明文，预留 16B tag）零填充至 chunk 整数倍 → 全批帧 d 等长 → 同一 QR 版本 → 尾帧完全同构。
zlib 流自带结束标记：node zlib / pako 实测容忍尾零（新旧接收端均兼容）；gc 取填充后传输流的 CRC（I5/I9）。

| 任务 | 产出 | 验证 |
|---|---|---|
| 10.1 规格增量 | requirements §3.8（R29/R30）/ protocol §2/§9.2/§9.3/I5/I9 / acceptance AC14 / 本节 | 文档一致 |
| 10.2 红测试 | e2e T-PAD：全批 d 等长 + 同一 QR 版本 | 失败 |
| 10.3 实现 | protocol.js frame/frameSecure 零填充（gc 语义同步）；merge 无需改动 | 全量回归绿 |
| 10.4 交付 | 重建 → Mac-as-PC 端到端复现（逐页截图→扫描器+相机模拟）→ 推送 | 用户复测 |


## 13. M11 —— 显示尺寸可调（requirements §3.9 / R31）

| 任务 | 产出 | 验证 |
|---|---|---|
| 11.1 规格增量 | requirements §3.9 / acceptance AC15 / 本节 | 文档一致 |
| 11.2 实现 | 生成器「显示大小」滑杆 300–960（默认 480），实时重绘；导出尺寸不变 | 无头断言 + Mac-as-PC 端到端 |

## 14. M12-M15 —— 二进制文件传输 + q2t 交付前缀（v2.6）

| 任务 | 产出 | 验证 |
|---|---|---|
| 12.1 协议 v3/v4 | `frameFile/fileSecure`（复合流：u32 manifestLen + manifest JSON + 文件字节 → 既有 deflate/零填充/分帧管线）；`Collector` 扩 v3/v4；`merge` 返回 `kind:"file"`（text 路径零变化） | e2e T-FILE 红→绿 |
| 12.2 红测试先行 | T-FILE：合成高熵/低熵/已压缩字节 + 运行时构造最小 xlsx/zip/pdf/docx；乱序重复、中文文件名、fgc 校验、篡改必败、老扫描器拒 v3、I10 等长 | bun/node 双跑 |
| 13.1 生成器拖放 | drop 热区 + File→ArrayBuffer→frameFile；stats 显示文件名/帧数/预计时长；>400KB 预警、>4MB 拒绝；默认显示尺寸降 400（R32） | 无头 AC17 |
| 14.1 扫描器文件卡 | 复原→文件卡片（名/大小/CRC ✓）+ 保存/转发降级链：navigator.share files → a[download] → data: 预览 | e2e + AC19 真机 |
| 15.1 q2t 交付 | build.py 双前缀产出：q2t-*.html 新版；qr2txt-* 冻结（sha1 与 M11 一致断言）；deliver/q2t-delivery.zip；Pages 并存 | AC18 |

依赖顺序：12.x → 13.1 → 14.1 → 15.1；每步红绿循环 + 里程碑提交。

## 15. M16 —— 拼屏多码（requirements §3.11，v2.7）

| 任务 | 产出 | 验证 |
|---|---|---|
| 16.1 规格增量 | requirements §3.11 / acceptance AC20/21 / 本节 | 文档一致 |
| 16.2 红测试 | T-GRID：renderGrid 合成拼屏 → SCAN 多码解码逐格全收；单码图零变化 | bun/node |
| 16.3 gencode | `renderGrid/drawGrid`（K 码拼屏渲染，复用 drawQRFit 整数块数学） | T-GRID |
| 16.4 scanlib | `decodeImageDataMulti`：单码快路径 + 网格假设（2²/3²/4²，内缩 5%）逐格解码 | T-GRID |
| 16.5 生成器 UI | 拼屏选择（1/4/9/16，默认自动）、按屏轮播、跳转高亮、导出拼屏图 | 无头 AC20 |
| 16.6 扫描器 | 相机 tick + 相册 scanFile 接 multi（逐帧入账，状态行累计） | 浏览器端到端 AC21 |


## 16. 风险与对策

| 风险 | 对策 |
|---|---|
| Win7 旧浏览器 JS 特性 | 全程 ES2020 基线；无 optional chaining?.、nullish ?? 依赖（模板内可用但 e2e 在新 Chromium 跑，双保险靠代码评审）；实际验证靠 AC6 |
| iOS file:// 下 file input 不可用（Q1） | 相册模式兜底 + README HTTPS 托管路径 |
| jsQR 屏摄/翻拍识别率 | 帧限 V25、ECC L、生成端模块 ≥ 6px、静区 4；AC8 实测把关 |
| vendor 内联破坏 HTML（`</script>`） | Task 2.1 grep 校验 + build.py 断言 |
## 17. SDD 演进规则

1. 行为变更 → 先改 `specs/`，同一提交内带上代码与测试（反 spec-then-forget）；
2. `specs/protocol.md` §7 不变量是回归测试的固定清单，新不变量必须同步补用例；
3. 需求增删走 `requirements.md` 的 MUST/SHOULD/MAY 评级，验收表同步增删行。

## 18. 执行方式（计划完成后二选一）

1. **本会话逐任务执行**（推荐）：我按 M1→M5 顺序实现，每任务跑验证再提交，里程碑处汇报；
2. **独立会话批量执行**：新开会话加载 `skill://executing-plans`，按本计划检查点推进。
