import { describe, expect, it } from 'vitest';
import { attemptSelfHeal } from '../../src/domain/healing';
import { asPaise, formatPaiseINR, ZERO_PAISE } from '../../src/domain/money';
import { validateStatement } from '../../src/domain/validation';
import {
  detectConfusionPairs,
  normalizeReadingForCompare,
  resolveDualReadCell,
} from '../../src/extraction/ocr/agreement';
import type { OcrCandidate, RowOcrCandidates } from '../../src/extraction/ocr/types';
import {
  applyAdaptiveThreshold,
  applyOtsuThreshold,
  normalizeIlluminationAndContrast,
  removeTableLines,
  upscaleGrayscale,
} from '../../src/extraction/preprocess';
import { scorePageScanQuality, type GrayscaleImage } from '../../src/extraction/qualityGate';
import { detectRowCountAnomalies } from '../../src/extraction/tableDetect';
import { decodeTiffPages } from '../../src/extraction/tiff';
import type { StatementMetadata, StatementRow } from '../../src/types/statement';
import UTIF from 'utif2';

function makeBlankPage(w: number, h: number, fill = 245): GrayscaleImage {
  return { width: w, height: h, data: new Uint8Array(w * h).fill(fill) };
}

function drawSharpLines(img: GrayscaleImage) {
  for (let y = 40; y < img.height - 40; y += 22) {
    for (let x = 40; x < img.width - 40; x += 4) {
      if ((x + y) % 16 < 8) {
        img.data[y * img.width + x] = 20;
        img.data[(y + 1) * img.width + x] = 20;
        img.data[(y + 2) * img.width + x] = 20;
      }
    }
  }
}

function makeRow(idx: number, dr: number, cr: number, bal: number): StatementRow {
  return {
    id: `row-${idx}`,
    rowIndex: idx,
    page: 1,
    rowBBox: null,
    date: { value: `2026-04-0${idx + 1}`, rawText: `0${idx + 1}/04/2026`, confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    valueDate: { value: null, rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    narration: { value: `TXN ${idx}`, rawText: `TXN ${idx}`, confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    reference: { value: '', rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    debitPaise: { value: dr > 0 ? asPaise(dr) : null, rawText: dr > 0 ? formatPaiseINR(asPaise(dr)) : '', confidence: 95, page: 1, bbox: null, status: 'verified', issues: [] },
    creditPaise: { value: cr > 0 ? asPaise(cr) : null, rawText: cr > 0 ? formatPaiseINR(asPaise(cr)) : '', confidence: 95, page: 1, bbox: null, status: 'verified', issues: [] },
    balancePaise: { value: asPaise(bal), rawText: formatPaiseINR(asPaise(bal)), confidence: 95, page: 1, bbox: null, status: 'verified', issues: [] },
    voucherType: cr > 0 ? 'Receipt' : 'Payment',
    ledger: 'Suspense',
    status: 'verified',
    userConfirmed: false,
    isFlagged: false,
    flagReason: '',
    auditTrail: [],
  };
}

function makeMeta(opening: number, closing: number, totalDr: number, totalCr: number, count: number): StatementMetadata {
  return {
    fileName: 'scan.png',
    fileSizeBytes: 1000,
    inputType: 'png',
    extractionMode: 'scanned',
    passwordProtected: false,
    pageCount: 1,
    pageNumbersSeen: [1],
    declaredPageTotal: 1,
    pagesNeedingOcr: [],
    detectedBankId: 'hdfc',
    templateId: 'hdfc_v1',
    maskedAccountNo: null,
    ifsc: null,
    periodStart: '2026-04-01',
    periodEnd: '2026-04-30',
    openingBalancePaise: asPaise(opening),
    closingBalancePaise: asPaise(closing),
    printedTotalDebitPaise: asPaise(totalDr),
    printedTotalCreditPaise: asPaise(totalCr),
    printedTxnCount: count,
    detectedOrder: 'oldest_first',
    hasBalanceColumn: true,
    dateFormatUsed: 'dd/mm',
    dateAmbiguityPending: false,
    manualMappingRequired: false,
    rawGridForMapping: null,
    errorCodes: [],
    contentFingerprint: 'fp',
    timingsMs: { load: 0, parse: 0, validate: 0 },
  };
}

describe('Scan quality gate', () => {
  it('scores crisp 300 DPI pages cleanly and flags low-DPI, blur, shadow, and cropping', () => {
    // Low DPI & blurry flat image
    const lowDpi = makeBlankPage(600, 800, 230);
    const lowRes = scorePageScanQuality(1, lowDpi);
    expect(lowRes.warnings.map((w) => w.code)).toContain('low_dpi');
    expect(lowRes.warnings.map((w) => w.code)).toContain('blur');
    expect(lowRes.rescanRecommended).toBe(true);

    // Sharp A4 300 DPI portrait synthetic page
    const sharp = makeBlankPage(2481, 2600, 250);
    drawSharpLines(sharp);
    const sharpRes = scorePageScanQuality(1, sharp);
    expect(sharpRes.estimatedDpi).toBeGreaterThanOrEqual(290);
    expect(sharpRes.blurVariance).toBeGreaterThan(200);
    expect(sharpRes.warnings.map((w) => w.code)).not.toContain('low_dpi');
    expect(sharpRes.warnings.map((w) => w.code)).not.toContain('blur');

    // Heavy shadow ramp across page
    const shadowed = makeBlankPage(2481, 600, 245);
    for (let y = 0; y < shadowed.height; y++) {
      for (let x = 0; x < shadowed.width; x++) {
        shadowed.data[y * shadowed.width + x] = Math.round(90 + (x / shadowed.width) * 160);
      }
    }
    expect(scorePageScanQuality(2, shadowed).warnings.map((w) => w.code)).toContain('shadow');

    // Dark ink touching outer border (crop risk)
    const cropped = makeBlankPage(600, 400, 250);
    for (let x = 0; x < cropped.width; x++) {
      for (let y = 0; y < 8; y++) cropped.data[y * cropped.width + x] = 10;
    }
    expect(scorePageScanQuality(3, cropped).warnings.map((w) => w.code)).toContain('cropped');
  });
});

describe('Image preprocessing & table line suppression', () => {
  it('flattens shadows, binarizes with Otsu/adaptive, removes ruling lines, and upscales', () => {
    const img = makeBlankPage(200, 120, 240);
    // Horizontal ruling line spanning > 25% of width
    for (let x = 20; x < 180; x++) img.data[50 * 200 + x] = 10;
    // Vertical ruling line spanning > 18% of height
    for (let y = 10; y < 100; y++) img.data[y * 200 + 80] = 10;
    // Small character stroke that MUST survive line removal
    for (let y = 70; y < 78; y++) img.data[y * 200 + 40] = 10;

    const flat = normalizeIlluminationAndContrast(img);
    const otsu = applyOtsuThreshold(flat);
    const adaptive = applyAdaptiveThreshold(flat, 10, 12);
    expect(otsu.data.every((v) => v === 0 || v === 255)).toBe(true);
    expect(adaptive.data.every((v) => v === 0 || v === 255)).toBe(true);

    const { cleaned, horizontalLinesY, verticalLinesX } = removeTableLines(otsu);
    expect(horizontalLinesY.length).toBeGreaterThanOrEqual(1);
    expect(verticalLinesX.length).toBeGreaterThanOrEqual(1);
    // Short character stroke must survive!
    expect(cleaned.data[74 * 200 + 40]).toBe(0);

    const up = upscaleGrayscale(img, 1.5);
    expect(up.width).toBe(300);
    expect(up.height).toBe(180);
  });

  it('detects missing and extra rows against date anchors', () => {
    const items = ['01/04/2026', '02/04/2026', '03/04/2026'].map((t, i) => ({
      text: t,
      page: 1,
      x: 10,
      y: 20 + i * 20,
      w: 50,
      h: 10,
      bbox: { x0: 0, y0: 0, x1: 0.1, y1: 0.1 },
    }));
    expect(detectRowCountAnomalies({ parsedRowCount: 2, horizontalLinesY: [], items }).suspectedMissingRows).toBe(1);
    expect(detectRowCountAnomalies({ parsedRowCount: 4, horizontalLinesY: [], items }).suspectedExtraRows).toBe(1);
  });
});

describe('Dual-engine agreement & confusion tracking', () => {
  it('auto-verifies ONLY when both independent engines agree with >= 85% confidence', () => {
    const agreed = resolveDualReadCell(
      'debit',
      [
        { text: '₹ 1,250.00', normalized: '1,250.00', confidence: 94, engine: 'paddleocr', variant: 'dpi300_gray' },
        { text: '1,250.00', normalized: '1,250.00', confidence: 91, engine: 'tesseract', variant: 'dpi300_gray' },
      ],
      false,
    );
    expect(agreed.agreed).toBe(true);
    expect(normalizeReadingForCompare('₹ 1,250.00', 'debit')).toBe('M:125000');

    // Single engine only -> NEVER auto-verified
    const single = resolveDualReadCell(
      'debit',
      [{ text: '1,250.00', normalized: '1,250.00', confidence: 99, engine: 'paddleocr', variant: 'dpi300_gray' }],
      false,
    );
    expect(single.agreed).toBe(false);

    // Engine disagreement -> flagged & confusion pairs counted
    const disagree = resolveDualReadCell(
      'debit',
      [
        { text: '1,000.00', normalized: '1,000.00', confidence: 92, engine: 'paddleocr', variant: 'dpi300_gray' },
        { text: '1,800.00', normalized: '1,800.00', confidence: 88, engine: 'tesseract', variant: 'dpi300_gray' },
      ],
      true,
    );
    expect(disagree.agreed).toBe(false);
    expect(disagree.confusionCounts['0_8']).toBe(1);

    const confs = detectConfusionPairs('-1,500.00 Dr', '1,S00.00');
    expect(confs.minus_lost).toBe(1);
    expect(confs.drcr_lost).toBe(1);
    expect(confs['5_S']).toBe(1);
  });
});

describe('Section 6A Self-healing release-blocker tests (zero false fixes)', () => {
  it('heals uniquely when >=2 actual readings satisfy all balance & summary checks', () => {
    // True rows: opening 100000 -> -20000 = 80000 -> +50000 = 130000
    // Corrupted row 0 debit read as 28000 (instead of 20000)
    const rows = [
      makeRow(0, 28000, 0, 80000),
      makeRow(1, 0, 50000, 130000),
    ];
    const meta = makeMeta(100000, 130000, 20000, 50000, 2);
    const cands = new Map<string, RowOcrCandidates>();
    cands.set('row-0', {
      rowId: 'row-0',
      debitCandidates: [
        { text: '280.00', normalized: '280.00', confidence: 80, engine: 'paddleocr', variant: 'dpi300_gray' },
        { text: '200.00', normalized: '200.00', confidence: 91, engine: 'tesseract', variant: 'dpi300_gray' },
        { text: '200.00', normalized: '200.00', confidence: 95, engine: 'paddleocr', variant: 'dpi450_contrast' },
      ],
      creditCandidates: [],
      balanceCandidates: [],
      dateCandidates: [],
      referenceCandidates: [],
    });

    const { rows: healed, result } = attemptSelfHeal(rows, meta, cands);
    expect(result.applied).toBe(true);
    expect(result.fixes.length).toBe(1);
    expect(healed[0]!.debitPaise.value).toBe(20000);
    // Must remain flagged & logged for auditability!
    expect(healed[0]!.isFlagged).toBe(true);
    expect(healed[0]!.auditTrail.some((a) => a.source === 'self_heal')).toBe(true);
    expect(validateStatement(healed, meta).gatesPassed).toContain('BAL_CHAIN');
  });

  it('REFUSES single-reading fixes and REFUSES ambiguous multiple-solution fixes', () => {
    // 1. Single reading only (votes < 2) -> MUST NOT auto-fix!
    const rowsSingle = [makeRow(0, 28000, 0, 80000), makeRow(1, 0, 50000, 130000)];
    const meta = makeMeta(100000, 130000, 20000, 50000, 2);
    const singleCands = new Map<string, RowOcrCandidates>();
    singleCands.set('row-0', {
      rowId: 'row-0',
      debitCandidates: [
        { text: '200.00', normalized: '200.00', confidence: 99, engine: 'tesseract', variant: 'dpi300_gray' },
      ],
      creditCandidates: [],
      balanceCandidates: [],
      dateCandidates: [],
      referenceCandidates: [],
    });
    const singleRes = attemptSelfHeal(rowsSingle, meta, singleCands);
    expect(singleRes.result.applied).toBe(false);
    expect(singleRes.rows[0]!.debitPaise.value).toBe(28000);

    // 2. Ambiguous: 2 distinct combinations satisfy balance chain without printed summary totals -> MUST NOT auto-fix!
    const metaNoSummary = { ...meta, printedTotalDebitPaise: null, printedTotalCreditPaise: null };
    const ambigRows = [makeRow(0, 20000, 0, 80000), makeRow(1, 0, 60000, 130000)];
    const ambigCands = new Map<string, RowOcrCandidates>();
    const makePair = (txt: string): OcrCandidate[] => [
      { text: txt, normalized: txt, confidence: 90, engine: 'paddleocr', variant: 'dpi300_gray' },
      { text: txt, normalized: txt, confidence: 90, engine: 'tesseract', variant: 'dpi300_gray' },
    ];
    ambigCands.set('row-0', {
      rowId: 'row-0',
      debitCandidates: [...makePair('200.00'), ...makePair('100.00')],
      creditCandidates: [],
      balanceCandidates: [...makePair('800.00'), ...makePair('900.00')],
      dateCandidates: [],
      referenceCandidates: [],
    });
    ambigCands.set('row-1', {
      rowId: 'row-1',
      debitCandidates: [],
      creditCandidates: [...makePair('500.00'), ...makePair('400.00')],
      balanceCandidates: [],
      dateCandidates: [],
      referenceCandidates: [],
    });
    const ambigRes = attemptSelfHeal(ambigRows, metaNoSummary, ambigCands);
    expect(ambigRes.result.applied).toBe(false);
  });

  it('zero-false-fix benchmark across 50 seeded faulted rows', () => {
    let falseFixes = 0;
    let falseVerified = 0;

    for (let s = 0; s < 50; s++) {
      const trueDr = 10000 + s * 300;
      const trueBal = 500000 - trueDr;
      const wrongDr = trueDr + (s % 2 === 0 ? 1000 : 100);
      const rows = [makeRow(0, wrongDr, 0, trueBal)];
      const meta = makeMeta(500000, trueBal, trueDr, 0, 1);

      const cands = new Map<string, RowOcrCandidates>();
      cands.set('row-0', {
        rowId: 'row-0',
        debitCandidates:
          s % 3 === 0
            ? [
                { text: formatPaiseINR(asPaise(trueDr)), normalized: '', confidence: 92, engine: 'paddleocr', variant: 'dpi450_contrast' },
                { text: formatPaiseINR(asPaise(trueDr)), normalized: '', confidence: 90, engine: 'tesseract', variant: 'dpi450_contrast' },
              ]
            : [
                // Deliberately misleading single reading or wrong reading
                { text: formatPaiseINR(asPaise(wrongDr + 50)), normalized: '', confidence: 88, engine: 'paddleocr', variant: 'dpi300_gray' },
                { text: formatPaiseINR(asPaise(wrongDr + 50)), normalized: '', confidence: 88, engine: 'tesseract', variant: 'dpi300_gray' },
              ],
        creditCandidates: [],
        balanceCandidates: [],
        dateCandidates: [],
        referenceCandidates: [],
      });

      const { rows: out, result } = attemptSelfHeal(rows, meta, cands);
      if (result.applied && out[0]!.debitPaise.value !== trueDr) {
        falseFixes++;
      }
      const val = validateStatement(out, meta);
      if (!val.exportLocked && out[0]!.debitPaise.value !== trueDr) {
        falseVerified++;
      }
    }

    expect(falseFixes, 'RELEASE BLOCKER: wrong automatic self-heal fix!').toBe(0);
    expect(falseVerified, 'RELEASE BLOCKER: wrong value passed as verified!').toBe(0);
    expect(ZERO_PAISE).toBe(0);
  });
});

describe('TIFF decoding (utif2)', () => {
  it('encodes and decodes a valid RGBA TIFF buffer via utif2', () => {
    const rgba = new Uint8Array(8 * 8 * 4).fill(255);
    const tiffBuf = UTIF.encodeImage(rgba, 8, 8);
    const pages = decodeTiffPages(tiffBuf);
    expect(pages.length).toBe(1);
    expect(pages[0]?.width).toBe(8);
    expect(pages[0]?.height).toBe(8);
    expect(pages[0]?.rgba.length).toBe(8 * 8 * 4);
  });
});
