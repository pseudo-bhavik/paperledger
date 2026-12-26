import type { BBox, TextFragment } from '../types/statement';

export interface DetectedTableBand {
  headers: { index: number; x0: number; x1: number; text: string }[];
  rowBaselinesY: number[];
  dateAnchorCount: number;
}

const DATE_ANCHOR_RE = /^\d{1,2}[-/.](?:\d{1,2}|[A-Za-z]{3})[-/.]\d{2,4}$/;

/**
 * Detects column bands combining vertical ruling lines (when present) and X-position text clustering.
 * Works for both bordered and borderless bank statements.
 */
export function detectColumnsFromLinesAndText(
  items: TextFragment[],
  verticalLinesX: number[],
  pageWidth: number,
): { index: number; x0: number; x1: number }[] {
  if (verticalLinesX.length >= 4) {
    const sorted = [...verticalLinesX].sort((a, b) => a - b);
    const cols: { index: number; x0: number; x1: number }[] = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      if (sorted[i + 1]! - sorted[i]! >= 16) {
        cols.push({ index: cols.length, x0: sorted[i]!, x1: sorted[i + 1]! });
      }
    }
    if (cols.length >= 3) return cols;
  }

  // Borderless fallback: horizontal density projection of word boxes.
  const bins = new Int32Array(Math.max(10, Math.ceil(pageWidth / 4)));
  for (const it of items) {
    const b0 = Math.max(0, Math.floor(it.x / 4));
    const b1 = Math.min(bins.length - 1, Math.floor((it.x + it.w) / 4));
    for (let b = b0; b <= b1; b++) bins[b]! += 1;
  }

  const cols: { index: number; x0: number; x1: number }[] = [];
  let start = -1;
  for (let b = 0; b <= bins.length; b++) {
    const occ = b < bins.length && bins[b]! > 0;
    if (occ && start === -1) start = b;
    else if (!occ && start !== -1) {
      if (b - start >= 2) {
        cols.push({ index: cols.length, x0: start * 4, x1: b * 4 });
      }
      start = -1;
    }
  }
  return cols;
}

/**
 * Section 6A Missing & Extra Row Detector:
 * Compares detected horizontal table lines, date anchors, and text baselines with parsed row count.
 */
export function detectRowCountAnomalies(opts: {
  parsedRowCount: number;
  horizontalLinesY: number[];
  items: TextFragment[];
}): {
  dateAnchorCount: number;
  estimatedGridRows: number;
  suspectedMissingRows: number;
  suspectedExtraRows: number;
  warning: string | null;
} {
  const dateAnchors = opts.items.filter((it) => DATE_ANCHOR_RE.test(it.text.trim()));
  const dateAnchorCount = dateAnchors.length;
  // Horizontal lines bracket header + N rows -> approximate data rows = max(0, lines - 2)
  const estimatedGridRows =
    opts.horizontalLinesY.length >= 3 ? Math.max(0, opts.horizontalLinesY.length - 2) : 0;

  const suspectedMissingRows = Math.max(
    0,
    dateAnchorCount > 0 ? dateAnchorCount - opts.parsedRowCount : 0,
    estimatedGridRows > 0 && dateAnchorCount === 0 ? estimatedGridRows - opts.parsedRowCount : 0,
  );
  const suspectedExtraRows = Math.max(
    0,
    dateAnchorCount > 0 ? opts.parsedRowCount - dateAnchorCount : 0,
  );

  let warning: string | null = null;
  if (suspectedMissingRows > 0) {
    warning = `Detected ${dateAnchorCount || estimatedGridRows} row anchors/table lines but parsed only ${opts.parsedRowCount} row(s) — ${suspectedMissingRows} row(s) may be missing.`;
  } else if (suspectedExtraRows > 0) {
    warning = `Parsed ${opts.parsedRowCount} row(s) but found only ${dateAnchorCount} date anchor(s) — ${suspectedExtraRows} extra row(s) may need merging/removal.`;
  }

  return {
    dateAnchorCount,
    estimatedGridRows,
    suspectedMissingRows,
    suspectedExtraRows,
    warning,
  };
}

export function cropGrayscaleByBBox(
  img: { width: number; height: number; data: Uint8Array },
  bbox: BBox,
  padFraction = 0.008,
): { width: number; height: number; data: Uint8Array } {
  const x0 = Math.max(0, Math.floor((bbox.x0 - padFraction) * img.width));
  const y0 = Math.max(0, Math.floor((bbox.y0 - padFraction) * img.height));
  const x1 = Math.min(img.width, Math.ceil((bbox.x1 + padFraction) * img.width));
  const y1 = Math.min(img.height, Math.ceil((bbox.y1 + padFraction) * img.height));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const srcOff = (y0 + y) * img.width + x0;
    data.set(img.data.subarray(srcOff, srcOff + w), y * w);
  }
  return { width: w, height: h, data };
}
