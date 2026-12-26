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
const MONEY_TOKEN = '([\\u2212-]?\\s*(?:₹|Rs\\.?|INR)?\\s*\\(?[\\d,.]+\\)?\\s*(?:DR|CR|OD)?\\.?)';

function pickMoney(line: string, regex: RegExp): Paise | null {
  const m = regex.exec(line);
  if (!m || !m[1]) return null;
  const parsed = parseIndianMoneyToPaise(m[1]);
  if (!parsed || parsed.ambiguousSign) return null;
  return parsed.signedPaise;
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
        /(?:statement\s*period|period|from)\s*[:\-]?\s*(\d{1,2}[-/\s][A-Za-z0-9]{2,9}[-/\s]\d{2,4}|\d{4}-\d{2}-\d{2})\s*(?:to|-|–)\s*(\d{1,2}[-/\s][A-Za-z0-9]{2,9}[-/\s]\d{2,4}|\d{4}-\d{2}-\d{2})/i.exec(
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

    if (openingBalancePaise === null && /(?:opening\s*balance|brought\s*forward|balance\s*b\/f|op\.?\s*bal)/i.test(line)) {
      openingBalancePaise = pickMoney(line, new RegExp(`(?:opening\\s*balance|brought\\s*forward|balance\\s*b\\/f|op\\.?\\s*bal)[^\\d\\u2212\\-₹(]*${MONEY_TOKEN}`, 'i'));
    }

    if (closingBalancePaise === null && /(?:closing\s*balance|carried\s*forward|cl\.?\s*bal)/i.test(line)) {
      closingBalancePaise = pickMoney(line, new RegExp(`(?:closing\\s*balance|carried\\s*forward|cl\\.?\\s*bal)[^\\d\\u2212\\-₹(]*${MONEY_TOKEN}`, 'i'));
    }

    if (printedTotalDebitPaise === null && /(?:total\s*(?:debits?|withdrawals?))/i.test(line)) {
      const val = pickMoney(line, new RegExp(`total\\s*(?:debits?|withdrawals?)[^\\d₹(]*${MONEY_TOKEN}`, 'i'));
      if (val !== null) printedTotalDebitPaise = val < 0 ? (-val as Paise) : val;
    }

    if (printedTotalCreditPaise === null && /(?:total\s*(?:credits?|deposits?))/i.test(line)) {
      const val = pickMoney(line, new RegExp(`total\\s*(?:credits?|deposits?)[^\\d₹(]*${MONEY_TOKEN}`, 'i'));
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
