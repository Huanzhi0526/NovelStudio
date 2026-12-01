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

function buildPetalPolygon(base, c1, c2, tip, r1, r2) {
  const sideA = sampleCubicBezier(base, c1, c2, tip, 16);
  const sideB = sampleCubicBezier(tip, r1, r2, base, 16);
  return [...sideA, ...sideB.slice(1, -1)];
}

function buildBookPolygon() {
  const topLeft = sampleCubicBezier([104, 260], [156, 246], [212, 256], [256, 286], 18);
  const topRight = sampleCubicBezier([256, 286], [300, 256], [356, 246], [408, 260], 18);
  const bottomRight = sampleCubicBezier([408, 390], [356, 376], [300, 386], [256, 414], 18);
  const bottomLeft = sampleCubicBezier([256, 414], [212, 386], [156, 376], [104, 390], 18);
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

const INK = [27, 35, 59]; // #1b233b
const CORNFLOWER_LIGHT = [116, 143, 252]; // #748ffc
const CORNFLOWER_MID = [76, 110, 245]; // #4c6ef5
const CORNFLOWER_DEEP = [54, 79, 199]; // #364fc7
const NIB_ICE = [237, 242, 255]; // #edf2ff

export function renderNovelStudioIcon(size = ICON_SIZE) {
  const scale = size / 512;
  const rgba = Buffer.alloc(size * size * 4);

  const outerPetals = [
    buildPetalPolygon([256, 262], [202, 246], [128, 214], [102, 168], [134, 156], [198, 176]),
    buildPetalPolygon([256, 262], [310, 246], [384, 214], [410, 168], [378, 156], [314, 176]),
    buildPetalPolygon([256, 254], [210, 218], [166, 154], [166, 98], [198, 106], [234, 156]),
    buildPetalPolygon([256, 254], [302, 218], [346, 154], [346, 98], [314, 106], [278, 156])
  ];

  const innerPetals = [
    buildPetalPolygon([256, 258], [202, 232], [146, 184], [134, 128], [168, 128], [218, 168]),
    buildPetalPolygon([256, 258], [310, 232], [366, 184], [378, 128], [344, 128], [294, 168]),
    buildPetalPolygon([256, 244], [224, 196], [218, 124], [256, 76], [294, 124], [288, 196])
  ];

  const bookPoly = buildBookPolygon();
  const nibPoly = [
    [256, 106],
    [310, 214],
    [286, 278],
    [226, 278],
    [202, 214]
  ];
  const nibRightFacet = [
    [256, 106],
    [310, 214],
    [286, 278],
    [256, 278]
  ];
  const ribbonPoly = [
    [332, 380],
    [364, 380],
    [364, 438],
    [348, 424],
    [332, 438]
  ];

  const ruledLines = [
    { pts: sampleCubicBezier([132, 296], [166, 288], [200, 294], [232, 308], 12), alpha: 0.9 },
    { pts: sampleCubicBezier([132, 326], [166, 318], [200, 324], [232, 338], 12), alpha: 0.65 },
    { pts: sampleCubicBezier([132, 356], [166, 348], [198, 354], [224, 364], 12), alpha: 0.48 },
    { pts: sampleCubicBezier([380, 296], [346, 288], [312, 294], [280, 308], 12), alpha: 0.9 },
    { pts: sampleCubicBezier([380, 326], [346, 318], [312, 324], [280, 338], 12), alpha: 0.65 },
    { pts: sampleCubicBezier([380, 356], [346, 348], [314, 354], [288, 364], 12), alpha: 0.48 }
  ];

  for (let py = 0; py < size; py++) {
    const y = (py + 0.5) / scale;
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / scale;
      const idx = (py * size + px) * 4;

      // 1. Cool paper-white rounded square base + indigo-ink frame
      const baseDist = sdRoundedRect(x, y, 256, 256, 232, 232, 104);
      const outerAlpha = smoothCoverage(baseDist - 7, 1.3);
      if (outerAlpha <= 0) continue;

      const tGrad = clamp01(((x - 64) + (y - 48)) / 800);
      const bgR = Math.round(248 - tGrad * 15);
      const bgG = Math.round(250 - tGrad * 11);
      const bgB = Math.round(255 - tGrad * 4);
      blendPixel(rgba, idx, bgR, bgG, bgB, outerAlpha);

      // Subtle inner cornflower hairline
      const innerRingDist = Math.abs(sdRoundedRect(x, y, 256, 256, 212, 212, 86)) - 1.5;
      blendPixel(
        rgba,
        idx,
        CORNFLOWER_LIGHT[0],
        CORNFLOWER_LIGHT[1],
        CORNFLOWER_LIGHT[2],
        0.34 * smoothCoverage(innerRingDist, 1.2)
      );

      // Deep indigo outer border
      const borderDist = Math.abs(baseDist) - 7;
      blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(borderDist, 1.3));

      // 2. Layered cornflower petals (outer light petals, then inner deep petals)
      const ptOuter = clamp01((y - 74) / 196);
      const outerRgb = mixRgb(CORNFLOWER_LIGHT, CORNFLOWER_MID, ptOuter);
      for (const petal of outerPetals) {
        const d = sdPolygon(x, y, petal);
        blendPixel(rgba, idx, outerRgb[0], outerRgb[1], outerRgb[2], smoothCoverage(d, 1.2));
        blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(Math.abs(d) - 4.5, 1.2));
      }

      const ptInner = clamp01((y - 88) / 186);
      const innerRgb = mixRgb(CORNFLOWER_MID, CORNFLOWER_DEEP, ptInner);
      for (const petal of innerPetals) {
        const d = sdPolygon(x, y, petal);
        blendPixel(rgba, idx, innerRgb[0], innerRgb[1], innerRgb[2], smoothCoverage(d, 1.2));
        blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(Math.abs(d) - 4.5, 1.2));
      }

      // 3. Bookmark ribbon
      const ribbonDist = sdPolygon(x, y, ribbonPoly);
      blendPixel(
        rgba,
        idx,
        CORNFLOWER_DEEP[0],
        CORNFLOWER_DEEP[1],
        CORNFLOWER_DEEP[2],
        smoothCoverage(ribbonDist, 1.2)
      );
      blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(Math.abs(ribbonDist) - 3.5, 1.2));

      // 4. Open book pages
      const bookDist = sdPolygon(x, y, bookPoly);
      const bookFillA = smoothCoverage(bookDist, 1.2);
      if (bookFillA > 0) {
        blendPixel(rgba, idx, 255, 255, 255, bookFillA);
      }

      if (bookDist < 2) {
        const spineDist = sdSegment(x, y, 256, 286, 256, 414) - 4.5;
        blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(spineDist, 1.2));

        for (const line of ruledLines) {
          const lineDist = sdPolyline(x, y, line.pts) - 3.0;
          blendPixel(
            rgba,
            idx,
            CORNFLOWER_LIGHT[0],
            CORNFLOWER_LIGHT[1],
            CORNFLOWER_LIGHT[2],
            line.alpha * smoothCoverage(lineDist, 1.2)
          );
        }
      }

      blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(Math.abs(bookDist) - 5.5, 1.2));

      // 5. Fountain pen nib
      const nibDist = sdPolygon(x, y, nibPoly);
      const nibFillA = smoothCoverage(nibDist, 1.2);
      if (nibFillA > 0) {
        const nt = clamp01(((x - 198) + (y - 102)) / 292);
        const nibRgb =
          nt < 0.55
            ? mixRgb(NIB_ICE, CORNFLOWER_LIGHT, nt / 0.55)
            : mixRgb(CORNFLOWER_LIGHT, CORNFLOWER_MID, (nt - 0.55) / 0.45);
        blendPixel(rgba, idx, nibRgb[0], nibRgb[1], nibRgb[2], nibFillA);

        const facetDist = sdPolygon(x, y, nibRightFacet);
        blendPixel(
          rgba,
          idx,
          CORNFLOWER_DEEP[0],
          CORNFLOWER_DEEP[1],
          CORNFLOWER_DEEP[2],
          0.34 * smoothCoverage(facetDist, 1.1)
        );
      }
      blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(Math.abs(nibDist) - 5.0, 1.2));

      // Nib slit and breather hole
      const slitDist = sdSegment(x, y, 256, 114, 256, 206) - 3.5;
      blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(slitDist, 1.1));

      const holeDist = Math.hypot(x - 256, y - 214) - 12;
      blendPixel(rgba, idx, 248, 250, 255, smoothCoverage(holeDist, 1.1));
      blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(Math.abs(holeDist) - 3.5, 1.1));

      // Nib collar
      const collarDist = sdRoundedRect(x, y, 256, 288, 38, 12, 8);
      blendPixel(rgba, idx, INK[0], INK[1], INK[2], smoothCoverage(collarDist, 1.2));
      const trimDist = sdRoundedRect(x, y, 256, 288, 26, 3, 3);
      blendPixel(
        rgba,
        idx,
        CORNFLOWER_LIGHT[0],
        CORNFLOWER_LIGHT[1],
        CORNFLOWER_LIGHT[2],
        smoothCoverage(trimDist, 1.1)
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
