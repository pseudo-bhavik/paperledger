import {
  detectRowOrder,
  parseStatementDate,
  resolveFileDateFormat,
} from '../domain/dates';
import { addPaise, parseIndianMoneyToPaise, subPaise, ZERO_PAISE } from '../domain/money';
import { crossCheckReferences } from '../domain/references';
import { applyValidationToRows, validateStatement } from '../domain/validation';
import type { ColumnRole } from '../templates/schema';
import type {
  AuditSource,
  CellEvidence,
  DateOrderPreference,
  Paise,
  RawTableGrid,
  RowOrder,
  StatementMetadata,
  StatementRow,
} from '../types/statement';

function makeCell<T>(
  value: T | null,
  rawText: string,
  page: number,
  bbox: import('../types/statement').BBox | null,
  issues: string[] = [],
  confidence = 100,
): CellEvidence<T> {
  return {
    value,
    rawText,
    confidence,
    page,
    bbox,
    status: issues.length > 0 ? 'needs_review' : 'verified',
    issues,
  };
}

export interface BuildRowsOptions {
  grid: RawTableGrid;
  mapping: Record<number, ColumnRole>;
  source: AuditSource;
  periodStart: string | null;
  periodEnd: string | null;
  dateOverride?: DateOrderPreference | null;
  orderOverride?: RowOrder | null;
  openingBalanceOverride?: Paise | null;
  closingBalanceOverride?: Paise | null;
}

export function buildRowsFromGrid(opts: BuildRowsOptions): {
  rows: StatementRow[];
  dateFormatUsed: StatementMetadata['dateFormatUsed'];
  dateAmbiguityPending: boolean;
  detectedOrder: RowOrder;
  hasBalanceColumn: boolean;
  openingBalancePaise: Paise | null;
  closingBalancePaise: Paise | null;
} {
  const colsFor = (role: ColumnRole) =>
    Object.entries(opts.mapping)
      .filter(([, r]) => r === role)
      .map(([i]) => Number(i));

  const dateCol = colsFor('date')[0];
  const valueDateCol = colsFor('valueDate')[0];
  const narrCols = colsFor('narration');
  const refCol = colsFor('reference')[0];
  const drCol = colsFor('debit')[0];
  const crCol = colsFor('credit')[0];
  const amtCol = colsFor('amount')[0];
  const drcrCols = colsFor('drcr');
  const drcrCol = drcrCols[0];
  const balCol = colsFor('balance')[0];
  // Support separate Dr/Cr column placed immediately after Balance (common on Indian bank OD/CC & Kotak CSV exports).
  const balDrCrCol =
    balCol !== undefined ? drcrCols.find((idx) => idx === balCol + 1 && idx !== (amtCol ?? -99) + 1) : undefined;

  const hasBalanceColumn = balCol !== undefined;
  const rawDates =
    dateCol !== undefined
      ? opts.grid.rows.map((r) => r.cells[dateCol] ?? '').filter((d) => d.trim().length > 0)
      : [];

  const dateRes = resolveFileDateFormat(
    rawDates,
    opts.periodStart,
    opts.periodEnd,
    opts.dateOverride ?? null,
  );

  const activePref: DateOrderPreference | null =
    dateRes.preference === 'dd/mm' || dateRes.preference === 'mm/dd'
      ? dateRes.preference
      : null;

  const now = new Date().toISOString();
  const rows: StatementRow[] = [];

  for (let i = 0; i < opts.grid.rows.length; i++) {
    const rawRow = opts.grid.rows[i];
    if (!rawRow) continue;
    const cell = (idx: number | undefined) => (idx !== undefined ? (rawRow.cells[idx] ?? '').trim() : '');
    const cellBox = (idx: number | undefined) =>
      idx !== undefined ? (rawRow.cellBBoxes?.[idx] ?? rawRow.bbox) : rawRow.bbox;

    const rawDate = cell(dateCol);
    const rawValDate = cell(valueDateCol);
    const rawNarr = narrCols.map((idx) => cell(idx)).filter(Boolean).join(' ').trim();
    const rawRef = cell(refCol);
    const rawBal = cell(balCol);

    const parsedDate = parseStatementDate(rawDate, activePref);
    const parsedValDate = rawValDate ? parseStatementDate(rawValDate, activePref) : null;

    const dateIssues: string[] = [];
    if (!rawDate) dateIssues.push('Missing date');
    else if (dateRes.ambiguityPending && parsedDate.ambiguous) {
      dateIssues.push('Ambiguous dd/mm vs mm/dd date — confirm once for this file');
    } else if (!parsedDate.isoDate) {
      dateIssues.push(`Unparseable date "${rawDate}"`);
    }

    const valDateIssues: string[] = [];
    if (rawValDate && parsedValDate && !parsedValDate.isoDate && !parsedValDate.ambiguous) {
      valDateIssues.push(`Unparseable value date "${rawValDate}"`);
    }

    let drVal: Paise | null = null;
    let crVal: Paise | null = null;
    let drRaw = '';
    let crRaw = '';
    const drIssues: string[] = [];
    const crIssues: string[] = [];

    if (drCol !== undefined || crCol !== undefined) {
      drRaw = cell(drCol);
      crRaw = cell(crCol);
      if (drRaw && !/^[-–—]+$/.test(drRaw)) {
        const pm = parseIndianMoneyToPaise(drRaw);
        if (!pm) drIssues.push(`Unparseable debit "${drRaw}"`);
        else if (pm.ambiguousSign) drIssues.push(`Ambiguous sign on debit "${drRaw}"`);
        else if (pm.magnitudePaise > 0) drVal = pm.magnitudePaise;
      }
      if (crRaw && !/^[-–—]+$/.test(crRaw)) {
        const pm = parseIndianMoneyToPaise(crRaw);
        if (!pm) crIssues.push(`Unparseable credit "${crRaw}"`);
        else if (pm.ambiguousSign) crIssues.push(`Ambiguous sign on credit "${crRaw}"`);
        else if (pm.magnitudePaise > 0) crVal = pm.magnitudePaise;
      }
    } else if (amtCol !== undefined) {
      const amtRaw = cell(amtCol);
      const flagRaw = cell(drcrCol).toUpperCase();
      const pm = parseIndianMoneyToPaise(amtRaw);
      if (!pm) {
        drIssues.push(`Unparseable amount "${amtRaw}"`);
      } else if (pm.ambiguousSign) {
        drIssues.push(`Ambiguous sign on amount "${amtRaw}"`);
      } else {
        let pol = pm.polarity;
        if (flagRaw === 'DR' || flagRaw === 'D' || flagRaw === 'DEBIT') pol = 'debit';
        else if (flagRaw === 'CR' || flagRaw === 'C' || flagRaw === 'CREDIT') pol = 'credit';
        if (pol === 'debit') {
          drVal = pm.magnitudePaise;
          drRaw = `${amtRaw}${flagRaw ? ` ${flagRaw}` : ''}`;
        } else if (pol === 'credit') {
          crVal = pm.magnitudePaise;
          crRaw = `${amtRaw}${flagRaw ? ` ${flagRaw}` : ''}`;
        } else {
          drIssues.push(`Cannot determine Dr/Cr for "${amtRaw}"`);
        }
      }
    }

    let balVal: Paise | null = null;
    const balIssues: string[] = [];
    if (hasBalanceColumn && rawBal && !/^[-–—]+$/.test(rawBal)) {
      const pm = parseIndianMoneyToPaise(rawBal);
      if (!pm) balIssues.push(`Unparseable balance "${rawBal}"`);
      else if (pm.ambiguousSign) balIssues.push(`Ambiguous sign on balance "${rawBal}"`);
      else {
        let signed = pm.signedPaise;
        const balFlag = cell(balDrCrCol).toUpperCase().replace(/\./g, '');
        if (balFlag === 'DR' || balFlag === 'D' || balFlag === 'OD') {
          if (pm.polarity === 'credit') {
            balIssues.push(`Ambiguous sign on balance "${rawBal} ${balFlag}"`);
            signed = null as unknown as Paise;
          } else {
            signed = pm.magnitudePaise === 0 ? ZERO_PAISE : ((-pm.magnitudePaise) as Paise);
          }
        } else if (balFlag === 'CR' || balFlag === 'C') {
          if (pm.polarity === 'debit') {
            balIssues.push(`Ambiguous sign on balance "${rawBal} ${balFlag}"`);
            signed = null as unknown as Paise;
          } else {
            signed = pm.magnitudePaise;
          }
        }
        balVal = balIssues.length === 0 ? signed : null;
      }
    }

    const isOcrRow = opts.source !== 'digital_text' && opts.source !== 'spreadsheet';
    const refCheck = crossCheckReferences(rawNarr, rawRef, { isOcr: isOcrRow });
    const refIssues = refCheck.consistent ? [] : [refCheck.mismatchNote ?? 'Reference mismatch'];

    const isFlagged =
      dateIssues.length > 0 ||
      drIssues.length > 0 ||
      crIssues.length > 0 ||
      balIssues.length > 0 ||
      refIssues.length > 0;

    const voucherType = crVal !== null && crVal > 0 ? 'Receipt' : 'Payment';

    rows.push({
      id: globalThis.crypto.randomUUID(),
      rowIndex: i,
      page: rawRow.page,
      rowBBox: rawRow.bbox,
      date: makeCell(parsedDate.isoDate, rawDate, rawRow.page, cellBox(dateCol), dateIssues, dateIssues.length ? 50 : 100),
      valueDate: makeCell(
        parsedValDate?.isoDate ?? null,
        rawValDate,
        rawRow.page,
        cellBox(valueDateCol),
        valDateIssues,
        valDateIssues.length ? 50 : 100,
      ),
      narration: makeCell(rawNarr, rawNarr, rawRow.page, cellBox(narrCols[0]), [], 100),
      reference: makeCell(rawRef, rawRef, rawRow.page, cellBox(refCol), refIssues, refIssues.length ? 50 : 100),
      debitPaise: makeCell(drVal, drRaw, rawRow.page, cellBox(drCol ?? amtCol), drIssues, drIssues.length ? 50 : 100),
      creditPaise: makeCell(crVal, crRaw, rawRow.page, cellBox(crCol ?? amtCol), crIssues, crIssues.length ? 50 : 100),
      balancePaise: makeCell(balVal, rawBal, rawRow.page, cellBox(balCol), balIssues, balIssues.length ? 50 : 100),
      voucherType,
      ledger: 'Suspense',
      status: isFlagged ? 'needs_review' : 'verified',
      userConfirmed: false,
      isFlagged,
      flagReason: [...dateIssues, ...drIssues, ...crIssues, ...balIssues, ...refIssues][0] ?? '',
      auditTrail: [
        {
          timestamp: now,
          field: 'row',
          previousValue: null,
          newValue: `${rawDate} | ${drRaw || '0'} | ${crRaw || '0'} | ${rawBal}`,
          source: opts.source,
          page: rawRow.page,
          bbox: rawRow.bbox,
          note: 'Initial extraction',
        },
      ],
    });
  }

  const detectedOrder = opts.orderOverride ?? detectRowOrder(rows.map((r) => r.date.value));
  const ordered = detectedOrder === 'newest_first' ? [...rows].reverse() : rows;

  let openingBalancePaise: Paise | null = opts.openingBalanceOverride ?? null;
  let closingBalancePaise: Paise | null = opts.closingBalanceOverride ?? null;

  if (hasBalanceColumn && ordered.length > 0) {
    const first = ordered[0]!;
    const last = ordered[ordered.length - 1]!;
    if (openingBalancePaise === null && first.balancePaise.value !== null) {
      openingBalancePaise = addPaise(
        subPaise(first.balancePaise.value, first.creditPaise.value ?? ZERO_PAISE),
        first.debitPaise.value ?? ZERO_PAISE,
      );
    }
    if (closingBalancePaise === null && last.balancePaise.value !== null) {
      closingBalancePaise = last.balancePaise.value;
    }
  }

  return {
    rows,
    dateFormatUsed: dateRes.preference,
    dateAmbiguityPending: dateRes.ambiguityPending,
    detectedOrder,
    hasBalanceColumn,
    openingBalancePaise,
    closingBalancePaise,
  };
}

export function revalidateDocument(
  rows: StatementRow[],
  metadata: StatementMetadata,
  overlaps: import('../types/statement').OverlapWarning[] = [],
) {
  const validation = validateStatement(rows, metadata, overlaps);
  const updatedRows = applyValidationToRows(rows, validation);
  let failedCount = 0;
  let needsReviewCount = 0;
  for (const r of updatedRows) {
    if (r.status === 'failed') failedCount++;
    else if (r.status === 'needs_review') needsReviewCount++;
  }
  return {
    rows: updatedRows,
    validation: { ...validation, failedCount, needsReviewCount },
  };
}
