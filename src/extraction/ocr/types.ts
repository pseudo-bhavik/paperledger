import type { AuditEntry, Paise } from '../../types/statement';

export type OcrEngineName = 'paddleocr' | 'tesseract';

export type OcrVariantName =
  | 'dpi300_gray'
  | 'dpi300_otsu'
  | 'dpi300_adaptive'
  | 'dpi450_contrast'
  | 'dpi450_adaptive';

export type ConfusionPairKey =
  | '0_O'
  | '0_8'
  | '1_7'
  | '1_I'
  | '5_S'
  | '6_8'
  | 'comma_dot'
  | 'minus_lost'
  | 'drcr_lost';

export interface OcrCandidate {
  text: string;
  normalized: string;
  confidence: number; // 0..100
  engine: OcrEngineName;
  variant: OcrVariantName;
}

export interface CellDualReadResult {
  field: 'date' | 'valueDate' | 'debit' | 'credit' | 'balance' | 'reference' | 'narration';
  chosenText: string;
  confidence: number;
  agreed: boolean;
  escalated: boolean;
  paddleText: string;
  tesseractText: string;
  paddleConfidence: number;
  tesseractConfidence: number;
  candidates: OcrCandidate[];
  confusionCounts: Partial<Record<ConfusionPairKey, number>>;
}

export type QualityWarningCode = 'blur' | 'low_dpi' | 'skew' | 'cropped' | 'shadow';

export interface PageQualityScore {
  page: number;
  score: number; // 0..100
  blurVariance: number;
  estimatedDpi: number;
  skewDegrees: number;
  cropMarginDensity: number;
  shadowDelta: number;
  warnings: { code: QualityWarningCode; message: string }[];
  rescanRecommended: boolean;
}

export interface RowOcrCandidates {
  rowId: string;
  debitCandidates: OcrCandidate[];
  creditCandidates: OcrCandidate[];
  balanceCandidates: OcrCandidate[];
  dateCandidates: OcrCandidate[];
  referenceCandidates: OcrCandidate[];
}

export interface SelfHealSuggestion {
  rowId: string;
  field: 'debit' | 'credit' | 'balance';
  previousPaise: Paise | null;
  proposedPaise: Paise | null;
  previousText: string;
  proposedText: string;
  supportCount: number;
  enginesSupporting: OcrEngineName[];
  auditNote: string;
}

export interface SelfHealResult {
  applied: boolean;
  reason: string;
  fixes: SelfHealSuggestion[];
  auditEvents: AuditEntry[];
  /** Non-unique or unverified candidates ranked for manual Focused Review Queue. */
  rankedAlternativesByRow: Record<string, OcrCandidate[]>;
}

export interface OcrProgressEvent {
  stage: 'models' | 'quality_gate' | 'preprocess' | 'table_detect' | 'ocr' | 'heal' | 'done' | 'cancelled';
  page: number;
  totalPages: number;
  percent: number;
  message: string;
}

export interface OcrStatsSummary {
  backend: 'webgpu' | 'wasm_mt' | 'wasm_st' | 'none';
  singleThreadFallback: boolean;
  disagreements: {
    debit: number;
    credit: number;
    balance: number;
    date: number;
    reference: number;
  };
  confidenceBands: {
    high: number;
    medium: number;
    low: number;
  };
  confusionPairs: Record<ConfusionPairKey, number>;
}
