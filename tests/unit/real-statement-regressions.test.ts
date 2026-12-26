import { describe, expect, it } from 'vitest';
import { parseIndianMoneyToPaise } from '../../src/domain/money';
import { buildDocumentFromSpreadsheetRows } from '../../src/extraction/spreadsheet';
import { extractHeaderFooterMeta } from '../../src/templates/autoDetect';

describe('Real-world statement regressions (synthetic fixtures only)', () => {
  it('parses parenthesised (Cr)/(Dr)/(OD) markers and rejects contradictory signs', () => {
    const cr = parseIndianMoneyToPaise('12,345.67(Cr)');
    expect(cr?.signedPaise).toBe(1234567);
    expect(cr?.polarity).toBe('credit');
    expect(cr?.ambiguousSign).toBe(false);

    const crSpaced = parseIndianMoneyToPaise('1,23,456.78 (Cr)');
    expect(crSpaced?.signedPaise).toBe(12345678);
    expect(crSpaced?.polarity).toBe('credit');

    const dr = parseIndianMoneyToPaise('500.25(Dr)');
    expect(dr?.signedPaise).toBe(-50025);
    expect(dr?.polarity).toBe('debit');
    expect(dr?.ambiguousSign).toBe(false);

    const od = parseIndianMoneyToPaise('9,000.00 (OD)');
    expect(od?.signedPaise).toBe(-900000);
    expect(od?.polarity).toBe('debit');

    const lead = parseIndianMoneyToPaise('(Cr) 100.50');
    expect(lead?.signedPaise).toBe(10050);

    expect(parseIndianMoneyToPaise('-12,345.67(Cr)')?.ambiguousSign).toBe(true);
    expect(parseIndianMoneyToPaise('(12,345.67)(Cr)')?.ambiguousSign).toBe(true);
  });

  it('never parses dates, counts, or account numbers as balances or totals in header/footer meta', () => {
    const metaNoBal = extractHeaderFooterMeta([
      'Closing Balance as on 27-12-2026',
      'Opening Balance as on 01-01-2026, Account #1234567890',
    ]);
    expect(metaNoBal.closingBalancePaise).toBeNull();
    expect(metaNoBal.openingBalancePaise).toBeNull();

    const metaWithBal = extractHeaderFooterMeta([
      'Opening Balance as on 01-01-2026: 50,000.00(Cr)',
      'Closing Balance as on 27-12-2026, 48,750.50',
      'Total Debits (Count: 27): 2,500.00',
      'Total Credits (Count: 14): 1,250.50',
    ]);
    expect(metaWithBal.openingBalancePaise).toBe(5000000);
    expect(metaWithBal.closingBalancePaise).toBe(4875050);
    expect(metaWithBal.printedTotalDebitPaise).toBe(250000);
    expect(metaWithBal.printedTotalCreditPaise).toBe(125050);
  });

  it('filters trailing CSV summary/disclaimer rows into ignoredLines without breaking balances', () => {
    const csvRows: string[][] = [
      ['KOTAK MAHINDRA BANK'],
      ['IFSC', 'KKBK0009999'],
      ['Statement Period', '01-01-2026 to 27-12-2026'],
      ['Closing Balance as on 27-12-2026'],
      ['Date', 'Description', 'Chq/Ref No', 'Debit', 'Credit', 'Balance'],
      ['02-01-2026', 'Opening Deposit Synthetic', 'REF0001', '', '10,000.00', '10,000.00(Cr)'],
      ['05-01-2026', 'Office Rent Synthetic', 'REF0002', '2,500.00', '', '7,500.00(Cr)'],
      ['15-01-2026', 'Client Receipt Synthetic', 'REF0003', '', '1,250.50', '8,750.50(Cr)'],
      ['Statement Summary'],
      ['Opening Balance', '01-01-2026', '', '', '', '0.00'],
      ['Total Debits', '2,500.00'],
      ['Total Credits', '11,250.50'],
      ['Closing Balance', '27-12-2026', '', '', '', '8,750.50'],
      ['Disclaimer: Computer generated synthetic statement.'],
    ];

    const doc = buildDocumentFromSpreadsheetRows({
      allRows: csvRows,
      fileName: 'synthetic-kotak.csv',
      fileSizeBytes: 512,
      inputType: 'csv',
      contentFingerprint: 'abc123',
      loadMs: 1,
    });

    expect(doc.metadata.detectedBankId).toBe('kotak');
    expect(doc.rows).toHaveLength(3);
    expect(doc.metadata.closingBalancePaise).toBe(875050);
    expect(doc.metadata.openingBalancePaise).toBe(0);
    expect(doc.metadata.ignoredLines?.length).toBe(6);
    expect(doc.validation.gatesFailed).toEqual([]);
    expect(doc.validation.exportLocked).toBe(false);
  });

  it('locks export if an unknown post-table line contains a date or amount', () => {
    const csvRows: string[][] = [
      ['KOTAK MAHINDRA BANK'],
      ['Date', 'Description', 'Chq/Ref No', 'Debit', 'Credit', 'Balance'],
      ['02-01-2026', 'Synthetic Deposit', 'REF1', '', '5,000.00', '5,000.00'],
      ['Statement Summary'],
      ['03-01-2026', 'Late Adjustment', 'REF2', '100.00', '', '4,900.00'],
    ];

    const doc = buildDocumentFromSpreadsheetRows({
      allRows: csvRows,
      fileName: 'synthetic-summary-guard.csv',
      fileSizeBytes: 256,
      inputType: 'csv',
      contentFingerprint: 'def456',
      loadMs: 1,
    });

    expect(doc.metadata.ignoredLines?.some((l) => l.text.includes('Late Adjustment'))).toBe(true);
    expect(doc.metadata.ignoredLines?.some((l) => l.text.includes('Late Adjustment') && l.hasDateOrAmount)).toBe(true);
    expect(doc.validation.exportLocked).toBe(true);
    expect(doc.validation.lockReasons.some((r) => r.includes('ignored line'))).toBe(true);
  });
});
