// tests/gen_photo.mjs —— 生成"模拟手机拍照"的降质帧图（12MP、QR 占 40% 宽、模糊+噪声），
// 供无头浏览器驱动 dist 扫描页验证 R23 多尺度修复。
// 用法：bun tests/gen_photo.mjs [输出目录=/tmp/qr2txt_photo] [字符数=500]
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

const outDir = process.argv[2] || "/tmp/qr2txt_photo";
const nChars = parseInt(process.argv[3] || "500", 10);

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function variedCJK(n) {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(0x4E00 + (i * 7919) % 20000);
  return s;
}
function qrToRGBA(qr, scale, border) {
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
function degradedPhoto(qrData, qrSize, photoW, photoH, qrFrac, seed) {
  const rnd = mulberry32(seed);
  const data = new Uint8ClampedArray(photoW * photoH * 4);
  for (let i = 0; i < photoW * photoH; i++) {
    const v = 135 + (rnd() * 24 - 12);
    data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
  }
  const qw = Math.floor(photoW * qrFrac);
  const k = qw / qrSize;
  const ox = (photoW - qw) >> 1, oy = (photoH - qw) >> 1;
  for (let y = 0; y < qw; y++) for (let x = 0; x < qw; x++) {
    const sx = Math.min(qrSize - 1, (x / k) | 0), sy = Math.min(qrSize - 1, (y / k) | 0);
    const si = (sy * qrSize + sx) * 4, di = ((oy + y) * photoW + (ox + x)) * 4;
    data[di] = qrData[si]; data[di + 1] = qrData[si + 1]; data[di + 2] = qrData[si + 2];
  }
  const src = data.slice();
  for (let y = 0; y < photoH; y++) for (let x = 0; x < photoW; x++) {
    let R = 0, G = 0, B = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= photoH || xx < 0 || xx >= photoW) continue;
      const o = (yy * photoW + xx) * 4;
      R += src[o]; G += src[o + 1]; B += src[o + 2]; n++;
    }
    const o = (y * photoW + x) * 4;
    data[o] = R / n; data[o + 1] = G / n; data[o + 2] = B / n;
  }
  for (let i = 0; i < data.length; i += 4) {
    const d = rnd() * 24 - 12;
    data[i] += d; data[i + 1] += d; data[i + 2] += d;
  }
  return { data, w: photoW, h: photoH };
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
function pngEncode(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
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

const text = variedCJK(nChars);
const F = QRGEN.buildFrames(text);
const Fphotos = [];
for (let i = 0; i < F.n; i++) {
  const qr = qrToRGBA(F.qrs[i], 8, 4);
  Fphotos.push(degradedPhoto(qr.data, qr.size, 3024, 4032, 0.40, 7 + i * 35));
}
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, "frames"), { recursive: true });
for (let i = 0; i < Fphotos.length; i++) {
  fs.writeFileSync(path.join(outDir, "frames", "photo-" + String(i).padStart(2, "0") + ".png"),
                   pngEncode(Fphotos[i].w, Fphotos[i].h, Fphotos[i].data));
}
fs.writeFileSync(path.join(outDir, "original.txt"), text, "utf-8");
console.log(JSON.stringify({ outDir, n: F.n, chars: text.length, photo: "3024x4032 QR40% 全帧降质" }));
