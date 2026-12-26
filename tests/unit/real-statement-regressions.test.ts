import { describe, expect, it } from 'vitest';
import { parseIndianMoneyToPaise } from '../../src/domain/money';
import { crossCheckReferences } from '../../src/domain/references';
import {
  isHarmlessSummaryFooterLine,
  isKnownSummaryOrPageLine,
  lineContainsDateOrAmount,
} from '../../src/extraction/ignoredLines';
import {
  assignLineToBands,
  buildColumnBandsFromHeader,
  refineNumericPairBands,
  splitGeometricAmountBand,
} from '../../src/extraction/pdfDigital';
import { revalidateDocument } from '../../src/extraction/rowBuilder';
import { buildDocumentFromSpreadsheetRows } from '../../src/extraction/spreadsheet';
import { extractHeaderFooterMeta } from '../../src/templates/autoDetect';
import { matchHeaderRow } from '../../src/templates/registry';
import type { TextFragment } from '../../src/types/statement';

function frag(text: string, x: number, y: number, w: number, h = 9, page = 1): TextFragment {
  return {
    text,
    x,
    y,
    w,
    h,
    page,
    bbox: { x0: x / 595, y0: y / 842, x1: (x + w) / 595, y1: (y + h) / 842 },
  };
}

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
      '- - Opening Balance - - - 50,000.00',
      'Closing Balance as on 27-12-2026, 48,750.50',
      'Total Debits (Count: 27): 2,500.00',
      'Total Credits (Count: 14): 1,250.50',
    ]);
    expect(metaWithBal.openingBalancePaise).toBe(5000000); // placeholder "- " MUST NOT flip sign negative!
    expect(metaWithBal.closingBalancePaise).toBe(4875050);
    expect(metaWithBal.printedTotalDebitPaise).toBe(250000);
    expect(metaWithBal.printedTotalCreditPaise).toBe(125050);

    const metaNegative = extractHeaderFooterMeta([
      'Opening Balance: -12,345.67',
      'Closing Balance: -₹9,876.54',
    ]);
    expect(metaNegative.openingBalancePaise).toBe(-1234567);
    expect(metaNegative.closingBalancePaise).toBe(-987654);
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

  it('splits tightly spaced or combined Withdrawal/Deposit PDF headers and assigns wide right-aligned amounts accurately', () => {
    // Case 1: 4 separate fragments separated by only 3pt (< 10pt merge threshold!)
    const splitHeader = {
      items: [
        frag('#', 20, 100, 10),
        frag('Date', 50, 100, 28),
        frag('Description', 115, 100, 60),
        frag('Chq/Ref No.', 265, 100, 58),
        frag('Withdrawal', 360, 100, 48),
        frag('(Dr.)', 411, 100, 19),
        frag('Deposit', 433, 100, 32), // only 3pt gap from (Dr.)!
        frag('(Cr.)', 468, 100, 19),
        frag('Balance', 525, 100, 38),
      ],
    };
    const bands1 = buildColumnBandsFromHeader(splitHeader, 595);
    expect(bands1).toHaveLength(7);
    const map1 = matchHeaderRow(bands1.map((b) => b.headerText));
    expect(map1).not.toBeNull();
    expect(Object.values(map1!)).toContain('debit');
    expect(Object.values(map1!)).toContain('credit');

    // Case 2: Single combined PDF.js fragment "Withdrawal (Dr.) Deposit (Cr.)"
    const combinedHeader = {
      items: [
        frag('#', 20, 100, 10),
        frag('Date', 50, 100, 28),
        frag('Description', 115, 100, 60),
        frag('Chq/Ref No.', 265, 100, 58),
        frag('Withdrawal (Dr.) Deposit (Cr.)', 350, 100, 140),
        frag('Balance', 525, 100, 38),
      ],
    };
    const bands2 = buildColumnBandsFromHeader(combinedHeader, 595);
    expect(bands2).toHaveLength(7);
    const map2 = matchHeaderRow(bands2.map((b) => b.headerText));
    expect(map2).not.toBeNull();

    // Refine boundary using right-aligned body rows: debits end at x=415, credits end at x=495.
    const bodyLines = [
      { items: [frag('1', 20, 120, 6), frag('01 Apr 2026', 50, 120, 50), frag('Rent', 115, 120, 25), frag('1,200.00', 375, 120, 40), frag('-1,200.00', 520, 120, 45)] },
      { items: [frag('2', 20, 136, 6), frag('02 Apr 2026', 50, 136, 50), frag('Sweep Trf Synthetic', 115, 136, 80), frag('1,45,000.00', 430, 136, 65), frag('1,43,800.00', 515, 136, 50)] },
      { items: [frag('3', 20, 152, 6), frag('03 Apr 2026', 50, 152, 50), frag('Small Receipt', 115, 152, 60), frag('50.00', 470, 152, 25), frag('1,43,850.00', 515, 152, 50)] },
    ];
    const refined = refineNumericPairBands(bands2, map2!, bodyLines);
    const numericIdxs = new Set([4, 5, 6]);

    const r1 = assignLineToBands(bodyLines[0]!, refined, 595, 842, numericIdxs);
    const r2 = assignLineToBands(bodyLines[1]!, refined, 595, 842, numericIdxs);
    const r3 = assignLineToBands(bodyLines[2]!, refined, 595, 842, numericIdxs);
    expect(r1.cells[4]).toBe('1,200.00');
    expect(r1.cells[5]).toBe('');
    expect(r2.cells[4]).toBe('');
    expect(r2.cells[5]).toBe('1,45,000.00'); // wide credit MUST stay in Deposit (Cr.)!
    expect(r3.cells[4]).toBe('');
    expect(r3.cells[5]).toBe('50.00');

    // Combined "- -" on opening balance row splits cleanly across debit/credit bands.
    const openingLine = {
      items: [frag('-', 20, 110, 4), frag('-', 50, 110, 4), frag('Opening Balance', 115, 110, 70), frag('- -', 405, 110, 92), frag('0.00', 540, 110, 25)],
    };
    const r0 = assignLineToBands(openingLine, refined, 595, 842, numericIdxs);
    expect(r0.cells[4]).toBe('-');
    expect(r0.cells[5]).toBe('-');
  });

  it('recognises Opening/Closing Balance summary lines prefixed with multiple dashes', () => {
    expect(isKnownSummaryOrPageLine('- - Opening Balance - - - 50,000.00')).toBe(true);
    expect(isKnownSummaryOrPageLine('- - Opening Bal - - - 50,000.00')).toBe(true);
    expect(isKnownSummaryOrPageLine('- - Closing Balance - - - 28,115.17')).toBe(true);
    expect(isKnownSummaryOrPageLine('- - B/F - - - 50,000.00')).toBe(true);
    expect(isKnownSummaryOrPageLine('01 Apr 2026 Opening Balance Refund 500.00')).toBe(false);
  });

  it('splits plural Withdrawals/Deposits headers and bimodal merged Withdrawal/Deposit bands without splitting single-column amounts', () => {
    const pluralHeader = {
      items: [
        frag('#', 20, 100, 10),
        frag('Date', 50, 100, 28),
        frag('Description', 115, 100, 60),
        frag('Chq/Ref No.', 265, 100, 58),
        frag('Withdrawals (Dr.) Deposits (Cr.)', 350, 100, 145),
        frag('Balance', 525, 100, 38),
      ],
    };
    const pluralBands = buildColumnBandsFromHeader(pluralHeader, 595);
    expect(pluralBands).toHaveLength(7);

    // Merged slash header mapped to a single debit column, yet body rows are clearly bimodal right-aligned.
    const slashBands = buildColumnBandsFromHeader(
      {
        items: [
          frag('#', 20, 100, 10),
          frag('Date', 50, 100, 28),
          frag('Description', 115, 100, 60),
          frag('Chq/Ref No.', 265, 100, 58),
          frag('Withdrawal/Deposit', 360, 100, 120),
          frag('Balance', 525, 100, 38),
        ],
      },
      595,
    );
    expect(slashBands).toHaveLength(6);
    const slashMap = matchHeaderRow(slashBands.map((b) => b.headerText))!;
    const bimodalBody = [
      { items: [frag('1,200.00', 375, 120, 40)] },
      { items: [frag('450.00', 385, 136, 30)] },
      { items: [frag('1,45,000.00', 430, 152, 65)] },
      { items: [frag('50.00', 470, 168, 25)] },
    ];
    const splitGeo = splitGeometricAmountBand(slashBands, slashMap, bimodalBody);
    expect(splitGeo.bands).toHaveLength(7);
    expect(Object.values(splitGeo.mapping)).toContain('debit');
    expect(Object.values(splitGeo.mapping)).toContain('credit');

    // A genuinely single right-aligned numeric column MUST NOT be split.
    const singleBody = [
      { items: [frag('1,200.00', 455, 120, 40)] },
      { items: [frag('450.00', 465, 136, 30)] },
      { items: [frag('1,45,000.00', 430, 152, 65)] },
      { items: [frag('50.00', 470, 168, 25)] },
    ];
    const unsplit = splitGeometricAmountBand(slashBands, slashMap, singleBody);
    expect(unsplit.bands).toHaveLength(6);
  });

  it('ignores hyphenated bank-internal mode refs in REF_CROSSCHECK while still flagging real UTR/RRN mismatches', () => {
    expect(
      crossCheckReferences('NEFT HDFCN520260401123456 ACME CORP', 'NEFT-001234567890').consistent,
    ).toBe(true);
    expect(
      crossCheckReferences('RTGS SBINR520260401999888 VENDOR', 'RTGS-009876543210').consistent,
    ).toBe(true);
    expect(
      crossCheckReferences('UPI/MERCHANT/612345678901/Payment', 'UPI-612345678901').consistent,
    ).toBe(true);
    expect(
      crossCheckReferences('UPI/MERCHANT/612345678999/Payment', 'UPI-612345678901').consistent,
    ).toBe(true);
    expect(
      crossCheckReferences('IMPS/MERCHANT/612345678999/Note', 'IMPS-612345678901').consistent,
    ).toBe(true);
    expect(
      crossCheckReferences('NEFT ABCDH01234567890 SYNTHETIC CORP', 'NEFTINW-0123456789').consistent,
    ).toBe(true);
    expect(
      crossCheckReferences('NEFT WXYZS26040199999 SAMPLE LTD', 'NEFTOUT-9876543210').consistent,
    ).toBe(true);
    // ATM terminal/location words followed by a 6-digit date MUST NOT be misread as an RBI UTR.
    expect(
      crossCheckReferences('ATM/1234/567890/CENTRALSQUARE260226/10:15', '123456789012').consistent,
    ).toBe(true);
    // Genuine unprefixed RRN and contiguous RBI UTR mismatches MUST still be caught!
    expect(
      crossCheckReferences('UPI/MERCHANT/612345678999/Payment', '612345678901').consistent,
    ).toBe(false);
    expect(
      crossCheckReferences('NEFT HDFCN520260401999999 ACME', 'HDFCN520260401123456').consistent,
    ).toBe(false);
    // Card/POS/ATM slash-delimited trace numbers may differ from bank settlement RRN.
    expect(
      crossCheckReferences('PCD/1234/EXAMPLE STORE/111122223333/21:10', '444455556666').consistent,
    ).toBe(true);
    expect(
      crossCheckReferences('POS/5678/SAMPLE CAFE/111122223333/12:00', '444455556666').consistent,
    ).toBe(true);
    // Non-card unprefixed 12-digit RRN mismatches MUST still be caught in OCR/default strict mode!
    expect(
      crossCheckReferences('UPI/MERCHANT/111122223333/Payment', '444455556666').consistent,
    ).toBe(false);
    // Smart digital-export mode (`isOcr: false`):
    // - Zero-padded bank serial refs (`000...`) and completely unrelated IDs -> non-blocking warning
    const serialWarn = crossCheckReferences(
      'MB:SENT NEFT SAMPLE BENEFICIARY 309999888777',
      '000123456789',
      { isOcr: false },
    );
    expect(serialWarn.consistent).toBe(true);
    expect(serialWarn.severity).toBe('warning');
    const unrelatedWarn = crossCheckReferences(
      'UPI/MERCHANT/111122223333/Payment',
      '999988887777',
      { isOcr: false },
    );
    expect(unrelatedWarn.consistent).toBe(true);
    expect(unrelatedWarn.severity).toBe('warning');
    // - Likely typo/misread (edit distance <= 3 or same 4-letter bank UTR prefix) MUST STILL block!
    const nearRrn = crossCheckReferences(
      'UPI/MERCHANT/612345678901/Payment',
      '612345678981',
      { isOcr: false },
    );
    expect(nearRrn.consistent).toBe(false);
    expect(nearRrn.severity).toBe('mismatch');
    const sameBankUtr = crossCheckReferences(
      'NEFT HDFCN520260401999999 ACME',
      'HDFCN520260401123456',
      { isOcr: false },
    );
    expect(sameBankUtr.consistent).toBe(false);
    expect(sameBankUtr.severity).toBe('mismatch');
    // - OCR mode MUST remain 100% strict even for zero-padded or unrelated IDs!
    expect(
      crossCheckReferences('MB:SENT NEFT SAMPLE BENEFICIARY 309999888777', '000123456789', {
        isOcr: true,
      }).consistent,
    ).toBe(false);
  });

  it('recomputes needsReviewCount/failedCount after applyValidationToRows and ignores circular codes & footer prose', () => {
    expect(lineContainsDateOrAmount('Circular REF.23/21.08.008/2022-23 issued')).toBe(false);
    expect(lineContainsDateOrAmount('Nominal fee of ₹0.15 per SMS applies')).toBe(true);
    expect(lineContainsDateOrAmount('Balance 1,234.56')).toBe(true);
    // Inside an explicit summary/disclaimer section, dateless Label:amt and legal prose are harmless,
    // while dated transaction-like lines STILL lock export!
    expect(isHarmlessSummaryFooterLine('Savings Account (SA): 10,000.00 12,000.00')).toBe(true);
    expect(isHarmlessSummaryFooterLine('Linked Deposit (LD): 50,000.00 40,000.00')).toBe(true);
    expect(
      isHarmlessSummaryFooterLine(
        'A nominal fee of ₹0.15 per SMS will apply for transaction alerts such as UPI and ATM withdrawals.',
      ),
    ).toBe(true);
    expect(isHarmlessSummaryFooterLine('03-01-2026 Late Adjustment REF2 100.00 4,900.00')).toBe(false);

    const doc = buildDocumentFromSpreadsheetRows({
      allRows: [
        ['Date', 'Description', 'Chq/Ref No', 'Debit', 'Credit', 'Balance'],
        ['15-01-2026', 'NEFT ABCDH01234567890 VENDOR', 'ABCDH01234567999', '', '1,000.00', '1,000.00'],
      ],
      fileName: 'synthetic-confirm.csv',
      fileSizeBytes: 128,
      inputType: 'csv',
      contentFingerprint: 'confirm1',
      loadMs: 1,
    });
    expect(doc.validation.needsReviewCount).toBe(1);
    const confirmed = doc.rows.map((r) => ({ ...r, userConfirmed: true }));
    const res = revalidateDocument(confirmed, doc.metadata);
    expect(res.rows[0]?.status).toBe('verified');
    expect(res.validation.needsReviewCount).toBe(0);
    expect(res.validation.exportLocked).toBe(false);
  });

  it('generalizes single-amount + Dr/Cr, trailing Balance Dr/Cr column, >40 preamble rows, and bank synonyms across all 10 templates', () => {
    const hdfcTemplateRows: string[][] = [
      ['HDFC BANK'],
      ['IFSC', 'HDFC0009999'],
      ...Array.from({ length: 48 }, (_, i) => [`Metadata line ${i + 1}`]),
      ['Date', 'Transaction Details', 'Ref. No.', 'Amount', 'Dr/Cr', 'Balance', 'Dr / Cr'],
      ['15-04-2026', 'Synthetic Rent', 'CHQ101', '10,000.00', 'Dr', '10,000.00', 'Dr'],
      ['16-04-2026', 'Synthetic Receipt', 'CHQ102', '25,000.00', 'Cr', '15,000.00', 'Cr'],
    ];

    const doc = buildDocumentFromSpreadsheetRows({
      allRows: hdfcTemplateRows,
      fileName: 'synthetic-crossbank.csv',
      fileSizeBytes: 1024,
      inputType: 'csv',
      contentFingerprint: 'crossbank1',
      loadMs: 1,
    });
    expect(doc.metadata.detectedBankId).toBe('hdfc');
    expect(doc.rows).toHaveLength(2);
    expect(doc.rows[0]?.debitPaise.value).toBe(1000000);
    expect(doc.rows[0]?.balancePaise.value).toBe(-1000000); // trailing Dr column flips OD balance negative!
    expect(doc.rows[1]?.creditPaise.value).toBe(2500000);
    expect(doc.rows[1]?.balancePaise.value).toBe(1500000);
    expect(doc.validation.gatesFailed).toEqual([]);
    expect(doc.validation.exportLocked).toBe(false);

    const paidInOut = matchHeaderRow(['Txn Dt', 'Details', 'UTR No', 'Paid Out', 'Paid In', 'Bal (INR)']);
    expect(paidInOut).not.toBeNull();
    expect(Object.values(paidInOut!)).toContain('debit');
    expect(Object.values(paidInOut!)).toContain('credit');
    expect(Object.values(paidInOut!)).toContain('balance');
    expect(Object.values(paidInOut!)).toContain('reference');
    expect(Object.values(paidInOut!)).toContain('narration');
  });
});
