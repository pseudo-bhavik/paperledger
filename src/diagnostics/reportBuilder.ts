import { APP_VERSION, PARSER_VERSION, RELEASE_ID, REPORT_SCHEMA_VERSION } from '../lib/version';
import type { OcrStatsSummary, PageQualityScore } from '../extraction/ocr/types';
import type { GateCode, StatementDocument, StatementRow } from '../types/statement';
import {
  ALLOWLISTED_BANKS,
  ALLOWLISTED_ERROR_CODES,
  ALLOWLISTED_EXPORT_PROFILES,
  ALLOWLISTED_GATES,
  ALLOWLISTED_TEMPLATES,
  computeLayoutFingerprint,
  CONSENT_VERSION,
  ConversionReportSchema,
  filterAllowlistedHeader,
  LayoutSkeletonSchema,
  maskTokenShape,
  type ConversionReport,
  type LayoutSkeleton,
} from './schema';

export type FeedbackFieldKey = 'date' | 'debit' | 'credit' | 'balance' | 'reference' | 'narration';

export interface FieldSnapshot {
  wasInitiallyVerified: boolean;
  wasInitiallyFlaggedOrLowConf: boolean;
  values: Record<FeedbackFieldKey, string>;
  selfHealedValues: Partial<Record<FeedbackFieldKey, string>>;
}

export interface ConversionTelemetrySession {
  reportId: string;
  revision: number;
  initialGatesFailed: ConversionReport['validation']['initialGatesFailed'];
  initialGatesNotRun: ConversionReport['validation']['initialGatesNotRun'];
  initialErrorCodes: ConversionReport['initialErrorCodes'];
  rowSnapshots: Map<string, FieldSnapshot>;
  ocrStats: OcrStatsSummary | null;
  qualityScores: PageQualityScore[] | null;
  canvasDownscaled: boolean;
  memoryFailures: number;
  oomRecovered: boolean;
  lastExportProfile: ConversionReport['export']['profile'];
  lastXmlRoundTrip: ConversionReport['export']['xmlRoundTrip'];
  dirty: boolean;
  lastSentSignature: string;
}

const BANK_SET = new Set<string>(ALLOWLISTED_BANKS);
const TPL_SET = new Set<string>(ALLOWLISTED_TEMPLATES);
const ERR_SET = new Set<string>(ALLOWLISTED_ERROR_CODES);
const EXPORT_SET = new Set<string>(ALLOWLISTED_EXPORT_PROFILES);

function getRowFieldValues(row: StatementRow): Record<FeedbackFieldKey, string> {
  return {
    date: row.date.value ?? row.date.rawText ?? '',
    debit: row.debitPaise.value !== null ? String(row.debitPaise.value) : '',
    credit: row.creditPaise.value !== null ? String(row.creditPaise.value) : '',
    balance: row.balancePaise.value !== null ? String(row.balancePaise.value) : '',
    reference: row.reference.rawText ?? '',
    narration: row.narration.rawText ?? '',
  };
}

function emptyFieldCounts(): Record<FeedbackFieldKey, number> {
  return { date: 0, debit: 0, credit: 0, balance: 0, reference: 0, narration: 0 };
}

function emptyGateCounts(): Record<GateCode, number> {
  return {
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
  };
}

function detectSizeBand(bytes: number): ConversionReport['input']['sizeBand'] {
  if (bytes < 100 * 1024) return '<100KB';
  if (bytes < 1024 * 1024) return '100KB-1MB';
  if (bytes < 5 * 1024 * 1024) return '1MB-5MB';
  if (bytes < 20 * 1024 * 1024) return '5MB-20MB';
  if (bytes < 100 * 1024 * 1024) return '20MB-100MB';
  return '>100MB';
}

function detectEnvironment(): ConversionReport['environment'] {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  let browser: ConversionReport['environment']['browser'] = 'other';
  let browserMajor = 0;
  const edge = /Edg\/(\d+)/.exec(ua);
  const chrome = /Chrome\/(\d+)/.exec(ua);
  const firefox = /Firefox\/(\d+)/.exec(ua);
  const safari = /Version\/(\d+).*Safari/.exec(ua);
  if (edge) {
    browser = 'edge';
    browserMajor = Number.parseInt(edge[1] ?? '0', 10);
  } else if (chrome) {
    browser = 'chromium';
    browserMajor = Number.parseInt(chrome[1] ?? '0', 10);
  } else if (firefox) {
    browser = 'firefox';
    browserMajor = Number.parseInt(firefox[1] ?? '0', 10);
  } else if (safari) {
    browser = 'safari';
    browserMajor = Number.parseInt(safari[1] ?? '0', 10);
  }

  let os: ConversionReport['environment']['os'] = 'other';
  if (/Windows/i.test(ua)) os = 'windows';
  else if (/Android/i.test(ua)) os = 'android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'ios';
  else if (/CrOS/i.test(ua)) os = 'chromeos';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macos';
  else if (/Linux/i.test(ua)) os = 'linux';

  let memoryClass: ConversionReport['environment']['memoryClass'] = 'unknown';
  const dm =
    typeof navigator !== 'undefined' && 'deviceMemory' in navigator
      ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory)
      : NaN;
  if (Number.isFinite(dm)) {
    if (dm <= 2) memoryClass = '<=2GB';
    else if (dm <= 4) memoryClass = '4GB';
    else if (dm <= 8) memoryClass = '8GB';
    else memoryClass = '>=16GB';
  }

  return { browser, browserMajor: Math.min(Math.max(browserMajor, 0), 999), os, memoryClass };
}

function filterErrorCodes(codes: string[]): ConversionReport['initialErrorCodes'] {
  const out = new Set<ConversionReport['initialErrorCodes'][number]>();
  for (const c of codes) {
    if (ERR_SET.has(c)) out.add(c as ConversionReport['initialErrorCodes'][number]);
  }
  return Array.from(out).slice(0, 25);
}

function deriveErrorCodesFromDoc(doc: StatementDocument): ConversionReport['initialErrorCodes'] {
  const codes = new Set<string>(doc.metadata.errorCodes);
  if (doc.validation.gatesFailed.includes('BAL_CHAIN')) codes.add('BAL_MISMATCH');
  if (doc.metadata.dateAmbiguityPending) codes.add('DATE_AMBIGUOUS');
  if (doc.validation.gatesFailed.includes('DATE_PERIOD')) codes.add('DATE_OUT_OF_PERIOD');
  if (doc.validation.gatesFailed.includes('PAGE_CONT')) codes.add('MISSING_PAGE');
  if (doc.validation.gatesFailed.includes('NO_DUPES')) codes.add('OVERLAP_DETECTED');
  if (doc.metadata.manualMappingRequired) codes.add('LAYOUT_AMBIGUOUS');
  if (!doc.metadata.hasBalanceColumn) codes.add('NO_BALANCE_COL');
  return filterErrorCodes(Array.from(codes));
}

export function createTelemetrySession(
  doc: StatementDocument,
  opts: {
    ocrStats?: OcrStatsSummary | null;
    qualityScores?: PageQualityScore[] | null;
    canvasDownscaled?: boolean;
  } = {},
): ConversionTelemetrySession {
  const rowSnapshots = new Map<string, FieldSnapshot>();
  for (const r of doc.rows) {
    const cells = [r.date, r.debitPaise, r.creditPaise, r.balancePaise, r.narration, r.reference];
    const hasDisagreement = cells.some((c) => c.dualReadAgreed === false);
    const hasLowCell = cells.some((c) => c.confidence < 85);
    const selfHealedValues: Partial<Record<FeedbackFieldKey, string>> = {};
    const vals = getRowFieldValues(r);
    for (const entry of r.auditTrail) {
      if (entry.source === 'self_heal') {
        if (entry.field === 'debit' || entry.field === 'credit' || entry.field === 'balance') {
          selfHealedValues[entry.field] = vals[entry.field];
        }
      }
    }
    rowSnapshots.set(r.id, {
      wasInitiallyVerified: r.status === 'verified' && !r.isFlagged && !hasDisagreement && !hasLowCell,
      wasInitiallyFlaggedOrLowConf: r.isFlagged || hasDisagreement || hasLowCell,
      values: vals,
      selfHealedValues,
    });
  }

  return {
    reportId: doc.reportId,
    revision: 0,
    initialGatesFailed: [...doc.validation.gatesFailed],
    initialGatesNotRun: [...doc.validation.gatesNotRun],
    initialErrorCodes: deriveErrorCodesFromDoc(doc),
    rowSnapshots,
    ocrStats: opts.ocrStats ?? null,
    qualityScores: opts.qualityScores ?? null,
    canvasDownscaled: opts.canvasDownscaled === true,
    memoryFailures: 0,
    oomRecovered: doc.metadata.errorCodes.includes('OOM_RECOVERED'),
    lastExportProfile: 'none',
    lastXmlRoundTrip: 'not_run',
    dirty: true,
    lastSentSignature: '',
  };
}

export function computeFieldFeedback(
  session: ConversionTelemetrySession,
  rows: StatementRow[],
): {
  rowsEdited: number;
  rowsAutoHealed: number;
  fieldFeedback: ConversionReport['fieldFeedback'];
} {
  const verifiedEditedByUser = emptyFieldCounts();
  const autoHealsReverted = emptyFieldCounts();
  const flaggedConfirmedUnchanged = emptyFieldCounts();
  let rowsEdited = 0;
  let rowsAutoHealed = 0;
  const fields: FeedbackFieldKey[] = ['date', 'debit', 'credit', 'balance', 'reference', 'narration'];

  for (const row of rows) {
    const hasHeal = row.auditTrail.some((a) => a.source === 'self_heal');
    if (hasHeal) rowsAutoHealed++;

    const snap = session.rowSnapshots.get(row.id);
    if (!snap) continue;

    const currentVals = getRowFieldValues(row);
    let rowWasEdited = false;

    for (const f of fields) {
      const changed = currentVals[f] !== snap.values[f];
      if (changed) {
        rowWasEdited = true;
        if (snap.selfHealedValues[f] !== undefined) {
          // User changed or reverted a value that self-healing proposed -> top-priority failure!
          autoHealsReverted[f] += 1;
        } else if (snap.wasInitiallyVerified) {
          // User edited a value that was shown as "verified" -> top-priority failure!
          verifiedEditedByUser[f] += 1;
        }
      } else if (snap.wasInitiallyFlaggedOrLowConf && row.userConfirmed) {
        flaggedConfirmedUnchanged[f] += 1;
      }
    }
    if (rowWasEdited) rowsEdited++;
  }

  return {
    rowsEdited,
    rowsAutoHealed,
    fieldFeedback: {
      verifiedEditedByUser,
      autoHealsReverted,
      flaggedConfirmedUnchanged,
    },
  };
}

function summarizeScanQuality(
  scores: PageQualityScore[] | null,
): ConversionReport['input']['scanQuality'] {
  if (!scores || scores.length === 0) return null;
  const sorted = [...scores].map((s) => Math.round(s.score)).sort((a, b) => a - b);
  const warningCounts = { blur: 0, lowDpi: 0, skew: 0, cropped: 0, shadow: 0 };
  for (const s of scores) {
    for (const w of s.warnings) {
      if (w.code === 'blur') warningCounts.blur++;
      else if (w.code === 'low_dpi') warningCounts.lowDpi++;
      else if (w.code === 'skew') warningCounts.skew++;
      else if (w.code === 'cropped') warningCounts.cropped++;
      else if (w.code === 'shadow') warningCounts.shadow++;
    }
  }
  return {
    minScore: Math.max(0, Math.min(100, sorted[0] ?? 0)),
    medianScore: Math.max(0, Math.min(100, sorted[Math.floor(sorted.length / 2)] ?? 0)),
    maxScore: Math.max(0, Math.min(100, sorted[sorted.length - 1] ?? 0)),
    warningCounts,
  };
}

/**
 * Builds a strictly validated v2 ConversionReport, bumping the session's monotonic revision.
 */
export function buildConversionReportPayload(
  session: ConversionTelemetrySession,
  doc: StatementDocument,
  trigger: ConversionReport['trigger'],
  outcome: ConversionReport['outcome'] = 'success',
): ConversionReport {
  session.revision += 1;
  const fb = computeFieldFeedback(session, doc.rows);
  const failedRowCountsByGate = emptyGateCounts();
  for (const g of doc.validation.gates) {
    if (!g.notRun && !g.passed) {
      failedRowCountsByGate[g.code] = g.affectedRowIds.length;
    }
  }

  const bankId = BANK_SET.has(doc.metadata.detectedBankId)
    ? (doc.metadata.detectedBankId as ConversionReport['bank']['detectedBankId'])
    : 'unknown';
  const templateId = TPL_SET.has(doc.metadata.templateId)
    ? (doc.metadata.templateId as ConversionReport['bank']['templateId'])
    : 'generic';
  const exportProfile = EXPORT_SET.has(session.lastExportProfile)
    ? session.lastExportProfile
    : 'none';

  // Enforce disjoint partition covering all 10 gates (invariant checked by Zod superRefine).
  const passed = new Set<GateCode>(doc.validation.gatesPassed);
  const failed = new Set<GateCode>(doc.validation.gatesFailed);
  const notRun = new Set<GateCode>(doc.validation.gatesNotRun);
  for (const code of ALLOWLISTED_GATES) {
    if (!passed.has(code) && !failed.has(code) && !notRun.has(code)) {
      notRun.add(code);
    }
  }

  const report: ConversionReport = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    consentVersion: CONSENT_VERSION,
    kind: 'conversion_report',
    reportId: session.reportId,
    revision: session.revision,
    trigger,
    appVersion: APP_VERSION,
    parserVersion: PARSER_VERSION,
    releaseId: RELEASE_ID,
    outcome,
    environment: detectEnvironment(),
    input: {
      type: doc.metadata.inputType,
      pageCount: Math.max(0, Math.min(5000, doc.metadata.pageCount)),
      sizeBand: detectSizeBand(doc.metadata.fileSizeBytes),
      mode: doc.metadata.extractionMode,
      passwordProtected: doc.metadata.passwordProtected,
      scanQuality: summarizeScanQuality(session.qualityScores),
    },
    bank: {
      detectedBankId: bankId,
      templateId,
    },
    extraction: {
      rowCount: Math.min(doc.rows.length, 50_000),
      rowsFlagged: Math.min(doc.validation.flaggedCount, 50_000),
      rowsAutoHealed: Math.min(fb.rowsAutoHealed, 50_000),
      rowsEdited: Math.min(fb.rowsEdited, 50_000),
    },
    validation: {
      initialGatesFailed: session.initialGatesFailed,
      initialGatesNotRun: session.initialGatesNotRun,
      finalGatesPassed: Array.from(passed),
      finalGatesFailed: Array.from(failed),
      finalGatesNotRun: Array.from(notRun),
      flaggedRowsTotal: doc.validation.flaggedRowsTotal,
      flaggedRowsConfirmed: doc.validation.flaggedRowsConfirmed,
      allFlaggedConfirmed: doc.validation.allFlaggedConfirmed,
      failedRowCountsByGate,
    },
    initialErrorCodes: session.initialErrorCodes,
    finalErrorCodes: deriveErrorCodesFromDoc(doc),
    fieldFeedback: fb.fieldFeedback,
    ocr: session.ocrStats
      ? {
          backend: session.ocrStats.backend,
          singleThreadFallback: session.ocrStats.singleThreadFallback,
          disagreements: session.ocrStats.disagreements,
          confidenceBands: session.ocrStats.confidenceBands,
          confusionPairs: {
            '0_O': session.ocrStats.confusionPairs['0_O'] ?? 0,
            '0_8': session.ocrStats.confusionPairs['0_8'] ?? 0,
            '1_7': session.ocrStats.confusionPairs['1_7'] ?? 0,
            '1_I': session.ocrStats.confusionPairs['1_I'] ?? 0,
            '5_S': session.ocrStats.confusionPairs['5_S'] ?? 0,
            '6_8': session.ocrStats.confusionPairs['6_8'] ?? 0,
            comma_dot: session.ocrStats.confusionPairs.comma_dot ?? 0,
            minus_lost: session.ocrStats.confusionPairs.minus_lost ?? 0,
            drcr_lost: session.ocrStats.confusionPairs.drcr_lost ?? 0,
          },
        }
      : null,
    timingsMs: {
      load: Math.round(doc.metadata.timingsMs.load),
      parse: Math.round(doc.metadata.timingsMs.parse),
      qualityGate: 0,
      preprocess: 0,
      ocrPaddle: 0,
      ocrTesseract: 0,
      validate: Math.round(doc.metadata.timingsMs.validate),
      heal: 0,
      export: 0,
      roundTrip: 0,
    },
    memory: {
      failures: session.memoryFailures,
      oomRecovered: session.oomRecovered,
      canvasDownscaled: session.canvasDownscaled,
    },
    export: {
      profile: exportProfile,
      xmlRoundTrip: session.lastXmlRoundTrip,
    },
    stackFrames: [],
  };

  session.dirty = false;
  return ConversionReportSchema.parse(report);
}

/**
 * Builds a strictly masked LayoutSkeleton payload from a statement's raw grid.
 * Separate per-report opt-in: caller MUST display the exact returned JSON before sending.
 */
export async function buildLayoutSkeletonPayload(doc: StatementDocument): Promise<LayoutSkeleton> {
  const grid = doc.metadata.rawGridForMapping;
  const pageW = grid?.pageWidth && grid.pageWidth > 0 ? grid.pageWidth : 1000;
  const pageH = grid?.pageHeight && grid.pageHeight > 0 ? grid.pageHeight : 1414;
  const headerList = (grid?.headers ?? []).slice(0, 20);
  const colWidth = headerList.length > 0 ? Math.floor(1000 / headerList.length) : 1000;

  const columns = headerList.map((h, i) => ({
    index: i,
    x0: Math.min(999, i * colWidth),
    x1: Math.min(1000, (i + 1) * colWidth),
    headerWord: filterAllowlistedHeader(h),
  }));

  const fp = await computeLayoutFingerprint(
    columns.map((c) => ({ headerWord: c.headerWord, x0: c.x0, x1: c.x1 })),
  );

  const sampleRows = (grid?.rows ?? []).slice(0, 10).map((r) => ({
    y: r.bbox ? Math.round(r.bbox.y0 * 1000) : 0,
    lineCount: 1,
    cells: r.cells.slice(0, 10).map((c, idx) => ({
      col: idx,
      shape: maskTokenShape(c),
    })),
  }));

  const bankId = BANK_SET.has(doc.metadata.detectedBankId)
    ? (doc.metadata.detectedBankId as LayoutSkeleton['bankId'])
    : 'unknown';
  const templateId = TPL_SET.has(doc.metadata.templateId)
    ? (doc.metadata.templateId as LayoutSkeleton['templateId'])
    : 'generic';

  return LayoutSkeletonSchema.parse({
    schemaVersion: REPORT_SCHEMA_VERSION,
    consentVersion: CONSENT_VERSION,
    kind: 'layout_skeleton',
    reportId: doc.reportId,
    appVersion: APP_VERSION,
    bankId,
    templateId,
    layoutFingerprint: fp,
    pageWidthHeightRatio: Math.max(100, Math.min(5000, Math.round((pageW / pageH) * 1000))),
    columns,
    sampleRows,
  });
}
