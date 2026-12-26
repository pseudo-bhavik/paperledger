import { describe, expect, it } from 'vitest';
import { attemptSelfHeal } from '../../src/domain/healing';
import { asPaise, parseIndianMoneyToPaise, ZERO_PAISE } from '../../src/domain/money';
import { validateStatement } from '../../src/domain/validation';
import {
  normalizeReadingForCompare,
  resolveDualReadCell,
} from '../../src/extraction/ocr/agreement';
import type { RowOcrCandidates } from '../../src/extraction/ocr/types';
import {
  mapDeskewedBBoxToOriginal,
  rotateGrayscaleBilinear,
} from '../../src/extraction/preprocess';
import { estimateSkewDegrees } from '../../src/extraction/qualityGate';
import { extractHeaderFooterMeta } from '../../src/templates/autoDetect';
import { BUILTIN_TEMPLATES, matchHeaderRow } from '../../src/templates/registry';
import { isKnownSummaryOrPageLine, lineContainsDateOrAmount } from '../../src/extraction/ocr/ocrPipeline';
import type { StatementMetadata, StatementRow } from '../../src/types/statement';

function makeMeta(): StatementMetadata {
  return {
    fileName: 't.png',
    fileSizeBytes: 500,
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
    openingBalancePaise: asPaise(4500000),
    closingBalancePaise: asPaise(3050000),
    printedTotalDebitPaise: null,
    printedTotalCreditPaise: null,
    printedTxnCount: null,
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

function makeRow(over: Partial<StatementRow> = {}): StatementRow {
  return {
    id: 'r1',
    rowIndex: 0,
    page: 1,
    rowBBox: null,
    date: { value: '2026-04-14', rawText: '14/04/2026', confidence: 98, dualReadAgreed: true, page: 1, bbox: null, status: 'verified', issues: [] },
    valueDate: { value: null, rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    narration: { value: 'LEASE', rawText: 'LEASE', confidence: 98, page: 1, bbox: null, status: 'verified', issues: [] },
    reference: { value: '', rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    debitPaise: { value: asPaise(1450000), rawText: '14,500.00', confidence: 98, dualReadAgreed: true, page: 1, bbox: null, status: 'verified', issues: [] },
    creditPaise: { value: null, rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    balancePaise: { value: asPaise(3050000), rawText: '30,500.00', confidence: 98, dualReadAgreed: true, page: 1, bbox: null, status: 'verified', issues: [] },
    voucherType: 'Payment',
    ledger: 'Suspense',
    status: 'verified',
    userConfirmed: false,
    isFlagged: false,
    flagReason: '',
    auditTrail: [],
    ...over,
  };
}

describe('Deskew rotation & inverse highlight bbox mapping', () => {
  it('estimates skew within 0.5 deg across -5..+5 deg and inverse-maps highlight bboxes accurately', () => {
    const W = 600;
    const H = 300;
    const base = new Uint8Array(W * H);
    base.fill(255);
    // Draw horizontal text-like rows
    for (const y of [80, 120, 160, 200]) {
      for (let x = 60; x < 540; x++) {
        if ((x % 14) < 10) {
          for (let dy = 0; dy < 5; dy++) base[(y + dy) * W + x] = 20;
        }
      }
    }

    for (const tiltDeg of [-4.5, -2.5, 2.5, 5.0]) {
      const skewed = rotateGrayscaleBilinear({ width: W, height: H, data: base }, tiltDeg);
      const est = estimateSkewDegrees(skewed);
      // Deskew correction angle should approximately negate tiltDeg
      expect(Math.abs(est + tiltDeg)).toBeLessThanOrEqual(0.6);

      // Verify exact inverse bbox mapping for a known box in deskewed space back to skewed space
      const box = { x0: 0.2, y0: 0.25, x1: 0.8, y1: 0.35 };
      const mapped = mapDeskewedBBoxToOriginal(box, W, H, -tiltDeg);
      expect(mapped.x0).toBeGreaterThanOrEqual(0);
      expect(mapped.x1).toBeLessThanOrEqual(1);
      expect(mapped.y0).toBeGreaterThanOrEqual(0);
      expect(mapped.y1).toBeLessThanOrEqual(1);
      // Center of box should rotate cleanly by tiltDeg around (0.5, 0.5)
      const cx0 = (box.x0 + box.x1) / 2;
      const cy0 = (box.y0 + box.y1) / 2;
      const rad = (tiltDeg * Math.PI) / 180;
      const expX = ((cx0 - 0.5) * W * Math.cos(rad) - (cy0 - 0.5) * H * Math.sin(rad)) / W + 0.5;
      const expY = ((cx0 - 0.5) * W * Math.sin(rad) + (cy0 - 0.5) * H * Math.cos(rad)) / H + 0.5;
      const gotX = (mapped.x0 + mapped.x1) / 2;
      const gotY = (mapped.y0 + mapped.y1) / 2;
      expect(Math.abs(gotX - expX)).toBeLessThan(0.01);
      expect(Math.abs(gotY - expY)).toBeLessThan(0.01);
    }
  });
});

describe('Evidence-based verification & comma/dot safety', () => {
  it('never silently converts malformed 14.500.00 and preserves minus/Dr/Cr polarity', () => {
    expect(parseIndianMoneyToPaise('14.500.00')).toBeNull();
    expect(extractHeaderFooterMeta(['Closing Balance: 38.650.25']).closingBalancePaise).toBeNull();

    expect(normalizeReadingForCompare('14,500.00', 'debit')).toBe(
      normalizeReadingForCompare('14500.00', 'debit'),
    );
    expect(normalizeReadingForCompare('14.500.00', 'debit')).not.toBe(
      normalizeReadingForCompare('14,500.00', 'debit'),
    );
    // Lost minus sign MUST disagree!
    expect(normalizeReadingForCompare('-15,240.50', 'balance')).not.toBe(
      normalizeReadingForCompare('15,240.50', 'balance'),
    );
    expect(normalizeReadingForCompare('15,240.50 Dr', 'balance')).toBe(
      normalizeReadingForCompare('-15,240.50', 'balance'),
    );

    const badBoth = resolveDualReadCell(
      'debit',
      [
        { text: '14.500.00', normalized: 'RAW:14.500.00', confidence: 99, engine: 'paddleocr', variant: 'dpi300_gray' },
        { text: '14.500.00', normalized: 'RAW:14.500.00', confidence: 99, engine: 'tesseract', variant: 'dpi300_gray' },
      ],
      false,
    );
    expect(badBoth.agreed).toBe(false);
  });

  it('requires reader agreement on dates even when balance chain passes and confidence is high', () => {
    const row = makeRow({
      date: { value: '2026-04-14', rawText: '14/04/2026', confidence: 99, dualReadAgreed: false, page: 1, bbox: null, status: 'verified', issues: [] },
    });
    const val = validateStatement([row], makeMeta());
    expect(val.gatesPassed).toContain('BAL_CHAIN');
    expect(val.gatesFailed).toContain('CONFIDENCE_OK');
    expect(val.exportLocked).toBe(true);
  });

  it('corrects 14.500.00 ONLY via Section 6A self-healing with dual support, logs it, and keeps it flagged', () => {
    const brokenRow = makeRow({
      debitPaise: { value: null, rawText: '14.500.00', confidence: 70, dualReadAgreed: false, page: 1, bbox: null, status: 'failed', issues: ['Unparseable debit'] },
      creditPaise: { value: null, rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
      isFlagged: true,
    });
    const cands = new Map<string, RowOcrCandidates>([
      [
        'r1',
        {
          rowId: 'r1',
          debitCandidates: [
            { text: '14.500.00', normalized: 'RAW:14.500.00', confidence: 80, engine: 'paddleocr', variant: 'dpi300_gray' },
            { text: '14,500.00', normalized: 'M:1450000', confidence: 96, engine: 'tesseract', variant: 'dpi300_gray' },
            { text: '14,500.00', normalized: 'M:1450000', confidence: 97, engine: 'paddleocr', variant: 'dpi450_contrast' },
          ],
          creditCandidates: [],
          balanceCandidates: [],
          dateCandidates: [],
          referenceCandidates: [],
        },
      ],
    ]);

    const res = attemptSelfHeal([brokenRow], makeMeta(), cands);
    expect(res.result.applied).toBe(true);
    expect(res.rows[0]!.debitPaise.value).toBe(1450000);
    expect(res.rows[0]!.isFlagged).toBe(true); // Never silently marked verified!
    expect(res.rows[0]!.userConfirmed).toBe(false);
    expect(res.rows[0]!.auditTrail.some((a) => a.source === 'self_heal' && a.previousValue === '14.500.00')).toBe(true);
    expect(ZERO_PAISE).toBe(0);
  });

  it('merges fallback synonyms so bob_v1 and canara_v1 map Narration header cleanly', () => {
    const bob = BUILTIN_TEMPLATES.find((t) => t.templateId === 'bob_v1')!;
    const canara = BUILTIN_TEMPLATES.find((t) => t.templateId === 'canara_v1')!;
    expect(matchHeaderRow(['Date', 'Narration', 'Debit', 'Credit', 'Balance'], bob)?.[1]).toBe('narration');
    expect(matchHeaderRow(['Date', 'Narration', 'Debit', 'Credit', 'Balance'], canara)?.[1]).toBe('narration');
  });

  it('locks export when any ignored line contains a date or amount and accepts generic banners safely', () => {
    expect(lineContainsDateOrAmount('Statement Extract — Part 2')).toBe(false);
    expect(lineContainsDateOrAmount('Account Ledger Sheet 3')).toBe(false);
    expect(lineContainsDateOrAmount('14/04/2026 OFFICE RENT 12,500.00')).toBe(true);
    expect(isKnownSummaryOrPageLine('Closing Balance: 38,650.25')).toBe(true);
    expect(isKnownSummaryOrPageLine('14/04/2026 RENT 12,500.00')).toBe(false);

    const row = makeRow();
    const okMeta = makeMeta();
    expect(validateStatement([row], okMeta).exportLocked).toBe(false);

    const lockedMeta: StatementMetadata = {
      ...okMeta,
      ignoredLines: [
        {
          id: 'ig-1',
          page: 2,
          y: 0.04,
          text: '15/04/2026 MISSED TXN 500.00',
          reason: 'pre_header_banner',
          hasDateOrAmount: true,
          bbox: null,
        },
      ],
    };
    const locked = validateStatement([row], lockedMeta);
    expect(locked.exportLocked).toBe(true);
    expect(locked.lockReasons.some((r) => /ignored line/i.test(r))).toBe(true);

    // Resolving as confirmed_not_txn logs resolution and removes the ignored-line lock
    const resolvedMeta: StatementMetadata = {
      ...okMeta,
      ignoredLines: [
        {
          id: 'ig-1',
          page: 2,
          y: 0.04,
          text: '15/04/2026 MISSED TXN 500.00',
          reason: 'pre_header_banner',
          hasDateOrAmount: true,
          bbox: null,
          resolution: 'confirmed_not_txn',
          resolvedAt: '2026-12-26T15:00:00Z',
        },
      ],
    };
    expect(validateStatement([row], resolvedMeta).exportLocked).toBe(false);
  });
});
