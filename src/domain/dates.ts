import type { DateOrderPreference, RowOrder } from '../types/statement';

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export interface DateParseCandidate {
  raw: string;
  isoDate: string | null;
  kind: 'iso' | 'named_month' | 'numeric_slash' | 'excel_serial' | 'invalid';
  ambiguous: boolean;
  /** Numeric components when kind === 'numeric_slash' */
  a?: number;
  b?: number;
  year?: number;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function buildIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1970 || year > 2100) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function expandYear(rawYear: number): number {
  if (rawYear >= 100) return rawYear;
  // Standard Indian banking window: 00-79 => 2000-2079, 80-99 => 1980-1999.
  return rawYear >= 80 ? 1900 + rawYear : 2000 + rawYear;
}

/**
 * Converts an Excel serial date number (1900 system, including Lotus 1-2-3 leap bug) to YYYY-MM-DD.
 */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 80_000) return null;
  const wholeDays = Math.floor(serial);
  // Excel day 1 = 1900-01-01; Excel erroneously considers 1900 a leap year (day 60).
  const adjusted = wholeDays > 60 ? wholeDays - 2 : wholeDays - 1;
  const epochMs = Date.UTC(1900, 0, 1) + adjusted * 86_400_000;
  const d = new Date(epochMs);
  return buildIsoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Parses a raw bank statement date cell using an explicit preference for numeric dates.
 */
export function parseStatementDate(
  raw: string,
  preference: DateOrderPreference | null = null,
): DateParseCandidate {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) {
    return { raw, isoDate: null, kind: 'invalid', ambiguous: false };
  }

  // ISO: YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s.*)?$/.exec(cleaned);
  if (isoMatch) {
    const y = Number.parseInt(isoMatch[1] ?? '', 10);
    const m = Number.parseInt(isoMatch[2] ?? '', 10);
    const d = Number.parseInt(isoMatch[3] ?? '', 10);
    return {
      raw,
      isoDate: buildIsoDate(y, m, d),
      kind: 'iso',
      ambiguous: false,
    };
  }

  // Named month: 01-Apr-2026, 1 Apr 26, 01/Apr/2026, 1-April-2026
  const namedMatch = /^(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s,]?\s*(\d{2,4})(?:\s.*)?$/.exec(cleaned);
  if (namedMatch) {
    const day = Number.parseInt(namedMatch[1] ?? '', 10);
    const monthKey = (namedMatch[2] ?? '').toLowerCase();
    const month = MONTHS[monthKey];
    const year = expandYear(Number.parseInt(namedMatch[3] ?? '', 10));
    if (month) {
      return {
        raw,
        isoDate: buildIsoDate(year, month, day),
        kind: 'named_month',
        ambiguous: false,
      };
    }
  }

  // Named month first: Apr 01, 2026
  const mdyNamedMatch = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s*(\d{2,4})$/.exec(cleaned);
  if (mdyNamedMatch) {
    const month = MONTHS[(mdyNamedMatch[1] ?? '').toLowerCase()];
    const day = Number.parseInt(mdyNamedMatch[2] ?? '', 10);
    const year = expandYear(Number.parseInt(mdyNamedMatch[3] ?? '', 10));
    if (month) {
      return {
        raw,
        isoDate: buildIsoDate(year, month, day),
        kind: 'named_month',
        ambiguous: false,
      };
    }
  }

  // Numeric slash/dash/dot: 03/04/2026, 3-4-26, 03.04.2026
  const numMatch = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\s.*)?$/.exec(cleaned);
  if (numMatch) {
    const a = Number.parseInt(numMatch[1] ?? '', 10);
    const b = Number.parseInt(numMatch[2] ?? '', 10);
    const year = expandYear(Number.parseInt(numMatch[3] ?? '', 10));

    if (a > 12 && b <= 12) {
      return { raw, isoDate: buildIsoDate(year, b, a), kind: 'numeric_slash', ambiguous: false, a, b, year };
    }
    if (b > 12 && a <= 12) {
      return { raw, isoDate: buildIsoDate(year, a, b), kind: 'numeric_slash', ambiguous: false, a, b, year };
    }
    if (a <= 12 && b <= 12) {
      const resolved =
        preference === 'mm/dd'
          ? buildIsoDate(year, a, b)
          : preference === 'dd/mm'
            ? buildIsoDate(year, b, a)
            : null;
      return {
        raw,
        isoDate: resolved,
        kind: 'numeric_slash',
        ambiguous: preference === null && a !== b,
        a,
        b,
        year,
      };
    }
    return { raw, isoDate: null, kind: 'invalid', ambiguous: false };
  }

  // Pure Excel serial integer
  if (/^\d{5}(?:\.\d+)?$/.test(cleaned)) {
    const serial = Number(cleaned);
    const iso = excelSerialToIso(serial);
    if (iso) {
      return { raw, isoDate: iso, kind: 'excel_serial', ambiguous: false };
    }
  }

  return { raw, isoDate: null, kind: 'invalid', ambiguous: false };
}

export interface FileDateResolution {
  preference: DateOrderPreference | 'named_month' | 'iso' | 'unknown';
  ambiguityPending: boolean;
  confirmedBy: 'row_day_gt_12' | 'period_bounds' | 'non_numeric_dates' | 'user_choice' | 'unresolved';
}

/**
 * Approved date-ambiguity rule:
 * Use dd/mm when the file rows OR statement period confirm it;
 * otherwise flag the file and ask the user once per file.
 */
export function resolveFileDateFormat(
  rawDates: string[],
  periodStart: string | null,
  periodEnd: string | null,
  userOverride?: DateOrderPreference | null,
): FileDateResolution {
  if (userOverride) {
    return { preference: userOverride, ambiguityPending: false, confirmedBy: 'user_choice' };
  }

  let sawNumeric = false;
  let sawAmbiguousNumeric = false;
  let sawFirstGt12 = false;
  let sawSecondGt12 = false;
  let sawNamed = false;
  let sawIso = false;
  const ambiguousPairs: { a: number; b: number; year: number }[] = [];

  for (const raw of rawDates) {
    const cand = parseStatementDate(raw, null);
    if (cand.kind === 'named_month' && cand.isoDate) sawNamed = true;
    else if (cand.kind === 'iso' && cand.isoDate) sawIso = true;
    else if (cand.kind === 'numeric_slash' && cand.a !== undefined && cand.b !== undefined && cand.year !== undefined) {
      sawNumeric = true;
      if (cand.a > 12) sawFirstGt12 = true;
      if (cand.b > 12) sawSecondGt12 = true;
      if (cand.ambiguous) {
        sawAmbiguousNumeric = true;
        ambiguousPairs.push({ a: cand.a, b: cand.b, year: cand.year });
      }
    }
  }

  if (!sawNumeric) {
    if (sawNamed) return { preference: 'named_month', ambiguityPending: false, confirmedBy: 'non_numeric_dates' };
    if (sawIso) return { preference: 'iso', ambiguityPending: false, confirmedBy: 'non_numeric_dates' };
    return { preference: 'unknown', ambiguityPending: false, confirmedBy: 'unresolved' };
  }

  if (sawFirstGt12 && !sawSecondGt12) {
    return { preference: 'dd/mm', ambiguityPending: false, confirmedBy: 'row_day_gt_12' };
  }
  if (sawSecondGt12 && !sawFirstGt12) {
    return { preference: 'mm/dd', ambiguityPending: false, confirmedBy: 'row_day_gt_12' };
  }
  if (!sawAmbiguousNumeric) {
    // Only identical day/month dates (e.g. 04/04/2026) — dd/mm and mm/dd give identical results.
    return { preference: 'dd/mm', ambiguityPending: false, confirmedBy: 'row_day_gt_12' };
  }

  // Try disambiguating using declared statement period bounds (ISO YYYY-MM-DD).
  if (periodStart && periodEnd && ambiguousPairs.length > 0) {
    const ddmmValid = ambiguousPairs.every((p) => {
      const iso = buildIsoDate(p.year, p.b, p.a);
      return iso !== null && iso >= periodStart && iso <= periodEnd;
    });
    const mmddValid = ambiguousPairs.every((p) => {
      const iso = buildIsoDate(p.year, p.a, p.b);
      return iso !== null && iso >= periodStart && iso <= periodEnd;
    });
    if (ddmmValid && !mmddValid) {
      return { preference: 'dd/mm', ambiguityPending: false, confirmedBy: 'period_bounds' };
    }
    if (mmddValid && !ddmmValid) {
      return { preference: 'mm/dd', ambiguityPending: false, confirmedBy: 'period_bounds' };
    }
  }

  return { preference: 'unknown', ambiguityPending: true, confirmedBy: 'unresolved' };
}

export function detectRowOrder(isoDates: (string | null)[]): RowOrder {
  let asc = 0;
  let desc = 0;
  let prev: string | null = null;
  for (const d of isoDates) {
    if (!d) continue;
    if (prev !== null) {
      if (d > prev) asc++;
      else if (d < prev) desc++;
    }
    prev = d;
  }
  return desc > asc ? 'newest_first' : 'oldest_first';
}

export function crossesFinancialYear(prevIso: string, nextIso: string): boolean {
  const fyOf = (iso: string): number => {
    const y = Number.parseInt(iso.slice(0, 4), 10);
    const m = Number.parseInt(iso.slice(5, 7), 10);
    return m >= 4 ? y : y - 1;
  };
  return fyOf(prevIso) !== fyOf(nextIso);
}

export function formatIsoToDisplay(iso: string | null): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}
