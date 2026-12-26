import { describe, expect, it } from 'vitest';
import { asPaise, ZERO_PAISE } from '../../src/domain/money';
import { reconcileStatementWithTally, type TallyExportedEntry } from '../../src/domain/reconciliation';
import { detectContraPairs } from '../../src/ledger/contraPairing';
import {
  applyLedgerRulesToRows,
  countSuspenseRows,
  createLearnedRule,
  detectPaymentModeHint,
  exportRulesJson,
  importRulesJson,
  validateSafeRegex,
} from '../../src/ledger/rulesEngine';
import type { LedgerRuleRecord } from '../../src/storage/db';
import type { StatementDocument, StatementRow } from '../../src/types/statement';

function mkRow(
  id: string,
  dateIso: string,
  narration: string,
  ref: string,
  dr: number,
  cr: number,
  ledger = 'Suspense',
): StatementRow {
  return {
    id,
    rowIndex: 0,
    page: 1,
    rowBBox: null,
    date: { value: dateIso, rawText: dateIso, confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    valueDate: { value: null, rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    narration: { value: narration, rawText: narration, confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    reference: { value: ref, rawText: ref, confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    debitPaise: { value: dr > 0 ? asPaise(dr) : null, rawText: dr > 0 ? String(dr) : '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    creditPaise: { value: cr > 0 ? asPaise(cr) : null, rawText: cr > 0 ? String(cr) : '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    balancePaise: { value: ZERO_PAISE, rawText: '0.00', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
    voucherType: cr > 0 ? 'Receipt' : 'Payment',
    ledger,
    status: 'verified',
    userConfirmed: true,
    isFlagged: false,
    flagReason: '',
    auditTrail: [],
  };
}

describe('Ledger rules engine', () => {
  it('detects payment modes as hints and blocks unsafe ReDoS regexes', () => {
    expect(detectPaymentModeHint('UPI/4321/SWIGGY')).toBe('UPI');
    expect(detectPaymentModeHint('NEFT ACME TRADERS')).toBe('NEFT');
    expect(detectPaymentModeHint('SMS CHARGES Q1')).toBe('BANK_CHARGES');
    expect(detectPaymentModeHint('GST PAYMENT CHALLAN')).toBe('GST');
    expect(detectPaymentModeHint('SALARY CREDIT')).toBe('SALARY');

    expect(validateSafeRegex('(a+)+$').safe).toBe(false);
    expect(validateSafeRegex('(.*)*').safe).toBe(false);
    expect(validateSafeRegex('UPI\\s+SWIGGY').safe).toBe(true);
  });

  it('applies rules by priority, direction, amount range; keeps unmatched as Suspense; round-trips JSON', () => {
    const rules: LedgerRuleRecord[] = [
      {
        id: '1',
        profileId: 'p1',
        pattern: 'UPI',
        isRegex: false,
        direction: 'debit',
        minPaise: null,
        maxPaise: null,
        ledgerName: 'General UPI',
        voucherType: 'Payment',
        priority: 10,
        source: 'manual',
        createdAt: '2026-04-01T00:00:00Z',
      },
      createLearnedRule({
        profileId: 'p1',
        narration: 'UPI/432198765432/SWIGGY',
        ledgerName: 'Staff Meals',
        voucherType: 'Payment',
        direction: 'debit',
      }),
    ];
    const rows = [
      mkRow('a', '2026-04-01', 'UPI/432198765432/SWIGGY', '432198765432', 50000, 0),
      mkRow('b', '2026-04-02', 'UNKNOWN VENDOR', '999', 10000, 0),
    ];
    const applied = applyLedgerRulesToRows(rows, rules);
    // Learned counterparty rule beats generic payment mode hint!
    expect(applied.rows[0]!.ledger).toBe('Staff Meals');
    expect(applied.rows[1]!.ledger).toBe('Suspense');
    expect(countSuspenseRows(applied.rows)).toBe(1);

    const exported = exportRulesJson(rules);
    const reimported = importRulesJson(exported, 'p2');
    expect(reimported.length).toBe(2);
    expect(reimported.every((r) => r.profileId === 'p2')).toBe(true);
  });
});

describe('Contra own-account pairing', () => {
  it('pairs exact opposite-signed transfers across two bank statements within 2 days', () => {
    const baseMeta = {
      fileSizeBytes: 100,
      inputType: 'csv' as const,
      extractionMode: 'spreadsheet' as const,
      passwordProtected: false,
      pageCount: 1,
      pageNumbersSeen: [1],
      declaredPageTotal: 1,
      pagesNeedingOcr: [],
      detectedBankId: 'hdfc' as const,
      templateId: 'hdfc_v1',
      maskedAccountNo: null,
      ifsc: null,
      periodStart: '2026-04-01',
      periodEnd: '2026-04-30',
      openingBalancePaise: ZERO_PAISE,
      closingBalancePaise: ZERO_PAISE,
      printedTotalDebitPaise: null,
      printedTotalCreditPaise: null,
      printedTxnCount: null,
      detectedOrder: 'oldest_first' as const,
      hasBalanceColumn: true,
      dateFormatUsed: 'dd/mm' as const,
      dateAmbiguityPending: false,
      manualMappingRequired: false,
      rawGridForMapping: null,
      errorCodes: [],
      timingsMs: { load: 0, parse: 0, validate: 0 },
    };

    const docA = {
      id: 'docA',
      reportId: 'rA',
      metadata: { ...baseMeta, fileName: 'hdfc.csv', contentFingerprint: 'fpA' },
      rows: [mkRow('out1', '2026-04-05', 'NEFT SELF TRANSFER', 'NEFT12345678', 5000000, 0)],
      validation: {} as StatementDocument['validation'],
      sourcePdfBytes: null,
      sourcePageDimensions: [],
      createdAt: '',
    };
    const docB = {
      id: 'docB',
      reportId: 'rB',
      metadata: { ...baseMeta, fileName: 'sbi.csv', contentFingerprint: 'fpB' },
      rows: [mkRow('in1', '2026-04-06', 'NEFT CR OWN HDFC', 'NEFT12345678', 0, 5000000)],
      validation: {} as StatementDocument['validation'],
      sourcePdfBytes: null,
      sourcePageDimensions: [],
      createdAt: '',
    };

    const pairs = detectContraPairs([docA, docB]);
    expect(pairs.length).toBe(1);
    expect(pairs[0]?.confidence).toBe('high');
    expect(pairs[0]?.amountPaise).toBe(5000000);
  });
});

describe('Post-import Tally reconciliation', () => {
  it('identifies matched, missing, duplicate, extra, and altered (sign-flipped/amount-altered) entries', () => {
    const stmtRows = [
      mkRow('s1', '2026-04-01', 'Rent', 'REF000001', 100000, 0), // Stmt Dr -> Tally Bank Cr
      mkRow('s2', '2026-04-02', 'Receipt', 'REF000002', 0, 200000), // Stmt Cr -> Tally Bank Dr
      mkRow('s3', '2026-04-03', 'Missing', 'REF000003', 50000, 0),
      mkRow('s4', '2026-04-04', 'Sign Flip', 'REF000004', 75000, 0),
      mkRow('s5', '2026-04-05', 'Altered Amt', 'REF000005', 90000, 0),
    ];

    const tallyEntries: TallyExportedEntry[] = [
      { dateIso: '2026-04-01', debitPaise: ZERO_PAISE, creditPaise: asPaise(100000), narration: 'Rent', reference: 'REF000001', ledger: 'Rent' },
      // Duplicate of s1!
      { dateIso: '2026-04-01', debitPaise: ZERO_PAISE, creditPaise: asPaise(100000), narration: 'Rent', reference: 'REF000001', ledger: 'Rent' },
      // Match s2
      { dateIso: '2026-04-02', debitPaise: asPaise(200000), creditPaise: ZERO_PAISE, narration: 'Receipt', reference: 'REF000002', ledger: 'Customer' },
      // Sign flip s4
      { dateIso: '2026-04-04', debitPaise: asPaise(75000), creditPaise: ZERO_PAISE, narration: 'Sign Flip', reference: 'REF000004', ledger: 'Vendor' },
      // Altered amount s5
      { dateIso: '2026-04-05', debitPaise: ZERO_PAISE, creditPaise: asPaise(90500), narration: 'Altered Amt', reference: 'REF000005', ledger: 'Vendor' },
      // Extra unrelated entry
      { dateIso: '2026-04-10', debitPaise: ZERO_PAISE, creditPaise: asPaise(11111), narration: 'Extra', reference: 'EXTRA1', ledger: 'Misc' },
    ];

    const res = reconcileStatementWithTally(stmtRows, tallyEntries);
    expect(res.matched.length).toBe(2);
    expect(res.missingInTally.map((r) => r.id)).toEqual(['s3']);
    expect(res.duplicatesInTally.length).toBe(1);
    expect(res.extraInTally.length).toBe(1);
    expect(res.altered.length).toBe(2);
  });
});
