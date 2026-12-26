import { parseIndianMoneyToPaise } from '../../domain/money';
import type { ConfusionPairKey, OcrCandidate, CellDualReadResult } from './types';

/**
 * Extra confidence floor (chosen from development-set calibration histogram — never guessed).
 * Agreement on parsed value + balance chain + date agreement are mandatory primary evidence.
 */
export const OCR_AGREED_CONFIDENCE_FLOOR = 85;

export const COLUMN_WHITELISTS = {
  amount: '0123456789.,-()+DrCrODdr cod ',
  date: '0123456789/- .ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  reference: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz/-',
} as const;

const CONFUSION_EQUIVALENTS: [string, string, ConfusionPairKey][] = [
  ['0', 'O', '0_O'],
  ['0', '8', '0_8'],
  ['1', '7', '1_7'],
  ['1', 'I', '1_I'],
  ['5', 'S', '5_S'],
  ['6', '8', '6_8'],
  [',', '.', 'comma_dot'],
];

/**
 * Normalizes spacing/currency markers for comparing two independent OCR readings.
 * Never mutates digits blindly — keeps raw readings intact for audit and self-healing.
 */
export function normalizeReadingForCompare(
  raw: string,
  field: CellDualReadResult['field'],
): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';

  if (field === 'debit' || field === 'credit' || field === 'balance') {
    const cleaned = trimmed
      .replace(/(?:₹|Rs\.?|INR)/gi, '')
      .replace(/[\u2212\u2013\u2014]/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
    const parsed = parseIndianMoneyToPaise(cleaned);
    if (parsed && !parsed.ambiguousSign) {
      // Compare exact parsed integer paise (preserves sign/Dr/Cr polarity; rejects multi-dot like 14.500.00!).
      return field === 'balance'
        ? `P:${parsed.signedPaise}`
        : `M:${parsed.magnitudePaise}`;
    }
    // Unparseable raw token (e.g. "14.500.00") gets a sentinel so it NEVER silently equals a valid number.
    return `RAW:${cleaned.replace(/\s+/g, '').toUpperCase()}`;
  }
  if (field === 'reference') {
    return trimmed.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  }
  if (field === 'date' || field === 'valueDate') {
    const norm = trimmed.replace(/[.\s]+/g, '/').replace(/-+/g, '/').toUpperCase();
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(norm);
    if (m && m[1] && m[2] && m[3]) {
      const dd = m[1].padStart(2, '0');
      const mm = m[2].padStart(2, '0');
      const yy = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${dd}/${mm}/${yy}`;
    }
    return norm;
  }
  return trimmed;
}

/**
 * Counts known single-character confusion pairs between two disagreeing OCR readings.
 */
export function detectConfusionPairs(
  a: string,
  b: string,
): Partial<Record<ConfusionPairKey, number>> {
  const counts: Partial<Record<ConfusionPairKey, number>> = {};
  const add = (k: ConfusionPairKey) => {
    counts[k] = (counts[k] ?? 0) + 1;
  };

  const upperA = a.toUpperCase().trim();
  const upperB = b.toUpperCase().trim();

  if (upperA.includes('-') !== upperB.includes('-')) add('minus_lost');
  const hasDrCrA = /\b(?:DR|CR|OD)\b/.test(upperA);
  const hasDrCrB = /\b(?:DR|CR|OD)\b/.test(upperB);
  if (hasDrCrA !== hasDrCrB) add('drcr_lost');

  const compactA = upperA
    .replace(/\b(?:DR|CR|OD)\.?\b/g, '')
    .replace(/^-/, '')
    .replace(/\s+/g, '');
  const compactB = upperB
    .replace(/\b(?:DR|CR|OD)\.?\b/g, '')
    .replace(/^-/, '')
    .replace(/\s+/g, '');
  const len = Math.min(compactA.length, compactB.length);
  if (Math.abs(compactA.length - compactB.length) <= 2) {
    for (let i = 0; i < len; i++) {
      const ca = compactA[i]!;
      const cb = compactB[i]!;
      if (ca === cb) continue;
      for (const [x, y, key] of CONFUSION_EQUIVALENTS) {
        if ((ca === x && cb === y) || (ca === y && cb === x)) {
          add(key);
          break;
        }
      }
    }
  }
  return counts;
}

export function createEmptyConfusionTotals(): Record<ConfusionPairKey, number> {
  return {
    '0_O': 0,
    '0_8': 0,
    '1_7': 0,
    '1_I': 0,
    '5_S': 0,
    '6_8': 0,
    comma_dot: 0,
    minus_lost: 0,
    drcr_lost: 0,
  };
}

/**
 * Evaluates all candidates collected across engines & preprocessing variants for a single cell.
 * Agreement rule (Section 6A):
 * `agreed = true` ONLY when BOTH independent engines produced the same top normalized reading
 * with confidence >= 85%. Otherwise the cell is flagged for review with ranked candidates.
 */
export function resolveDualReadCell(
  field: CellDualReadResult['field'],
  candidates: OcrCandidate[],
  escalated: boolean,
): CellDualReadResult {
  const paddleBest = candidates
    .filter((c) => c.engine === 'paddleocr')
    .sort((a, b) => b.confidence - a.confidence)[0];
  const tessBest = candidates
    .filter((c) => c.engine === 'tesseract')
    .sort((a, b) => b.confidence - a.confidence)[0];

  const paddleNorm = paddleBest ? normalizeReadingForCompare(paddleBest.text, field) : '';
  const tessNorm = tessBest ? normalizeReadingForCompare(tessBest.text, field) : '';

  const confusionCounts =
    paddleBest && tessBest && paddleNorm !== tessNorm
      ? detectConfusionPairs(paddleBest.text, tessBest.text)
      : {};

  // Rank distinct normalized values by: (1) number of independent engines reading it, (2) total votes, (3) max confidence.
  const buckets = new Map<
    string,
    { text: string; engines: Set<string>; votes: number; maxConf: number; sumConf: number }
  >();
  for (const c of candidates) {
    const norm = c.normalized || normalizeReadingForCompare(c.text, field);
    if (!norm) continue;
    const prev = buckets.get(norm) ?? {
      text: c.text.trim(),
      engines: new Set<string>(),
      votes: 0,
      maxConf: 0,
      sumConf: 0,
    };
    prev.engines.add(c.engine);
    prev.votes += 1;
    prev.maxConf = Math.max(prev.maxConf, c.confidence);
    prev.sumConf += c.confidence;
    buckets.set(norm, prev);
  }

  const ranked = Array.from(buckets.values()).sort(
    (a, b) =>
      b.engines.size - a.engines.size ||
      b.votes - a.votes ||
      b.maxConf - a.maxConf,
  );
  const top = ranked[0];

  // Primary evidence: BOTH independent readers must parse to the exact same canonical value
  // (never raw malformed text like "RAW:14.500.00"), AND both must clear the dev-calibrated confidence floor.
  const parseable =
    field === 'debit' || field === 'credit' || field === 'balance'
      ? paddleNorm.startsWith('P:') || paddleNorm.startsWith('M:')
      : Boolean(paddleNorm);
  const agreed =
    Boolean(paddleBest && tessBest) &&
    parseable &&
    paddleNorm === tessNorm &&
    paddleBest!.confidence >= OCR_AGREED_CONFIDENCE_FLOOR &&
    tessBest!.confidence >= OCR_AGREED_CONFIDENCE_FLOOR;

  const avgConf = top ? Math.round(top.sumConf / Math.max(top.votes, 1)) : 0;

  return {
    field,
    chosenText: top?.text ?? '',
    confidence: agreed ? Math.min(paddleBest!.confidence, tessBest!.confidence) : Math.min(avgConf, 79),
    agreed,
    escalated,
    paddleText: paddleBest?.text ?? '',
    tesseractText: tessBest?.text ?? '',
    paddleConfidence: paddleBest?.confidence ?? 0,
    tesseractConfidence: tessBest?.confidence ?? 0,
    candidates,
    confusionCounts,
  };
}
