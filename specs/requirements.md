# qr2txt 需求规格（Requirements）

- 版本: v2.1（2026-12-07：增补 §3.5 交付包）
- 状态: Baseline，待用户评审
- 上游文档: 无（本文件是源头）
- 下游文档: `specs/protocol.md`、`specs/acceptance.md`、`plan/coding-plan.md`

## 1. 问题陈述

PC（Windows 7/10/11）上的一段长文本（数百至数万汉字，UTF-8），需要在**不联网、不安装任何软件**的前提下，通过多张二维码转移到手机（iOS / Android / HarmonyOS 2/3/4 与 HarmonyOS NEXT），并在手机上完整、可靠地还原为原文。

前期已确认的技术事实：

- 单张二维码上限为 V40-L 字节模式 2953 字节 ≈ 980 汉字，长文本必须分帧；
- 主流手机相机不支持 Structured Append 自动合并，因此两端均由本项目实现，采用自定义分帧协议；
- 先例：欧盟数字新冠证书（zlib+Base45 单码）、txqr / BC-UR（多帧二维码流）。

## 2. 用户故事

| # | 故事 |
|---|---|
| US1 | PC 用户双击打开一个 HTML 文件，粘贴或导入文本，一键生成全部二维码帧，可全屏轮播、逐帧步进、跳转重播指定帧、导出 PNG。 |
| US2 | 手机用户打开客户端页面，举相机对准 PC 屏幕，客户端自动逐帧收集并去重，显示进度 n/N，收齐后自动合并出原文。 |
| US3 | 手机用户把若干帧图片（微信收图/截图）存入相册，在客户端批量选择，客户端识别合并出原文。 |
| US4 | 缺帧时客户端明确列出缺失帧编号；PC 端可跳转/重播该帧补扫。 |
| US5 | 原文可整段复制、可保存 .txt；CRC 校验通过/失败有明确标识。 |

## 3. 需求（逐条可验证）

### 3.1 生成端（PC，Windows 7/10/11）

- R1 **MUST** 单文件 HTML，浏览器打开即用；无网络、无安装、无运行时依赖。
- R2 **MUST** 兼容 Windows 7 的 Chrome 109 / Firefox ESR 115 及 Win10/11 的 Edge / Chrome（JS 特性基线 ES2020）。
- R3 **MUST** 支持 UTF-8 任意文本（中文/英文/emoji），提供粘贴与 .txt 文件导入两种输入。
- R4 **MUST** 帧大小受控：每帧二维码版本 ≤ 25（117×117 模块）；超限时自动缩小分片重切。
- R5 **MUST** 提供：全屏轮播（帧间隔 500–2000ms 可调）、暂停/继续、上一帧/下一帧、跳转指定帧、全部导出 PNG。
- R6 **MUST** 每帧 UI 显示 `i/n` 角标与全文 CRC32 值。
- R7 **SHOULD** 1 万汉字生成耗时 ≤ 3s。

### 3.2 扫描端（iOS / Android / HarmonyOS）

- R8 **MUST** 单文件 HTML；相册批量模式在 file:// 本地打开即可用（完全离线）。
- R9 **MUST** 相机实时模式在安全上下文（HTTPS）下自动启用；自动去重、进度显示、收齐自动合并。
- R10 **MUST** 兼容 iOS Safari、Android Chrome、HarmonyOS 2/3/4 浏览器、HarmonyOS NEXT 华为浏览器（ArkWeb）。
- R11 **MUST** 缺帧时列出缺失编号集合。
- R12 **MUST** 合并后 CRC 校验；失败时明确报错，绝不静默输出损坏文本。
- R13 **MUST** 原文一键复制、下载 .txt。
- R14 **SHOULD** 收齐时有提示音/震动（Web API 可用时）。

### 3.3 协议（两端共同）

- R15 **MUST** 分帧协议 v1 严格按 `specs/protocol.md` 实现；两端共享同一 `src/protocol.js`。
- R16 **MUST** 帧乱序、重复、部分缺失时的行为符合协议语义。

### 3.4 加密（v2 增补）

- R17 **MUST** 生成端支持可选口令：设置后走协议 v2（PBKDF2-HMAC-SHA256 + AES-256-GCM），帧标记 `v:2`；未设置时与 v1 行为完全一致。
- R18 **MUST** 扫描端对 v2 批次要求输入口令；错误口令报 `ErrPassword` 并允许重试，绝不输出文本。v1 批次零变化。
- R19 **MUST** 仅支持 v1 的旧扫描端收到 v2 帧时明确提示版本不匹配（ErrVersion），不静默失败。

### 3.5 交付包（v2.1 增补）

- R20 **MUST** 一条命令（`python3 tools/build.py`）产出全部交付物：`dist/` 双端单文件、`docs/` PWA 部署集（GitHub Pages 选 main 分支 `/docs` 目录即可启用）、`deliver/qr2txt-delivery.zip` 传输包。
- R21 **MUST** 交付包含《使用说明.html》（浏览器直开、可打印）：Windows PC 导入、iPhone 两种安装路径（本地文件相册模式 / HTTPS PWA 安装到主屏幕）、Android 与鸿蒙用法、真机验收清单。
- R22 **MUST** zip 内容结构与完整性自动校验（zipfile testzip + 固定清单断言；zip 内双端页面与 `dist/` 产物逐字节一致）。

## 4. 非目标（v1 明确不做）

- N1 原生 App（Swift / Kotlin / ArkTS）：需开发者账号、签名、上架或侧载，无法"直接生成可用"；Web 客户端已覆盖三端。若未来需要原生化，按协议规范重写客户端即可。
- N2 ~~加密~~：已于 v2 落地（见 §3.4 / protocol.md §9），不再是待办。
- N3 纠删码/喷泉码：v2 候选（帧数 > 30 且环境恶劣时才有必要）。
- N4 在线托管/短链接服务：另一条路线，不属于本项目（仅 README 提供可选静态托管指引）。
- N5 多语言 UI。

## 5. 开放问题

| # | 问题 | 决策方式 | 决策时间 |
|---|---|---|---|
| Q1 | iOS Safari 以 file:// 打开本地 HTML 时 `<input type=file>` 是否可用 | M5 真机验收；不可用则兜底 HTTPS 托管 | M5 |
| Q2 | Win7 Chrome 109 连续多文件下载的权限提示行为 | M5 真机验收 | M5 |
