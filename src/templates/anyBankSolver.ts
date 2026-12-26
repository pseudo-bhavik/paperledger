import { addPaise, parseIndianMoneyToPaise, subPaise, ZERO_PAISE } from '../domain/money';
import { parseStatementDate } from '../domain/dates';
import type { ColumnRole } from './schema';
import type { Paise, RawTableGrid, RowOrder } from '../types/statement';

export interface CandidateLayout {
  mapping: Record<number, ColumnRole>;
  order: RowOrder;
  openingBalancePaise: Paise | null;
  closingBalancePaise: Paise | null;
  matchedRows: number;
  chainPassed: boolean;
}

export interface SolverResult {
  status: 'unique' | 'ambiguous' | 'none';
  chosen: CandidateLayout | null;
  candidates: CandidateLayout[];
}

function classifyColumn(values: string[]): {
  dateRatio: number;
  moneyRatio: number;
  drcrRatio: number;
  textRatio: number;
  nonEmptyCount: number;
} {
  let nonEmpty = 0;
  let dates = 0;
  let monies = 0;
  let drcrs = 0;
  let texts = 0;

  for (const raw of values) {
    const v = raw.trim();
    if (!v || /^[-–—]+$/.test(v)) continue;
    nonEmpty++;
    const d = parseStatementDate(v, 'dd/mm');
    if (d.isoDate !== null) {
      dates++;
      continue;
    }
    if (/^(DR|CR|D|C|DEBIT|CREDIT)\.?$/i.test(v)) {
      drcrs++;
      continue;
    }
    const m = parseIndianMoneyToPaise(v);
    if (m !== null && !m.ambiguousSign) {
      monies++;
      continue;
    }
    texts++;
  }

  const denom = Math.max(nonEmpty, 1);
  return {
    dateRatio: dates / denom,
    moneyRatio: monies / denom,
    drcrRatio: drcrs / denom,
    textRatio: texts / denom,
    nonEmptyCount: nonEmpty,
  };
}

function checkBalanceChainForLayout(
  rows: string[][],
  mapping: Record<number, ColumnRole>,
  order: RowOrder,
): { passed: boolean; opening: Paise | null; closing: Paise | null; matchedRows: number } {
  const colOf = (role: ColumnRole) =>
    Object.entries(mapping)
      .filter(([, r]) => r === role)
      .map(([idx]) => Number(idx))[0];

  const drCol = colOf('debit');
  const crCol = colOf('credit');
  const amtCol = colOf('amount');
  const drcrCol = colOf('drcr');
  const balCol = colOf('balance');

  if (balCol === undefined) {
    return { passed: false, opening: null, closing: null, matchedRows: 0 };
  }

  const ordered = order === 'newest_first' ? [...rows].reverse() : rows;
  const parsed: { dr: Paise; cr: Paise; bal: Paise }[] = [];

  for (const row of ordered) {
    const balRaw = row[balCol] ?? '';
    const balM = parseIndianMoneyToPaise(balRaw);
    if (!balM || balM.ambiguousSign) continue;

    let dr = ZERO_PAISE;
    let cr = ZERO_PAISE;

    if (drCol !== undefined && crCol !== undefined) {
      const drM = parseIndianMoneyToPaise(row[drCol] ?? '');
      const crM = parseIndianMoneyToPaise(row[crCol] ?? '');
      if (drM && drM.ambiguousSign) return { passed: false, opening: null, closing: null, matchedRows: 0 };
      if (crM && crM.ambiguousSign) return { passed: false, opening: null, closing: null, matchedRows: 0 };
      dr = drM ? drM.magnitudePaise : ZERO_PAISE;
      cr = crM ? crM.magnitudePaise : ZERO_PAISE;
    } else if (amtCol !== undefined) {
      const amtM = parseIndianMoneyToPaise(row[amtCol] ?? '');
      if (!amtM || amtM.ambiguousSign) continue;
      let pol = amtM.polarity;
      if (drcrCol !== undefined) {
        const flag = (row[drcrCol] ?? '').trim().toUpperCase();
        if (flag === 'DR' || flag === 'D' || flag === 'DEBIT') pol = 'debit';
        else if (flag === 'CR' || flag === 'C' || flag === 'CREDIT') pol = 'credit';
      }
      if (pol === 'debit') dr = amtM.magnitudePaise;
      else if (pol === 'credit') cr = amtM.magnitudePaise;
      else return { passed: false, opening: null, closing: null, matchedRows: 0 };
    } else {
      return { passed: false, opening: null, closing: null, matchedRows: 0 };
    }

    if ((dr > 0) === (cr > 0)) {
      return { passed: false, opening: null, closing: null, matchedRows: 0 };
    }
    parsed.push({ dr, cr, bal: balM.signedPaise });
  }

  if (parsed.length < 2) {
    return { passed: false, opening: null, closing: null, matchedRows: parsed.length };
  }

  let matched = 0;
  for (let i = 1; i < parsed.length; i++) {
    const prev = parsed[i - 1];
    const curr = parsed[i];
    if (!prev || !curr) continue;
    const expected = subPaise(addPaise(prev.bal, curr.cr), curr.dr);
    if (expected !== curr.bal) {
      return { passed: false, opening: null, closing: null, matchedRows: matched };
    }
    matched++;
  }

  const first = parsed[0]!;
  const last = parsed[parsed.length - 1]!;
  const opening = addPaise(subPaise(first.bal, first.cr), first.dr);
  return {
    passed: true,
    opening,
    closing: last.bal,
    matchedRows: parsed.length,
  };
}

/**
 * Any-bank engine:
 * Tests candidate column assignments (dual debit/credit or single amount + Dr/Cr)
 * and both row orders. Accepts a layout ONLY when exactly ONE candidate passes the
 * balance equation across all rows; otherwise returns 'ambiguous' or 'none' so the
 * manual column mapper opens.
 */
export function solveAnyBankLayout(grid: RawTableGrid): SolverResult {
  const sampleRows = grid.rows.map((r) => r.cells).filter((r) => r.some((c) => c.trim().length > 0));
  if (sampleRows.length < 2) {
    return { status: 'none', chosen: null, candidates: [] };
  }

  const colCount = Math.max(...sampleRows.map((r) => r.length));
  if (colCount < 3 || colCount > 16) {
    return { status: 'none', chosen: null, candidates: [] };
  }

  const profiles = Array.from({ length: colCount }, (_, c) =>
    classifyColumn(sampleRows.map((r) => r[c] ?? '')),
  );

  const dateCols = profiles
    .map((p, i) => ({ p, i }))
    .filter((x) => x.p.dateRatio >= 0.7)
    .map((x) => x.i);
  const moneyCols = profiles
    .map((p, i) => ({ p, i }))
    .filter((x) => x.p.moneyRatio >= 0.3 && x.p.dateRatio < 0.5)
    .map((x) => x.i);
  const drcrCols = profiles
    .map((p, i) => ({ p, i }))
    .filter((x) => x.p.drcrRatio >= 0.7)
    .map((x) => x.i);
  const textCol = profiles
    .map((p, i) => ({ p, i }))
    .filter((x) => x.p.textRatio >= 0.5)
    .sort((a, b) => b.p.nonEmptyCount - a.p.nonEmptyCount)[0]?.i;

  if (dateCols.length === 0 || moneyCols.length < 2) {
    return { status: 'none', chosen: null, candidates: [] };
  }

  const primaryDateCol = dateCols[0]!;
  const valueDateCol = dateCols[1];
  const passing: CandidateLayout[] = [];
  const seenKeys = new Set<string>();

  const tryMapping = (mapping: Record<number, ColumnRole>, order: RowOrder) => {
    const key = `${order}|${Object.entries(mapping)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([k, v]) => `${k}:${v}`)
      .join(',')}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const check = checkBalanceChainForLayout(sampleRows, mapping, order);
    if (check.passed) {
      passing.push({
        mapping,
        order,
        openingBalancePaise: check.opening,
        closingBalancePaise: check.closing,
        matchedRows: check.matchedRows,
        chainPassed: true,
      });
    }
  };

  // Mode A: dual debit + credit + balance columns
  if (moneyCols.length >= 3) {
    for (const balCol of moneyCols) {
      for (const drCol of moneyCols) {
        if (drCol === balCol) continue;
        for (const crCol of moneyCols) {
          if (crCol === balCol || crCol === drCol) continue;
          const mapping: Record<number, ColumnRole> = {
            [primaryDateCol]: 'date',
            [drCol]: 'debit',
            [crCol]: 'credit',
            [balCol]: 'balance',
          };
          if (valueDateCol !== undefined) mapping[valueDateCol] = 'valueDate';
          if (textCol !== undefined) mapping[textCol] = 'narration';
          tryMapping(mapping, 'oldest_first');
          tryMapping(mapping, 'newest_first');
        }
      }
    }
  }

  // Mode B: single amount (+ optional Dr/Cr flag col) + balance column
  for (const balCol of moneyCols) {
    for (const amtCol of moneyCols) {
      if (amtCol === balCol) continue;
      const mappingBase: Record<number, ColumnRole> = {
        [primaryDateCol]: 'date',
        [amtCol]: 'amount',
        [balCol]: 'balance',
      };
      if (valueDateCol !== undefined) mappingBase[valueDateCol] = 'valueDate';
      if (textCol !== undefined) mappingBase[textCol] = 'narration';

      if (drcrCols.length > 0) {
        for (const dc of drcrCols) {
          const m = { ...mappingBase, [dc]: 'drcr' as ColumnRole };
          tryMapping(m, 'oldest_first');
          tryMapping(m, 'newest_first');
        }
      } else {
        tryMapping(mappingBase, 'oldest_first');
        tryMapping(mappingBase, 'newest_first');
      }
    }
  }

  if (passing.length === 1 && passing[0]) {
    return { status: 'unique', chosen: passing[0], candidates: passing };
  }
  if (passing.length > 1) {
    return { status: 'ambiguous', chosen: null, candidates: passing };
  }
  return { status: 'none', chosen: null, candidates: [] };
}
