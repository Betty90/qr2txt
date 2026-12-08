# qr2txt 分帧协议（v1 / v2）（Protocol Specification）


- 版本: 2（v1 全兼容；v2 = 可选口令加密，见 §9）
- 状态: Baseline
- 本文件是协议的**唯一权威来源**。`src/protocol.js` 的实现必须与之一致；行为与规范冲突时，先改本文件、跑全量测试，再改代码。

## 1. 数据流

```
编码（PC 生成端）:
  text --UTF-8--> bytes --zlib(RFC1950, level 9)--> comp --零填充至 chunk 整数倍--> stream --按 chunk 字节切片--> chunks[i]
  chunk_i --base64--> d_i --组装 JSON--> frame 串 --QR byte 模式, ECC L, 版本≤25--> 图像

解码（手机扫描端）:
  QR 内容 --JSON 解析--> {i, d} 存入 Map（按 i 去重）
  收齐 n 帧 --> 按 i 升序 --> 逐帧 base64 解码 --> 拼接字节(含尾零) --> inflate(zlib 流自带结束标记，容忍尾零) --> UTF-8 --> crc32 拼接流 比对 gc --> 原文
```

## 2. 帧格式

帧是 QR 字节模式承载的一段 UTF-8 JSON 文本：

```json
{"v":1,"i":3,"n":17,"gc":"1a2b3c4d","d":"<base64>"}
```

| 字段 | 类型 | 约束 |
|---|---|---|
| `v` | int | 协议版本，必须 == 1 |
| `i` | int | 帧序号，0 ≤ i < n |
| `n` | int | 总帧数，1 ≤ n ≤ 9999 |
| `gc` | string | `crc32(stream)` 的 8 位小写十六进制（stream = 零填充后的传输流；未填充时即 comp） |
| `d` | string | chunk 的标准 base64（`A-Za-z0-9+/`，含 `=` padding，严格模式） |

**传输级零填充（v2.4，R29）**：comp 以 0x00 填充至 `n × chunk`（n = ceil(len(comp)/chunk)），使**全部帧的 `d` 等长**→ 全批同一个 QR 版本 → 尾帧与其它帧完全同构（显示/对焦/掩模/识别行为一致）。zlib 流自带 Adler-32 结束标记，接收端直接 inflate 即忽略尾零（node zlib 与 pako 均已实测容忍；旧接收端同样兼容）。comp 恰为 chunk 整数倍时不填充。

**QR 约束**（生成端职责，协议层不感知）：byte 模式、ECC L、版本 ≤ 25。若超限，生成端将 chunk 减半重新分帧，下限 50 字节。

## 3. 收集语义（扫描端）

- 状态为 `Map<i, d>`。加入与已有 `i` 相同的帧是**幂等操作**：保留先到者，后到者标记 duplicate 并忽略。
- **乱序容忍**：加入顺序无关。
- **完成判据**：`Map.size == n`（`n` 从任意一帧获知；不同帧的 `n` 或 `gc` 不一致视为帧组混杂，报 `ErrFrameFormat`）。
- **缺失报告**：`missing = {0..n-1} \ Map.keys()`，升序列表。

## 4. 合并与校验（仅 complete 后允许）

1. 按 `i` 升序逐帧 `b64dec(d_i)` —— 任一帧失败 → `ErrBase64`，携带该帧号；
2. 拼接得到 `comp'`，`inflate(comp')` —— 失败 → `ErrCorrupt`；
3. `TextDecoder("utf-8", {fatal:true})` 解码 —— 失败 → `ErrCorrupt`；
4. `crc32(comp')` 十六进制与帧内 `gc` 比对 —— 不符 → `ErrChecksum`。

任一步失败返回结构化错误 `{ok:false, code, frame?, message}`；UI 必须把 code 翻译成人话并展示。**不允许在任何失败路径下输出文本。**

## 5. 边界与错误码

| 错误码 | 触发 |
|---|---|
| `ErrEmptyText` | `frame()` 输入空文本 |
| `ErrTooMany` | 分片数 > 9999 |
| `ErrFrameFormat` | JSON 解析失败 / 字段缺失或类型错误 / 范围越界 / n、gc 帧间不一致 |
| `ErrVersion` | `v != 1`（提示两端协议版本不匹配） |
| `ErrIncomplete` | 未收齐即调用 `merge()` |
| `ErrBase64` | base64 非法（含 padding 位置错误） |
| `ErrCorrupt` | inflate 失败或 UTF-8 致命解码失败 |
| `ErrChecksum` | CRC32 比对失败 |

## 6. 接口契约（`src/protocol.js`，UMD：全局 `QR2TXT` + CommonJS 导出）

```js
QR2TXT.configure({deflate, inflate})          // 注入 zlib 实现；缺省用全局 pako
QR2TXT.frame(text, {chunk=800})               // → {frames: string[], n, gc, chunk}
QR2TXT.decodeFrame(frameStr)                  // → {v,i,n,gc,d}；失败抛 {code, message}
class QR2TXT.Collector {
  add(frameStr)      // → {ok, i, n, duplicate, complete, have, missing:[...]}
  state()            // → {n, have, missing}
  merge()            // complete → {ok:true, text}；否则 {ok:false, code, frame?, message}
}
QR2TXT.crc32(Uint8Array)  // → uint32
QR2TXT.hex8(number)       // → uint32 的 8 位小写十六进制字符串（帧 gc 一致性断言用）
QR2TXT.b64enc(Uint8Array) / QR2TXT.b64dec(string)   // 严格 base64
QR2TXT.E                  // 错误码常量表
```

`deflate` 输入 `Uint8Array` 返回 zlib 流 `Uint8Array`（等价 Python `zlib.compress(data, 9)`）；`inflate` 为其逆。

## 7. 实现级不变量（测试必须覆盖）

- I1 任意文本（0/1/10/500/10000 汉字、emoji、中英混排）：逐帧 decodeFrame → Collector（乱序+重复）→ merge().text 逐字节等于原文。
- I2 帧序任意打乱、同一帧重复加入：结果不变。
- I3 缺帧：complete = false 且 missing 精确。
- I4 篡改任一帧 `d` 的一个 base64 字符：merge() 必须失败（ErrBase64 / ErrCorrupt / ErrChecksum 之一），不得静默还原。
- I5 `gc == hex(crc32(零填充后的传输流))`（未填充时即 zlib 流本身）。
- I9（v2.4，全协议）`frame` / `frameSecure` 产生的**全部帧 `d` 等长**（comp 加密前零填充至 chunk 整数倍）；生成端全批同一 QR 版本，尾帧与其余帧完全同构。

## 8. 演进规则

- `v` 字段是唯一前向兼容开关；接收端遇到不支持的 `v` 一律拒绝并提示（当前实现支持 1、2）。
- chunk 默认值、QR 版本上限等生成端参数调整**不**构成协议版本变化；帧格式（字段/语义）任何变化必须 bump `v` 并先更新本文件。

## 9. v2 扩展：口令加密（2026-12-07 增补）

### 9.1 动机
v1 的 zlib 只是压缩，任何拿到帧图的人都能还原。v2 在压缩之后增加 AES-GCM 认证加密：密钥由发送方口令派生，扫码方输入相同口令才能还原。v2 为**可选路径**：不设口令时生成端行为与 v1 完全一致。

### 9.2 数据流（在 v1 的 comp 外套一层加密）

编码: text → UTF-8 → zlib → comp → 零填充（使 ct = comp + 16B GCM tag 恰为 chunk 整数倍）→ stream → AES-256-GCM(key, iv) → ct → 按 chunk 切片（全等长）→ 帧(v=2)
      key = PBKDF2-HMAC-SHA256(口令, salt=es, 迭代=ek, 32 字节)
还原: 帧收集（同 v1 语义）→ 拼接 → ct → 解密 → stream(含尾零) → CRC32 比对 gc → inflate → text
```

### 9.3 帧格式 v2

```json
{"v":2,"i":3,"n":17,"gc":"1a2b3c4d","d":"<base64>","es":"<salt b64>","ev":"<iv b64>","ek":200000}
```

- `gc` 语义（v2.4 起）：**crc32(零填充后的明文 stream)**（解密成功后校验；GCM tag 是第一层完整性）；旧批次无填充时 stream 即 comp，语义等价；
- `es` = 16 字节随机盐；`ev` = 12 字节随机 IV；`ek` = PBKDF2 迭代次数（默认 200000）；
- 同一批次所有帧的 `es/ev/ek` 必须一致，与 `n/gc` 同等一致性约束（违反 → `ErrFrameFormat`）；
- 字节预算：v2 帧总长 ≤ 1250（e 三字段约 +56 字符，默认 chunk=800 仍满足，QR 版本上限 25 不变）。

### 9.4 密码学参数（两端必须一致实现）

| 项 | 取值 |
|---|---|
| KDF | PBKDF2-HMAC-SHA256，salt=`es`，迭代=`ek`，输出 32 字节 |
| 加密 | AES-256-GCM（WebCrypto `AES-GCM`），IV 12 字节，tag 128 位随密文输出 |
| 口令 | 非空字符串，按 UTF-8 原始字节参与 KDF，**不做** Unicode 规范化 |
| 依赖 | `globalThis.crypto.subtle`（浏览器 / node≥20 / bun 原生可用；缺失 → `ErrCrypto`） |

### 9.5 接口（异步；v1 同步 API 保持零变化）

```js
await QR2TXT.frameSecure(text, {chunk=800, password})    // → {frames(v=2), n, gc, chunk}
await collector.mergeSecure(password)                    // → {ok:true, text} | {ok:false, code, ...}
```

- `Collector` 同时接受 v1/v2 帧；单批次内 `v` 不一致 → `ErrFrameFormat`；
- 对 v2 批次调用同步 `merge()` → `ErrEncrypted`（提示改用 `mergeSecure`）；对 v1 批次调用 `mergeSecure` → 同理；
- 新错误码：`ErrCrypto`（环境无 WebCrypto）、`ErrPassword`（GCM 认证失败：口令错误或密文损坏）、`ErrEncrypted`（加密状态与合并方法不匹配）。空口令 / 非字符串口令 → `ErrFrameFormat`。
### 9.6 v2 追加不变量

- I6 `frameSecure → mergeSecure(正确口令)` 乱序+重复 → 原文逐字节一致；
- I7 错误口令 → `ErrPassword`，任何失败路径**绝不输出文本**；
- I8 篡改任一帧 `d`（保持 base64 合法）→ `mergeSecure` 必败（`ErrPassword`/`ErrBase64` 之一）。

### 9.7 兼容（含 v2.4 零填充互通）

`decodeFrame` 接受 `v ∈ {1,2}`；v1 行为零变化（既有 12 条回归测试保障）。仅支持 v1 的旧扫描端收到 v2 帧 → `ErrVersion` 提示升级（符合 §8）。


## 10. v3/v4 扩展：二进制文件传输（v2.6，M12-M15）

### 10.1 核心思路：帧格式零改动

文件不发明新帧结构——把「manifest + 文件字节」拼成**复合流**，当作 v1/v2 的负载走既有管线（deflate → 零填充 → 等长分帧）。M10 的全批等长、同一 QR 版本、尾帧同构不变量**自动继承**。

```
编码:  file bytes ┐
       manifest  ┴─→ 复合流 = [u32 BE: manifestLen][manifest JSON UTF-8][file bytes]
                 → deflate → 零填充 → 等长分帧 → 帧格式不变（§2），仅 v 取 3/4
解码:  收齐 n 帧 → inflate → 复合流 → 读 u32 → 切出 manifest → 校验 fgc == crc32(file) → Blob
```

- `v=3`：明文文件（复合流走 v1 语义）；`v=4`：加密文件（复合流整体作为明文进 §9 加密语义，**文件名一并保密**）；
- `Collector` 同时接受 `v ∈ {1,2,3,4}`，单批内 `v` 混杂 → `ErrFrameFormat`；老扫描器收到 v3/v4 → `ErrVersion`（提示换 q2t 新版，§8 兼容规则不变）；
- `merge()`/`mergeSecure()` 返回值扩展为 `{ok:true, kind:"text"|"file", text?, file?}`，`file = {name, mime, size, bytes}`；文本路径零变化。

### 10.2 manifest 规范

```json
{"t":"file","name":"报价单.xlsx","mime":"application/vnd...","size":104857,"fgc":"a1b2c3d4"}
```

| 字段 | 约束 |
|---|---|
| `t` | 必须为 `"file"`（非此值按损坏处理） |
| `name` | basename（剥离路径分隔符 `/ \ :`），UTF-8 ≤ 200 字节，空/超限 → `ErrFrameFormat` |
| `mime` | 可选；缺省时扫描端按扩展名映射，无映射 → `application/octet-stream` |
| `size` | 文件字节数，必须 == 复合流剩余长度，否则 `ErrCorrupt` |
| `fgc` | `crc32(file bytes)` 8 位小写十六进制；校验失败 → `ErrCorrupt`（第二层完整性，独立于 gc/GCM） |

### 10.3 不变量（I9 之外追加）

- I10 v3/v4 全批帧 `d` 等长、同一 QR 版本（继承零填充）；
- I11 v3/v4 乱序+重复收集 → 文件字节逐一致 + `fgc` 必过；篡改任一帧 → `ErrCorrupt`/`ErrPassword` 必败；
- I12 文件名含中文/空格/特殊字符 → 往返后逐字节一致（basename 规范化仅发生在编码前）。

### 10.4 容量与时长（UI 层策略，协议不强制）

- 协议硬上限：`n ≤ 9999` 帧 × chunk 800B ≈ 7.8MB（deflated）；
- 生成端软策略：deflated > 400KB（≈500 帧）→ 显示预计扫码分钟数；> 4MB → 拒绝并说明（`ErrTooMany` 前置）。