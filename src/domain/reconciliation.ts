import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { parseStatementDate } from '../domain/dates';
import { asPaise, parseIndianMoneyToPaise, ZERO_PAISE } from '../domain/money';
import type { Paise, StatementRow } from '../types/statement';

export interface TallyExportedEntry {
  dateIso: string;
  debitPaise: Paise; // Bank Dr (receipt in Tally bank book)
  creditPaise: Paise; // Bank Cr (payment in Tally bank book)
  narration: string;
  reference: string;
  ledger: string;
}

export interface AlteredEntry {
  statementRow: StatementRow;
  tallyEntry: TallyExportedEntry;
  differences: string[];
}

export interface ReconciliationResult {
  matched: { statementRow: StatementRow; tallyEntry: TallyExportedEntry }[];
  missingInTally: StatementRow[];
  duplicatesInTally: TallyExportedEntry[];
  extraInTally: TallyExportedEntry[];
  altered: AlteredEntry[];
}

function sigKey(dateIso: string | null, dr: Paise, cr: Paise): string {
  return `${dateIso ?? ''}|${dr}|${cr}`;
}

/**
 * Reconciles verified bank statement rows against a post-import bank ledger exported from Tally.
 * Reports matched, missing in Tally, duplicate entries in Tally, extra entries, and altered values.
 */
export function reconcileStatementWithTally(
  statementRows: StatementRow[],
  tallyEntries: TallyExportedEntry[],
): ReconciliationResult {
  const matched: ReconciliationResult['matched'] = [];
  const missingInTally: StatementRow[] = [];
  const duplicatesInTally: TallyExportedEntry[] = [];
  const extraInTally: TallyExportedEntry[] = [];
  const altered: AlteredEntry[] = [];

  const tallyUsed = new Array<boolean>(tallyEntries.length).fill(false);

  // Build exact-key buckets for Tally entries so duplicates are caught immediately.
  const exactBuckets = new Map<string, number[]>();
  for (let i = 0; i < tallyEntries.length; i++) {
    const t = tallyEntries[i]!;
    const key = sigKey(t.dateIso, t.debitPaise, t.creditPaise);
    const arr = exactBuckets.get(key) ?? [];
    arr.push(i);
    exactBuckets.set(key, arr);
  }

  for (const sRow of statementRows) {
    // On bank statement: debit = outflow (credit in Tally Bank book), credit = inflow (debit in Tally Bank book).
    // Note: users export bank books either in bank-book orientation or statement orientation; match both explicitly and flag sign flips!
    const stmtDr = sRow.debitPaise.value ?? ZERO_PAISE;
    const stmtCr = sRow.creditPaise.value ?? ZERO_PAISE;

    // Tally Bank Book convention: Receipt (stmt credit) appears as Bank Debit; Payment (stmt debit) appears as Bank Credit.
    const expectedTallyKey = sigKey(sRow.date.value, stmtCr, stmtDr);
    const bucket = exactBuckets.get(expectedTallyKey);
    const unusedIdx = bucket?.find((idx) => !tallyUsed[idx]);

    if (unusedIdx !== undefined) {
      tallyUsed[unusedIdx] = true;
      matched.push({ statementRow: sRow, tallyEntry: tallyEntries[unusedIdx]! });
      continue;
    }

    // Check altered: same date & reversed sign (swapped Dr/Cr), OR same ref with different amount!
    const reversedKey = sigKey(sRow.date.value, stmtDr, stmtCr);
    const revIdx = exactBuckets.get(reversedKey)?.find((idx) => !tallyUsed[idx]);
    if (revIdx !== undefined) {
      tallyUsed[revIdx] = true;
      altered.push({
        statementRow: sRow,
        tallyEntry: tallyEntries[revIdx]!,
        differences: ['Debit/Credit sign reversed relative to Tally Bank book convention.'],
      });
      continue;
    }

    const sRef = sRow.reference.rawText.trim().toUpperCase();
    const refIdx =
      sRef.length >= 6
        ? tallyEntries.findIndex(
            (t, idx) =>
              !tallyUsed[idx] &&
              (t.reference.toUpperCase() === sRef || t.narration.toUpperCase().includes(sRef)),
          )
        : -1;
    if (refIdx >= 0) {
      const te = tallyEntries[refIdx]!;
      tallyUsed[refIdx] = true;
      const diffs: string[] = [];
      if (te.dateIso !== sRow.date.value) diffs.push(`Date ${sRow.date.value} ≠ ${te.dateIso}`);
      if (te.debitPaise !== stmtCr || te.creditPaise !== stmtDr) {
        diffs.push(`Amount differs (statement Dr ${stmtDr}/Cr ${stmtCr} vs Tally Dr ${te.debitPaise}/Cr ${te.creditPaise})`);
      }
      altered.push({ statementRow: sRow, tallyEntry: te, differences: diffs });
      continue;
    }

    missingInTally.push(sRow);
  }

  // Remaining unused Tally entries: check if duplicate of an already-matched key, else extra.
  const matchedKeys = new Set(
    matched.map((m) => sigKey(m.tallyEntry.dateIso, m.tallyEntry.debitPaise, m.tallyEntry.creditPaise)),
  );
  for (let i = 0; i < tallyEntries.length; i++) {
    if (tallyUsed[i]) continue;
    const t = tallyEntries[i]!;
    const key = sigKey(t.dateIso, t.debitPaise, t.creditPaise);
    if (matchedKeys.has(key)) duplicatesInTally.push(t);
    else extraInTally.push(t);
  }

  return { matched, missingInTally, duplicatesInTally, extraInTally, altered };
}

/**
 * Parses a Tally post-import bank ledger export (XML, XLSX, or CSV).
 */
export async function parseTallyBankLedgerExport(file: File): Promise<TallyExportedEntry[]> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'xml') {
    const xml = await file.text();
    return parseTallyBankLedgerXml(xml);
  }

  let rows: string[][] = [];
  if (ext === 'csv') {
    rows = Papa.parse<string[]>(await file.text(), { skipEmptyLines: 'greedy', dynamicTyping: false }).data;
  } else if (ext === 'xlsx' || ext === 'xls') {
    const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array', raw: false });
    const first = wb.SheetNames[0];
    if (!first || !wb.Sheets[first]) return [];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[first]!, { header: 1, defval: '' });
    rows = aoa.map((r) => r.map((c) => String(c ?? '').trim()));
  } else {
    throw new Error('Use Tally XML, XLSX, XLS, or CSV for post-import reconciliation.');
  }

  return parseTallyBankLedgerAoa(rows);
}

export function parseTallyBankLedgerXml(xml: string): TallyExportedEntry[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Tally export XML is malformed.');
  }
  const vouchers = Array.from(doc.getElementsByTagName('VOUCHER'));
  const entries: TallyExportedEntry[] = [];

  for (const v of vouchers) {
    const rawDate = v.getElementsByTagName('DATE')[0]?.textContent?.trim() ?? '';
    const iso = /^\d{8}$/.test(rawDate)
      ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
      : (parseStatementDate(rawDate, 'dd/mm').isoDate ?? rawDate);
    const narration = v.getElementsByTagName('NARRATION')[0]?.textContent?.trim() ?? '';
    const list = Array.from(v.getElementsByTagName('ALLLEDGERENTRIES.LIST'));
    if (list.length < 2) continue;

    // Pick bank-looking leg (ISDEEMEDPOSITIVE=Yes/No + AMOUNT)
    const first = list[0]!;
    const second = list[1]!;
    const amt1 = parseIndianMoneyToPaise(first.getElementsByTagName('AMOUNT')[0]?.textContent?.trim() ?? '');
    const amt2 = parseIndianMoneyToPaise(second.getElementsByTagName('AMOUNT')[0]?.textContent?.trim() ?? '');
    if (!amt1 || !amt2) continue;

    const l1 = first.getElementsByTagName('LEDGERNAME')[0]?.textContent?.trim() ?? '';
    const l2 = second.getElementsByTagName('LEDGERNAME')[0]?.textContent?.trim() ?? '';
    const bankLine = /bank/i.test(l2) ? second : first;
    const counterName = bankLine === first ? l2 : l1;
    const bankAmt = bankLine === first ? amt1 : amt2;
    const posFlag = bankLine.getElementsByTagName('ISDEEMEDPOSITIVE')[0]?.textContent?.trim().toLowerCase() === 'yes';

    entries.push({
      dateIso: iso,
      debitPaise: posFlag ? asPaise(bankAmt.magnitudePaise) : ZERO_PAISE,
      creditPaise: posFlag ? ZERO_PAISE : asPaise(bankAmt.magnitudePaise),
      narration,
      reference: '',
      ledger: counterName,
    });
  }
  return entries;
}

export function parseTallyBankLedgerAoa(rows: string[][]): TallyExportedEntry[] {
  const headerIdx = rows.findIndex((r) =>
    r.some((c) => /date/i.test(c)) && r.some((c) => /debit|credit/i.test(c)),
  );
  if (headerIdx < 0) return [];
  const hdr = (rows[headerIdx] ?? []).map((h) => h.toLowerCase());
  const dateCol = hdr.findIndex((h) => h.includes('date'));
  const drCol = hdr.findIndex((h) => h.includes('debit'));
  const crCol = hdr.findIndex((h) => h.includes('credit'));
  const narrCol = hdr.findIndex((h) => h.includes('particular') || h.includes('narration') || h.includes('ledger'));
  const refCol = hdr.findIndex((h) => h.includes('ref') || h.includes('chq') || h.includes('vch'));

  const out: TallyExportedEntry[] = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const iso = parseStatementDate(r[dateCol] ?? '', 'dd/mm').isoDate;
    if (!iso) continue;
    const drM = parseIndianMoneyToPaise(r[drCol] ?? '');
    const crM = parseIndianMoneyToPaise(r[crCol] ?? '');
    if (!drM && !crM) continue;
    out.push({
      dateIso: iso,
      debitPaise: drM ? drM.magnitudePaise : ZERO_PAISE,
      creditPaise: crM ? crM.magnitudePaise : ZERO_PAISE,
      narration: narrCol >= 0 ? (r[narrCol] ?? '').trim() : '',
      reference: refCol >= 0 ? (r[refCol] ?? '').trim() : '',
      ledger: narrCol >= 0 ? (r[narrCol] ?? '').trim() : '',
    });
  }
  return out;
}
