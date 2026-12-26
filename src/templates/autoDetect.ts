import { parseIndianMoneyToPaise } from '../domain/money';
import { parseStatementDate } from '../domain/dates';
import { IFSC_RE, maskAccountNumber } from '../domain/references';
import type { Paise } from '../types/statement';

export interface ParsedStatementHeaderMeta {
  maskedAccountNo: string | null;
  ifsc: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  openingBalancePaise: Paise | null;
  closingBalancePaise: Paise | null;
  printedTotalDebitPaise: Paise | null;
  printedTotalCreditPaise: Paise | null;
  printedTxnCount: number | null;
  declaredPageTotal: number | null;
}

// Capture full dotted/comma numeric spans so malformed OCR like "38.650.25" is rejected by parseIndianMoneyToPaise (never truncated to "38.65").
// Require minus sign to be attached (no trailing space) so blank-column dashes like "- - - 50,000.00" never flip balance polarity negative.
const MONEY_TOKEN =
  '((?:[\\u2212-](?!\\s))?(?:₹|Rs\\.?|INR)?\\s*\\(?[\\d,.]+\\)?\\s*(?:\\(\\s*(?:DR|CR|OD)\\s*\\)|(?:DR|CR|OD)\\.?)?)(?![-/\\d:])';

// Date/time & parenthesised count fragments that must never be mistaken for balances or totals
// (e.g. "Closing Balance as on 27-12-2026" must NOT parse "27" as ₹27.00).
const NON_MONEY_DATE_TIME_RE =
  /\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.](?:\d{1,2}|[A-Za-z]{3,9})[-/.]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AaPp][Mm])?)?\b|\(\s*(?:count|txns?|transactions?)\s*[:\-]?\s*\d+\s*\)|\b(?:count|no\.?\s*of\s*(?:txns?|transactions?))\s*[:\-]?\s*\d+\b/gi;

function stripDatesAndCounts(line: string): string {
  return line.replace(NON_MONEY_DATE_TIME_RE, ' ');
}

function pickMoney(line: string, labelRegex: RegExp): Paise | null {
  const sanitized = stripDatesAndCounts(line);
  const labelMatch = labelRegex.exec(sanitized);
  if (!labelMatch) return null;
  const tail = sanitized.slice(labelMatch.index + labelMatch[0].length);
  const tokenRe = new RegExp(MONEY_TOKEN, 'gi');
  const candidates: { raw: string; parsed: NonNullable<ReturnType<typeof parseIndianMoneyToPaise>>; hasDecimalOrMarker: boolean }[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(tail)) !== null) {
    const raw = (m[1] ?? '').trim();
    if (!raw || !/\d/.test(raw)) continue;
    // Reject tokens immediately joined to a slash/dash/colon (leftover date/ref fragments).
    const afterChar = tail[m.index + m[0].length] ?? '';
    if (afterChar === '/' || afterChar === ':' || (afterChar === '-' && /\d/.test(tail[m.index + m[0].length + 1] ?? ''))) {
      continue;
    }
    const parsed = parseIndianMoneyToPaise(raw);
    if (!parsed || parsed.ambiguousSign) continue;
    const hasDecimalOrMarker = /\.\d{2}\b/.test(raw) || /₹|Rs\.?|INR|\b(?:DR|CR|OD)\b/i.test(raw);
    candidates.push({ raw, parsed, hasDecimalOrMarker });
  }
  if (candidates.length === 0) return null;
  // Prefer an explicit decimal/currency/DrCr money token over a stray bare integer (e.g. a row count).
  const preferred = candidates.find((c) => c.hasDecimalOrMarker);
  if (preferred) return preferred.parsed.signedPaise;
  // Only accept bare integers (no decimals / currency / Dr/Cr) when directly after the label (e.g. "Opening Balance: 5000").
  const first = candidates[0]!;
  const beforeFirst = tail.slice(0, tail.indexOf(first.raw)).trim();
  if (/^[:\-=,\s]*$/.test(beforeFirst)) {
    return first.parsed.signedPaise;
  }
  return null;
}

export function extractHeaderFooterMeta(lines: string[]): ParsedStatementHeaderMeta {
  let maskedAccountNo: string | null = null;
  let ifsc: string | null = null;
  let periodStart: string | null = null;
  let periodEnd: string | null = null;
  let openingBalancePaise: Paise | null = null;
  let closingBalancePaise: Paise | null = null;
  let printedTotalDebitPaise: Paise | null = null;
  let printedTotalCreditPaise: Paise | null = null;
  let printedTxnCount: number | null = null;
  let declaredPageTotal: number | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (!ifsc) {
      const m = line.toUpperCase().match(IFSC_RE);
      if (m && m[0]) ifsc = m[0];
    }

    if (!maskedAccountNo) {
      const acc = /(?:account\s*(?:no|number|#)|a\/c\s*(?:no|#)?)\s*[:\-]?\s*([X*\d]{6,20})/i.exec(line);
      if (acc && acc[1]) {
        maskedAccountNo = maskAccountNumber(acc[1]);
      }
    }

    if (!periodStart || !periodEnd) {
      const per =
        /(?:statement\s*period|statement\s*from|account\s*statement[^0-9]{0,25}|period|from)\s*[:\-]?\s*(\d{1,2}[-/\s][A-Za-z0-9]{2,9}[-/\s]\d{2,4}|\d{4}-\d{2}-\d{2})\s*(?:to|-|–)\s*(\d{1,2}[-/\s][A-Za-z0-9]{2,9}[-/\s]\d{2,4}|\d{4}-\d{2}-\d{2})/i.exec(
          line,
        );
      if (per && per[1] && per[2]) {
        const s = parseStatementDate(per[1], 'dd/mm');
        const e = parseStatementDate(per[2], 'dd/mm');
        if (s.isoDate && e.isoDate) {
          periodStart = s.isoDate;
          periodEnd = e.isoDate;
        }
      }
    }

    if (openingBalancePaise === null && /(?:opening\s*bal(?:ance|\.)?|brought\s*forward|balance\s*b\/f|op\.?\s*bal)/i.test(line)) {
      openingBalancePaise = pickMoney(line, /(?:opening\s*bal(?:ance|\.)?|brought\s*forward|balance\s*b\/f|op\.?\s*bal)/i);
    }

    if (closingBalancePaise === null && /(?:closing\s*bal(?:ance|\.)?|carried\s*forward|balance\s*c\/f|cl\.?\s*bal)/i.test(line)) {
      closingBalancePaise = pickMoney(line, /(?:closing\s*bal(?:ance|\.)?|carried\s*forward|balance\s*c\/f|cl\.?\s*bal)/i);
    }

    if (printedTotalDebitPaise === null && /(?:total\s*(?:debits?|withdrawals?))/i.test(line)) {
      const val = pickMoney(line, /total\s*(?:debits?|withdrawals?)/i);
      if (val !== null) printedTotalDebitPaise = val < 0 ? (-val as Paise) : val;
    }

    if (printedTotalCreditPaise === null && /(?:total\s*(?:credits?|deposits?))/i.test(line)) {
      const val = pickMoney(line, /total\s*(?:credits?|deposits?)/i);
      if (val !== null) printedTotalCreditPaise = val < 0 ? (-val as Paise) : val;
    }

    if (printedTxnCount === null) {
      const cnt = /(?:total\s*(?:transactions|txns|entries)|txn\s*count|no\.?\s*of\s*transactions)\s*[:\-]?\s*(\d{1,6})/i.exec(line);
      if (cnt && cnt[1]) {
        printedTxnCount = Number.parseInt(cnt[1], 10);
      }
    }

    const pg = /page\s+\d{1,5}\s+of\s+(\d{1,5})/i.exec(line);
    if (pg && pg[1]) {
      const total = Number.parseInt(pg[1], 10);
      if (total > 0 && (declaredPageTotal === null || total > declaredPageTotal)) {
        declaredPageTotal = total;
      }
    }
  }

  return {
    maskedAccountNo,
    ifsc,
    periodStart,
    periodEnd,
    openingBalancePaise,
    closingBalancePaise,
    printedTotalDebitPaise,
    printedTotalCreditPaise,
    printedTxnCount,
    declaredPageTotal,
  };
}

export function extractPageNumber(lines: string[]): { pageNum: number | null; total: number | null } {
  for (const line of lines) {
    const m = /page\s+(\d{1,5})(?:\s+of\s+(\d{1,5}))?/i.exec(line);
    if (m && m[1]) {
      return {
        pageNum: Number.parseInt(m[1], 10),
        total: m[2] ? Number.parseInt(m[2], 10) : null,
      };
    }
  }
  return { pageNum: null, total: null };
}
