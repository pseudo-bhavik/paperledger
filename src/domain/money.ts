import type { Paise } from '../types/statement';

export function asPaise(value: number): Paise {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Expected safe integer paise, received ${String(value)}`);
  }
  return value as Paise;
}

export const ZERO_PAISE: Paise = asPaise(0);

export function addPaise(a: Paise, b: Paise): Paise {
  return asPaise(a + b);
}

export function subPaise(a: Paise, b: Paise): Paise {
  return asPaise(a - b);
}

export function absPaise(a: Paise): Paise {
  return asPaise(a < 0 ? -a : a);
}

export interface ParsedMoney {
  /** Non-negative magnitude in integer paise. */
  magnitudePaise: Paise;
  /** Signed paise value for balances (Dr/OD/minus/parens = negative, Cr/plain positive = positive). */
  signedPaise: Paise;
  /** Explicit direction indicator when present in cell text. */
  polarity: 'debit' | 'credit' | null;
  /** True when contradictory sign markers appear (e.g. "-500 Cr"). Never guess. */
  ambiguousSign: boolean;
  /** True when input explicitly had 0.00 / zero value. */
  isZero: boolean;
  /** True when non-empty and validly parsed. */
  hasSuffix: boolean;
}

const VALID_GROUPED_RE =
  /^(?:\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,})?$/;

/**
 * Parses an Indian-formatted monetary string directly into exact integer paise.
 * Never uses floating point (`parseFloat`, `* 100`).
 * Returns null if the string cannot be cleanly interpreted without guessing.
 */
export function parseIndianMoneyToPaise(raw: string): ParsedMoney | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;

  // Treat standalone dashes/N/A as blank (caller decides if empty cell means absent).
  if (/^[-–—]+$/.test(text)) return null;

  // Normalize Unicode minus / dashes to ASCII '-'.
  text = text.replace(/[\u2212\u2013\u2014]/g, '-');
  // Remove currency symbols and INR labels.
  text = text.replace(/(?:₹|Rs\.?|INR|Re\.?)/gi, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return null;

  let parenNegative = false;
  if (text.startsWith('(') && text.endsWith(')') && text.indexOf(')') === text.length - 1) {
    parenNegative = true;
    text = text.slice(1, -1).trim();
  }

  let hasDebitMarker = false;
  let hasCreditMarker = false;

  // Extract leading/trailing Dr/Cr/OD markers (with optional period, slash, or parentheses like "(Cr)").
  const leadMarker = /^(?:\(\s*(DR|CR|OD)\s*\)|(DR|CR|OD)\.?)\s+/i.exec(text);
  if (leadMarker) {
    const m = (leadMarker[1] ?? leadMarker[2] ?? '').toUpperCase();
    if (m === 'DR' || m === 'OD') hasDebitMarker = true;
    else if (m === 'CR') hasCreditMarker = true;
    text = text.slice(leadMarker[0].length).trim();
  }

  const trailMarker = /\s*(?:\/\s*)?(?:\(\s*(DR|CR|OD)\s*\)|(DR|CR|OD)\.?)$/i.exec(text);
  if (trailMarker) {
    const m = (trailMarker[1] ?? trailMarker[2] ?? '').toUpperCase();
    if (m === 'DR' || m === 'OD') hasDebitMarker = true;
    else if (m === 'CR') hasCreditMarker = true;
    text = text.slice(0, -trailMarker[0].length).trim();
  }

  let leadingMinus = false;
  let trailingMinus = false;
  let leadingPlus = false;

  if (text.startsWith('-')) {
    leadingMinus = true;
    text = text.slice(1).trim();
  } else if (text.startsWith('+')) {
    leadingPlus = true;
    text = text.slice(1).trim();
  }
  if (text.endsWith('-')) {
    trailingMinus = true;
    text = text.slice(0, -1).trim();
  }

  // Handle inner parentheses around number after stripping Dr/Cr, e.g., "(500.00) Dr"
  if (!parenNegative && text.startsWith('(') && text.endsWith(')')) {
    parenNegative = true;
    text = text.slice(1, -1).trim();
  }

  // Strip optional trailing dot (e.g. "1200.") only if nothing follows it.
  if (text.endsWith('.') && !text.slice(0, -1).includes('.')) {
    text = text.slice(0, -1);
  }

  // Validate numeric body strictly — reject spaces inside digits or multi-dots.
  if (!VALID_GROUPED_RE.test(text)) {
    return null;
  }

  const clean = text.replace(/,/g, '');
  const parts = clean.split('.');
  if (parts.length > 2) return null;

  const rupeeStr = parts[0] ?? '0';
  const paiseRaw = parts[1] ?? '';

  // Reject non-zero sub-paise fractions (never silently round!).
  if (paiseRaw.length > 2) {
    const extra = paiseRaw.slice(2);
    if (!/^0+$/.test(extra)) {
      return null;
    }
  }

  const paiseStr = paiseRaw.slice(0, 2).padEnd(2, '0');
  const rupeesBig = BigInt(rupeeStr);
  const paiseBig = BigInt(paiseStr);
  const totalBig = rupeesBig * 100n + paiseBig;
  if (totalBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }

  const magnitude = asPaise(Number(totalBig));
  const negativeSign = parenNegative || leadingMinus || trailingMinus;
  const ambiguousSign =
    (hasDebitMarker && hasCreditMarker) ||
    (negativeSign && hasCreditMarker) ||
    (leadingPlus && (hasDebitMarker || negativeSign)) ||
    (leadingMinus && trailingMinus);

  let polarity: 'debit' | 'credit' | null = null;
  if (hasDebitMarker || negativeSign) {
    polarity = 'debit';
  } else if (hasCreditMarker || leadingPlus) {
    polarity = 'credit';
  }

  const signed =
    magnitude === 0
      ? ZERO_PAISE
      : hasDebitMarker || negativeSign
        ? asPaise(-magnitude)
        : magnitude;

  return {
    magnitudePaise: magnitude,
    signedPaise: signed,
    polarity,
    ambiguousSign,
    isZero: magnitude === 0,
    hasSuffix: hasDebitMarker || hasCreditMarker,
  };
}

/**
 * Formats integer paise in Indian grouping (e.g. 123456789 -> "12,34,567.89").
 * Uses pure integer arithmetic — never floating point.
 */
export function formatPaiseINR(paise: Paise, options?: { showSign?: boolean }): string {
  const neg = paise < 0;
  const abs = neg ? BigInt(-paise) : BigInt(paise);
  const rupees = abs / 100n;
  const frac = abs % 100n;
  const rupeeDigits = rupees.toString();

  let grouped = rupeeDigits;
  if (rupeeDigits.length > 3) {
    const last3 = rupeeDigits.slice(-3);
    const rest = rupeeDigits.slice(0, -3);
    const restGrouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    grouped = `${restGrouped},${last3}`;
  }

  const fracStr = frac.toString().padStart(2, '0');
  const signPrefix = neg ? '-' : options?.showSign && paise > 0 ? '+' : '';
  return `${signPrefix}${grouped}.${fracStr}`;
}

/**
 * Strict integer parser for user edits in the review table (allows blank -> null).
 */
export function parseUserAmountInput(raw: string): Paise | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseIndianMoneyToPaise(trimmed);
  if (!parsed || parsed.ambiguousSign) return null;
  return parsed.signedPaise;
}
