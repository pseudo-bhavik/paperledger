import type { PageQualityScore, QualityWarningCode } from './ocr/types';

export interface GrayscaleImage {
  width: number;
  height: number;
  /** Luminance bytes (0 = black, 255 = white), length = width * height. */
  data: Uint8Array;
}

export function rgbaToGrayscale(rgba: Uint8ClampedArray, width: number, height: number): GrayscaleImage {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) {
    // Rec. 601 integer luma approximation
    data[i] = ((rgba[p]! * 77 + rgba[p + 1]! * 150 + rgba[p + 2]! * 29) >>> 8) & 0xff;
  }
  return { width, height, data };
}

/**
 * Variance of 3x3 discrete Laplacian kernel (higher = sharper text).
 */
export function computeLaplacianVariance(img: GrayscaleImage): number {
  const { width: w, height: h, data } = img;
  if (w < 4 || h < 4) return 0;
  // Subsample stride for fast execution on 300 DPI pages.
  const step = Math.max(1, Math.floor(Math.min(w, h) / 450));
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < h - 1; y += step) {
    const row = y * w;
    for (let x = 1; x < w - 1; x += step) {
      const idx = row + x;
      const lap =
        data[idx - w]! + data[idx + w]! + data[idx - 1]! + data[idx + 1]! - 4 * data[idx]!;
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return sumSq / count - mean * mean;
}

/**
 * Estimates skew angle (in degrees, -7..+7) via horizontal projection variance sweep on a downsampled mask.
 */
export function estimateSkewDegrees(img: GrayscaleImage): number {
  const targetW = Math.min(img.width, 480);
  const scale = targetW / img.width;
  const targetH = Math.max(32, Math.floor(img.height * scale));

  // Sample dark foreground pixels (adaptive simple global threshold below mean).
  let lumSum = 0;
  const pts: { x: number; y: number }[] = [];
  const stepY = Math.max(1, Math.floor(img.height / targetH));
  const stepX = Math.max(1, Math.floor(img.width / targetW));

  for (let y = 0; y < img.height; y += stepY) {
    for (let x = 0; x < img.width; x += stepX) {
      lumSum += img.data[y * img.width + x]!;
    }
  }
  const cols = Math.ceil(img.width / stepX);
  const rows = Math.ceil(img.height / stepY);
  const meanLum = lumSum / Math.max(cols * rows, 1);
  const threshold = Math.max(40, meanLum - 35);

  for (let y = 0; y < img.height; y += stepY) {
    for (let x = 0; x < img.width; x += stepX) {
      if (img.data[y * img.width + x]! < threshold) {
        pts.push({ x: Math.floor(x / stepX), y: Math.floor(y / stepY) });
      }
    }
  }

  if (pts.length < 40) return 0;
  const cx = cols / 2;
  const cy = rows / 2;
  let bestAngle = 0;
  let bestVar = -1;

  for (let angleDeg = -7; angleDeg <= 7; angleDeg += 0.5) {
    const rad = (angleDeg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    const hist = new Int32Array(rows + 8);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      const ry = Math.round((p.x - cx) * sinA + (p.y - cy) * cosA + cy) + 4;
      if (ry >= 0 && ry < hist.length) {
        hist[ry]! += 1;
      }
    }
    let sum = 0;
    let sumSq = 0;
    for (let r = 0; r < hist.length; r++) {
      const v = hist[r]!;
      sum += v;
      sumSq += v * v;
    }
    const mean = sum / hist.length;
    const variance = sumSq / hist.length - mean * mean;
    if (variance > bestVar) {
      bestVar = variance;
      bestAngle = angleDeg;
    }
  }
  // Fine sweep (+/- 0.6 deg in 0.1 deg steps) around the coarse peak for accurate deskewing (-7..+7).
  const coarseBest = bestAngle;
  for (let angleDeg = Math.max(-7, coarseBest - 0.6); angleDeg <= Math.min(7, coarseBest + 0.6); angleDeg += 0.1) {
    const rad = (angleDeg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    const hist = new Int32Array(rows + 8);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      const ry = Math.round((p.x - cx) * sinA + (p.y - cy) * cosA + cy) + 4;
      if (ry >= 0 && ry < hist.length) {
        hist[ry]! += 1;
      }
    }
    let sum = 0;
    let sumSq = 0;
    for (let r = 0; r < hist.length; r++) {
      const v = hist[r]!;
      sum += v;
      sumSq += v * v;
    }
    const mean = sum / hist.length;
    const variance = sumSq / hist.length - mean * mean;
    if (variance > bestVar) {
      bestVar = variance;
      bestAngle = Number(angleDeg.toFixed(2));
    }
  }
  return bestAngle;
}

/**
 * Measures uneven illumination / shadow across a 4x4 grid of tiles (difference between brightest and darkest background percentile).
 */
export function computeShadowDelta(img: GrayscaleImage): number {
  const tilesX = 4;
  const tilesY = 4;
  const tw = Math.max(1, Math.floor(img.width / tilesX));
  const th = Math.max(1, Math.floor(img.height / tilesY));
  const tileBgs: number[] = [];

  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const hist = new Int32Array(256);
      const y0 = ty * th;
      const x0 = tx * tw;
      const step = Math.max(1, Math.floor(Math.min(tw, th) / 40));
      let count = 0;
      for (let y = y0; y < Math.min(img.height, y0 + th); y += step) {
        for (let x = x0; x < Math.min(img.width, x0 + tw); x += step) {
          hist[img.data[y * img.width + x]!]! += 1;
          count++;
        }
      }
      // 85th percentile approximates local paper background (ignoring dark ink strokes).
      const target = Math.floor(count * 0.85);
      let acc = 0;
      let bg = 255;
      for (let v = 0; v < 256; v++) {
        acc += hist[v]!;
        if (acc >= target) {
          bg = v;
          break;
        }
      }
      tileBgs.push(bg);
    }
  }
  return Math.max(...tileBgs) - Math.min(...tileBgs);
}

/**
 * Checks whether dark ink strokes collide with the outermost 1.5% border margins (cropped scan risk).
 */
export function computeCropMarginDensity(img: GrayscaleImage): number {
  const marginX = Math.max(2, Math.floor(img.width * 0.015));
  const marginY = Math.max(2, Math.floor(img.height * 0.015));
  let borderPixels = 0;
  let darkPixels = 0;

  for (let y = 0; y < img.height; y++) {
    const inY = y < marginY || y >= img.height - marginY;
    for (let x = 0; x < img.width; x++) {
      if (!inY && x >= marginX && x < img.width - marginX) continue;
      borderPixels++;
      if (img.data[y * img.width + x]! < 110) darkPixels++;
    }
  }
  return borderPixels === 0 ? 0 : darkPixels / borderPixels;
}

/**
 * Section 4.11 Scan Quality Gate:
 * Scores blur, resolution, skew, cropping, and shadow before OCR runs.
 */
export function scorePageScanQuality(page: number, img: GrayscaleImage): PageQualityScore {
  const blurVariance = Math.round(computeLaplacianVariance(img));
  // Assuming standard A4 width 8.27 in (portrait) or 11.69 in (landscape).
  const isLandscape = img.width > img.height;
  const estimatedDpi = Math.round(img.width / (isLandscape ? 11.69 : 8.27));
  const skewDegrees = estimateSkewDegrees(img);
  const cropMarginDensity = Number(computeCropMarginDensity(img).toFixed(4));
  const shadowDelta = Math.round(computeShadowDelta(img));

  const warnings: { code: QualityWarningCode; message: string }[] = [];
  let score = 100;

  if (estimatedDpi < 200) {
    score -= estimatedDpi < 130 ? 35 : 20;
    warnings.push({
      code: 'low_dpi',
      message: `Page ${page} resolution is low (~${estimatedDpi} DPI). Rescan at 300 DPI or higher for reliable digits.`,
    });
  }
  if (blurVariance < 180) {
    score -= blurVariance < 60 ? 35 : 18;
    warnings.push({
      code: 'blur',
      message: `Page ${page} appears blurry (sharpness ${blurVariance}). Rescan or hold camera steady in good focus.`,
    });
  }
  if (Math.abs(skewDegrees) >= 2.0) {
    score -= Math.abs(skewDegrees) >= 4.0 ? 20 : 10;
    warnings.push({
      code: 'skew',
      message: `Page ${page} is tilted by ~${skewDegrees}°. Automatic deskew will run; rescan flat if columns still misalign.`,
    });
  }
  if (cropMarginDensity > 0.08) {
    score -= 20;
    warnings.push({
      code: 'cropped',
      message: `Page ${page} has heavy ink touching the edges (possible cropped table). Recapture with full white margins.`,
    });
  }
  if (shadowDelta > 55) {
    score -= shadowDelta > 90 ? 22 : 12;
    warnings.push({
      code: 'shadow',
      message: `Page ${page} has uneven lighting or shadows (delta ${shadowDelta}). Rescan under even light.`,
    });
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  return {
    page,
    score: clamped,
    blurVariance,
    estimatedDpi,
    skewDegrees,
    cropMarginDensity,
    shadowDelta,
    warnings,
    rescanRecommended: clamped < 70 || warnings.some((w) => w.code === 'blur' || w.code === 'low_dpi' || w.code === 'cropped'),
  };
}
