import { z } from 'zod';
import { REPORT_SCHEMA_VERSION } from '../lib/version.js';

// Disable Zod v4's Function('') JIT probe so strict CSP without 'unsafe-eval' has zero violations.
z.config({ jitless: true });

export const CONSENT_VERSION = '2026-12-26.v1' as const;

export const ALLOWLISTED_BANKS = [
  // Public sector banks
  'sbi',
  'bob',
  'pnb',
  'canara',
  'union',
  'bank_of_india',
  'indian_bank',
  'central_bank',
  'indian_overseas',
  'uco_bank',
  'bank_of_maharashtra',
  'punjab_and_sind',
  // Private sector banks
  'hdfc',
  'icici',
  'axis',
  'kotak',
  'indusind',
  'yes_bank',
  'idfc_first',
  'federal_bank',
  'rbl_bank',
  'bandhan_bank',
  'idbi_bank',
  'south_indian_bank',
  'karur_vysya',
  'city_union_bank',
  'dcb_bank',
  'karnataka_bank',
  'tamilnad_mercantile',
  'csb_bank',
  'dhanlaxmi_bank',
  'jammu_kashmir_bank',
  'nainital_bank',
  // Small finance banks
  'au_sfb',
  'equitas_sfb',
  'ujjivan_sfb',
  'jana_sfb',
  'suryoday_sfb',
  'utkarsh_sfb',
  'esaf_sfb',
  'fincare_sfb',
  'capital_sfb',
  'north_east_sfb',
  'shivalik_sfb',
  'unity_sfb',
  // Payments banks
  'airtel_payments',
  'india_post_payments',
  'paytm_payments',
  'fino_payments',
  'jio_payments',
  // Common foreign banks in India
  'hsbc_india',
  'citibank_india',
  'standard_chartered',
  'dbs_india',
  'deutsche_bank_india',
  // Well-known co-op banks & categories
  'saraswat_coop',
  'cosmos_coop',
  'shamrao_vithal_coop',
  'abhyudaya_coop',
  'tjsb_coop',
  'generic',
  'other_coop',
  'other_rrb',
  'unknown',
] as const;

export const ALLOWLISTED_TEMPLATES = [
  'sbi_v1',
  'hdfc_v1',
  'icici_v1',
  'axis_v1',
  'kotak_v1',
  'bob_v1',
  'pnb_v1',
  'canara_v1',
  'union_v1',
  'idfc_first_v1',
  'generic',
  'any_bank_solver',
  'manual',
  'none',
] as const;

export const ALLOWLISTED_GATES = [
  'BAL_CHAIN',
  'OPEN_CLOSE',
  'SUMMARY_TOTALS',
  'ONE_SIDE_AMOUNT',
  'DATE_PERIOD',
  'DATE_ORDER',
  'PAGE_CONT',
  'NO_DUPES',
  'CONFIDENCE_OK',
  'REF_CROSSCHECK',
] as const;

export const ALLOWLISTED_ERROR_CODES = [
  'PDF_GARBLED_TEXT',
  'PDF_PASSWORD_WRONG',
  'XLSX_ENCRYPTED',
  'LAYOUT_AMBIGUOUS',
  'NO_BALANCE_COL',
  'BAL_MISMATCH',
  'MISSING_PAGE',
  'OVERLAP_DETECTED',
  'DATE_AMBIGUOUS',
  'DATE_OUT_OF_PERIOD',
  'OCR_MODEL_LOAD_FAIL',
  'OCR_DISAGREEMENT',
  'OOM_RECOVERED',
  'WORKER_ABORTED',
  'XML_ROUNDTRIP_MISMATCH',
  'XML_PARSE_FAILED',
  'PREFLIGHT_MISSING_LEDGER',
] as const;

export const ALLOWLISTED_EXPORT_PROFILES = [
  'none',
  'tallyprime_current',
  'tallyprime_earlier',
  'tally_erp9',
  'tally_9',
  'tally_legacy_72_81',
  'xlsx',
  'csv',
  'json',
] as const;

export const ALLOWLISTED_TALLY_VERSIONS = [
  'tallyprime_6_plus',
  'tallyprime_4_5',
  'tallyprime_1_3',
  'tally_erp9',
  'tally_9',
  'tally_72_81',
  'unknown',
] as const;

export const ALLOWLISTED_TALLY_ERROR_CATEGORIES = [
  'none',
  'missing_ledger',
  'invalid_xml',
  'wrong_date_or_edu_mode',
  'debit_credit_sign',
  'bank_allocation',
  'encoding_chars',
  'duplicate_warning',
  'company_mismatch',
  'other',
] as const;

export const ALLOWLISTED_HEADER_WORDS = [
  'date',
  'value date',
  'txn date',
  'particulars',
  'narration',
  'description',
  'remarks',
  'chq no',
  'ref no',
  'utr',
  'withdrawal',
  'deposit',
  'debit',
  'credit',
  'amount',
  'dr',
  'cr',
  'balance',
  'closing balance',
  'sl no',
  'mode',
  '_OTHER',
] as const;

const semverSchema = z.string().regex(/^\d+\.\d+\.\d+(-beta\.\d+)?$/);
const uuidV4Schema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const fieldCountSchema = z.strictObject({
  date: z.number().int().min(0).max(50_000),
  debit: z.number().int().min(0).max(50_000),
  credit: z.number().int().min(0).max(50_000),
  balance: z.number().int().min(0).max(50_000),
  reference: z.number().int().min(0).max(50_000),
  narration: z.number().int().min(0).max(50_000),
});

const failedRowCountsSchema = z.strictObject({
  BAL_CHAIN: z.number().int().min(0).max(50_000),
  OPEN_CLOSE: z.number().int().min(0).max(50_000),
  SUMMARY_TOTALS: z.number().int().min(0).max(50_000),
  ONE_SIDE_AMOUNT: z.number().int().min(0).max(50_000),
  DATE_PERIOD: z.number().int().min(0).max(50_000),
  DATE_ORDER: z.number().int().min(0).max(50_000),
  PAGE_CONT: z.number().int().min(0).max(50_000),
  NO_DUPES: z.number().int().min(0).max(50_000),
  CONFIDENCE_OK: z.number().int().min(0).max(50_000),
  REF_CROSSCHECK: z.number().int().min(0).max(50_000),
});

const stackFrameSchema = z.strictObject({
  fn: z.string().regex(/^[a-zA-Z0-9_.$<>]{1,64}$/),
  chunk: z
    .string()
    .regex(/^(src\/[a-zA-Z0-9_./-]+\.tsx?|assets\/[a-zA-Z0-9_.-]+\.js)$/),
  line: z.number().int().min(0).max(1_000_000),
  col: z.number().int().min(0).max(1_000_000),
});

export const REPORT_TRIGGERS = [
  'conversion_complete',
  'conversion_failed',
  'conversion_cancelled',
  'edit_update',
  'export',
  'session_end',
] as const;

export const ConversionReportSchema = z.strictObject({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  consentVersion: z.literal(CONSENT_VERSION),
  kind: z.literal('conversion_report'),
  reportId: uuidV4Schema,
  /** Monotonic revision per reportId. Server updates only when incoming revision > stored revision. */
  revision: z.number().int().min(1).max(10_000),
  /** Exact lifecycle moment this revision was sent. */
  trigger: z.enum(REPORT_TRIGGERS),
  appVersion: semverSchema,
  parserVersion: semverSchema,
  releaseId: z.string().regex(/^[a-zA-Z0-9._-]{1,40}$/),
  outcome: z.enum(['success', 'failed', 'cancelled']),
  environment: z.strictObject({
    browser: z.enum(['chromium', 'firefox', 'safari', 'edge', 'other']),
    browserMajor: z.number().int().min(0).max(999),
    os: z.enum(['windows', 'macos', 'linux', 'android', 'ios', 'chromeos', 'other']),
    memoryClass: z.enum(['<=2GB', '4GB', '8GB', '>=16GB', 'unknown']),
  }),
  input: z.strictObject({
    type: z.enum(['pdf', 'jpg', 'png', 'tiff', 'xlsx', 'xls', 'csv', 'mixed']),
    pageCount: z.number().int().min(0).max(5000),
    sizeBand: z.enum(['<100KB', '100KB-1MB', '1MB-5MB', '5MB-20MB', '20MB-100MB', '>100MB']),
    mode: z.enum(['digital', 'scanned', 'hybrid', 'spreadsheet']),
    passwordProtected: z.boolean(),
    scanQuality: z
      .strictObject({
        minScore: z.number().int().min(0).max(100),
        medianScore: z.number().int().min(0).max(100),
        maxScore: z.number().int().min(0).max(100),
        warningCounts: z.strictObject({
          blur: z.number().int().min(0).max(5000),
          lowDpi: z.number().int().min(0).max(5000),
          skew: z.number().int().min(0).max(5000),
          cropped: z.number().int().min(0).max(5000),
          shadow: z.number().int().min(0).max(5000),
        }),
      })
      .nullable(),
  }),
  bank: z.strictObject({
    detectedBankId: z.enum(ALLOWLISTED_BANKS),
    templateId: z.enum(ALLOWLISTED_TEMPLATES),
  }),
  extraction: z.strictObject({
    rowCount: z.number().int().min(0).max(50_000),
    rowsFlagged: z.number().int().min(0).max(50_000),
    rowsAutoHealed: z.number().int().min(0).max(50_000),
    rowsEdited: z.number().int().min(0).max(50_000),
  }),
  validation: z
    .strictObject({
      initialGatesFailed: z.array(z.enum(ALLOWLISTED_GATES)).max(ALLOWLISTED_GATES.length),
      initialGatesNotRun: z.array(z.enum(ALLOWLISTED_GATES)).max(ALLOWLISTED_GATES.length),
      finalGatesPassed: z.array(z.enum(ALLOWLISTED_GATES)).max(ALLOWLISTED_GATES.length),
      finalGatesFailed: z.array(z.enum(ALLOWLISTED_GATES)).max(ALLOWLISTED_GATES.length),
      finalGatesNotRun: z.array(z.enum(ALLOWLISTED_GATES)).max(ALLOWLISTED_GATES.length),
      flaggedRowsTotal: z.number().int().min(0).max(50_000),
      flaggedRowsConfirmed: z.number().int().min(0).max(50_000),
      allFlaggedConfirmed: z.boolean(),
      failedRowCountsByGate: failedRowCountsSchema,
    })
    .superRefine((val, ctx) => {
      const seen = new Set<string>();
      for (const list of [val.finalGatesPassed, val.finalGatesFailed, val.finalGatesNotRun]) {
        for (const code of list) {
          if (seen.has(code)) {
            ctx.addIssue({
              code: 'custom',
              message: `Gate ${code} appears in more than one final gate list.`,
            });
          }
          seen.add(code);
        }
      }
      if (seen.size !== ALLOWLISTED_GATES.length) {
        const missing = ALLOWLISTED_GATES.filter((g) => !seen.has(g));
        ctx.addIssue({
          code: 'custom',
          message: `Every gate must be in finalGatesPassed, finalGatesFailed, or finalGatesNotRun (missing: ${missing.join(', ')}).`,
        });
      }
      if (val.flaggedRowsConfirmed > val.flaggedRowsTotal) {
        ctx.addIssue({
          code: 'custom',
          message: 'flaggedRowsConfirmed cannot exceed flaggedRowsTotal.',
        });
      }
    }),
  initialErrorCodes: z.array(z.enum(ALLOWLISTED_ERROR_CODES)).max(25),
  finalErrorCodes: z.array(z.enum(ALLOWLISTED_ERROR_CODES)).max(25),
  fieldFeedback: z.strictObject({
    /** Top-priority release-blocker failure: values auto-marked "verified" that the user later edited. */
    verifiedEditedByUser: fieldCountSchema,
    autoHealsReverted: fieldCountSchema,
    flaggedConfirmedUnchanged: fieldCountSchema,
  }),
  ocr: z
    .strictObject({
      backend: z.enum(['webgpu', 'wasm_mt', 'wasm_st', 'none']),
      singleThreadFallback: z.boolean(),
      disagreements: z.strictObject({
        debit: z.number().int().min(0).max(50_000),
        credit: z.number().int().min(0).max(50_000),
        balance: z.number().int().min(0).max(50_000),
        date: z.number().int().min(0).max(50_000),
        reference: z.number().int().min(0).max(50_000),
      }),
      confidenceBands: z.strictObject({
        high: z.number().int().min(0).max(500_000),
        medium: z.number().int().min(0).max(500_000),
        low: z.number().int().min(0).max(500_000),
      }),
      confusionPairs: z.strictObject({
        '0_O': z.number().int().min(0).max(50_000),
        '0_8': z.number().int().min(0).max(50_000),
        '1_7': z.number().int().min(0).max(50_000),
        '1_I': z.number().int().min(0).max(50_000),
        '5_S': z.number().int().min(0).max(50_000),
        '6_8': z.number().int().min(0).max(50_000),
        comma_dot: z.number().int().min(0).max(50_000),
        minus_lost: z.number().int().min(0).max(50_000),
        drcr_lost: z.number().int().min(0).max(50_000),
      }),
    })
    .nullable(),
  timingsMs: z.strictObject({
    load: z.number().int().min(0).max(3_600_000),
    parse: z.number().int().min(0).max(3_600_000),
    qualityGate: z.number().int().min(0).max(3_600_000),
    preprocess: z.number().int().min(0).max(3_600_000),
    ocrPaddle: z.number().int().min(0).max(3_600_000),
    ocrTesseract: z.number().int().min(0).max(3_600_000),
    validate: z.number().int().min(0).max(3_600_000),
    heal: z.number().int().min(0).max(3_600_000),
    export: z.number().int().min(0).max(3_600_000),
    roundTrip: z.number().int().min(0).max(3_600_000),
  }),
  memory: z.strictObject({
    failures: z.number().int().min(0).max(100),
    oomRecovered: z.boolean(),
    canvasDownscaled: z.boolean(),
  }),
  export: z.strictObject({
    profile: z.enum(ALLOWLISTED_EXPORT_PROFILES),
    xmlRoundTrip: z.enum(['not_run', 'passed', 'failed_mismatch', 'failed_parse']),
  }),
  stackFrames: z.array(stackFrameSchema).max(20),
});

export const LayoutSkeletonSchema = z.strictObject({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  consentVersion: z.literal(CONSENT_VERSION),
  kind: z.literal('layout_skeleton'),
  reportId: uuidV4Schema,
  appVersion: semverSchema,
  bankId: z.enum(ALLOWLISTED_BANKS),
  templateId: z.enum(ALLOWLISTED_TEMPLATES),
  layoutFingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  pageWidthHeightRatio: z.number().int().min(100).max(5000),
  columns: z
    .array(
      z.strictObject({
        index: z.number().int().min(0).max(20),
        x0: z.number().int().min(0).max(1000),
        x1: z.number().int().min(0).max(1000),
        headerWord: z.enum(ALLOWLISTED_HEADER_WORDS),
      }),
    )
    .max(20),
  sampleRows: z
    .array(
      z.strictObject({
        y: z.number().int().min(0).max(1000),
        lineCount: z.number().int().min(1).max(20),
        cells: z
          .array(
            z.strictObject({
              col: z.number().int().min(0).max(20),
              shape: z.string().regex(/^[9A .,/:\-()]{0,48}$/),
            }),
          )
          .max(10),
      }),
    )
    .max(15),
});

export const TallyFeedbackSchema = z.strictObject({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  consentVersion: z.literal(CONSENT_VERSION),
  kind: z.literal('tally_feedback'),
  reportId: uuidV4Schema,
  /** Monotonic revision per reportId so late retries never overwrite newer feedback. */
  revision: z.number().int().min(1).max(10_000),
  appVersion: semverSchema,
  exportProfile: z.enum(ALLOWLISTED_EXPORT_PROFILES),
  tallyVersion: z.enum(ALLOWLISTED_TALLY_VERSIONS),
  imported: z.boolean(),
  errorCategory: z.enum(ALLOWLISTED_TALLY_ERROR_CATEGORIES),
});

export const DeleteReportBodySchema = z.strictObject({
  reportId: uuidV4Schema,
});

export const AnyReportSchema = z.discriminatedUnion('kind', [
  ConversionReportSchema,
  LayoutSkeletonSchema,
  TallyFeedbackSchema,
]);

export type ConversionReport = z.infer<typeof ConversionReportSchema>;
export type LayoutSkeleton = z.infer<typeof LayoutSkeletonSchema>;
export type TallyFeedback = z.infer<typeof TallyFeedbackSchema>;
export type AnyReport = z.infer<typeof AnyReportSchema>;

export const MAX_PAYLOAD_BYTES: Record<AnyReport['kind'], number> = {
  conversion_report: 16 * 1024,
  layout_skeleton: 8 * 1024,
  tally_feedback: 1024,
};

/**
 * Masks text strictly across ALL Unicode code points (v2 approved rules):
 * - Any Unicode decimal digit (\p{Nd}, e.g. ASCII, Devanagari ४, Tamil ௪) -> '9'
 * - Any Unicode letter or combining mark (\p{L}, \p{M}) -> 'A', then collapses runs A+ -> single 'A'
 *   so personal/vendor name lengths are never revealed.
 * - Keeps allowed structural characters: `9`, `A`, space, `,`, `/`, `:`, `-`, `(`, `)`.
 * - Every other character (including `@`, `_`, `#`, `₹`, `$`, `&`, `;`, `.`) becomes `.`.
 * - Collapses whitespace and caps at 48 characters.
 */
export function maskTokenShape(raw: string): string {
  const mapped = raw
    .replace(/\p{Nd}/gu, '9')
    .replace(/[\p{L}\p{M}]+/gu, 'A')
    .replace(/[^9A ,/:\-()]/g, '.')
    .replace(/A+/g, 'A')
    .replace(/\s+/g, ' ')
    .trim();
  return mapped.slice(0, 48);
}

const headerSet = new Set<string>(ALLOWLISTED_HEADER_WORDS);

export function filterAllowlistedHeader(
  raw: string,
): (typeof ALLOWLISTED_HEADER_WORDS)[number] {
  const normalized = raw.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (headerSet.has(normalized)) {
    return normalized as (typeof ALLOWLISTED_HEADER_WORDS)[number];
  }
  return '_OTHER';
}

/**
 * Deterministic 16-hex-char fingerprint computed strictly from allowlisted header words
 * and column x-positions rounded to the nearest 50 (5% of page width). Zero raw text.
 */
export async function computeLayoutFingerprint(
  columns: { headerWord: (typeof ALLOWLISTED_HEADER_WORDS)[number]; x0: number; x1: number }[],
): Promise<string> {
  const round50 = (n: number) => Math.round(n / 50) * 50;
  const canonical = columns
    .map((c) => `${c.headerWord}:${round50(c.x0)}-${round50(c.x1)}`)
    .join('|');
  const buf = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(buf))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Extracts only frames belonging to our own app source/chunks, stripping error message text.
 */
export function sanitiseStackFrames(stack: string | undefined): ConversionReport['stackFrames'] {
  if (!stack) return [];
  const lines = stack.split('\n');
  const frames: ConversionReport['stackFrames'] = [];
  const frameRegex = /^\s*at\s+(?:([a-zA-Z0-9_.$<>]+)\s+\()?([^\s()]+):(\d+):(\d+)\)?/;
  for (const line of lines) {
    if (frames.length >= 20) break;
    const match = frameRegex.exec(line);
    if (!match) continue;
    const fnRaw = match[1] ?? '<anonymous>';
    const urlRaw = match[2] ?? '';
    const lineNo = Number.parseInt(match[3] ?? '0', 10);
    const colNo = Number.parseInt(match[4] ?? '0', 10);

    const strippedUrl = urlRaw.split('?')[0]?.split('#')[0] ?? '';
    const localMatch = /((?:src\/[a-zA-Z0-9_./-]+\.tsx?)|(?:assets\/[a-zA-Z0-9_.-]+\.js))$/.exec(
      strippedUrl,
    );
    if (!localMatch || !localMatch[1]) continue;

    const fnSafe = /^[a-zA-Z0-9_.$<>]{1,64}$/.test(fnRaw) ? fnRaw : '<anonymous>';
    frames.push({
      fn: fnSafe,
      chunk: localMatch[1],
      line: Number.isFinite(lineNo) ? Math.min(Math.max(lineNo, 0), 1_000_000) : 0,
      col: Number.isFinite(colNo) ? Math.min(Math.max(colNo, 0), 1_000_000) : 0,
    });
  }
  return frames;
}

export function validateReportPayload(input: unknown): AnyReport {
  const parsed = AnyReportSchema.parse(input);
  const byteLen = new TextEncoder().encode(JSON.stringify(parsed)).length;
  const maxBytes = MAX_PAYLOAD_BYTES[parsed.kind];
  if (byteLen > maxBytes) {
    throw new Error(`Report payload exceeds ${maxBytes} bytes (${byteLen}).`);
  }
  return parsed;
}
