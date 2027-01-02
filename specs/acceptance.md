# qr2txt 验收标准（Acceptance Criteria）

- 版本: v1.0
- 状态: Baseline
- 原则：每条标准对应一个可执行测试或一段明确的手工步骤；**全部通过才算交付**。自动化条目在本仓库跑，手工条目由用户在目标设备执行并回填状态表。

## A. 自动化（仓库内执行）

### AC1 协议往返（`tests/protocol.test.mjs` + `tests/protocol.test.html`，用例组 T-RT）
给定 0、1、10、500、10000 汉字、含 emoji 与中英混排的文本；
当 `frame()` → 逐帧 `Collector.add`（乱序 + 重复）→ `merge()`；
则 `text` 逐字节等于原文。（空文本按规范报 `ErrEmptyText`，属正向用例）

### AC2 缺帧与错误（用例组 T-ERR）
- 缺帧：complete=false、missing 精确；未收齐 `merge()` → `ErrIncomplete`；
- 篡改：AC1 流程中改坏一帧 `d` 的一个字符 → merge 失败且错误码 ∈ {ErrBase64, ErrCorrupt, ErrChecksum}；
- 非法输入：非 JSON / `v≠1` / 字段缺失 / n、gc 帧间不一致 → 对应错误码。

### AC3 QR 往返（`tests/e2e.test.html`，用例组 T-QR）
每帧 `encodeText` → canvas 渲染 → jsQR 解码，内容与原帧串完全相等；
生成端实际选择的 QR 版本 ≤ 25。

### AC4 端到端（`tests/e2e.test.html`，用例组 T-E2E）
5000 汉字：生成端产帧 → 模拟扫描（jsQR 逐帧、乱序、其中一帧重复）→ Collector → merge → 原文一致；
帧数 `n == ceil(len(comp)/chunk)` 且 ≤ 9999。

### AC5 构建产物（`tools/build.py`）
构建产出 `dist/qr2txt-generator.html`、`dist/qr2txt-scanner.html`；
两产物在断网浏览器中可完成各自主流程（生成端产帧、扫描端相册模式合并 AC4 的帧图）；
产物内无残留占位符，vendor 三库与 protocol.js 各内联恰好一次。

### AC9 口令加密往返（tests/protocol.test.* 用例组 T-ENC）
500 字中文 + 口令：`frameSecure` → 乱序+重复收集 → `mergeSecure(口令)` → 原文逐字节一致；
错误口令 → `ErrPassword`；v1/v2 混批 → `ErrFrameFormat`；空口令 / 对 v2 批次误用同步 `merge()` → 对应错误码。

### AC10 加密端到端（tests/e2e.test.*）
加密帧经 QR 编码 → 像素 → jsQR 解码 → 收集 → `mergeSecure` → 原文一致；
篡改密文（保持 base64 合法）后 `mergeSecure` 必败。

### AC11 交付包（tools/build.py 打包段）
`python3 tools/build.py` 产出 `deliver/qr2txt-delivery.zip`；
zip 通过 `zipfile` 完整性校验（testzip），内容含固定清单（`START-HERE.html`（使用说明，中文名在 Win7 资源管理器会乱码，故用 ASCII 名）、双端单文件、`docs/` 全套、`BUILD-INFO.txt`），zip 内条目名全部 ASCII；
zip 内双端页面与对应磁盘产物逐字节一致；START-HERE.html 断网浏览器可打开。

### AC12 拍照级降质图识别（tests/e2e.test.* 用例组 T-PHOTO，R23）
种子化模拟照片（12MP、二维码占宽 40% 与 22%，±12 噪声 + 轻模糊）：
旧单尺度管线（一律降 1600）存在失败作对照；`SCAN.decodeImageData` 对全部用例解出与原帧一致的字符串。


### AC13 尾帧丢失修复（tests/e2e.test.* 用例组 T-CAM，R26–R28）
等大渲染：`renderFit/drawQRFit` 将全部帧渲染为同一画布边长（≤ 最大帧自然边长），逐帧 QR 往返成立；
页号语义：缺帧 UI 显示"第 p 页"（p = i+1），与生成器跳转框输入语义一致（无头断言）；
相机门控移除 + 状态行存在（无头断言）。

### AC14 传输级零填充（tests/e2e.test.* 用例组 T-PAD，R29/R30）

`frame` / `frameSecure` 全批帧 `d` 等长；`QRGEN.buildFrames` 全批同一 QR 版本（含尾帧）；
往返仍逐字节还原（bun/node 注入 node:zlib 直接 inflate 含尾零流，即顺带验证容忍性）。

### AC15 显示尺寸可调（R31）
生成器含「显示大小」滑杆（300–960，默认 480）；拖动后画布边长实时随动；默认画布 ≤ 500px。


### AC20 拼屏生成（R39/R41/R42）

K=4/9 拼屏：画布总边长不变、每码 1/√K；轮播按屏推进；跳转帧号 → 定位并红框高亮；
导出拼屏图 ⌈n/K⌉ 张。无头断言。

### AC21 多码解码（R40）

拼屏图（合成 renderGrid + 真实页面截图）→ SCAN 多码解码逐格全收（≥K-1 帧/图，
相机/相册共用同一入口）；单码图行为零变化。

### AC22 大网格拍照模式（R43/R44/R45）

K=25/36 网格：renderGrid 渲染（每码 ≥500px）→ SCAN 多码解码逐格全收（≥K-1 帧/图）；
生成器拼屏下拉含 5×5/6×6 档与拍照路径文案；单码/K=4 图行为零变化。

### AC23 v40 密度模式（R46/R47）

高密档（maxVersion 40, chunk 4000）：帧数 ≈ 标准档 ÷2.5；全批等长同 QR 版本（≤40）；
每帧 ≥660px 渲染解码往返成立（乱序收集 → mergeFile 字节一致）；生成器密度下拉 +
高密 stats 对比文案 + 导出拼屏图 660px/码；标准档行为零变化。

### AC24 矩形拼屏与相机帧去重（R48/R49/R50）

矩形拼屏：3×4 贴满 4:3 满幅 12 帧全收；2×4 满幅（格 540px）几何路径全收；
生成器矩形档下拉 + 矩形导出；方形/单码回归零变化。相机调度器：
rVFC 分支存在且 mediaTime 去重，rAF 回退路径行为不变（代码级 + 页面冒烟）。


### AC16 文件 e2e（tests/e2e.test.* 用例组 T-FILE，R33/R34/R35）

高熵/低熵/已压缩三种合成字节 + 运行时构造的最小合法 xlsx/zip/pdf/docx 样本：
v3/v4 乱序+重复收集 → 文件字节逐一致、fgc 必过、文件名（中文/空格）逐字节一致；
篡改任一帧 → 必败；老扫描器收 v3 → `ErrVersion`；v3/v4 全批等长同版本（I10）。

### AC17 生成器拖放与预警（R33/R38）

拖入文件 → 播放器就绪、stats 显示文件名+帧数+预计时长；>400KB 出现时长预警；
>4MB 拒绝并说明。无头浏览器断言。

### AC18 q2t 交付并存（R37）

deliver/q2t-delivery.zip 清单含 q2t-generator.html / q2t-scanner.html；
dist、docs 中 qr2txt-*.html 与 M11 冻结版 sha1 一致（未被覆盖）。

### AC19 保存/转发降级链（R36，真机手工）

iPhone 微信内：复原 xlsx → 「转发」呼出微信分享或文件预览转发；Android 微信 → a[download] 落盘。
## B. 手工（用户在目标设备执行，checklist 见 README.md）

### AC6 平台矩阵 · 生成端
Win7（Chrome 109 或 Firefox ESR 115）、Win10、Win11（Edge、Chrome）打开 `dist/qr2txt-generator.html`，US1 全流程可用。

### AC7 平台矩阵 · 扫描端
iOS Safari（本地文件 + HTTPS 托管各测一次）、Android Chrome、HarmonyOS（2/3/4 或 NEXT 华为浏览器）打开 `dist/qr2txt-scanner.html`，US3 相册模式全流程可用；HTTPS 下 US2 相机模式可用。

### AC8 屏对屏实测
PC 轮播 + 手机相机模式，5000 汉字 ≤ 20 帧，收齐自动合并且 CRC 通过。

## C. 状态记录表（验收时回填）

| AC | 结果 | 设备 / 浏览器 | 日期 | 备注 |
|---|---|---|---|---|
| AC1 | ✅ PASS 12/12（bun / node / 无头 Chromium 三环境一致） | 自动 | 2026-12-07 | tests/protocol.test.mjs + protocol.test.html |
| AC2 | ✅ PASS（乱序/重复/缺帧/篡改/混批次全覆盖） | 自动 | 2026-12-07 | 同上，T-ERR 用例组 |
| AC3 | ✅ PASS（每帧 QR v≤25，编码→像素→jsQR 往返一致） | 自动 | 2026-12-07 | tests/e2e.test.mjs T-QR |
| AC4 | ✅ PASS（5000 字乱序+重复+补扫逐字节还原；3000 字无头驱动 dist 两端一致） | 自动 | 2026-12-07 | e2e T-E2E + dist 页面驱动 |
| AC5 | ✅ PASS（dist 两端 file:// 全流程可用；构建断言/无残留占位符） | 自动 | 2026-12-07 | tools/build.py + 无头浏览器 |
| AC9 | ✅ PASS 9/9 T-ENC（I6/I7/I8、混批、误用 API、空口令全覆盖；bun/node/Chromium） | 自动 | 2026-12-07 | tests/protocol.test.* |
| AC11 | ✅ PASS（zip testzip/固定清单/逐字节一致/条目全 ASCII；START-HERE.html 无头可打开） | 自动 | 2026-12-07 | build.py 打包段 |
| AC12 | ✅ PASS（40%/22% 降质照片：旧管线失败对照 + SCAN 解码==原帧；bun/node/Chromium 10/10；dist 页 2 张 12MP 降质照片 5.4s 全入账并逐字节还原） | 自动 | 2026-12-07 | e2e T-PHOTO |
| AC13 | ✅ PASS（renderFit 等大往返 11/11 bun/node；dist 实测：全帧画布 968px 恒定、缺索引 7 显示"缺第 8 页"+跳转指引、camStatus 存在） | 自动 | 2026-12-07 | e2e T-CAM + 无头 dist 断言 |
| AC14 | ✅ PASS（全批 d 等长/同 QR 版本，e2e 13/13 bun/node；node:zlib 直接 inflate 含尾零流=容忍性证据；Mac-as-PC：480px 显示整页截图 9/9 相册全收、逐字节还原 3000 字） | 自动 | 2026-12-07 | e2e T-PAD + Mac-as-PC |
| AC15 | ✅ PASS（滑杆默认 480、拖到 700 画布实时随动、无头断言；全屏自动放大已实现待真机复核） | 自动 | 2026-12-07 | 无头断言 |
| AC6 | | | | |
| AC7 | | | | |
| AC8 | | | | |

| AC16 | ✅ PASS（T-FILE 8 用例：高熵/真实容器/规范化/篡改/混批/前向保护，bun/node；Mac-as-PC：拖入真实 xlsx → 2 帧 v3 → 相册截图 → 复原文件 CRC 与原文件一致） | 自动 | 2026-12-07 | e2e T-FILE + Mac-as-PC |
| AC17 | ✅ PASS（无头：拖入 → 文件条+stats 文件名/帧数/预计时长；601KB 样本出现"文件偏大约 10 分钟"预警；默认画布 400px） | 自动 | 2026-12-07 | 无头断言 |
| AC18 | ✅ PASS（q2t-delivery.zip 16 文件清单断言；dist/docs qr2txt-* 与 frozen/ sha1 一致；旧 qr2txt-delivery.zip 未触碰） | 自动 | 2026-12-07 | zip 清单 + sha1 |
| AC19 | | 真机 | | 微信 iOS/Android 手工 |
| AC20 | ✅ PASS（无头：拼屏下拉 + badge 区间 + 跳转帧号红框定位（gcInfo 含"红框为跳转目标（第 12 帧）"）；自动 K（13 帧→单码）；导出拼屏图 1500px/张） | 自动 | 2026-12-07 | 无头断言 |
| AC21 | ✅ PASS（T-GRID：renderGrid K=9/4 → decodeImageDataMulti 逐格全收、单码图零变化，bun/node 25/25；浏览器：2 张拼屏图收 13 帧 → 复原文件 CRC 一致） | 自动 | 2026-12-07 | e2e T-GRID + 浏览器 |
| AC22 | ✅ PASS（T-GRID2 3 用例：K=36 逐格全收、K=25 拍照占90%全收、331px 源格阈值回归 9/9，bun/node 28/28；浏览器闭环：真实页面 drawGrid 993px → 12MP 照片模拟（双线性+噪声+边距）→ 扫描器页 9/9 帧 722ms v3；几何层拍照边距 25/25、占70% 24/25；UI 档位 5×5/6×6 + 拍照路径文案 + fsSize 上限 2400） | 自动 | 2026-12-07 | e2e T-GRID2 + 浏览器 |
| AC23 | ✅ PASS（T-DENS 2 用例：16 帧等长同版本 v39、660px+边距乱序往返 16/16 字节级还原、500px 阈值失败锚点；bun/node 30/30；浏览器闭环：页面高密生成 7 帧 v39 ×2.6 文案 → canvas 原尺寸解出 v3 帧 110ms、缩 500px 失败；UI 密度下拉 + 高密 stats 对比 + K 收窄 {1,4,9} + 导出 660px/码） | 自动 | 2026-12-31 | e2e T-DENS + 浏览器 |
| AC24 | ✅ PASS（T-RECT 2 用例：3×4 满幅 4:3 12 帧全收、2×4 满幅 540px/格全收，bun/node 32/32；rVFC 帧去重调度器 + rAF 回退；UI 矩形档 8/12/18/24/32 + 矩形导出 + 几何 g≤8） | 自动 | 2026-12-31 | e2e T-RECT + 代码级 |
