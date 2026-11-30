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

function sampleCubicBezier(p0, p1, p2, p3, steps = 20) {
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

function buildBookPolygon() {
  const topLeft = sampleCubicBezier([104, 252], [156, 238], [212, 248], [256, 278], 18);
  const topRight = sampleCubicBezier([256, 278], [300, 248], [356, 238], [408, 252], 18);
  const bottomRight = sampleCubicBezier([408, 386], [356, 372], [300, 382], [256, 410], 18);
  const bottomLeft = sampleCubicBezier([256, 410], [212, 382], [156, 372], [104, 386], 18);
  return [...topLeft, ...topRight.slice(1), ...bottomRight, ...bottomLeft.slice(1)];
}

function sdPolyline(px, py, pts) {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const seg = sdSegment(px, py, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    if (seg < d) d = seg;
  }
  return d;
}

export function renderNovelStudioIcon(size = ICON_SIZE) {
  const scale = size / 512;
  const rgba = Buffer.alloc(size * size * 4);

  const bookPoly = buildBookPolygon();
  const nibPoly = [
    [256, 88],
    [314, 206],
    [288, 272],
    [224, 272],
    [198, 206]
  ];
  const nibRightFacet = [
    [256, 88],
    [314, 206],
    [288, 272],
    [256, 272]
  ];
  const ribbonPoly = [
    [332, 378],
    [364, 378],
    [364, 436],
    [348, 422],
    [332, 436]
  ];

  const ruledLines = [
    { pts: sampleCubicBezier([132, 288], [166, 280], [200, 286], [232, 300], 12), alpha: 0.95 },
    { pts: sampleCubicBezier([132, 320], [166, 312], [200, 318], [232, 332], 12), alpha: 0.7 },
    { pts: sampleCubicBezier([132, 352], [166, 344], [198, 350], [224, 360], 12), alpha: 0.55 },
    { pts: sampleCubicBezier([380, 288], [346, 280], [312, 286], [280, 300], 12), alpha: 0.95 },
    { pts: sampleCubicBezier([380, 320], [346, 312], [312, 318], [280, 332], 12), alpha: 0.7 },
    { pts: sampleCubicBezier([380, 352], [346, 344], [314, 350], [288, 360], 12), alpha: 0.55 }
  ];

  for (let py = 0; py < size; py++) {
    const y = (py + 0.5) / scale;
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / scale;
      const idx = (py * size + px) * 4;

      // 1. Base warm paper rounded square + dark ink frame
      const baseDist = sdRoundedRect(x, y, 256, 256, 232, 232, 104);
      const outerAlpha = smoothCoverage(baseDist - 7, 1.3);
      if (outerAlpha <= 0) continue;

      const tGrad = clamp01(((x - 64) + (y - 48)) / 800);
      const bgR = Math.round(251 - tGrad * 9);
      const bgG = Math.round(249 - tGrad * 12);
      const bgB = Math.round(244 - tGrad * 18);

      // Fill background inside outer stroke
      blendPixel(rgba, idx, bgR, bgG, bgB, outerAlpha);

      // Subtle inner amber hairline
      const innerRingDist = Math.abs(sdRoundedRect(x, y, 256, 256, 212, 212, 86)) - 1.5;
      blendPixel(rgba, idx, 212, 163, 115, 0.35 * smoothCoverage(innerRingDist, 1.2));

      // Dark ink outer border
      const borderDist = Math.abs(baseDist) - 7;
      blendPixel(rgba, idx, 31, 35, 40, smoothCoverage(borderDist, 1.3));

      // 2. Bookmark ribbon (under bottom edge of right page)
      const ribbonDist = sdPolygon(x, y, ribbonPoly);
      blendPixel(rgba, idx, 139, 92, 46, smoothCoverage(ribbonDist, 1.2));
      blendPixel(rgba, idx, 31, 35, 40, smoothCoverage(Math.abs(ribbonDist) - 3.5, 1.2));

      // 3. Open book pages
      const bookDist = sdPolygon(x, y, bookPoly);
      const bookFillA = smoothCoverage(bookDist, 1.2);
      if (bookFillA > 0) {
        blendPixel(rgba, idx, 255, 253, 248, bookFillA);
      }

      // Spine crease & ruled ink lines clipped inside book
      if (bookDist < 2) {
        const spineDist = sdSegment(x, y, 256, 278, 256, 410) - 4.5;
        blendPixel(rgba, idx, 31, 35, 40, smoothCoverage(spineDist, 1.2));

        for (const line of ruledLines) {
          const lineDist = sdPolyline(x, y, line.pts) - 3.0;
          blendPixel(rgba, idx, 212, 163, 115, line.alpha * smoothCoverage(lineDist, 1.2));
        }
      }

      // Book ink outline
      blendPixel(rgba, idx, 31, 35, 40, smoothCoverage(Math.abs(bookDist) - 5.5, 1.2));

      // 4. Fountain pen nib
      const nibDist = sdPolygon(x, y, nibPoly);
      const nibFillA = smoothCoverage(nibDist, 1.2);
      if (nibFillA > 0) {
        const nt = clamp01((y - 88) / 208);
        const nR = Math.round(212 + nt * (139 - 212));
        const nG = Math.round(163 + nt * (92 - 163));
        const nB = Math.round(115 + nt * (46 - 115));
        blendPixel(rgba, idx, nR, nG, nB, nibFillA);

        const facetDist = sdPolygon(x, y, nibRightFacet);
        blendPixel(rgba, idx, 139, 92, 46, 0.32 * smoothCoverage(facetDist, 1.1));
      }
      // Nib outline
      blendPixel(rgba, idx, 31, 35, 40, smoothCoverage(Math.abs(nibDist) - 5.5, 1.2));

      // Nib slit and breather hole
      const slitDist = sdSegment(x, y, 256, 96, 256, 196) - 3.5;
      blendPixel(rgba, idx, 31, 35, 40, smoothCoverage(slitDist, 1.1));

      const holeDist = Math.hypot(x - 256, y - 204) - 13;
      blendPixel(rgba, idx, 248, 246, 241, smoothCoverage(holeDist, 1.1));
      blendPixel(rgba, idx, 31, 35, 40, smoothCoverage(Math.abs(holeDist) - 3.5, 1.1));

      // Nib collar
      const collarDist = sdRoundedRect(x, y, 256, 285, 38, 13, 8);
      blendPixel(rgba, idx, 31, 35, 40, smoothCoverage(collarDist, 1.2));
      const trimDist = sdRoundedRect(x, y, 256, 284, 26, 3, 3);
      blendPixel(rgba, idx, 212, 163, 115, smoothCoverage(trimDist, 1.1));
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
