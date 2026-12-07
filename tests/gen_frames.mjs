// tests/gen_frames.mjs —— 生成 e2e 帧图（PNG）与原文，供无头浏览器驱动 dist 扫描页。
// 用法：bun tests/gen_frames.mjs [输出目录=/tmp/qr2txt_e2e] [文本字符数=3000]
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import qrcodeLib from "../vendor/qrcode-generator.js";
import QR2TXTlib from "../src/protocol.js";
import pakoLib from "../vendor/pako.min.js";
import QRGEN from "../src/gencode.js";

globalThis.qrcode = qrcodeLib;
globalThis.QR2TXT = QR2TXTlib;
globalThis.pako = pakoLib;

const outDir = process.argv[2] || "/tmp/qr2txt_e2e";
const nChars = parseInt(process.argv[3] || "3000", 10);
const pw = process.argv[4] || "";              // 第 4 参数 = 口令（启用 v2 加密帧）

function variedCJK(n) {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(0x4E00 + (i * 7919) % 20000);
  return s;
}

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function pngEncode(width, height, rgba) {      // RGB、filter 0 的最小合法 PNG
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;                                 // bit depth
  ihdr[9] = 2;                                 // color type RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;              // filter: none
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4, di = y * (width * 3 + 1) + 1 + x * 3;
      raw[di] = rgba[si]; raw[di + 1] = rgba[si + 1]; raw[di + 2] = rgba[si + 2];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function qrToRGBA(qr, scale, border) {         // 与 drawQR 同构：模块 → 像素（含静区）
  const n = qr.getModuleCount();
  const size = (n + border * 2) * scale;
  const data = new Uint8ClampedArray(size * size * 4);
  data.fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.isDark(r, c)) continue;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const o = (((border + c) * scale + dy) * size + (border + r) * scale + dx) * 4;
      data[o] = data[o + 1] = data[o + 2] = 0;
    }
  }
  return { data, size };
}

const text = variedCJK(nChars);
const F = pw ? await QRGEN.buildFramesSecure(text, { password: pw })
             : QRGEN.buildFrames(text);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, "frames"), { recursive: true });
for (const i of F.frames.map((_, i) => i).reverse()) {   // 乱序写文件：喂给扫描端验证乱序容忍
  const { data, size } = qrToRGBA(F.qrs[i], 6, 4);
  fs.writeFileSync(
    path.join(outDir, "frames", "frame-" + String(i).padStart(2, "0") + ".png"),
    pngEncode(size, size, data));
}
fs.writeFileSync(path.join(outDir, "original.txt"), text, "utf-8");
console.log(JSON.stringify({
  outDir: outDir, n: F.n, gc: F.gc, chars: text.length, v: F.v, encrypted: !!pw,
  framesDir: path.join(outDir, "frames"),
}));
