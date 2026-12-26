import { attemptSelfHeal } from '../../domain/healing';
import { parseIndianMoneyToPaise } from '../../domain/money';
import { sha256Hex } from '../../domain/validation';
import { extractHeaderFooterMeta } from '../../templates/autoDetect';
import { solveAnyBankLayout } from '../../templates/anyBankSolver';
import { detectTemplateFromText, matchHeaderRow } from '../../templates/registry';
import type { BankTemplate, ColumnRole } from '../../templates/schema';
import type { BBox, IgnoredLine, RawTableGrid, StatementDocument, StatementMetadata, StatementRow, TextFragment } from '../../types/statement';
import {
  buildPreprocessVariant,
  denoiseSpeckles,
  grayscaleToRgba,
  mapDeskewedBBoxToOriginal,
  normalizeIlluminationAndContrast,
  removeTableLines,
  rotateGrayscaleBilinear,
  upscaleGrayscale,
} from '../preprocess';
import { scorePageScanQuality, rgbaToGrayscale, type GrayscaleImage } from '../qualityGate';
import { buildRowsFromGrid, revalidateDocument } from '../rowBuilder';
import { cropGrayscaleByBBox, detectRowCountAnomalies } from '../tableDetect';
import { decodeImageFile, decodeTiffPages } from '../tiff';
import {
  COLUMN_WHITELISTS,
  createEmptyConfusionTotals,
  normalizeReadingForCompare,
  resolveDualReadCell,
} from './agreement';
import { LocalPaddleEngine } from './paddleEngine';
import { renderPdfCellCrop450Dpi, renderPdfPageForOcr } from './rasterPdf';
import { LocalTesseractEngine } from './tesseractEngine';
import type {
  OcrCandidate,
  OcrProgressEvent,
  OcrStatsSummary,
  PageQualityScore,
  RowOcrCandidates,
  SelfHealResult,
} from './types';

function makeImageData(gray: GrayscaleImage): ImageData {
  const rgba = grayscaleToRgba(gray);
  const copy = new Uint8ClampedArray(rgba.byteLength);
  copy.set(rgba);
  return new ImageData(copy, gray.width, gray.height);
}

export interface RunOcrInput {
  fileName: string;
  bytes: Uint8Array;
  fileType: 'pdf' | 'jpg' | 'png' | 'tiff';
  pdfPagesToOcr?: number[];
  pdfPassword?: string;
  customTemplates?: BankTemplate[];
  signal?: AbortSignal;
  onProgress?: (ev: OcrProgressEvent) => void;
  forceSingleThread?: boolean;
}

export interface OcrDocumentOutput {
  doc: StatementDocument;
  qualityScores: PageQualityScore[];
  ocrStats: OcrStatsSummary;
  selfHeal: SelfHealResult;
  rowCandidates: Record<string, OcrCandidate[]>;
  rowCountWarning: string | null;
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function clusterOcrLines(items: TextFragment[]) {
  const sorted = [...items].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const lines: { page: number; y: number; y0: number; y1: number; items: TextFragment[]; text: string }[] = [];
  for (const it of sorted) {
    const itY0 = it.y;
    const itY1 = it.y + Math.max(it.h, 1);
    const itMid = (itY0 + itY1) / 2;
    const hit = lines.find((l) => {
      if (l.page !== it.page) return false;
      const overlap = Math.min(l.y1, itY1) - Math.max(l.y0, itY0);
      const minH = Math.max(1, Math.min(l.y1 - l.y0, itY1 - itY0));
      if (overlap / minH >= 0.42) return true;
      const tol = Math.max(8, Math.max(l.y1 - l.y0, it.h) * 0.55);
      return Math.abs(l.y - itMid) <= tol;
    });
    if (hit) {
      hit.items.push(it);
      hit.y0 = Math.min(hit.y0, itY0);
      hit.y1 = Math.max(hit.y1, itY1);
      hit.y = hit.items.reduce((s, x) => s + x.y + x.h / 2, 0) / hit.items.length;
    } else {
      lines.push({ page: it.page, y: itMid, y0: itY0, y1: itY1, items: [it], text: '' });
    }
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    l.text = l.items.map((i) => i.text).join(' ');
  }
  return lines.sort((a, b) => a.page - b.page || a.y0 - b.y0);
}

const TXN_DATE_TOKEN_RE = /\b\d{1,2}[-/.](?:\d{1,2}|[A-Za-z]{3})[-/.]\d{2,4}\b/;
const DECIMAL_MONEY_TOKEN_RE = /\b\d{1,3}(?:,\d{2,3})*\.\d{2}\b|\b\d+\.\d{2}\b/;

/**
 * Checks whether an ignored line looks like it may contain transaction data
 * (a date or decimal monetary amount) so export MUST lock until the user inspects it.
 */
export function lineContainsDateOrAmount(text: string): boolean {
  return TXN_DATE_TOKEN_RE.test(text) || DECIMAL_MONEY_TOKEN_RE.test(text);
}

export function isKnownSummaryOrPageLine(text: string): boolean {
  return /^[^A-Za-z0-9]{0,2}(?:opening\s*balance|closing\s*balance|brought\s*forward|carried\s*forward|balance\s*(?:b\/f|c\/f)|statement\s*period|period\s*[:\-]|account\s*(?:no|number|#)|a\/c\s*(?:no|#)?|ifsc|total\s*(?:debits?|credits?|withdrawals?|deposits?|transactions|txns)|statement\s*summary|end\s*of\s*statement|page\s+\d+|computer\s*generated|does\s*not\s*require|this\s*is\s*a\s*system)/i.test(
    text.trim(),
  );
}

function isFooterSummaryLine(text: string): boolean {
  return /^[^A-Za-z0-9]{0,2}(?:opening\s*balance|closing\s*balance|brought\s*forward|carried\s*forward|balance\s*(?:b\/f|c\/f)|total\s*(?:debits?|credits?|withdrawals?|deposits?|transactions|txns)|statement\s*summary|end\s*of\s*statement|page\s+\d+|computer\s*generated|does\s*not\s*require|this\s*is\s*a\s*system)/i.test(
    text.trim(),
  );
}

function unionBBox(a: BBox | null, b: BBox): BBox {
  if (!a) return { ...b };
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

interface PendingDualReadRow {
  pageNo: number;
  pageWidth: number;
  pageHeight: number;
  gridRowIndex: number;
  rawCells: string[];
  cellBoxes: (BBox | null)[];
  cellConfidences: (number | null)[];
  fieldResults: Partial<
    Record<
      'date' | 'debit' | 'credit' | 'balance' | 'reference',
      {
        candidates: OcrCandidate[];
        agreed: boolean;
        confidence: number;
        chosenText: string;
      }
    >
  >;
}

/**
 * Full dual-engine OCR pipeline for scanned PDFs, JPG, PNG, and multi-page TIFFs.
 * - Per-page quality gate, illumination flattening, speckle denoise, line suppression & deskew (-6..+6 deg).
 * - Preserves real PaddleOCR PP-OCRv5 CTC recognition scores (never hardcoded constants).
 * - Dual-reads every non-blank date/debit/credit/balance/reference crop on EACH page immediately, then frees page RAM.
 * - Escalates disagreeing or unparseable cells (e.g. "14.500.00") to 450 DPI + Otsu/Adaptive/Contrast variants.
 * - Never silently converts malformed comma/dot numbers; only Section 6A self-healing can propose them (logged & flagged).
 * - Maps all detected bboxes back from deskewed coordinates onto the original scanned page before returning.
 */
export async function runDualEngineOcr(opts: RunOcrInput): Promise<OcrDocumentOutput> {
  const tStart = performance.now();
  const paddle = new LocalPaddleEngine();
  const tesseract = new LocalTesseractEngine();

  const stats: OcrStatsSummary = {
    backend: 'wasm_st',
    singleThreadFallback: true,
    disagreements: { debit: 0, credit: 0, balance: 0, date: 0, reference: 0 },
    confidenceBands: { high: 0, medium: 0, low: 0 },
    confusionPairs: createEmptyConfusionTotals(),
  };

  try {
    opts.onProgress?.({ stage: 'models', page: 0, totalPages: 1, percent: 5, message: 'Initializing local OCR engines…' });
    const rt = await paddle.init(opts.forceSingleThread);
    stats.backend = rt.backend;
    stats.singleThreadFallback = rt.singleThreadFallback;
    await tesseract.init();

    const cachedTiffPages =
      opts.fileType === 'tiff' ? decodeTiffPages(opts.bytes.slice().buffer) : null;
    const pageCount =
      opts.fileType === 'pdf'
        ? (opts.pdfPagesToOcr?.length ?? 1)
        : cachedTiffPages
          ? cachedTiffPages.length
          : 1;

    const qualityScores: PageQualityScore[] = [];
    const allFragments: TextFragment[] = [];
    const allMetaLines: string[] = [];
    const ignoredLines: IgnoredLine[] = [];
    const horizontalLinesAll: number[] = [];
    const pageDimensions: { width: number; height: number }[] = [];
    const deskewByPage = new Map<number, { deg: number; width: number; height: number }>();

    let detectedTemplate: BankTemplate | null = null;
    let headerMapping: Record<number, ColumnRole> | null = null;
    let headers: string[] = [];
    let headerLineBands: { x0: number; x1: number }[] = [];
    const gridRows: RawTableGrid['rows'] = [];
    const pendingDualReads: PendingDualReadRow[] = [];

    let downscaledAny = false;
    let firstWidth = 1;
    let firstHeight = 1;

    const roleCol = (role: ColumnRole) =>
      headerMapping
        ? Number(Object.entries(headerMapping).find(([, r]) => r === role)?.[0] ?? -1)
        : -1;

    for (let i = 0; i < pageCount; i++) {
      if (opts.signal?.aborted) {
        opts.onProgress?.({ stage: 'cancelled', page: i + 1, totalPages: pageCount, percent: 0, message: 'OCR cancelled.' });
        throw new DOMException('OCR cancelled by user', 'AbortError');
      }

      const pageNo = opts.fileType === 'pdf' ? (opts.pdfPagesToOcr?.[i] ?? i + 1) : i + 1;
      opts.onProgress?.({
        stage: 'quality_gate',
        page: pageNo,
        totalPages: pageCount,
        percent: 8 + Math.round((i / Math.max(pageCount, 1)) * 80),
        message: `Scanning page ${pageNo}/${pageCount} quality & deskewing…`,
      });

      let gray: GrayscaleImage;
      if (opts.fileType === 'pdf') {
        const rendered = await renderPdfPageForOcr(opts.bytes, pageNo, 300, opts.pdfPassword);
        gray = rendered.page.gray;
        if (rendered.downscaled) downscaledAny = true;
      } else if (opts.fileType === 'tiff') {
        const tp = cachedTiffPages![i]!;
        gray = rgbaToGrayscale(tp.rgba, tp.width, tp.height);
      } else {
        const decoded = await decodeImageFile(new Blob([opts.bytes.slice()]));
        gray = rgbaToGrayscale(decoded.rgba, decoded.width, decoded.height);
      }

      if (i === 0) {
        firstWidth = gray.width;
        firstHeight = gray.height;
      }
      pageDimensions.push({ width: gray.width, height: gray.height });

      const qScore = scorePageScanQuality(pageNo, gray);
      qualityScores.push(qScore);

      // Preprocess: illumination flattening + speckle denoise
      const flatGray = denoiseSpeckles(normalizeIlluminationAndContrast(gray));

      // Fix 3: Automatic deskew BEFORE text detection + residual verification pass (keeps total angle to inverse-map bboxes back!).
      let appliedDeskewDeg = Math.abs(qScore.skewDegrees) >= 0.35 ? qScore.skewDegrees : 0;
      let cleanGray =
        appliedDeskewDeg !== 0 ? rotateGrayscaleBilinear(flatGray, appliedDeskewDeg) : flatGray;
      if (Math.abs(appliedDeskewDeg) >= 2.0) {
        const residual = scorePageScanQuality(pageNo, cleanGray).skewDegrees;
        if (Math.abs(residual) >= 0.35 && Math.abs(residual) <= 2.5) {
          appliedDeskewDeg = Number((appliedDeskewDeg + residual).toFixed(2));
          cleanGray = rotateGrayscaleBilinear(flatGray, appliedDeskewDeg);
        }
      }
      deskewByPage.set(pageNo, {
        deg: appliedDeskewDeg,
        width: cleanGray.width,
        height: cleanGray.height,
      });

      const otsu = buildPreprocessVariant(cleanGray, 'otsu');
      const { horizontalLinesY } = removeTableLines(otsu);
      horizontalLinesAll.push(...horizontalLinesY);

      opts.onProgress?.({
        stage: 'ocr',
        page: pageNo,
        totalPages: pageCount,
        percent: 12 + Math.round(((i + 0.35) / Math.max(pageCount, 1)) * 78),
        message: `Reading page ${pageNo}/${pageCount} with PaddleOCR…`,
      });

      const boxes = await paddle.recognizeImageData(
        makeImageData(cleanGray),
        cleanGray.width,
        cleanGray.height,
      );

      const pageFragments: TextFragment[] = boxes.map((b) => ({
        text: b.text,
        page: pageNo,
        x: b.x,
        y: b.y,
        w: b.w,
        h: b.h,
        bbox: b.bbox,
        confidence: b.confidence, // Fix 1: preserve REAL PaddleOCR CTC score!
      }));
      allFragments.push(...pageFragments);

      const pageLines = clusterOcrLines(pageFragments);
      const pageTextLines = pageLines.map((l) => l.text);
      allMetaLines.push(...pageTextLines);

      if (!detectedTemplate) {
        detectedTemplate = detectTemplateFromText(pageTextLines.join('\n'), opts.customTemplates ?? []);
      }

      const pagePendingRows: PendingDualReadRow[] = [];

      // General two-pass per-page header detection (NO bank names, NO "contd" word rules!):
      // - If this page contains a repeated table header at index H, lines 0..H-1 are pre-header banners
      //   (recorded visibly in ignoredLines; locks export if any contains a non-summary date/amount!).
      // - If this page has NO repeated header AND page 1 already established columns, parse from line 0
      //   so real transactions at the very top of a headerless page 2+ are never dropped!
      let pageHeaderIdx = -1;
      let pageMatchedHeader: Record<number, ColumnRole> | null = null;
      for (let li = 0; li < pageLines.length; li++) {
        const m = matchHeaderRow(
          pageLines[li]!.items.map((it) => it.text),
          detectedTemplate,
        );
        if (m) {
          pageHeaderIdx = li;
          pageMatchedHeader = m;
          break;
        }
      }

      const lineBoxOf = (ln: (typeof pageLines)[number]): BBox | null =>
        ln.items.reduce<BBox | null>((acc, it) => unionBBox(acc, it.bbox), null);

      if (pageHeaderIdx >= 0 && pageMatchedHeader) {
        for (let li = 0; li < pageHeaderIdx; li++) {
          const bl = pageLines[li]!;
          ignoredLines.push({
            id: globalThis.crypto.randomUUID(),
            page: pageNo,
            y: bl.y0 / Math.max(cleanGray.height, 1),
            text: bl.text,
            reason: 'pre_header_banner',
            hasDateOrAmount: !isKnownSummaryOrPageLine(bl.text) && lineContainsDateOrAmount(bl.text),
            bbox: lineBoxOf(bl),
          });
        }
        const hl = pageLines[pageHeaderIdx]!;
        ignoredLines.push({
          id: globalThis.crypto.randomUUID(),
          page: pageNo,
          y: hl.y0 / Math.max(cleanGray.height, 1),
          text: hl.text,
          reason: 'repeated_header',
          hasDateOrAmount: false,
          bbox: lineBoxOf(hl),
        });
        if (!headerMapping) {
          headerMapping = pageMatchedHeader;
          headers = hl.items.map((it) => it.text);
          headerLineBands = [];
          for (let k = 0; k < hl.items.length; k++) {
            const it = hl.items[k]!;
            const prev = k > 0 ? hl.items[k - 1]! : null;
            const next = k + 1 < hl.items.length ? hl.items[k + 1]! : null;
            headerLineBands.push({
              x0: prev ? (prev.x + prev.w + it.x) / 2 : 0,
              x1: next ? (it.x + it.w + next.x) / 2 : cleanGray.width,
            });
          }
        }
      }

      const startLineIdx = pageHeaderIdx >= 0 ? pageHeaderIdx + 1 : headerMapping ? 0 : pageLines.length;
      if (!headerMapping) {
        for (const ul of pageLines) {
          ignoredLines.push({
            id: globalThis.crypto.randomUUID(),
            page: pageNo,
            y: ul.y0 / Math.max(cleanGray.height, 1),
            text: ul.text,
            reason: 'unparsed_line',
            hasDateOrAmount: !isKnownSummaryOrPageLine(ul.text) && lineContainsDateOrAmount(ul.text),
            bbox: lineBoxOf(ul),
          });
        }
      }

      let lastRowY1 = -1;
      let lastRowH = 24;

      for (let li = startLineIdx; li < pageLines.length; li++) {
        const line = pageLines[li]!;
        if (!headerMapping) break;

        if (isFooterSummaryLine(line.text)) {
          ignoredLines.push({
            id: globalThis.crypto.randomUUID(),
            page: pageNo,
            y: line.y0 / Math.max(cleanGray.height, 1),
            text: line.text,
            reason: 'footer_summary',
            hasDateOrAmount: !isKnownSummaryOrPageLine(line.text) && lineContainsDateOrAmount(line.text),
            bbox: lineBoxOf(line),
          });
          continue;
        }

        const rowCells = headerLineBands.map(() => '');
        const cellBoxes: (BBox | null)[] = headerLineBands.map(() => null);
        const cellConfidences: (number | null)[] = headerLineBands.map(() => null);
        let rowBox: BBox | null = null;

        for (const it of line.items) {
          const cx = it.x + it.w / 2;
          const idx = headerLineBands.findIndex((b) => cx >= b.x0 && cx <= b.x1);
          const col = idx >= 0 ? idx : 0;
          rowCells[col] = rowCells[col] ? `${rowCells[col]} ${it.text}` : it.text;
          cellBoxes[col] = unionBBox(cellBoxes[col] ?? null, it.bbox);
          const fragConf = typeof it.confidence === 'number' ? it.confidence : null;
          if (fragConf !== null) {
            cellConfidences[col] =
              cellConfidences[col] === null || cellConfidences[col] === undefined
                ? fragConf
                : Math.min(cellConfidences[col]!, fragConf);
          }
          rowBox = unionBBox(rowBox, it.bbox);
        }

        if (!rowCells.some((c) => c.trim().length > 0)) continue;

        // Multi-line narration continuation check (general layout rule):
        // A line lacking a date token AND lacking any money token that sits right below the previous
        // transaction row on the same page wraps onto that transaction's narration cell!
        const dCol = roleCol('date');
        const drCol = roleCol('debit');
        const crCol = roleCol('credit');
        const amtCol = roleCol('amount');
        const balCol = roleCol('balance');
        const narrCol = roleCol('narration');
        const dateCellText = dCol >= 0 ? (rowCells[dCol] ?? '').trim() : '';
        const hasDate = Boolean(dateCellText && TXN_DATE_TOKEN_RE.test(dateCellText));
        const hasMoney =
          (drCol >= 0 && Boolean(rowCells[drCol]?.trim()) && DECIMAL_MONEY_TOKEN_RE.test(rowCells[drCol]!)) ||
          (crCol >= 0 && Boolean(rowCells[crCol]?.trim()) && DECIMAL_MONEY_TOKEN_RE.test(rowCells[crCol]!)) ||
          (amtCol >= 0 && Boolean(rowCells[amtCol]?.trim()) && DECIMAL_MONEY_TOKEN_RE.test(rowCells[amtCol]!)) ||
          (balCol >= 0 && Boolean(rowCells[balCol]?.trim()) && DECIMAL_MONEY_TOKEN_RE.test(rowCells[balCol]!));
        const lineHasAnyDateOrAmt = lineContainsDateOrAmount(line.text);
        const gapFromPrev = lastRowY1 >= 0 ? line.y0 - lastRowY1 : Infinity;

        if (!hasDate && !hasMoney && !lineHasAnyDateOrAmt && pagePendingRows.length > 0 && gapFromPrev <= Math.max(48, lastRowH * 2.8)) {
          const prevPending = pagePendingRows[pagePendingRows.length - 1]!;
          const prevGrid = gridRows[prevPending.gridRowIndex]!;
          if (narrCol >= 0) {
            prevGrid.cells[narrCol] = `${prevGrid.cells[narrCol] ?? ''} ${line.text.trim()}`.trim();
            prevPending.rawCells[narrCol] = prevGrid.cells[narrCol]!;
          }
          if (rowBox) prevGrid.bbox = unionBBox(prevGrid.bbox, rowBox);
          lastRowY1 = Math.max(lastRowY1, line.y1);
          continue;
        }

        // If a non-transaction line lacks date and money and doesn't attach to a previous row, record it visibly (never discard silently!).
        if (!hasDate && !hasMoney) {
          ignoredLines.push({
            id: globalThis.crypto.randomUUID(),
            page: pageNo,
            y: line.y0 / Math.max(cleanGray.height, 1),
            text: line.text,
            reason: 'unparsed_line',
            hasDateOrAmount: lineHasAnyDateOrAmt,
            bbox: rowBox,
          });
          continue;
        }

        lastRowY1 = line.y1;
        lastRowH = Math.max(12, line.y1 - line.y0);
        const gridRowIndex = gridRows.length;
        gridRows.push({
          page: pageNo,
          bbox: rowBox,
          cells: rowCells,
          cellBBoxes: cellBoxes,
          cellConfidences,
        });
        pagePendingRows.push({
          pageNo,
          pageWidth: cleanGray.width,
          pageHeight: cleanGray.height,
          gridRowIndex,
          rawCells: rowCells,
          cellBoxes,
          cellConfidences,
          fieldResults: {},
        });
      }

      // Per-page dual-read verification pass immediately while cleanGray is in RAM,
      // then drop cleanGray before the next page (supports 100+ page scans without OOM!).
      if (headerMapping && pagePendingRows.length > 0) {
        const fieldCols: { field: 'date' | 'debit' | 'credit' | 'balance' | 'reference'; col: number; wl: string }[] = [
          { field: 'date' as const, col: roleCol('date'), wl: COLUMN_WHITELISTS.date },
          { field: 'debit' as const, col: roleCol('debit'), wl: COLUMN_WHITELISTS.amount },
          { field: 'credit' as const, col: roleCol('credit'), wl: COLUMN_WHITELISTS.amount },
          { field: 'balance' as const, col: roleCol('balance'), wl: COLUMN_WHITELISTS.amount },
          { field: 'reference' as const, col: roleCol('reference'), wl: COLUMN_WHITELISTS.reference },
        ].filter((fc) => fc.col >= 0);

        for (const pRow of pagePendingRows) {
          if (opts.signal?.aborted) break;
          for (const fc of fieldCols) {
            const initialPaddleText = (pRow.rawCells[fc.col] ?? '').trim();
            const bbox = pRow.cellBoxes[fc.col] ?? null;
            // Skip genuinely blank debit/credit/ref cells (never flag blank opposite-side amount cells!)
            if (!initialPaddleText || !bbox) continue;

            const paddleConf = pRow.cellConfidences[fc.col] ?? 0;
            const baseCrop = cropGrayscaleByBBox(cleanGray, bbox);
            const candidates: OcrCandidate[] = [
              {
                text: initialPaddleText,
                normalized: normalizeReadingForCompare(initialPaddleText, fc.field),
                confidence: paddleConf,
                engine: 'paddleocr',
                variant: 'dpi300_gray',
              },
            ];

            const tessRes = await tesseract.recognizeCrop(makeImageData(baseCrop), fc.wl);
            if (tessRes.text) {
              candidates.push({
                text: tessRes.text,
                normalized: normalizeReadingForCompare(tessRes.text, fc.field),
                confidence: tessRes.confidence,
                engine: 'tesseract',
                variant: 'dpi300_gray',
              });
            }

            let resolved = resolveDualReadCell(fc.field, candidates, false);

            // Check if malformed money token (e.g. "14.500.00") failed parsing — must escalate!
            const moneyUnparseable =
              (fc.field === 'debit' || fc.field === 'credit' || fc.field === 'balance') &&
              parseIndianMoneyToPaise(initialPaddleText) === null;

            if (!resolved.agreed || moneyUnparseable) {
              const origBox = mapDeskewedBBoxToOriginal(
                bbox,
                pRow.pageWidth,
                pRow.pageHeight,
                appliedDeskewDeg,
              );
              const highRes =
                opts.fileType === 'pdf' && appliedDeskewDeg === 0
                  ? ((await renderPdfCellCrop450Dpi(opts.bytes, pageNo, origBox, opts.pdfPassword)) ??
                    upscaleGrayscale(baseCrop, 1.5))
                  : upscaleGrayscale(baseCrop, 1.5);

              const variants: ('contrast' | 'otsu' | 'adaptive')[] = ['contrast', 'otsu', 'adaptive'];
              for (const vName of variants) {
                const varImg = buildPreprocessVariant(highRes, vName);
                const imgData = makeImageData(varImg);
                const vTag =
                  vName === 'contrast'
                    ? 'dpi450_contrast'
                    : vName === 'adaptive'
                      ? 'dpi450_adaptive'
                      : 'dpi300_otsu';

                const [pOut, tOut] = await Promise.all([
                  paddle.recognizeCrop(imgData),
                  tesseract.recognizeCrop(imgData, fc.wl),
                ]);
                if (pOut.text) {
                  candidates.push({
                    text: pOut.text,
                    normalized: normalizeReadingForCompare(pOut.text, fc.field),
                    confidence: pOut.confidence,
                    engine: 'paddleocr',
                    variant: vTag,
                  });
                }
                if (tOut.text) {
                  candidates.push({
                    text: tOut.text,
                    normalized: normalizeReadingForCompare(tOut.text, fc.field),
                    confidence: tOut.confidence,
                    engine: 'tesseract',
                    variant: vTag,
                  });
                }
              }
              resolved = resolveDualReadCell(fc.field, candidates, true);
            }

            if (!resolved.agreed) {
              stats.disagreements[fc.field] += 1;
            }
            if (resolved.confidence >= 90) stats.confidenceBands.high += 1;
            else if (resolved.confidence >= 70) stats.confidenceBands.medium += 1;
            else stats.confidenceBands.low += 1;
            for (const [k, v] of Object.entries(resolved.confusionCounts)) {
              const key = k as keyof typeof stats.confusionPairs;
              stats.confusionPairs[key] = (stats.confusionPairs[key] ?? 0) + (v ?? 0);
            }

            pRow.fieldResults[fc.field] = {
              candidates,
              agreed: resolved.agreed,
              confidence: resolved.confidence,
              chosenText: resolved.chosenText,
            };
          }
          pendingDualReads.push(pRow);
        }
      }

      // Yield to event loop so Cancel button stays responsive on long multi-page scans.
      await yieldFrame();
    }

    const headerMeta = extractHeaderFooterMeta(allMetaLines);
    const rawGrid: RawTableGrid = {
      headers,
      rows: gridRows,
      pageWidth: firstWidth,
      pageHeight: firstHeight,
    };

    let manualMappingRequired = false;
    let orderOverride: StatementMetadata['detectedOrder'] | null = null;
    let templateId = detectedTemplate?.templateId ?? 'generic';

    if (!headerMapping && gridRows.length >= 2) {
      const solved = solveAnyBankLayout(rawGrid);
      if (solved.status === 'unique' && solved.chosen) {
        headerMapping = solved.chosen.mapping;
        orderOverride = solved.chosen.order;
        templateId = 'any_bank_solver';
      } else {
        manualMappingRequired = true;
        templateId = 'manual';
      }
    } else if (!headerMapping) {
      manualMappingRequired = true;
      templateId = 'manual';
    }

    const built = headerMapping
      ? buildRowsFromGrid({
          grid: rawGrid,
          mapping: headerMapping,
          source: 'digital_text',
          periodStart: headerMeta.periodStart,
          periodEnd: headerMeta.periodEnd,
          orderOverride,
          openingBalanceOverride: headerMeta.openingBalancePaise,
          closingBalanceOverride: headerMeta.closingBalancePaise,
        })
      : {
          rows: [],
          dateFormatUsed: 'unknown' as const,
          dateAmbiguityPending: false,
          detectedOrder: 'oldest_first' as const,
          hasBalanceColumn: false,
          openingBalancePaise: headerMeta.openingBalancePaise,
          closingBalancePaise: headerMeta.closingBalancePaise,
        };

    // Attach dual-read evidence & real confidence to each built row
    const candidatesByRow = new Map<string, RowOcrCandidates>();
    const rowCandidatesOut: Record<string, OcrCandidate[]> = {};

    for (let idx = 0; idx < built.rows.length; idx++) {
      const row = built.rows[idx]!;
      const pRow = pendingDualReads.find((p) => p.gridRowIndex === idx);
      const rc: RowOcrCandidates = {
        rowId: row.id,
        debitCandidates: [],
        creditCandidates: [],
        balanceCandidates: [],
        dateCandidates: [],
        referenceCandidates: [],
      };
      if (pRow) {
        const applyField = (
          field: 'date' | 'debit' | 'credit' | 'balance' | 'reference',
          cell:
            | StatementRow['date']
            | StatementRow['debitPaise']
            | StatementRow['creditPaise']
            | StatementRow['balancePaise']
            | StatementRow['reference'],
          targetList: OcrCandidate[],
        ) => {
          const fr = pRow.fieldResults[field];
          if (!fr) return;
          targetList.push(...fr.candidates);

          // Evidence integrity check: only mark dualReadAgreed=true if the STORED cell value
          // itself parses cleanly and matches the agreed dual-read candidate (never stamp
          // agreed=true onto a malformed stored token like "14.500.00" or "1,76,549-50"!).
          const storedNorm = normalizeReadingForCompare(cell.rawText, field);
          const chosenNorm = normalizeReadingForCompare(fr.chosenText, field);
          const storedMatchesAgreed =
            fr.agreed &&
            cell.value !== null &&
            storedNorm.length > 0 &&
            storedNorm === chosenNorm;

          cell.confidence = storedMatchesAgreed ? fr.confidence : Math.min(fr.confidence, 79);
          cell.dualReadAgreed = storedMatchesAgreed;
          if (!storedMatchesAgreed) {
            row.isFlagged = true;
            if (!row.flagReason) {
              row.flagReason = `OCR readers disagreed or stored value could not be verified on ${field}.`;
            }
          }
        };

        applyField('date', row.date, rc.dateCandidates);
        applyField('debit', row.debitPaise, rc.debitCandidates);
        applyField('credit', row.creditPaise, rc.creditCandidates);
        applyField('balance', row.balancePaise, rc.balanceCandidates);
        applyField('reference', row.reference, rc.referenceCandidates);
      }
      candidatesByRow.set(row.id, rc);
      rowCandidatesOut[row.id] = [
        ...rc.debitCandidates,
        ...rc.creditCandidates,
        ...rc.balanceCandidates,
        ...rc.dateCandidates,
        ...rc.referenceCandidates,
      ];
    }

    const rowAnomaly = detectRowCountAnomalies({
      parsedRowCount: built.rows.length,
      horizontalLinesY: horizontalLinesAll,
      items: allFragments,
    });

    const hashCopy = new Uint8Array(new ArrayBuffer(opts.bytes.byteLength));
    hashCopy.set(opts.bytes);
    const contentFingerprint = await sha256Hex(hashCopy);

    const metadata: StatementMetadata = {
      fileName: opts.fileName,
      fileSizeBytes: opts.bytes.byteLength,
      inputType: opts.fileType,
      extractionMode: 'scanned',
      passwordProtected: Boolean(opts.pdfPassword),
      pageCount,
      pageNumbersSeen: Array.from({ length: pageCount }, (_, i) => i + 1),
      declaredPageTotal: headerMeta.declaredPageTotal ?? pageCount,
      pagesNeedingOcr: [],
      detectedBankId: detectedTemplate?.bankId ?? 'unknown',
      templateId,
      maskedAccountNo: headerMeta.maskedAccountNo,
      ifsc: headerMeta.ifsc,
      periodStart: headerMeta.periodStart,
      periodEnd: headerMeta.periodEnd,
      openingBalancePaise: built.openingBalancePaise,
      closingBalancePaise: built.closingBalancePaise,
      printedTotalDebitPaise: headerMeta.printedTotalDebitPaise,
      printedTotalCreditPaise: headerMeta.printedTotalCreditPaise,
      printedTxnCount: headerMeta.printedTxnCount,
      detectedOrder: built.detectedOrder,
      hasBalanceColumn: built.hasBalanceColumn,
      dateFormatUsed: built.dateFormatUsed,
      dateAmbiguityPending: built.dateAmbiguityPending,
      manualMappingRequired,
      rawGridForMapping: rawGrid,
      errorCodes: downscaledAny ? ['OOM_RECOVERED'] : [],
      ignoredLines,
      contentFingerprint,
      timingsMs: { load: 0, parse: Math.round(performance.now() - tStart), validate: 0 },
    };

    opts.onProgress?.({
      stage: 'heal',
      page: pageCount,
      totalPages: pageCount,
      percent: 94,
      message: 'Running balance checks & conservative self-healing…',
    });
    const healRes = attemptSelfHeal(built.rows, metadata, candidatesByRow);
    const reval = revalidateDocument(healRes.rows, metadata);

    // Fix 3: Inverse-map ALL highlight bboxes back from deskewed page space to original scanned page space!
    const mapBack = (bbox: BBox | null, page: number): BBox | null => {
      if (!bbox) return null;
      const d = deskewByPage.get(page);
      if (!d || Math.abs(d.deg) < 0.05) return bbox;
      return mapDeskewedBBoxToOriginal(bbox, d.width, d.height, d.deg);
    };

    const mappedIgnoredLines: IgnoredLine[] = ignoredLines.map((il) => ({
      ...il,
      bbox: mapBack(il.bbox, il.page),
    }));
    metadata.ignoredLines = mappedIgnoredLines;

    const mappedRows: StatementRow[] = reval.rows.map((r) => ({
      ...r,
      rowBBox: mapBack(r.rowBBox, r.page),
      date: { ...r.date, bbox: mapBack(r.date.bbox, r.page) },
      valueDate: { ...r.valueDate, bbox: mapBack(r.valueDate.bbox, r.page) },
      narration: { ...r.narration, bbox: mapBack(r.narration.bbox, r.page) },
      reference: { ...r.reference, bbox: mapBack(r.reference.bbox, r.page) },
      debitPaise: { ...r.debitPaise, bbox: mapBack(r.debitPaise.bbox, r.page) },
      creditPaise: { ...r.creditPaise, bbox: mapBack(r.creditPaise.bbox, r.page) },
      balancePaise: { ...r.balancePaise, bbox: mapBack(r.balancePaise.bbox, r.page) },
    }));

    opts.onProgress?.({ stage: 'done', page: pageCount, totalPages: pageCount, percent: 100, message: 'OCR finished.' });

    const viewerCopy = opts.fileType === 'pdf' ? new Uint8Array(opts.bytes.byteLength) : null;
    if (viewerCopy) viewerCopy.set(opts.bytes);

    let rasterPreviewUrl: string | undefined;
    if (opts.fileType === 'jpg' || opts.fileType === 'png') {
      rasterPreviewUrl = URL.createObjectURL(new Blob([opts.bytes.slice()]));
    } else if (opts.fileType === 'tiff' && cachedTiffPages?.[0]) {
      const p0 = cachedTiffPages[0];
      const c = document.createElement('canvas');
      c.width = p0.width;
      c.height = p0.height;
      const ctx = c.getContext('2d');
      if (ctx) {
        const copyRgba = new Uint8ClampedArray(p0.rgba.byteLength);
        copyRgba.set(p0.rgba);
        ctx.putImageData(new ImageData(copyRgba, p0.width, p0.height), 0, 0);
        const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
        if (blob) rasterPreviewUrl = URL.createObjectURL(blob);
      }
      c.width = 0;
      c.height = 0;
    }

    return {
      doc: {
        id: globalThis.crypto.randomUUID(),
        reportId: globalThis.crypto.randomUUID(),
        metadata,
        rows: mappedRows,
        validation: reval.validation,
        sourcePdfBytes: viewerCopy,
        ...(rasterPreviewUrl ? { sourceImageUrl: rasterPreviewUrl } : {}),
        sourcePageDimensions: pageDimensions,
        createdAt: new Date().toISOString(),
      },
      qualityScores,
      ocrStats: stats,
      selfHeal: healRes.result,
      rowCandidates: rowCandidatesOut,
      rowCountWarning: rowAnomaly.warning,
    };
  } finally {
    await Promise.allSettled([paddle.dispose(), tesseract.dispose()]);
  }
}
