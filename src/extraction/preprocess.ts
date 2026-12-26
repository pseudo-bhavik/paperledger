import type { BBox } from '../types/statement';
import type { GrayscaleImage } from './qualityGate';

export type PreprocessVariant = 'gray' | 'contrast' | 'otsu' | 'adaptive';

/**
 * Converts grayscale buffer back into RGBA ImageData bytes for Canvas/OCR engines.
 */
export function grayscaleToRgba(img: GrayscaleImage): Uint8ClampedArray {
  const out = new Uint8ClampedArray(img.width * img.height * 4);
  for (let i = 0, p = 0; i < img.data.length; i++, p += 4) {
    const v = img.data[i]!;
    out[p] = v;
    out[p + 1] = v;
    out[p + 2] = v;
    out[p + 3] = 255;
  }
  return out;
}

/**
 * Percentile contrast stretching + mild shadow flattening for scanned pages and mobile photos.
 */
export function normalizeIlluminationAndContrast(img: GrayscaleImage): GrayscaleImage {
  const { width: w, height: h, data } = img;
  // Build coarse local background grid (8x8 blocks) to flatten uneven shadows/stamps.
  const bxCount = Math.min(8, Math.max(1, Math.floor(w / 64)));
  const byCount = Math.min(8, Math.max(1, Math.floor(h / 64)));
  const bw = Math.ceil(w / bxCount);
  const bh = Math.ceil(h / byCount);
  const bgGrid = new Float32Array(bxCount * byCount);

  for (let by = 0; by < byCount; by++) {
    for (let bx = 0; bx < bxCount; bx++) {
      const hist = new Int32Array(256);
      let cnt = 0;
      const y0 = by * bh;
      const x0 = bx * bw;
      const y1 = Math.min(h, y0 + bh);
      const x1 = Math.min(w, x0 + bw);
      const step = Math.max(1, Math.floor(Math.min(bw, bh) / 32));
      for (let y = y0; y < y1; y += step) {
        for (let x = x0; x < x1; x += step) {
          hist[data[y * w + x]!]! += 1;
          cnt++;
        }
      }
      const target = Math.floor(cnt * 0.9);
      let acc = 0;
      let bg = 240;
      for (let v = 0; v < 256; v++) {
        acc += hist[v]!;
        if (acc >= target) {
          bg = Math.max(v, 40);
          break;
        }
      }
      bgGrid[by * bxCount + bx] = bg;
    }
  }

  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const by = Math.min(byCount - 1, Math.floor(y / bh));
    for (let x = 0; x < w; x++) {
      const bx = Math.min(bxCount - 1, Math.floor(x / bw));
      const bg = bgGrid[by * bxCount + bx]!;
      const norm = (data[y * w + x]! / bg) * 245;
      // Mild contrast curve so faint ink sharpens cleanly
      const stretched = norm < 185 ? Math.max(0, norm * 0.92) : Math.min(255, 185 + (norm - 185) * 1.15);
      out[y * w + x] = Math.max(0, Math.min(255, Math.round(stretched)));
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * 3x3 median-ish speckle denoise (removes isolated single-pixel scan noise without blurring thin digits).
 */
export function denoiseSpeckles(img: GrayscaleImage): GrayscaleImage {
  const { width: w, height: h, data } = img;
  const out = new Uint8Array(data);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const c = data[i]!;
      const n = data[i - w]!;
      const s = data[i + w]!;
      const l = data[i - 1]!;
      const r = data[i + 1]!;
      // Only suppress isolated dark dust specks surrounded by white background.
      if (c < 140 && n > 200 && s > 200 && l > 200 && r > 200) {
        out[i] = 245;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Otsu global binarization (pure integer histogram math).
 */
export function applyOtsuThreshold(img: GrayscaleImage): GrayscaleImage {
  const hist = new Int32Array(256);
  const total = img.data.length;
  for (let i = 0; i < total; i++) {
    hist[img.data[i]!]! += 1;
  }

  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t]!;

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 128;

  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }

  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    out[i] = img.data[i]! > threshold ? 255 : 0;
  }
  return { width: img.width, height: img.height, data: out };
}

/**
 * Fast integral-image adaptive mean thresholding (O(W*H), great under shadows & uneven lighting).
 */
export function applyAdaptiveThreshold(
  img: GrayscaleImage,
  windowRadius = 15,
  offsetC = 14,
): GrayscaleImage {
  const { width: w, height: h, data } = img;
  const stride = w + 1;
  const integral = new Float64Array((w + 1) * (h + 1));

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const srcOff = y * w;
    const dstOff = (y + 1) * stride;
    const prevOff = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += data[srcOff + x]!;
      integral[dstOff + x + 1] = integral[prevOff + x + 1]! + rowSum;
    }
  }

  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - windowRadius);
    const y1 = Math.min(h - 1, y + windowRadius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - windowRadius);
      const x1 = Math.min(w - 1, x + windowRadius);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)]! -
        integral[y0 * stride + (x1 + 1)]! -
        integral[(y1 + 1) * stride + x0]! +
        integral[y0 * stride + x0]!;
      const localMean = sum / count;
      out[y * w + x] = data[y * w + x]! < localMean - offsetC ? 0 : 255;
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Suppresses long horizontal & vertical table ruling lines while preserving short character strokes.
 */
export function removeTableLines(binaryImg: GrayscaleImage): {
  cleaned: GrayscaleImage;
  horizontalLinesY: number[];
  verticalLinesX: number[];
} {
  const { width: w, height: h, data } = binaryImg;
  const out = new Uint8Array(data);
  const horizontalLinesY: number[] = [];
  const verticalLinesX: number[] = [];

  const minHRun = Math.max(40, Math.floor(w * 0.25));
  for (let y = 0; y < h; y++) {
    let runStart = -1;
    let rowHit = false;
    const row = y * w;
    for (let x = 0; x <= w; x++) {
      const isDark = x < w && data[row + x]! < 128;
      if (isDark && runStart === -1) runStart = x;
      else if (!isDark && runStart !== -1) {
        const len = x - runStart;
        if (len >= minHRun) {
          rowHit = true;
          for (let k = runStart; k < x; k++) {
            out[row + k] = 255;
          }
        }
        runStart = -1;
      }
    }
    if (rowHit && (horizontalLinesY.length === 0 || y - horizontalLinesY[horizontalLinesY.length - 1]! > 4)) {
      horizontalLinesY.push(y);
    }
  }

  const minVRun = Math.max(40, Math.floor(h * 0.18));
  for (let x = 0; x < w; x++) {
    let runStart = -1;
    let colHit = false;
    for (let y = 0; y <= h; y++) {
      const isDark = y < h && data[y * w + x]! < 128;
      if (isDark && runStart === -1) runStart = y;
      else if (!isDark && runStart !== -1) {
        const len = y - runStart;
        if (len >= minVRun) {
          colHit = true;
          for (let k = runStart; k < y; k++) {
            out[k * w + x] = 255;
          }
        }
        runStart = -1;
      }
    }
    if (colHit && (verticalLinesX.length === 0 || x - verticalLinesX[verticalLinesX.length - 1]! > 4)) {
      verticalLinesX.push(x);
    }
  }

  return { cleaned: { width: w, height: h, data: out }, horizontalLinesY, verticalLinesX };
}

/**
 * Generates multiple preprocessing variants for multi-pass numeric/date OCR cells.
 */
export function buildPreprocessVariant(
  gray: GrayscaleImage,
  variant: PreprocessVariant,
): GrayscaleImage {
  if (variant === 'gray') return gray;
  const flat = denoiseSpeckles(normalizeIlluminationAndContrast(gray));
  if (variant === 'contrast') return flat;
  if (variant === 'otsu') return applyOtsuThreshold(flat);
  return applyAdaptiveThreshold(flat, Math.max(9, Math.floor(Math.min(gray.width, gray.height) / 10)), 12);
}

/**
 * Bilinear grayscale upscale (used for 450 DPI crop escalation on raster image/photo inputs).
 */
export function upscaleGrayscale(img: GrayscaleImage, factor = 1.5): GrayscaleImage {
  const newW = Math.max(1, Math.round(img.width * factor));
  const newH = Math.max(1, Math.round(img.height * factor));
  const out = new Uint8Array(newW * newH);
  for (let y = 0; y < newH; y++) {
    const sy = Math.min(img.height - 1, Math.max(0, (y / factor)));
    const y0 = Math.floor(sy);
    const y1 = Math.min(img.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < newW; x++) {
      const sx = Math.min(img.width - 1, Math.max(0, (x / factor)));
      const x0 = Math.floor(sx);
      const x1 = Math.min(img.width - 1, x0 + 1);
      const fx = sx - x0;
      const v00 = img.data[y0 * img.width + x0]!;
      const v10 = img.data[y0 * img.width + x1]!;
      const v01 = img.data[y1 * img.width + x0]!;
      const v11 = img.data[y1 * img.width + x1]!;
      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      out[y * newW + x] = Math.round(top + (bot - top) * fy);
    }
  }
  return { width: newW, height: newH, data: out };
}

/**
 * Pure-JS bilinear grayscale rotation around image center by `angleDeg` (clockwise in screen coords).
 * Out-of-bounds pixels are filled with white paper (255).
 * For deskewing a page whose `estimateSkewDegrees` returned `a`, pass `a` directly.
 */
export function rotateGrayscaleBilinear(img: GrayscaleImage, angleDeg: number): GrayscaleImage {
  if (Math.abs(angleDeg) < 0.05) return img;
  const { width: w, height: h, data } = img;
  const out = new Uint8Array(w * h);
  out.fill(255);
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const cx = w / 2;
  const cy = h / 2;

  for (let v = 0; v < h; v++) {
    const dv = v - cy;
    const rowOff = v * w;
    for (let u = 0; u < w; u++) {
      const du = u - cx;
      // Inverse map from deskewed (u, v) back to original (x, y)
      const sx = du * cosA + dv * sinA + cx;
      const sy = -du * sinA + dv * cosA + cy;
      if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const top = data[y0 * w + x0]! * (1 - fx) + data[y0 * w + x0 + 1]! * fx;
      const bot = data[(y0 + 1) * w + x0]! * (1 - fx) + data[(y0 + 1) * w + x0 + 1]! * fx;
      out[rowOff + u] = Math.round(top * (1 - fy) + bot * fy);
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Maps a normalized 0..1 bounding box detected on a deskewed image back onto the original
 * (un-deskewed) scanned page so highlight overlays align accurately on the original image.
 */
export function mapDeskewedBBoxToOriginal(
  bbox: BBox,
  width: number,
  height: number,
  appliedDeskewDeg: number,
): BBox {
  if (Math.abs(appliedDeskewDeg) < 0.05 || width <= 0 || height <= 0) return bbox;
  const rad = (appliedDeskewDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const cx = width / 2;
  const cy = height / 2;
  const corners = [
    { u: bbox.x0 * width, v: bbox.y0 * height },
    { u: bbox.x1 * width, v: bbox.y0 * height },
    { u: bbox.x1 * width, v: bbox.y1 * height },
    { u: bbox.x0 * width, v: bbox.y1 * height },
  ];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    const du = c.u - cx;
    const dv = c.v - cy;
    const x = du * cosA + dv * sinA + cx;
    const y = -du * sinA + dv * cosA + cy;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
  return {
    x0: clamp01(minX / width),
    y0: clamp01(minY / height),
    x1: clamp01(maxX / width),
    y1: clamp01(maxY / height),
  };
}
