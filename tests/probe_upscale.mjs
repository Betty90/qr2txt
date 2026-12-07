// 一次性探针：找 v24 QR 在"原生 jsQR 失败、2× 上采样成功"的确定性尺寸
import qrcodeLib from "../vendor/qrcode-generator.js";
import QR2TXTlib from "../src/protocol.js";
import pakoLib from "../vendor/pako.min.js";
import jsQR from "../vendor/jsQR.js";
import QRGEN from "../src/gencode.js";

globalThis.qrcode = qrcodeLib;
globalThis.QR2TXT = QR2TXTlib;
globalThis.pako = pakoLib;

function variedCJK(n) {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(0x4E00 + (i * 7919) % 20000);
  return s;
}
function resample(data, w, h, k) {
  const nw = Math.max(1, Math.round(w * k)), nh = Math.max(1, Math.round(h * k));
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const x0 = Math.floor(x / k), x1 = Math.min(w, Math.ceil((x + 1) / k));
    const y0 = Math.floor(y / k), y1 = Math.min(h, Math.ceil((y + 1) / k));
    let R = 0, G = 0, B = 0, n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const o = (yy * w + xx) * 4;
      R += data[o]; G += data[o + 1]; B += data[o + 2]; n++;
    }
    const o = (y * nw + x) * 4;
    out[o] = R / n; out[o + 1] = G / n; out[o + 2] = B / n; out[o + 3] = 255;
  }
  return { data: out, w: nw, h: nh };
}
function dec(px) {
  const w = px.w || px.size, h = px.h || px.size;
  const r = jsQR(px.data, w, h, { inversionAttempts: "dontInvert" });
  return r && r.data ? r.data : null;
}

const F = QRGEN.buildFrames(variedCJK(500));
console.log("版本:", F.versions[0], "帧串长度:", F.frames[0].length);
for (const size of [130, 150, 170, 190, 210, 240]) {
  const px = QRGEN.renderFit ? QRGEN.renderFit(F.qrs[0], size, 4) : null;
  if (!px) { console.log("renderFit 未实现"); break; }
  const up = resample(px.data, px.size, px.size, 2);
  console.log(`边长 ${size}px（模块 ${(size / (F.qrs[0].getModuleCount() + 8)).toFixed(2)}px）: 原生 ${dec(px) ? "✅" : "❌"}   2×上采样(${up.w}px) ${dec(up) ? "✅" : "❌"}`);
}
