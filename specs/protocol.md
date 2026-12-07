# qr2txt 分帧协议 v1（Protocol Specification）

- 版本: 1
- 状态: Baseline
- 本文件是协议的**唯一权威来源**。`src/protocol.js` 的实现必须与之一致；行为与规范冲突时，先改本文件、跑全量测试，再改代码。

## 1. 数据流

```
编码（PC 生成端）:
  text --UTF-8--> bytes --zlib(RFC1950, level 9)--> comp --按 chunk 字节切片--> chunks[i]
  chunk_i --base64--> d_i --组装 JSON--> frame 串 --QR byte 模式, ECC L, 版本≤25--> 图像

解码（手机扫描端）:
  QR 内容 --JSON 解析--> {i, d} 存入 Map（按 i 去重）
  收齐 n 帧 --> 按 i 升序 --> 逐帧 base64 解码 --> 拼接字节 --> inflate --> UTF-8 --> crc32 比对 gc --> 原文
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
| `gc` | string | `crc32(comp)` 的 8 位小写十六进制 |
| `d` | string | chunk 的标准 base64（`A-Za-z0-9+/`，含 `=` padding，严格模式） |

**字节预算**：JSON 总长 ≤ 1250 字节。默认 `chunk = 800` 字节 → base64 1068 字符 + JSON 头约 50 字符 ≈ 1118 字节，落在 V25-L 字节容量（1273 字节）内并留有余量。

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
- I5 `gc == hex(crc32(zlib 流))`。

## 8. 演进规则

- `v` 字段是唯一前向兼容开关；接收端遇到 `v != 1` 一律拒绝并提示。
- chunk 默认值、QR 版本上限等生成端参数调整**不**构成协议版本变化；帧格式（字段/语义）任何变化必须 bump `v` 并先更新本文件。
