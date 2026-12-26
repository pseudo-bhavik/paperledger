import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  enqueueReportIfConsented,
  getDiagnosticConsentState,
  setDiagnosticConsent,
} from '../../src/diagnostics/consent';
import { stripSecretsRecursively } from '../../src/diagnostics/localReport';
import {
  ALLOWLISTED_BANKS,
  computeLayoutFingerprint,
  CONSENT_VERSION,
  DeleteReportBodySchema,
  filterAllowlistedHeader,
  maskTokenShape,
  sanitiseStackFrames,
  validateReportPayload,
} from '../../src/diagnostics/schema';
import { PaperLedgerDb } from '../../src/storage/db';

const ZERO_FIELDS = { date: 0, debit: 0, credit: 0, balance: 0, reference: 0, narration: 0 };

const SAMPLE_CONVERSION_REPORT_V2 = {
  schemaVersion: 2 as const,
  consentVersion: CONSENT_VERSION,
  kind: 'conversion_report' as const,
  reportId: '5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08',
  revision: 1,
  trigger: 'conversion_complete' as const,
  appVersion: '0.1.0-beta.1',
  parserVersion: '0.1.0',
  releaseId: 'build-20261226-a1b2c3',
  outcome: 'success' as const,
  environment: {
    browser: 'chromium' as const,
    browserMajor: 141,
    os: 'windows' as const,
    memoryClass: '8GB' as const,
  },
  input: {
    type: 'pdf' as const,
    pageCount: 2,
    sizeBand: '100KB-1MB' as const,
    mode: 'digital' as const,
    passwordProtected: false,
    scanQuality: null,
  },
  bank: {
    detectedBankId: 'saraswat_coop' as const,
    templateId: 'any_bank_solver' as const,
  },
  extraction: {
    rowCount: 40,
    rowsFlagged: 1,
    rowsAutoHealed: 1,
    rowsEdited: 0,
  },
  validation: {
    initialGatesFailed: ['BAL_CHAIN'],
    initialGatesNotRun: ['SUMMARY_TOTALS'],
    finalGatesPassed: [
      'BAL_CHAIN',
      'OPEN_CLOSE',
      'ONE_SIDE_AMOUNT',
      'DATE_PERIOD',
      'DATE_ORDER',
      'PAGE_CONT',
      'NO_DUPES',
      'CONFIDENCE_OK',
      'REF_CROSSCHECK',
    ],
    finalGatesFailed: [],
    finalGatesNotRun: ['SUMMARY_TOTALS'],
    flaggedRowsTotal: 1,
    flaggedRowsConfirmed: 1,
    allFlaggedConfirmed: true,
    failedRowCountsByGate: {
      BAL_CHAIN: 0,
      OPEN_CLOSE: 0,
      SUMMARY_TOTALS: 0,
      ONE_SIDE_AMOUNT: 0,
      DATE_PERIOD: 0,
      DATE_ORDER: 0,
      PAGE_CONT: 0,
      NO_DUPES: 0,
      CONFIDENCE_OK: 0,
      REF_CROSSCHECK: 0,
    },
  },
  initialErrorCodes: ['BAL_MISMATCH'],
  finalErrorCodes: [],
  fieldFeedback: {
    verifiedEditedByUser: { ...ZERO_FIELDS },
    autoHealsReverted: { ...ZERO_FIELDS },
    flaggedConfirmedUnchanged: { ...ZERO_FIELDS, debit: 1 },
  },
  ocr: null,
  timingsMs: {
    load: 10,
    parse: 50,
    qualityGate: 0,
    preprocess: 0,
    ocrPaddle: 0,
    ocrTesseract: 0,
    validate: 4,
    heal: 0,
    export: 8,
    roundTrip: 3,
  },
  memory: {
    failures: 0,
    oomRecovered: false,
    canvasDownscaled: false,
  },
  export: {
    profile: 'tallyprime_current' as const,
    xmlRoundTrip: 'passed' as const,
  },
  stackFrames: [],
};

describe('Diagnostic schema v2 strictness & privacy', () => {
  it('accepts valid v2 conversion report, layout skeleton with fingerprint, tally feedback, and delete body', async () => {
    expect(() => validateReportPayload(SAMPLE_CONVERSION_REPORT_V2)).not.toThrow();
    expect(ALLOWLISTED_BANKS.length).toBeGreaterThan(50);

    const fp = await computeLayoutFingerprint([
      { headerWord: 'date', x0: 42, x1: 128 },
      { headerWord: 'narration', x0: 135, x1: 495 },
    ]);
    expect(/^[0-9a-f]{16}$/.test(fp)).toBe(true);
    // Rounding to nearest 50 gives identical fingerprint for shifts within the same bucket
    const fpShifted = await computeLayoutFingerprint([
      { headerWord: 'date', x0: 48, x1: 134 },
      { headerWord: 'narration', x0: 141, x1: 488 },
    ]);
    expect(fpShifted).toBe(fp);
    // Larger structural shift changes the fingerprint
    const fpDifferent = await computeLayoutFingerprint([
      { headerWord: 'date', x0: 42, x1: 128 },
      { headerWord: 'debit', x0: 300, x1: 495 },
    ]);
    expect(fpDifferent).not.toBe(fp);

    expect(() =>
      validateReportPayload({
        schemaVersion: 2,
        consentVersion: CONSENT_VERSION,
        kind: 'layout_skeleton',
        reportId: '5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08',
        appVersion: '0.1.0-beta.1',
        bankId: 'unknown',
        templateId: 'any_bank_solver',
        layoutFingerprint: fp,
        pageWidthHeightRatio: 707,
        columns: [{ index: 0, x0: 40, x1: 120, headerWord: 'date' }],
        sampleRows: [{ y: 200, lineCount: 1, cells: [{ col: 0, shape: '99/99/9999' }] }],
      }),
    ).not.toThrow();

    expect(() =>
      validateReportPayload({
        schemaVersion: 2,
        consentVersion: CONSENT_VERSION,
        kind: 'tally_feedback',
        reportId: '5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08',
        revision: 1,
        appVersion: '0.1.0-beta.1',
        exportProfile: 'tallyprime_current',
        tallyVersion: 'tallyprime_4_5',
        imported: false,
        errorCategory: 'missing_ledger',
      }),
    ).not.toThrow();

    expect(() =>
      DeleteReportBodySchema.parse({ reportId: '5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08' }),
    ).not.toThrow();
    expect(() =>
      DeleteReportBodySchema.parse({ reportId: '5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08', extra: 1 }),
    ).toThrow();
  });

  it('rejects unknown fields, missing consentVersion, free text, and non-allowlisted header words', () => {
    expect(() =>
      validateReportPayload({
        ...SAMPLE_CONVERSION_REPORT_V2,
        narration: 'UPI/123456/MARKER_SECRET',
      }),
    ).toThrow();

    const { consentVersion: _omitted, ...withoutConsent } = SAMPLE_CONVERSION_REPORT_V2;
    void _omitted;
    expect(() => validateReportPayload(withoutConsent)).toThrow();

    expect(() =>
      validateReportPayload({
        schemaVersion: 2,
        consentVersion: CONSENT_VERSION,
        kind: 'tally_feedback',
        reportId: '5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08',
        revision: 1,
        appVersion: '0.1.0-beta.1',
        exportProfile: 'tallyprime_current',
        tallyVersion: 'tallyprime_4_5',
        imported: false,
        errorCategory: 'missing_ledger',
        notes: 'should reject free text',
      }),
    ).toThrow();

    expect(filterAllowlistedHeader('Acme Pvt Ltd HDFC 001234')).toBe('_OTHER');
    expect(filterAllowlistedHeader('Value Date')).toBe('value date');
  });

  it('collapses letter runs to single A, masks Unicode digits/combining marks & symbols (Indian languages tested)', () => {
    // Letter runs collapse to single A; @, _, #, ₹ become '.'
    expect(maskTokenShape('UPI/Ravi_Sharma#22/ravi@okhdfc/₹1,250.00')).toBe(
      'A/A.A.99/A.A/.9,999.99',
    );
    // Hindi / Devanagari with matras (combining marks) + Devanagari digits ४५००
    expect(maskTokenShape('नेफ्ट रमेश कुमार ₹४,५००.००')).toBe('A A A .9,999.99');
    // Marathi combining marks + ₹
    expect(maskTokenShape('श्रीकृष्ण पेमेंट ₹१२३')).toBe('A A .999');
    // Tamil script + vowel signs + #
    expect(maskTokenShape('வணக்கம் 1234 #AB')).toBe('A 9999 .A');
    // Gujarati script + Gujarati digits ૧૨
    expect(maskTokenShape('અમદાવાદ ૧૨')).toBe('A 99');

    fc.assert(
      fc.property(fc.string(), (raw) => {
        const masked = maskTokenShape(raw);
        expect(masked.length).toBeLessThanOrEqual(48);
        expect(/^[9A .,/:\-()]*$/.test(masked)).toBe(true);
        // Never leaks consecutive AA (name lengths hidden!)
        expect(/AA/.test(masked)).toBe(false);
        // Never leaks ASCII digits 0-8 or letters other than A
        expect(/[0-8B-Za-z@_#₹]/.test(masked)).toBe(false);
      }),
    );
  });

  it('strips error messages and external URLs from stack traces (using chunk key)', () => {
    const rawStack = [
      'Error: Failed parsing account 987654321098 MARKER_NAME Rs 42,100.50',
      '    at parseRow (https://paperledger.example/src/domain/money.ts?v=1:42:17)',
      '    at externalFn (https://evil.example/tracker.js:10:2)',
      '    at r (https://paperledger.example/assets/ocrPipeline-DPlhH4yS.js:1:14209)',
    ].join('\n');

    const frames = sanitiseStackFrames(rawStack);
    expect(frames).toEqual([
      { fn: 'parseRow', chunk: 'src/domain/money.ts', line: 42, col: 17 },
      { fn: 'r', chunk: 'assets/ocrPipeline-DPlhH4yS.js', line: 1, col: 14209 },
    ]);
    expect(JSON.stringify(frames)).not.toContain('MARKER_NAME');
    expect(JSON.stringify(frames)).not.toContain('987654321098');
  });

  it('recursively redacts password/secret keys from local detailed reports', () => {
    const out = stripSecretsRecursively({
      fileName: 'statement.pdf',
      pdfPassword: 'MY_REAL_PASSWORD',
      nested: { passphrase: 'SECRET', rows: 12 },
    });
    expect(JSON.stringify(out)).not.toContain('MY_REAL_PASSWORD');
    expect(JSON.stringify(out)).not.toContain('SECRET');
    expect((out as { nested: { rows: number } }).nested.rows).toBe(12);
  });
});

describe('Consent & offline report queue', () => {
  let testDb: PaperLedgerDb;

  beforeEach(() => {
    testDb = new PaperLedgerDb(`test_diag_${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('defaults consent to OFF and refuses to queue reports', async () => {
    const state = await getDiagnosticConsentState(testDb);
    expect(state.consented).toBe(false);
    expect(state.queuedCount).toBe(0);

    const res = await enqueueReportIfConsented(SAMPLE_CONVERSION_REPORT_V2, testDb);
    expect(res).toEqual({ queued: false, reason: 'consent_off' });
    expect(await testDb.reportQueue.count()).toBe(0);
  });

  it('queues valid v2 reports when opted in and drops the entire queue on withdrawal', async () => {
    await setDiagnosticConsent(true, testDb);
    const res = await enqueueReportIfConsented(SAMPLE_CONVERSION_REPORT_V2, testDb);
    expect(res).toEqual({ queued: true });
    expect(await testDb.reportQueue.count()).toBe(1);

    const afterWithdraw = await setDiagnosticConsent(false, testDb);
    expect(afterWithdraw.consented).toBe(false);
    expect(afterWithdraw.queuedCount).toBe(0);
    expect(await testDb.reportQueue.count()).toBe(0);
  });
});
