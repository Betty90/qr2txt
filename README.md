# qr2txt — 长文本 ⇄ 多二维码离线传输

把 PC 上的长文本编码成多张二维码，手机扫码自动合并还原。**零安装、可离线、文本不出设备。**

- **PC 端（Windows 7/10/11）**：双击 `dist/qr2txt-generator.html`，浏览器打开即用（Win10/11 用自带 Edge，Win7 用 Chrome 109 / Firefox ESR 115）。
- **手机端（iOS / Android / 鸿蒙，含 HarmonyOS NEXT）**：`dist/qr2txt-scanner.html` 存到手机，浏览器打开即用（iOS Safari / Android Chrome / 华为浏览器）。
- 原理：文本 → zlib 压缩 →（可选）AES-256-GCM 口令加密 → 分帧 → 每帧自描述 JSON 二维码（版本 ≤ 25，屏扫友好）→ 手机按帧号累积（乱序/重复幂等）→ 收齐合并 + CRC32 终验。协议规范见 `specs/protocol.md`（v1 明文 / v2 口令加密）。

## 快速开始

### 场景 A：面对面，屏对屏（最快）

1. **PC**：双击 `dist/qr2txt-generator.html` → 粘贴文本 →（可选）在密码框设置加密口令 → 点「生成二维码」→ 自动全屏轮播（可调帧间隔、步进、跳转重播指定帧）。
2. **手机**：把 `dist/qr2txt-scanner.html` 传到手机（AirDrop / 微信收藏 / 数据线）存入本地，浏览器打开 → 「开启相机」对准 PC 屏幕。
3. 手机自动逐帧收账（进度 n/N，重复扫无影响），收齐震动提示 → 原文展示 → 复制 / 保存 .txt。

> **相机模式需要 HTTPS**：本地打开（file://）时浏览器限制相机。把仓库 push 到 GitHub 后在 Settings → Pages 选 main + `/docs` 目录即可（见下文），之后手机访问该网址，还能「添加到主屏幕」当 App 用。

### 场景 B：异地 / 微信传图（完全离线）

1. PC 生成后点「导出全部 PNG」（浏览器询问是否允许下载多个文件 → 允许）。
2. 把 N 张 `qr2txt-i-of-N.png` 发给对方（**微信请发原图**，或邮件；也可打印，每页 ≤ 2 帧、留边距）。
3. 对方存图进相册 → 打开 `qr2txt-scanner.html` → 「选择二维码图片」多选 → 原文还原。

### 缺帧了怎么办

手机页会精确列出「缺帧：3、5」。回到 PC 生成器，在「跳转」框输入编号 → 「重播该帧」→ 手机补扫该帧即完成。CRC 校验不过时会明确报错，绝不输出错文本。

## 真机验收清单（specs/acceptance.md AC6–AC8）

| # | 设备 / 浏览器 | 操作 | 结果 | 日期 |
|---|---|---|---|---|
| AC6 | Win7 + Chrome 109（或 Firefox ESR 115） | 打开 dist 生成器，粘贴 5000 字生成 | □ | |
| AC6 | Win10 + Edge | 同上 | □ | |
| AC6 | Win11 + Edge / Chrome | 同上 | □ | |
| AC7 | iOS Safari（本地文件 + HTTPS 各一次） | 扫描器相册模式；HTTPS 下相机模式 | □ | |
| AC7 | Android Chrome | 同上 | □ | |
| AC7 | 鸿蒙（2/3/4 或 NEXT 华为浏览器） | 同上 | □ | |
| AC8 | PC 轮播 + 手机相机 | 5000 字 ≤ 20 帧，收齐自动合并，CRC ✓ | □ | |

自动化验收（AC1–AC5、AC9–AC11）已在本仓库全绿：`bun tests/protocol.test.mjs`（21/21，含 v2 加密用例）、`bun tests/e2e.test.mjs`（8/8，含加密 QR 往返）、双击 `tests/protocol.test.html` / `tests/e2e.test.html`（各 PASS）、交付包 AC11（zip 完整性/固定清单/逐字节一致，build.py 内建断言）、无头浏览器驱动 dist 两端全流程（3000 字乱序+重复注入 → 逐字节还原；加密流含错口令重试 → 正口令还原）。

## 交付包（拷贝即用）

`deliver/qr2txt-delivery.zip` 由 `python3 tools/build.py` 一键产出（zipfile 完整性与固定清单自动校验，条目名全 ASCII 避免 Win7 解压乱码）：

```
qr2txt/
├── START-HERE.html        ← 使用说明（浏览器打开：PC 导入 / iPhone 两种安装 / 验收清单）
├── qr2txt-generator.html  ← 拷到 Windows PC，双击即用
├── qr2txt-scanner.html    ← AirDrop/微信发到手机，存本地打开
├── docs/                  ← PWA 部署集（见下节）
└── BUILD-INFO.txt         ← 构建时间 / 源码提交
```

## HTTPS 托管（可选，启用相机 + PWA）

仓库里的 `docs/` 目录就是完整静态站点（PWA manifest、Service Worker 离线缓存、图标、落地页）：

1. 把本仓库 push 到 GitHub → Settings → Pages → Branch: `main`，Folder: `/docs` → Save。
2. 手机访问 `https://<用户名>.github.io/<仓库名>/`。
3. iOS Safari：分享 → 添加到主屏幕；Android / Edge / Chrome：菜单 → 安装应用。之后有图标、全屏运行、断网可用。
4. 页面是纯静态的，解码全部在手机浏览器内完成——**文本不会发到任何服务器**（服务仅是静态文件 CDN）。

## 容量速查

| 文本量 | 约帧数（中文散文） | 轮播时长（800ms/帧） |
|---|---|---|
| 1,000 字 | ~4 帧 | ~3 秒 |
| 5,000 字 | ~10 帧 | ~8 秒 |
| 10,000 字 | ~20 帧 | ~16 秒 |

每帧 QR 版本 ≤ 25（117×117 模块），屏幕对屏幕扫描友好；正文高度重复时压缩率更高、帧数更少。

## 常见问题

- **iOS 打开本地 html 没有相机按钮**：正常，file:// 无相机权限。用相册模式，或按上文托管到 HTTPS。
- **微信里扫不出来 / 微信里打开页面**：微信「扫一扫」识别的是相机流，帧图请走「相册识别」，发图务必勾选「原图」；在微信里打开本页面时，请点右上角「…」→ **在 Safari 中打开**（微信内置浏览器对选图/相机支持不完整，页面会自动提示）。
- **现场拍照识别失败**：v2.2 已内置多尺度拍照解码（12MP 照片、二维码占画面 22% 以上均可识别，约 2~3 秒/张）。若仍失败：让二维码**占画面 1/3 以上**、正对、避免反光；识别结果会在页面逐张列出（✅ 已入账 / ❌ 未识别）。
- **导出多张 PNG 浏览器只下一张**：首次多文件下载会询问「允许下载多个文件」，点允许即可。
- **打印扫描识别率低**：每页别排太密，帧图间留 ≥ 8mm，纸面平整避免反光。
- **口令加密（v2）**：生成器密码框留空 = 明文（v1，任何人扫码可读）；填写口令 = v2 加密帧（PBKDF2 200k 迭代 + AES-256-GCM），扫码方需输入相同口令才能还原，错口令可无限重试、绝不输出半文。注意：口令需另行告知对方（电话/口头），二维码里不携带口令。

## 开发者

```bash
python3 tools/build.py        # 一键产出 dist/ + docs/ + deliver/qr2txt-delivery.zip（Python 3.6+）
bun tests/protocol.test.mjs   # 协议单测 21 条（含 v2 加密；node 亦可）
bun tests/e2e.test.mjs        # QR 往返 + 端到端 + 加密 8 条（node 亦可）
bun tests/gen_frames.mjs /tmp/qr2txt_e2e 3000 [密码]   # 生成测试帧图（带密码 = v2 加密帧）
```

- 规格三件套在 `specs/`（协议的唯一权威是 `specs/protocol.md`；改协议先改 spec 再改码）。
- 实现分层：`src/protocol.js`（协议核心，两端共用）→ `src/gencode.js`（生成端核心）→ `src/*.template.html`（UI 模板，占位符由 `tools/build.py` 内联 vendor 三库组装成单文件）。
- vendor 三库（MIT）来源与版本见 `vendor/LICENSES.md`。

## 目录

```
dist/     交付物（生成器 / 扫描器单文件）
docs/     PWA 静态站点（GitHub Pages：main 分支 /docs 目录）
deliver/  传输交付包 qr2txt-delivery.zip
src/      源码（协议库 / 生成端库 / 两端模板 / 使用说明）
vendor/   内联三方库
tests/    协议单测 + e2e（bun/node/浏览器三形态）
specs/    SDD 规格三件套        plan/  编码计划
tools/    build.py
```
