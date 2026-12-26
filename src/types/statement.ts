/** Branded integer representing exact Indian paise (1 INR = 100 paise). Never floating point. */
export type Paise = number & { readonly __brand: 'Paise' };

export type FieldStatus = 'verified' | 'needs_review' | 'failed';

export type VoucherType = 'Payment' | 'Receipt' | 'Contra' | 'Journal';

export type BankId =
  | 'sbi'
  | 'hdfc'
  | 'icici'
  | 'axis'
  | 'kotak'
  | 'bob'
  | 'pnb'
  | 'canara'
  | 'union'
  | 'idfc_first'
  | 'generic'
  | 'unknown';

export type DateOrderPreference = 'dd/mm' | 'mm/dd';

export type RowOrder = 'oldest_first' | 'newest_first';

export type InputFileType = 'pdf' | 'xlsx' | 'xls' | 'csv' | 'jpg' | 'png' | 'tiff';

export type ExtractionMode = 'digital' | 'scanned' | 'hybrid' | 'spreadsheet';

export interface BBox {
  /** Normalised coordinates relative to page width/height (0..1). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TextFragment {
  text: string;
  page: number;
  /** Original PDF coordinate space (points, top-down Y). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Normalised 0..1 coordinates on the page. */
  bbox: BBox;
  /** Optional OCR recognition score (0..100). Omitted for exact digital text. */
  confidence?: number;
}

export interface CellEvidence<T> {
  value: T | null;
  rawText: string;
  confidence: number; // 0..100 (100 for clean digital text / spreadsheet)
  /** True when two independent OCR readers parsed to the exact same value; false on disagreement. Omitted for digital text. */
  dualReadAgreed?: boolean;
  page: number | null;
  bbox: BBox | null;
  status: FieldStatus;
  issues: string[];
}

export type AuditSource =
  | 'digital_text'
  | 'spreadsheet'
  | 'user_edit'
  | 'manual_add'
  | 'user_confirm'
  | 'date_format_choice'
  | 'self_heal'
  | 'row_operation';

export interface AuditEntry {
  timestamp: string;
  field: string;
  previousValue: string | null;
  newValue: string | null;
  source: AuditSource;
  page: number | null;
  bbox: BBox | null;
  note: string;
}

export interface StatementRow {
  id: string;
  rowIndex: number;
  page: number;
  rowBBox: BBox | null;
  date: CellEvidence<string>; // ISO YYYY-MM-DD when parsed
  valueDate: CellEvidence<string>;
  narration: CellEvidence<string>;
  reference: CellEvidence<string>;
  debitPaise: CellEvidence<Paise>;
  creditPaise: CellEvidence<Paise>;
  balancePaise: CellEvidence<Paise>;
  voucherType: VoucherType;
  ledger: string;
  status: FieldStatus;
  userConfirmed: boolean;
  isFlagged: boolean;
  flagReason: string;
  auditTrail: AuditEntry[];
}

export type GateCode =
  | 'BAL_CHAIN'
  | 'OPEN_CLOSE'
  | 'SUMMARY_TOTALS'
  | 'ONE_SIDE_AMOUNT'
  | 'DATE_PERIOD'
  | 'DATE_ORDER'
  | 'PAGE_CONT'
  | 'NO_DUPES'
  | 'CONFIDENCE_OK'
  | 'REF_CROSSCHECK';

export interface GateResult {
  code: GateCode;
  label: string;
  passed: boolean;
  notRun?: boolean;
  message: string;
  affectedRowIds: string[];
}

export interface BalanceBreak {
  rowId: string;
  rowIndex: number;
  expectedPaise: Paise;
  actualPaise: Paise;
  diffPaise: Paise;
  detectedBy: 'forward' | 'backward' | 'both';
}

export interface ValidationReport {
  gates: GateResult[];
  gatesPassed: GateCode[];
  gatesFailed: GateCode[];
  gatesNotRun: GateCode[];
  flaggedRowsTotal: number;
  flaggedRowsConfirmed: number;
  allFlaggedConfirmed: boolean;
  balanceBreaks: BalanceBreak[];
  computedTotalDebitPaise: Paise;
  computedTotalCreditPaise: Paise;
  rowCount: number;
  flaggedCount: number;
  failedCount: number;
  needsReviewCount: number;
  unconfirmedCount: number;
  cannotAutoVerifyReason: string | null;
  compensatingErrorSuspected: boolean;
  exportLocked: boolean;
  lockReasons: string[];
}

export interface RawTableGrid {
  headers: string[];
  /** Rows of raw string cells with optional source page & bounding box. */
  rows: {
    page: number;
    bbox: BBox | null;
    cells: string[];
    cellBBoxes?: (BBox | null)[];
    cellConfidences?: (number | null)[];
  }[];
  pageWidth?: number;
  pageHeight?: number;
}

export interface IgnoredLine {
  id: string;
  page: number;
  y: number;
  text: string;
  reason: 'pre_header_banner' | 'repeated_header' | 'footer_summary' | 'unparsed_line';
  hasDateOrAmount: boolean;
  bbox: BBox | null;
  resolution?: 'confirmed_not_txn' | 'added_as_txn';
  resolvedAt?: string;
  resolvedNote?: string;
}

export interface StatementMetadata {
  fileName: string; // LOCAL ONLY — never sent in sanitised reports
  fileSizeBytes: number;
  inputType: InputFileType;
  extractionMode: ExtractionMode;
  passwordProtected: boolean;
  pageCount: number;
  pageNumbersSeen: number[];
  declaredPageTotal: number | null;
  pagesNeedingOcr: number[];
  detectedBankId: BankId;
  templateId: string;
  maskedAccountNo: string | null;
  ifsc: string | null;
  periodStart: string | null; // YYYY-MM-DD
  periodEnd: string | null; // YYYY-MM-DD
  openingBalancePaise: Paise | null;
  closingBalancePaise: Paise | null;
  printedTotalDebitPaise: Paise | null;
  printedTotalCreditPaise: Paise | null;
  printedTxnCount: number | null;
  detectedOrder: RowOrder;
  hasBalanceColumn: boolean;
  dateFormatUsed: DateOrderPreference | 'named_month' | 'iso' | 'unknown';
  dateAmbiguityPending: boolean;
  manualMappingRequired: boolean;
  rawGridForMapping: RawTableGrid | null;
  errorCodes: string[];
  ignoredLines?: IgnoredLine[];
  contentFingerprint: string;
  timingsMs: {
    load: number;
    parse: number;
    validate: number;
  };
}

export interface StatementDocument {
  id: string;
  reportId: string;
  metadata: StatementMetadata;
  rows: StatementRow[];
  validation: ValidationReport;
  /** Raw source PDF bytes held ONLY in browser memory for split-view rendering (never persisted in session-only mode). */
  sourcePdfBytes: Uint8Array | null;
  /** Optional in-memory blob URL for raster image/TIFF scan preview in the split-view left pane. */
  sourceImageUrl?: string;
  sourcePageDimensions: { width: number; height: number }[];
  createdAt: string;
}

export interface OverlapWarning {
  fileAId: string;
  fileBId: string;
  fileAName: string;
  fileBName: string;
  reason: string;
  duplicateRowCount: number;
}
