import fs from 'node:fs';
import path from 'node:path';
import * as fc from 'fast-check';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import { asPaise, parseIndianMoneyToPaise, ZERO_PAISE } from '../../src/domain/money';
import { guardSpreadsheetFormula } from '../../src/export/otherFormats';
import { runExportPreflight } from '../../src/export/preflight';
import { TALLY_EXPORT_PROFILE_LIST } from '../../src/export/tallyProfiles';
import {
  buildSampleThreeVouchers,
  buildVoucherPlans,
  encodeXmlBytes,
  escapeXml,
  formatPaiseForXml,
  generateMastersXml,
  generateVouchersXml,
  splitVouchers,
  type TallyExportOptions,
} from '../../src/export/tallyXml';
import { verifyXmlRoundTrip, type ParsedXmlVoucher } from '../../src/export/xmlRoundTrip';
import type { StatementRow, VoucherType } from '../../src/types/statement';

function parseWithFastXml(xml: string): ParsedXmlVoucher[] {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) {
    throw new Error(`Invalid XML: ${JSON.stringify(valid)}`);
  }
  const parser = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: true,
    isArray: (name) => name === 'VOUCHER' || name === 'TALLYMESSAGE' || name === 'ALLLEDGERENTRIES.LIST',
  });
  const doc = parser.parse(xml) as {
    ENVELOPE: {
      BODY: {
        IMPORTDATA: {
          REQUESTDATA: {
            TALLYMESSAGE?: { VOUCHER?: { DATE: string; VOUCHERTYPENAME: string; 'ALLLEDGERENTRIES.LIST': { LEDGERNAME: string; ISDEEMEDPOSITIVE: string; AMOUNT: string }[] }[] }[];
          };
        };
      };
    };
  };
  const msgs = doc.ENVELOPE.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE ?? [];
  const vouchers: ParsedXmlVoucher[] = [];
  for (const m of msgs) {
    for (const v of m.VOUCHER ?? []) {
      vouchers.push({
        date: v.DATE,
        voucherType: v.VOUCHERTYPENAME,
        entries: (v['ALLLEDGERENTRIES.LIST'] ?? []).map((e) => {
          const pm = parseIndianMoneyToPaise(e.AMOUNT);
          if (!pm) throw new Error(`Invalid amount ${e.AMOUNT}`);
          return {
            ledgerName: e.LEDGERNAME,
            isDeemedPositive: e.ISDEEMEDPOSITIVE,
            amountPaise: pm.signedPaise,
          };
        }),
      });
    }
  }
  return vouchers;
}

function makeRow(
  idx: number,
  dateIso: string,
  narration: string,
  ref: string,
  dr: number,
  cr: number,
  voucherType: VoucherType,
  ledger: string,
): StatementRow {
  return {
    id: `r-${idx}`,
    rowIndex: idx,
    page: 1,
    rowBBox: null,
    date: { value: dateIso, rawText: dateIso, confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    valueDate: { value: null, rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    narration: { value: narration, rawText: narration, confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    reference: { value: ref, rawText: ref, confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    debitPaise: { value: dr > 0 ? asPaise(dr) : null, rawText: dr > 0 ? String(dr) : '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    creditPaise: { value: cr > 0 ? asPaise(cr) : null, rawText: cr > 0 ? String(cr) : '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    balancePaise: { value: ZERO_PAISE, rawText: '0.00', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    voucherType,
    ledger,
    status: 'verified',
    userConfirmed: true,
    isFlagged: false,
    flagReason: '',
    auditTrail: [],
  };
}

const BASE_OPTS: TallyExportOptions = {
  profileId: 'tallyprime_current',
  companyName: 'Acme & Co',
  bankLedgerName: 'HDFC Bank',
  encoding: 'utf-8',
  voucherTypeOverride: 'auto',
  numberingMode: 'auto',
  voucherNumberPrefix: 'BNK/',
  narrationTemplate: '{narration}',
  includeRefInNarration: true,
  includeBankAllocations: false,
  defaultLedgerGroup: 'Indirect Expenses',
  bankLedgerGroup: 'Bank Accounts',
};

describe('Tally XML generator & profiles', () => {
  it('generates exact ENVELOPE structure, Debit=Yes/negative, Credit=No/positive, net-zero vouchers across all 5 profiles', () => {
    const rows = [
      makeRow(0, '2026-04-02', 'NEFT <Rent> "April"', '400000001122', 2500000, 0, 'Payment', 'Office Rent'),
      makeRow(1, '2026-04-03', 'UPI Receipt ₹5,000\u0007\u0000', '400000002233', 0, 500000, 'Receipt', 'Acme Customer'),
      makeRow(2, '2026-04-04', 'ATM Cash Withdrawal', '400000003344', 1000000, 0, 'Contra', 'Cash'),
      makeRow(3, '2026-04-05', 'Adjustment Entry', '400000004455', 0, 25000, 'Journal', 'Suspense'),
    ];

    for (const profile of TALLY_EXPORT_PROFILE_LIST) {
      expect(profile.realImportVerified).toBe(false);
      const opts: TallyExportOptions = {
        ...BASE_OPTS,
        profileId: profile.id,
        encoding: profile.defaultEncoding,
        includeBankAllocations: profile.supportsBankAllocations,
      };
      const plan = buildVoucherPlans(rows, opts);
      const xml = generateVouchersXml(plan.vouchers, opts);

      expect(xml).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>');
      expect(xml).toContain('<REPORTNAME>Vouchers</REPORTNAME>');
      expect(xml).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F]/);

      if (profile.asciiOnly) {
        // Legacy profile must emit strictly printable ASCII + newlines/tabs.
        expect(/^[\x09\x0A\x0D\x20-\x7E]*$/.test(xml)).toBe(true);
        expect(xml).not.toContain('<GUID>');
        expect(xml).not.toContain('REMOTEID=');
        expect(xml).not.toContain('BANKALLOCATIONS.LIST');
      }
      if (profile.supportsBankAllocations) {
        expect(xml).toContain('<BANKALLOCATIONS.LIST>');
        expect(xml).toContain('<PAYMENTMODE>Transacted</PAYMENTMODE>');
      }

      // Independent round-trip parse & exact paisa/sign verification!
      const rt = verifyXmlRoundTrip(
        xml,
        plan.vouchers,
        plan.totalDebitPaise,
        plan.totalCreditPaise,
        parseWithFastXml,
      );
      expect(rt.passed, `Round-trip failed for ${profile.id}: ${rt.mismatches.join('; ')}`).toBe(true);

      // Verify Masters XML well-formedness & structure
      const mXml = generateMastersXml(plan.masters, opts);
      expect(XMLValidator.validate(mXml)).toBe(true);
      expect(mXml).toContain('<REPORTNAME>All Masters</REPORTNAME>');
      expect(mXml).toContain('<PARENT>Bank Accounts</PARENT>');
      expect(mXml).toContain('<PARENT>Suspense A/c</PARENT>');
    }
  });

  it('blocks download on mutated XML (altered amount, flipped sign, dropped voucher, malformed XML)', () => {
    const rows = [
      makeRow(0, '2026-04-02', 'Rent', '111111111111', 2500000, 0, 'Payment', 'Office Rent'),
      makeRow(1, '2026-04-03', 'Sales', '222222222222', 0, 500000, 'Receipt', 'Customer A'),
    ];
    const plan = buildVoucherPlans(rows, BASE_OPTS);
    const xml = generateVouchersXml(plan.vouchers, BASE_OPTS);

    expect(
      verifyXmlRoundTrip(
        xml.replace('-25000.00', '-25000.01'),
        plan.vouchers,
        plan.totalDebitPaise,
        plan.totalCreditPaise,
        parseWithFastXml,
      ).passed,
    ).toBe(false);

    expect(
      verifyXmlRoundTrip(
        xml.replace('<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>', '<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>'),
        plan.vouchers,
        plan.totalDebitPaise,
        plan.totalCreditPaise,
        parseWithFastXml,
      ).passed,
    ).toBe(false);

    expect(
      verifyXmlRoundTrip(
        xml.replace('</VOUCHER>', ''),
        plan.vouchers,
        plan.totalDebitPaise,
        plan.totalCreditPaise,
        parseWithFastXml,
      ).status,
    ).toBe('failed_parse');
  });

  it('encodes UTF-8 without BOM and UTF-16 LE with FF FE BOM', () => {
    const xml = '<?xml version="1.0" encoding="UTF-16"?><ENVELOPE/>';
    const utf16 = encodeXmlBytes(xml, 'utf-16le');
    expect(utf16[0]).toBe(0xff);
    expect(utf16[1]).toBe(0xfe);
    expect(utf16.byteLength).toBe(2 + xml.length * 2);

    const utf8 = encodeXmlBytes('<ENVELOPE/>', 'utf-8');
    expect(utf8[0]).toBe(0x3c); // '<'
  });

  it('produces 3-voucher sample and splits by month/size accurately', () => {
    const rows = [
      makeRow(0, '2026-04-01', 'A', '1', 100, 0, 'Payment', 'Exp'),
      makeRow(1, '2026-04-02', 'B', '2', 200, 0, 'Payment', 'Exp'),
      makeRow(2, '2026-05-01', 'C', '3', 300, 0, 'Payment', 'Exp'),
      makeRow(3, '2026-05-02', 'D', '4', 400, 0, 'Payment', 'Exp'),
    ];
    const plan = buildVoucherPlans(rows, BASE_OPTS);
    expect(buildSampleThreeVouchers(plan.vouchers, BASE_OPTS).vouchers.length).toBe(3);
    expect(splitVouchers(plan.vouchers, 'by_month').map((c) => c.label)).toEqual(['2026-04', '2026-05']);
    expect(splitVouchers(plan.vouchers, 'by_size', 2).length).toBe(2);
  });

  it('property-fuzzes XML escaping, control-char stripping, and round-trip net-zero sums', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 60 }),
        fc.string({ maxLength: 30 }).filter((s) => s.replace(/[^A-Za-z0-9]/g, '').length > 0),
        fc.integer({ min: 1, max: 500_000_000 }),
        fc.boolean(),
        (narr, ledgerRaw, amt, isDebit) => {
          const row = makeRow(
            0,
            '2026-04-01',
            narr,
            'REF123',
            isDebit ? amt : 0,
            isDebit ? 0 : amt,
            isDebit ? 'Payment' : 'Receipt',
            `L_${ledgerRaw}`,
          );
          const plan = buildVoucherPlans([row], BASE_OPTS);
          const xml = generateVouchersXml(plan.vouchers, BASE_OPTS);
          const rt = verifyXmlRoundTrip(
            xml,
            plan.vouchers,
            plan.totalDebitPaise,
            plan.totalCreditPaise,
            parseWithFastXml,
          );
          expect(rt.passed).toBe(true);
          expect(formatPaiseForXml(asPaise(amt))).not.toContain(',');
          expect(escapeXml('<a&b>"\'')).toBe('&lt;a&amp;b&gt;&quot;&apos;');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('runs pre-flight checks (missing ledger, out-of-period, Suspense, re-import duplicate, edu-mode date)', () => {
    const rows = [
      makeRow(0, '2026-04-15', 'X', '1', 1000, 0, 'Payment', 'Missing Vendor'),
      makeRow(1, '2026-04-01', 'Y', '2', 0, 2000, 'Receipt', 'Suspense'),
    ];
    const plan = buildVoucherPlans(rows, BASE_OPTS);
    const pf = runExportPreflight({
      vouchers: plan.vouchers,
      knownMasterNames: ['HDFC Bank', 'Suspense'],
      periodStart: '2026-04-01',
      periodEnd: '2026-04-10',
      previouslyExportedIds: new Set([plan.vouchers[1]!.stableId]),
    });
    expect(pf.blocking).toBe(true);
    expect(pf.missingLedgers).toEqual(['Missing Vendor']);
    expect(pf.suspenseCount).toBe(1);
    expect(pf.previouslyExportedCount).toBe(1);
    expect(pf.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(['MISSING_LEDGER', 'OUT_OF_PERIOD', 'SUSPENSE_COUNT', 'REIMPORT_DUPLICATE', 'EDU_MODE_DATE', 'DUPLICATE_WARNING']),
    );
  });

  it('matches hand-verified golden XML files for TallyPrime and Legacy 7.2/8.1', () => {
    const rows = [
      makeRow(0, '2026-04-02', 'NEFT <Rent> "April"', '400000001122', 2500000, 0, 'Payment', 'Office Rent'),
    ];
    const normIds = (s: string) =>
      s.replace(/\r\n/g, '\n').replace(/PL-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'PL-ID');

    const primePlan = buildVoucherPlans(rows, BASE_OPTS);
    const primeXml = generateVouchersXml(primePlan.vouchers, BASE_OPTS);
    const primeGolden = fs.readFileSync(path.resolve('tests/golden/tallyprime_current.xml'), 'utf8');
    expect(normIds(primeXml)).toBe(normIds(primeGolden));

    const legacyOpts: TallyExportOptions = { ...BASE_OPTS, profileId: 'tally_legacy_72_81', encoding: 'utf-8' };
    const legacyPlan = buildVoucherPlans(rows, legacyOpts);
    const legacyXml = generateVouchersXml(legacyPlan.vouchers, legacyOpts);
    const legacyGolden = fs.readFileSync(path.resolve('tests/golden/tally_legacy_72_81.xml'), 'utf8');
    expect(legacyXml.replace(/\r\n/g, '\n')).toBe(legacyGolden.replace(/\r\n/g, '\n'));
  });

  it('guards CSV/Excel exports against formula injection', () => {
    expect(guardSpreadsheetFormula('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(guardSpreadsheetFormula('+CMD|calc')).toBe("'+CMD|calc");
    expect(guardSpreadsheetFormula('@evil')).toBe("'@evil");
    expect(guardSpreadsheetFormula('Normal Narration')).toBe('Normal Narration');
  });
});
