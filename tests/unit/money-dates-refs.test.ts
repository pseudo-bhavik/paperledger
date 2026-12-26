import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  crossesFinancialYear,
  excelSerialToIso,
  parseStatementDate,
  resolveFileDateFormat,
} from '../../src/domain/dates';
import {
  asPaise,
  formatPaiseINR,
  parseIndianMoneyToPaise,
} from '../../src/domain/money';
import {
  crossCheckReferences,
  extractReferences,
  maskAccountNumber,
} from '../../src/domain/references';

describe('Money parsing & Indian grouping (integer paise)', () => {
  it('parses Indian grouping, symbols, Dr/Cr, OD, parens, and unicode minus', () => {
    expect(parseIndianMoneyToPaise('₹ 12,34,567.89')?.signedPaise).toBe(123456789);
    expect(parseIndianMoneyToPaise('Rs. 1,000.5')?.signedPaise).toBe(100050);
    expect(parseIndianMoneyToPaise('1,234.50 Cr')?.polarity).toBe('credit');
    expect(parseIndianMoneyToPaise('1,234.50 Dr')?.signedPaise).toBe(-123450);
    expect(parseIndianMoneyToPaise('500.00 OD')?.signedPaise).toBe(-50000);
    expect(parseIndianMoneyToPaise('(2,500.75)')?.signedPaise).toBe(-250075);
    expect(parseIndianMoneyToPaise('−450.25')?.signedPaise).toBe(-45025);
    expect(parseIndianMoneyToPaise('450.25-')?.signedPaise).toBe(-45025);
    expect(parseIndianMoneyToPaise('0.00')?.isZero).toBe(true);
    expect(parseIndianMoneyToPaise('—')).toBeNull();
  });

  it('flags contradictory signs and rejects sub-paise fractions instead of guessing', () => {
    expect(parseIndianMoneyToPaise('-500.00 Cr')?.ambiguousSign).toBe(true);
    expect(parseIndianMoneyToPaise('(500) Cr')?.ambiguousSign).toBe(true);
    expect(parseIndianMoneyToPaise('100.505')).toBeNull();
    expect(parseIndianMoneyToPaise('100.500')?.signedPaise).toBe(10050);
    expect(parseIndianMoneyToPaise('12.34.56')).toBeNull();
    expect(parseIndianMoneyToPaise('abc')).toBeNull();
  });

  it('formats Indian grouping exactly and round-trips via property test', () => {
    expect(formatPaiseINR(asPaise(123456789))).toBe('12,34,567.89');
    expect(formatPaiseINR(asPaise(-50000))).toBe('-500.00');
    expect(formatPaiseINR(asPaise(5))).toBe('0.05');

    fc.assert(
      fc.property(fc.integer({ min: -1_000_000_000_00, max: 1_000_000_000_00 }), (n) => {
        const formatted = formatPaiseINR(asPaise(n));
        const parsed = parseIndianMoneyToPaise(formatted);
        expect(parsed).not.toBeNull();
        expect(parsed?.signedPaise).toBe(n);
        expect(parsed?.ambiguousSign).toBe(false);
      }),
    );
  });

  it('never crashes or returns non-integers on arbitrary fuzz strings', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const parsed = parseIndianMoneyToPaise(raw);
        if (parsed !== null) {
          expect(Number.isSafeInteger(parsed.signedPaise)).toBe(true);
          expect(Number.isSafeInteger(parsed.magnitudePaise)).toBe(true);
        }
      }),
    );
  });
});

describe('Date parsing & ambiguity rule', () => {
  it('parses dd/mm/yy, dd-MMM-yyyy, ISO, and Excel serial dates', () => {
    expect(parseStatementDate('05/04/26', 'dd/mm').isoDate).toBe('2026-04-05');
    expect(parseStatementDate('14-Apr-2026').isoDate).toBe('2026-04-14');
    expect(parseStatementDate('2026-04-14').isoDate).toBe('2026-04-14');
    // Excel serial 46126 => 2026-04-14
    expect(excelSerialToIso(46126)).toBe('2026-04-14');
    expect(crossesFinancialYear('2026-03-31', '2026-04-01')).toBe(true);
    expect(crossesFinancialYear('2026-04-01', '2026-05-01')).toBe(false);
  });

  it('resolves dd/mm from row >12 or period bounds, else flags ambiguity once per file', () => {
    const resolvedByRow = resolveFileDateFormat(['01/04/2026', '15/04/2026'], null, null);
    expect(resolvedByRow.preference).toBe('dd/mm');
    expect(resolvedByRow.ambiguityPending).toBe(false);

    const resolvedByPeriod = resolveFileDateFormat(
      ['02/04/2026', '08/04/2026'],
      '2026-04-01',
      '2026-04-30',
    );
    expect(resolvedByPeriod.preference).toBe('dd/mm');
    expect(resolvedByPeriod.ambiguityPending).toBe(false);

    const ambiguous = resolveFileDateFormat(['02/04/2026', '08/04/2026'], null, null);
    expect(ambiguous.ambiguityPending).toBe(true);
  });
});

describe('References & masking', () => {
  it('extracts IFSC, UPI ID, UTR, cheque numbers, and detects ref mismatches', () => {
    const refs = extractReferences('NEFT HDFC0001234 HDFCN260910000123456 foo@okhdfc chq 452109');
    expect(refs.ifscs).toEqual(['HDFC0001234']);
    expect(refs.upiIds).toEqual(['foo@okhdfc']);
    expect(refs.cheques).toEqual(['452109']);
    expect(refs.utrs).toContain('HDFCN260910000123456');

    expect(crossCheckReferences('UPI/432198765432/Vendor', '432198765432').consistent).toBe(true);
    expect(crossCheckReferences('UPI/432198765432/Vendor', '999988887777').consistent).toBe(false);
    expect(maskAccountNumber('50100012345678')).toBe('XXXXXXXXXX5678');
  });
});
