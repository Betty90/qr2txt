// tests/cam_sim.mjs —— 受控实验：验证"最后一帧更小 → 相机视场下系统性解不出"
// 机制：最后一 chunk 是压缩流尾巴（更短）→ QR 版本更低 → 生成器按模块数×8 显示 → 画布更小
//      → 手机在"大帧刚好可解"的距离/相机分辨率下，小帧模块像素不足 → 始终缺最后一帧。
// 运行：bun tests/cam_sim.mjs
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
function areaResample(data, w, h, k) {      // k 可 >1（放大）或 <1（缩小）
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
function addNoise(data, amp) {
  for (let i = 0; i < data.length; i += 4) {
    const d = Math.random() * 2 * amp - amp;
    data[i] += d; data[i + 1] += d; data[i + 2] += d;
  }
}
function decode(px) {
  const r = jsQR(px.data, px.w, px.h, { inversionAttempts: "dontInvert" });
  return r && r.data ? r.data : null;
}
function qrFittedRGBA(qr, targetSize, border) {   // 等大显示：按目标边长铺满（模块可为小数）
  const n = qr.getModuleCount();
  const k = targetSize / (n + border * 2);
  const data = new Uint8ClampedArray(targetSize * targetSize * 4);
  data.fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.isDark(r, c)) continue;
    const x0 = Math.round((border + r) * k), x1 = Math.round((border + r + 1) * k);
    const y0 = Math.round((border + c) * k), y1 = Math.round((border + c + 1) * k);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const o = (y * targetSize + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = 0;
    }
  }
  return { data, size: targetSize };
}

// 模拟用户场景：8 帧、尾 chunk 很短
let F = null, text = "";
for (let nChars = 3000; nChars < 4200; nChars += 25) {
  const t = variedCJK(nChars);
  const f = QRGEN.buildFrames(t);
  const tail = JSON.parse(f.frames[f.frames.length - 1]).d.length;
  if (f.n === 8 && tail <= 160) { F = f; text = t; break; }   // 极端小尾（v2~v5 迷你码）
}
if (!F) { F = QRGEN.buildFrames(text = variedCJK(3400)); }
const maxDisp = Math.max(...F.qrs.map(q => (q.getModuleCount() + 8) * 8));
const dispSizes = F.qrs.map(qr => (qr.getModuleCount() + 8) * 8);
console.log("帧数 n =", F.n, "  各帧版本:", F.versions.join(","));
console.log("各帧显示边长(px):", dispSizes.join(", "));
console.log("尾帧/最大帧 =", (dispSizes[7] / maxDisp * 100).toFixed(0) + "%\n");

// 模拟相机视场（含微信内置浏览器常见的中低分辨率）逐帧判断
for (const [k, amp, label] of [
  [0.50, 8, "中等：~" + Math.round(maxDisp * 0.50) + "px"],
  [0.40, 8, "稍远：~" + Math.round(maxDisp * 0.40) + "px"],
  [0.32, 8, "微信低分辨率：~" + Math.round(maxDisp * 0.32) + "px"],
  [0.26, 8, "微信低分辨率+远：~" + Math.round(maxDisp * 0.26) + "px"],
  [0.20, 10, "极端：~" + Math.round(maxDisp * 0.20) + "px"],
]) {
  const cur = F.qrs.map((qr, i) => {
    const px = qrToRGBA(qr, 8, 4);                     // 现状：按自身模块×8 显示
    const cam = areaResample(px.data, px.size, px.size, k);
    addNoise(cam.data, amp);
    return decode(cam) === F.frames[i];
  });
  const norm = F.qrs.map((qr, i) => {                  // 修复：全部按最大帧边长等大显示
    const px = qrFittedRGBA(qr, maxDisp, 4);
    const cam = areaResample(px.data, px.size, px.size, k);
    addNoise(cam.data, amp);
    return decode(cam) === F.frames[i];
  });
  const missCur = cur.map((ok, i) => ok ? null : i).filter(x => x !== null);
  const missNorm = norm.map((ok, i) => ok ? null : i).filter(x => x !== null);
  console.log(`[${label}]`);
  console.log(`  现状(各自尺寸): ${cur.map(x => x ? "✅" : "❌").join(" ")}  缺: ${missCur.length ? missCur.join(",") : "无"}`);
  console.log(`  等大显示修复后: ${norm.map(x => x ? "✅" : "❌").join(" ")}  缺: ${missNorm.length ? missNorm.join(",") : "无"}`);
}
