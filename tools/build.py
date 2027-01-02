#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""qr2txt/q2t 构建：把模板中的占位符替换为内联库，产出
  dist/    纯单文件交付物（离线双击即用，无 PWA 代码）
             q2t-generator.html / q2t-scanner.html（v2.6：文本+文件 v1–v4）
             qr2txt-*.html = M11 冻结版（R37：从 frozen/ 恢复并 sha1 断言，永不覆盖）
  docs/    PWA 部署集（GitHub Pages 选 main 分支 /docs 目录即可启用）
  deliver/ 传输交付包 q2t-delivery.zip（使用说明 + 双端单文件 + docs/ + 交付信息）
用法：python3 tools/build.py    （Python 3.6+，无第三方依赖）
"""
import pathlib
import struct
import sys
import zlib
import subprocess
import zipfile
from datetime import datetime


ROOT = pathlib.Path(__file__).resolve().parent.parent

REV = "dev"
try:
    REV = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"],
        cwd=str(ROOT), stderr=subprocess.DEVNULL).decode().strip() or "dev"
    # 构建先于提交：徽章差一拍曾致"版本对不上"困扰——工作树含未提交的 src/ 变更时加 d 后缀
    dirty = subprocess.check_output(["git", "status", "--porcelain", "--", "src/", "tools/"],
        cwd=str(ROOT), stderr=subprocess.DEVNULL).decode().strip()
    if dirty:
        REV += "d"
except Exception:
    pass

INLINE = [
    "vendor/pako.min.js",
    "vendor/qrcode-generator.js",
    "vendor/jsQR.js",
    "src/protocol.js",
    "src/gencode.js",
    "src/scanlib.js",
]

PWA_HEAD = """<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="theme-color" content="#0e6efc">
<script>if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  });
}</script>"""

SW_JS = """// qr2txt/q2t service worker：缓存优先，首次访问后完全离线
var CACHE = "qr2txt-v11";
var ASSETS = ["./", "./index.html", "./q2t-generator.html", "./q2t-scanner.html",
              "./qr2txt-generator.html", "./qr2txt-scanner.html",
              "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png"];
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); })
    .then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET") return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
    return hit || fetch(e.request);
  }));
});
"""

MANIFEST = """{
  "name": "qr2txt · 长文本二维码传输",
  "short_name": "qr2txt",
  "description": "PC 生成多张二维码，手机扫码合并还原长文本，全程离线。",
  "start_url": "./index.html",
  "scope": "./",
  "display": "standalone",
  "background_color": "#f4f5fa",
  "theme_color": "#0e6efc",
  "lang": "zh-CN",
  "icons": [
    { "src": "icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
"""

INDEX_HTML = """<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>qr2txt · 长文本二维码传输</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="theme-color" content="#0e6efc">
<style>
  body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
         background: #f4f5fa; color: #1a1c2e; margin: 0; padding: 32px 16px; }
  .wrap { max-width: 560px; margin: 0 auto; }
  h1 { font-size: 26px; }
  p.lead { color: #66708a; line-height: 1.7; }
  a.card { display: block; background: #fff; border: 1px solid #e2e4ee; border-radius: 14px;
           padding: 20px; margin: 14px 0; text-decoration: none; color: inherit; }
  a.card b { display: block; font-size: 18px; color: #0e6efc; margin-bottom: 6px; }
  a.card span { color: #66708a; font-size: 14px; }
  .tip { font-size: 13px; color: #8892ac; line-height: 1.7; }
</style>
<script>if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  });
}</script>
</head>
<body>
<div class="wrap">
  <h1>q2t · qr2txt</h1>
  <p class="lead">PC 生成多张二维码 → 手机扫码合并还原<b>文本或文件</b>（docx/xlsx/pdf/zip…）。<br>
  纯静态页面、首次访问后离线可用、数据不出设备。</p>
  <a class="card" href="q2t-generator.html"><b>q2t 生成器 · PC 端（新版）</b>
    <span>粘贴文本 / 拖入文件 → 自适应分帧 → 全屏轮播 / 导出 PNG · 支持口令加密</span></a>
  <a class="card" href="q2t-scanner.html"><b>q2t 扫描器 · 手机端（新版）</b>
    <span>相机实时扫 / 相册批量识别 → 文本复制保存 / 文件复原转发 · 兼容老批次</span></a>
  <a class="card" href="qr2txt-generator.html"><b>qr2txt 生成器（旧版，仅文本）</b>
    <span>冻结版本：与已分发文件完全一致</span></a>
  <a class="card" href="qr2txt-scanner.html"><b>qr2txt 扫描器（旧版，仅文本）</b>
    <span>冻结版本：扫不了文件帧（v3/v4），文件请用 q2t 新版</span></a>
  <p class="tip">「安装」：iOS Safari 分享 → 添加到主屏幕；Android/Edge/Chrome 菜单 → 安装应用。</p>
</div>
</body>
</html>
"""

# ---------- 极简 PNG 编码器（RGBA / RGB） ----------
def _chunk(t, d):
    return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

def png_rgba(width, height, rgba):
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw += rgba[y * stride:(y + 1) * stride]
    return (b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) +
            _chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + _chunk(b"IEND", b""))

def _white_grid(g=17):
    """17×17 感知网格：三个定位角（外环白 + 中心白）+ 右下点缀，QR 意象。"""
    grid = [[False] * g for _ in range(g)]
    def put_finder(ox, oy):
        for dy in range(7):
            for dx in range(7):
                ring = dx in (0, 6) or dy in (0, 6)
                core = 2 <= dx <= 4 and 2 <= dy <= 4
                if ring or core:
                    grid[oy + dy][ox + dx] = True
    put_finder(2, 2)
    put_finder(8, 2)
    put_finder(2, 8)
    for (x, y) in [(10, 10), (12, 10), (14, 10), (10, 12), (14, 12), (10, 14), (13, 14)]:
        grid[y][x] = True
    return grid

def icon_png(size):
    g = _white_grid()
    u = size // 17
    pad = (size - u * 17) // 2
    px = bytearray(size * size * 4)
    blue = bytes((14, 110, 252, 255))     # #0e6efc
    white = bytes((255, 255, 255, 255))
    for y in range(size):
        for x in range(size):
            gx = (x - pad) // u if pad <= x < pad + u * 17 else -1
            gy = (y - pad) // u if pad <= y < pad + u * 17 else -1
            is_white = 0 <= gx < 17 and 0 <= gy < 17 and g[gy][gx]
            o = (y * size + x) * 4
            px[o:o + 4] = white if is_white else blue
    return png_rgba(size, size, px)

def build_page(tpl, out, variant):
    html = (ROOT / tpl).read_text(encoding="utf-8")
    html = html.replace("@@BUILD@@", REV)
    inlined = []
    for marker in INLINE:
        tag = "<!--@%s-->" % marker
        if tag not in html:
            continue
        content = (ROOT / marker).read_text(encoding="utf-8")
        if "</script" in content:
            sys.exit("FATAL: %s 含 </script>，不能安全内联" % marker)
        banner = "/* === inlined: %s === */" % marker
        if banner in html:
            sys.exit("FATAL: %s 在 %s 中重复出现" % (marker, tpl))
        html = html.replace(tag, "<script>\n" + banner + "\n" + content + "\n</script>")
        inlined.append(marker)
    pwa_tag = "<!--@pwa-->"
    if pwa_tag in html:
        html = html.replace(pwa_tag, PWA_HEAD if variant == "docs" else "")
    if "<!--@" in html:
        sys.exit("FATAL: %s 存在未替换的占位符" % tpl)
    need = ["vendor/pako.min.js", "src/protocol.js"]
    if "generator" in tpl:
        need += ["vendor/qrcode-generator.js", "src/gencode.js"]
    if "scanner" in tpl:
        need += ["vendor/jsQR.js", "src/scanlib.js"]
    for m in need:
        if html.count("/* === inlined: %s === */" % m) != 1:
            sys.exit("FATAL: %s 中 %s 必须恰好内联一次（实际 %d 次）"
                     % (tpl, m, html.count("/* === inlined: %s === */" % m)))
    outp = ROOT / out
    outp.parent.mkdir(parents=True, exist_ok=True)
    outp.write_text(html, encoding="utf-8")
    print("built %-34s %9d bytes  (inlined: %s)" % (out, len(html.encode("utf-8")), ", ".join(inlined)))
def main():
    # ---- q2t 新版（v2.6：文本 + 文件 v1–v4） ----
    build_page("src/generator.template.html", "dist/q2t-generator.html", "dist")
    build_page("src/scanner.template.html", "dist/q2t-scanner.html", "dist")
    build_page("src/generator.template.html", "docs/q2t-generator.html", "docs")
    build_page("src/scanner.template.html", "docs/q2t-scanner.html", "docs")
    # ---- qr2txt 旧版：M11 字节冻结（R37：永不覆盖，从 frozen/ 恢复 + sha1 断言） ----
    restore_frozen()
    h = ROOT / "docs"
    h.mkdir(parents=True, exist_ok=True)
    (h / "manifest.webmanifest").write_text(MANIFEST, encoding="utf-8")
    (h / "sw.js").write_text(SW_JS, encoding="utf-8")
    (h / "index.html").write_text(INDEX_HTML, encoding="utf-8")
    for name, size in (("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)):
        data = icon_png(size)
        (h / name).write_bytes(data)
        print("built docs/%-26s %9d bytes" % (name, len(data)))
    package()
    print("OK")

def restore_frozen():
    """R37：把 M11 冻结版写回 dist/ 与 docs/，并断言 sha1 与 frozen/ 一致（AC18）。"""
    pairs = [
        ("frozen/dist-qr2txt-generator.html", "dist/qr2txt-generator.html"),
        ("frozen/dist-qr2txt-scanner.html", "dist/qr2txt-scanner.html"),
        ("frozen/docs-qr2txt-generator.html", "docs/qr2txt-generator.html"),
        ("frozen/docs-qr2txt-scanner.html", "docs/qr2txt-scanner.html"),
    ]
    import hashlib
    for src, dst in pairs:
        s = (ROOT / src).read_bytes()
        (ROOT / dst).write_bytes(s)
        d = (ROOT / dst).read_bytes()
        if hashlib.sha1(s).hexdigest() != hashlib.sha1(d).hexdigest():
            sys.exit("FATAL: 冻结校验失败 %s" % dst)
        print("frozen %-32s %9d bytes  (sha1 OK)" % (dst, len(s)))


def package():
    """R20/R22/R37：组装并校验 deliver/q2t-delivery.zip（新前缀，不触碰旧 qr2txt-delivery.zip）。"""
    deliver = ROOT / "deliver"
    deliver.mkdir(parents=True, exist_ok=True)
    zip_path = deliver / "q2t-delivery.zip"
    if zip_path.exists():
        zip_path.unlink()
    info = ["q2t 交付包（qr2txt v2.6：文本 + 文件传输）",
            "构建时间: " + datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "协议版本: v1/v3（明文 文本/文件）/ v2/v4（口令加密 文本/文件）",
            "兼容: q2t 扫描器可扫 v1–v4（含旧 qr2txt 批次）；老扫描器仅 v1/v2",
            "适用: Windows 7/10/11 · iOS · Android · HarmonyOS"]
    try:
        rev = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(ROOT), stderr=subprocess.DEVNULL).decode().strip()
        info.append("源码提交: " + rev)
    except Exception:
        pass
    entries = [
        ("src/guide.html", "q2t/START-HERE.html"),
        ("dist/q2t-generator.html", "q2t/q2t-generator.html"),
        ("dist/q2t-scanner.html", "q2t/q2t-scanner.html"),
        ("dist/qr2txt-generator.html", "q2t/legacy/qr2txt-generator.html"),
        ("dist/qr2txt-scanner.html", "q2t/legacy/qr2txt-scanner.html"),
    ]
    for p in sorted((ROOT / "docs").rglob("*")):
        if p.is_file():
            entries.append((str(p.relative_to(ROOT)),
                            "q2t/docs/" + p.relative_to(ROOT / "docs").as_posix()))
    with zipfile.ZipFile(str(zip_path), "w", zipfile.ZIP_DEFLATED) as z:
        for src, arc in entries:
            z.write(str(ROOT / src), arc)
        z.writestr("q2t/BUILD-INFO.txt", "\n".join(info) + "\n")
    # ---- R22/R37：完整性与固定清单断言（AC18） ----
    import hashlib
    with zipfile.ZipFile(str(zip_path)) as z:
        if z.testzip() is not None:
            sys.exit("FATAL: zip 校验失败（testzip）")
        names = set(z.namelist())
        need = ["q2t/START-HERE.html", "q2t/q2t-generator.html",
                "q2t/q2t-scanner.html", "q2t/legacy/qr2txt-generator.html",
                "q2t/legacy/qr2txt-scanner.html", "q2t/BUILD-INFO.txt",
                "q2t/docs/index.html", "q2t/docs/manifest.webmanifest",
                "q2t/docs/sw.js", "q2t/docs/icon-192.png",
                "q2t/docs/icon-512.png", "q2t/docs/apple-touch-icon.png",
                "q2t/docs/q2t-generator.html", "q2t/docs/q2t-scanner.html",
                "q2t/docs/qr2txt-generator.html", "q2t/docs/qr2txt-scanner.html"]
        for n in need:
            if n not in names:
                sys.exit("FATAL: zip 缺少 %s" % n)
        for arc, disk in [("q2t/q2t-generator.html", "dist/q2t-generator.html"),
                          ("q2t/q2t-scanner.html", "dist/q2t-scanner.html"),
                          ("q2t/docs/q2t-generator.html", "docs/q2t-generator.html"),
                          ("q2t/docs/q2t-scanner.html", "docs/q2t-scanner.html"),
                          ("q2t/legacy/qr2txt-generator.html", "frozen/dist-qr2txt-generator.html"),
                          ("q2t/legacy/qr2txt-scanner.html", "frozen/dist-qr2txt-scanner.html"),
                          ("q2t/docs/qr2txt-generator.html", "frozen/docs-qr2txt-generator.html"),
                          ("q2t/docs/qr2txt-scanner.html", "frozen/docs-qr2txt-scanner.html")]:
            if z.read(arc) != (ROOT / disk).read_bytes():
                sys.exit("FATAL: zip 内 %s 与 %s 不一致" % (arc, disk))
        count = len(names)
    print("built deliver/q2t-delivery.zip      %9d bytes  (%d files, integrity + manifest OK)"
          % (zip_path.stat().st_size, count))


if __name__ == "__main__":
    main()
