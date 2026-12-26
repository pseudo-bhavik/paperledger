import { describe, expect, it } from 'vitest';
import { addPaise, asPaise, formatPaiseINR } from '../../src/domain/money';
import { detectCrossFileOverlaps, sha256Hex } from '../../src/domain/validation';
import { buildDocumentFromSpreadsheetRows } from '../../src/extraction/spreadsheet';
import { solveAnyBankLayout } from '../../src/templates/anyBankSolver';
import { BUILTIN_TEMPLATES, detectTemplateFromText } from '../../src/templates/registry';
import {
  generateSyntheticStatement,
  renderStatementToCsv,
} from '../synthetic/generator';
import Papa from 'papaparse';

function parseCsvRows(csv: string): string[][] {
  return Papa.parse<string[]>(csv, { skipEmptyLines: 'greedy', dynamicTyping: false }).data;
}

describe('Bank templates & Any-bank solver', () => {
  it('loads all 10 starter bank JSON templates and marks none verified with real files', () => {
    expect(BUILTIN_TEMPLATES.length).toBe(10);
    for (const tpl of BUILTIN_TEMPLATES) {
      expect(tpl.verifiedWithRealFiles).toBe(false);
      expect(detectTemplateFromText(tpl.detectPatterns[0]!)?.templateId).toBe(tpl.templateId);
    }
  });

  it('uniquely solves unknown dual-column and single-amount+Dr/Cr layouts via balance equation', () => {
    const stmt = generateSyntheticStatement({ count: 12, bankName: 'UNKNOWN CO-OP BANK', seed: 9 });
    const dualGrid = {
      headers: ['C0', 'C1', 'C2', 'C3', 'C4'],
      rows: stmt.txns.map((t) => ({
        page: 1,
        bbox: null,
        cells: [
          t.dateDisplay,
          t.narration,
          t.debitPaise > 0 ? formatPaiseINR(t.debitPaise) : '',
          t.creditPaise > 0 ? formatPaiseINR(t.creditPaise) : '',
          formatPaiseINR(t.balancePaise),
        ],
      })),
    };
    const solvedDual = solveAnyBankLayout(dualGrid);
    expect(solvedDual.status).toBe('unique');
    expect(solvedDual.chosen?.order).toBe('oldest_first');

    const singleGrid = {
      headers: ['A', 'B', 'C', 'D', 'E'],
      rows: stmt.txns.map((t) => ({
        page: 1,
        bbox: null,
        cells: [
          t.dateDisplay,
          t.narration,
          t.debitPaise > 0 ? formatPaiseINR(t.debitPaise) : formatPaiseINR(t.creditPaise),
          t.debitPaise > 0 ? 'DR' : 'CR',
          formatPaiseINR(t.balancePaise),
        ],
      })),
    };
    const solvedSingle = solveAnyBankLayout(singleGrid);
    expect(solvedSingle.status).toBe('unique');
    expect(solvedSingle.chosen?.mapping[2]).toBe('amount');
    expect(solvedSingle.chosen?.mapping[3]).toBe('drcr');
  });

  it('solves newest-first unknown statements uniquely', () => {
    const stmt = generateSyntheticStatement({ count: 12, newestFirst: true, seed: 11 });
    const grid = {
      headers: ['C0', 'C1', 'C2', 'C3', 'C4'],
      rows: stmt.txns.map((t) => ({
        page: 1,
        bbox: null,
        cells: [
          t.dateDisplay,
          t.narration,
          t.debitPaise > 0 ? formatPaiseINR(t.debitPaise) : '',
          t.creditPaise > 0 ? formatPaiseINR(t.creditPaise) : '',
          formatPaiseINR(t.balancePaise),
        ],
      })),
    };
    const solved = solveAnyBankLayout(grid);
    expect(solved.status).toBe('unique');
    expect(solved.chosen?.order).toBe('newest_first');
  });

  it('rejects broken balance layouts so manual mapper opens', () => {
    const stmt = generateSyntheticStatement({ count: 8, seed: 15 });
    const grid = {
      headers: ['C0', 'C1', 'C2', 'C3', 'C4'],
      rows: stmt.txns.map((t, i) => ({
        page: 1,
        bbox: null,
        cells: [
          t.dateDisplay,
          t.narration,
          t.debitPaise > 0 ? formatPaiseINR(i === 3 ? addPaise(t.debitPaise, asPaise(500)) : t.debitPaise) : '',
          t.creditPaise > 0 ? formatPaiseINR(t.creditPaise) : '',
          formatPaiseINR(t.balancePaise),
        ],
      })),
    };
    const solved = solveAnyBankLayout(grid);
    expect(solved.status).toBe('none');
  });
});

describe('Validation gates & seeded faults', () => {
  it('passes cleanly on a valid synthetic CSV statement', async () => {
    const stmt = generateSyntheticStatement({ count: 20, seed: 101 });
    const csv = renderStatementToCsv(stmt);
    const doc = buildDocumentFromSpreadsheetRows({
      allRows: parseCsvRows(csv),
      fileName: 'valid.csv',
      fileSizeBytes: csv.length,
      inputType: 'csv',
      contentFingerprint: await sha256Hex(new TextEncoder().encode(csv)),
      loadMs: 1,
    });
    expect(doc.metadata.detectedBankId).toBe('hdfc');
    expect(doc.rows.length).toBe(20);
    expect(doc.validation.exportLocked).toBe(false);
    expect(doc.validation.gatesFailed).toEqual([]);
  });

  it('blocks export on missing row, changed digit, swapped Dr/Cr, and compensating error', async () => {
    const stmt = generateSyntheticStatement({ count: 16, seed: 202 });
    const makeDoc = async (rowsMod: typeof stmt.txns, extraSummary = '') => {
      const modStmt = { ...stmt, txns: rowsMod };
      let csv = renderStatementToCsv(modStmt);
      if (extraSummary) csv += `\n${extraSummary}`;
      return buildDocumentFromSpreadsheetRows({
        allRows: parseCsvRows(csv),
        fileName: 'fault.csv',
        fileSizeBytes: csv.length,
        inputType: 'csv',
        contentFingerprint: await sha256Hex(new TextEncoder().encode(csv)),
        loadMs: 1,
      });
    };

    // Missing row
    const missing = await makeDoc(stmt.txns.filter((_, i) => i !== 5));
    expect(missing.validation.exportLocked).toBe(true);
    expect(missing.validation.gatesFailed).toContain('BAL_CHAIN');

    // Changed digit (1 paisa!)
    const changed = await makeDoc(
      stmt.txns.map((t, i) =>
        i === 4
          ? { ...t, balancePaise: addPaise(t.balancePaise, asPaise(1)) }
          : t,
      ),
    );
    expect(changed.validation.exportLocked).toBe(true);
    expect(changed.validation.balanceBreaks.length).toBeGreaterThan(0);

    // Swapped debit / credit
    const swapped = await makeDoc(
      stmt.txns.map((t, i) =>
        i === 2 ? { ...t, debitPaise: t.creditPaise, creditPaise: t.debitPaise } : t,
      ),
    );
    expect(swapped.validation.exportLocked).toBe(true);
    expect(swapped.validation.gatesFailed).toContain('BAL_CHAIN');

    // Compensating error: printed totals disagree even though closing balance matches!
    const comp = await makeDoc(
      stmt.txns,
      `"Total Debits: ${formatPaiseINR(addPaise(stmt.totalDebitPaise, asPaise(10000)))}   Total Credits: ${formatPaiseINR(addPaise(stmt.totalCreditPaise, asPaise(10000)))}"`,
    );
    expect(comp.validation.exportLocked).toBe(true);
    expect(comp.validation.compensatingErrorSuspected).toBe(true);
    expect(comp.validation.gatesFailed).toContain('SUMMARY_TOTALS');
  });

  it('flags missing-balance-column statements and requires row-by-row confirmation', () => {
    const stmt = generateSyntheticStatement({ count: 4, seed: 303 });
    const rows = [
      ['HDFC BANK'],
      ['Statement Period: 01/04/2026 to 30/04/2026'],
      ['Date', 'Narration', 'Debit', 'Credit'],
      ...stmt.txns.map((t) => [
        t.dateDisplay,
        t.narration,
        t.debitPaise > 0 ? formatPaiseINR(t.debitPaise) : '',
        t.creditPaise > 0 ? formatPaiseINR(t.creditPaise) : '',
      ]),
    ];
    const doc = buildDocumentFromSpreadsheetRows({
      allRows: rows,
      fileName: 'nobal.csv',
      fileSizeBytes: 500,
      inputType: 'csv',
      contentFingerprint: 'abc',
      loadMs: 1,
    });
    expect(doc.metadata.hasBalanceColumn).toBe(false);
    expect(doc.validation.cannotAutoVerifyReason).toMatch(/no balance column/i);
    expect(doc.validation.exportLocked).toBe(true);
  });

  it('detects overlapping/duplicate files across a batch', async () => {
    const stmt = generateSyntheticStatement({ count: 10, seed: 404 });
    const csv = renderStatementToCsv(stmt);
    const fp = await sha256Hex(new TextEncoder().encode(csv));
    const docA = buildDocumentFromSpreadsheetRows({
      allRows: parseCsvRows(csv),
      fileName: 'a.csv',
      fileSizeBytes: csv.length,
      inputType: 'csv',
      contentFingerprint: fp,
      loadMs: 1,
    });
    const docB = buildDocumentFromSpreadsheetRows({
      allRows: parseCsvRows(csv),
      fileName: 'b.csv',
      fileSizeBytes: csv.length,
      inputType: 'csv',
      contentFingerprint: fp,
      loadMs: 1,
    });
    const overlaps = detectCrossFileOverlaps([docA, docB]);
    expect(overlaps.length).toBe(1);
    expect(overlaps[0]?.reason).toMatch(/Identical file content/i);
  });
});
