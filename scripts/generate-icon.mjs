import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

export const ICON_SIZE = 512;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodeRgbaPng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0))
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothCoverage(dist, aa = 1.0) {
  return clamp01(0.5 - dist / aa);
}

function blendPixel(buf, idx, r, g, b, alpha) {
  if (alpha <= 0) return;
  const a = clamp01(alpha);
  const dstA = buf[idx + 3] / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  const dstR = buf[idx];
  const dstG = buf[idx + 1];
  const dstB = buf[idx + 2];
  buf[idx] = Math.round((r * a + dstR * dstA * (1 - a)) / outA);
  buf[idx + 1] = Math.round((g * a + dstG * dstA * (1 - a)) / outA);
  buf[idx + 2] = Math.round((b * a + dstB * dstA * (1 - a)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function mixRgb(c1, c2, t) {
  const k = clamp01(t);
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * k),
    Math.round(c1[1] + (c2[1] - c1[1]) * k),
    Math.round(c1[2] + (c2[2] - c1[2]) * k)
  ];
}

function sdRoundedRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sdPolygon(px, py, pts) {
  let d = Infinity;
  let inside = false;
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    const segDist = sdSegment(px, py, xj, yj, xi, yi);
    if (segDist < d) d = segDist;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside ? -d : d;
}

function sampleCubicBezier(p0, p1, p2, p3, steps = 24) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x =
      u * u * u * p0[0] +
      3 * u * u * t * p1[0] +
      3 * u * t * t * p2[0] +
      t * t * t * p3[0];
    const y =
      u * u * u * p0[1] +
      3 * u * u * t * p1[1] +
      3 * u * t * t * p2[1] +
      t * t * t * p3[1];
    out.push([x, y]);
  }
  return out;
}

function rotatePoint(pt, angleRad, cx = 256, cy = 256) {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return [cx + pt[0] * cos - pt[1] * sin, cy + pt[0] * sin + pt[1] * cos];
}

function buildSymmetricPetal(angleDeg, tipY, ctrlX, ctrlY1, ctrlY2) {
  const angleRad = (angleDeg * Math.PI) / 180;
  const rightSide = sampleCubicBezier([0, -24], [ctrlX, ctrlY1], [ctrlX + 8, ctrlY2], [0, tipY], 22);
  const leftSide = sampleCubicBezier([0, tipY], [-ctrlX - 8, ctrlY2], [-ctrlX, ctrlY1], [0, -24], 22);
  const combined = [...rightSide, ...leftSide.slice(1, -1)];
  return {
    angleRad,
    poly: combined.map((pt) => rotatePoint(pt, angleRad)),
    highlightPoly: leftSide.map((pt) => rotatePoint(pt, angleRad))
  };
}

const TILE_TOP_LEFT = [251, 253, 255]; // #fbfdff
const TILE_BOTTOM_RIGHT = [232, 239, 254]; // #e8effe
const TILE_BORDER = [76, 110, 245]; // #4c6ef5
const PETAL_BACK_TIP = [145, 167, 255]; // #91a7ff
const PETAL_BACK_BASE = [92, 124, 250]; // #5c7cfa
const PETAL_FRONT_TIP = [116, 143, 252]; // #748ffc
const PETAL_FRONT_MID = [76, 110, 245]; // #4c6ef5
const PETAL_FRONT_BASE = [54, 79, 199]; // #364fc7
const STAMEN_HALO = [244, 247, 255]; // #f4f7ff
const STAMEN_CORE_INNER = [30, 43, 92]; // #1e2b5c
const STAMEN_CORE_OUTER = [54, 79, 199]; // #364fc7
const STAMEN_JEWEL = [237, 242, 255]; // #edf2ff

export function renderNovelStudioIcon(size = ICON_SIZE) {
  const scale = size / 512;
  const rgba = Buffer.alloc(size * size * 4);

  const backPetals = [45, 135, 225, 315].map((deg) =>
    buildSymmetricPetal(deg, -176, 36, -76, -136)
  );
  const frontPetals = [0, 90, 180, 270].map((deg) =>
    buildSymmetricPetal(deg, -192, 36, -84, -146)
  );

  for (let py = 0; py < size; py++) {
    const y = (py + 0.5) / scale;
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / scale;
      const idx = (py * size + px) * 4;

      // 1. Soft porcelain-white rounded square base + hairline border
      const baseDist = sdRoundedRect(x, y, 256, 256, 232, 232, 112);
      const outerAlpha = smoothCoverage(baseDist, 1.3);
      if (outerAlpha <= 0) continue;

      const tGrad = clamp01(((x - 48) + (y - 36)) / 856);
      const bgRgb = mixRgb(TILE_TOP_LEFT, TILE_BOTTOM_RIGHT, tGrad);
      blendPixel(rgba, idx, bgRgb[0], bgRgb[1], bgRgb[2], outerAlpha);

      const borderDist = Math.abs(baseDist + 1) - 1;
      blendPixel(
        rgba,
        idx,
        TILE_BORDER[0],
        TILE_BORDER[1],
        TILE_BORDER[2],
        0.16 * smoothCoverage(borderDist, 1.2) * outerAlpha
      );

      // Subtle ambient cornflower glow behind the crown
      const radialDist = Math.hypot(x - 256, y - 256);
      if (radialDist < 185) {
        const glowAlpha = 0.18 * (1 - radialDist / 185);
        blendPixel(rgba, idx, PETAL_FRONT_TIP[0], PETAL_FRONT_TIP[1], PETAL_FRONT_TIP[2], glowAlpha);
      }

      // 2. Back layer: 4 diagonal petals
      const tBack = clamp01((radialDist - 24) / 152);
      const backRgb = mixRgb(PETAL_BACK_BASE, PETAL_BACK_TIP, tBack);
      for (const petal of backPetals) {
        const d = sdPolygon(x, y, petal.poly);
        const a = smoothCoverage(d, 1.2);
        if (a > 0) {
          blendPixel(rgba, idx, backRgb[0], backRgb[1], backRgb[2], a);
        }
      }

      // 3. Front layer: 4 cardinal petals with radial gradient & subtle facet highlight
      const tFront = clamp01((radialDist - 24) / 168);
      const frontRgb =
        tFront < 0.42
          ? mixRgb(PETAL_FRONT_BASE, PETAL_FRONT_MID, tFront / 0.42)
          : mixRgb(PETAL_FRONT_MID, PETAL_FRONT_TIP, (tFront - 0.42) / 0.58);
      for (const petal of frontPetals) {
        const d = sdPolygon(x, y, petal.poly);
        const a = smoothCoverage(d, 1.2);
        if (a > 0) {
          blendPixel(rgba, idx, frontRgb[0], frontRgb[1], frontRgb[2], a);
          const hl = smoothCoverage(sdPolygon(x, y, petal.highlightPoly), 1.2);
          if (hl > 0) {
            blendPixel(rgba, idx, 255, 255, 255, 0.12 * hl * a);
          }
        }
      }

      // 4. Center porcelain halo + deep-blue stamen core + luminous center jewel
      const haloDist = radialDist - 42;
      blendPixel(rgba, idx, STAMEN_HALO[0], STAMEN_HALO[1], STAMEN_HALO[2], smoothCoverage(haloDist, 1.2));

      const coreDist = radialDist - 30;
      const coreAlpha = smoothCoverage(coreDist, 1.2);
      if (coreAlpha > 0) {
        const coreRgb = mixRgb(STAMEN_CORE_INNER, STAMEN_CORE_OUTER, clamp01(radialDist / 30));
        blendPixel(rgba, idx, coreRgb[0], coreRgb[1], coreRgb[2], coreAlpha);
      }

      const jewelDist = radialDist - 9;
      blendPixel(
        rgba,
        idx,
        STAMEN_JEWEL[0],
        STAMEN_JEWEL[1],
        STAMEN_JEWEL[2],
        smoothCoverage(jewelDist, 1.1)
      );
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

export function generateIconFile(outPath = resolve("build/icon.png"), size = ICON_SIZE) {
  mkdirSync(dirname(outPath), { recursive: true });
  const pngBuffer = renderNovelStudioIcon(size);
  writeFileSync(outPath, pngBuffer);
  return { outPath, bytes: pngBuffer.length, size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = generateIconFile();
  console.log(`[generate:icon] Wrote ${result.outPath} (${result.size}x${result.size}, ${result.bytes} bytes)`);
}
