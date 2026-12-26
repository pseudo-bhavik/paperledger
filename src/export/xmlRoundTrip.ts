import { asPaise, parseIndianMoneyToPaise, ZERO_PAISE } from '../domain/money';
import type { Paise } from '../types/statement';
import type { TallyVoucherPlan } from './tallyXml';

export interface ParsedXmlVoucherEntry {
  ledgerName: string;
  isDeemedPositive: string;
  amountPaise: Paise;
}

export interface ParsedXmlVoucher {
  date: string;
  voucherType: string;
  entries: ParsedXmlVoucherEntry[];
}

export interface RoundTripResult {
  passed: boolean;
  parsedVoucherCount: number;
  expectedVoucherCount: number;
  mismatches: string[];
  status: 'passed' | 'failed_mismatch' | 'failed_parse';
}

function parseExactXmlAmount(text: string): Paise | null {
  const pm = parseIndianMoneyToPaise(text);
  if (!pm || pm.ambiguousSign) return null;
  return pm.signedPaise;
}

/**
 * Browser-safe native XML DOM parser round-trip verifier.
 * Accepts an optional injected parser function (used in Node Vitest via `fast-xml-parser` or `@xmldom/xmldom`).
 */
export function parseVouchersWithDomParser(xml: string): ParsedXmlVoucher[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Generated XML failed well-formedness parse.');
  }
  const nodes = Array.from(doc.getElementsByTagName('VOUCHER'));
  return nodes.map((vNode) => {
    const date = vNode.getElementsByTagName('DATE')[0]?.textContent?.trim() ?? '';
    const voucherType = vNode.getElementsByTagName('VOUCHERTYPENAME')[0]?.textContent?.trim() ?? '';
    const entryNodes = Array.from(vNode.getElementsByTagName('ALLLEDGERENTRIES.LIST'));
    const entries: ParsedXmlVoucherEntry[] = entryNodes.map((eNode) => {
      const ledgerName = eNode.getElementsByTagName('LEDGERNAME')[0]?.textContent?.trim() ?? '';
      const isDeemedPositive =
        eNode.getElementsByTagName('ISDEEMEDPOSITIVE')[0]?.textContent?.trim() ?? '';
      const amtText = eNode.getElementsByTagName('AMOUNT')[0]?.textContent?.trim() ?? '';
      const amt = parseExactXmlAmount(amtText);
      if (amt === null) {
        throw new Error(`Unparseable AMOUNT "${amtText}" in generated XML.`);
      }
      return { ledgerName, isDeemedPositive, amountPaise: amt };
    });
    return { date, voucherType, entries };
  });
}

/**
 * Compares every generated voucher, date, amount, sign, ledger, net-zero sum, and control totals
 * against the verified source voucher plan. Blocks download on ANY difference.
 */
export function verifyXmlRoundTrip(
  xml: string,
  expectedVouchers: TallyVoucherPlan[],
  expectedTotalDebitPaise: Paise,
  expectedTotalCreditPaise: Paise,
  customParser?: (xml: string) => ParsedXmlVoucher[],
): RoundTripResult {
  let parsed: ParsedXmlVoucher[];
  try {
    parsed = customParser ? customParser(xml) : parseVouchersWithDomParser(xml);
  } catch (err: unknown) {
    return {
      passed: false,
      parsedVoucherCount: 0,
      expectedVoucherCount: expectedVouchers.length,
      mismatches: [err instanceof Error ? err.message : 'XML parse failure.'],
      status: 'failed_parse',
    };
  }

  const mismatches: string[] = [];
  if (parsed.length !== expectedVouchers.length) {
    mismatches.push(
      `Voucher count mismatch: expected ${expectedVouchers.length}, parsed ${parsed.length}.`,
    );
  }

  let parsedDrTotal: Paise = ZERO_PAISE;
  let parsedCrTotal: Paise = ZERO_PAISE;

  const limit = Math.min(parsed.length, expectedVouchers.length);
  for (let i = 0; i < limit; i++) {
    const exp = expectedVouchers[i]!;
    const got = parsed[i]!;

    if (got.date !== exp.dateYyyymmdd) {
      mismatches.push(`Voucher #${i + 1} date mismatch: expected ${exp.dateYyyymmdd}, got ${got.date}.`);
    }
    if (got.voucherType !== exp.voucherType) {
      mismatches.push(
        `Voucher #${i + 1} type mismatch: expected ${exp.voucherType}, got ${got.voucherType}.`,
      );
    }
    if (got.entries.length !== exp.entries.length) {
      mismatches.push(
        `Voucher #${i + 1} entry count mismatch: expected ${exp.entries.length}, got ${got.entries.length}.`,
      );
      continue;
    }

    let voucherNet = 0;
    for (let j = 0; j < exp.entries.length; j++) {
      const eExp = exp.entries[j]!;
      const eGot = got.entries[j]!;
      if (eGot.ledgerName !== eExp.ledgerName) {
        mismatches.push(
          `Voucher #${i + 1} entry #${j + 1} ledger mismatch: expected "${eExp.ledgerName}", got "${eGot.ledgerName}".`,
        );
      }
      if (eGot.isDeemedPositive !== eExp.isDeemedPositive) {
        mismatches.push(
          `Voucher #${i + 1} entry #${j + 1} ISDEEMEDPOSITIVE mismatch: expected ${eExp.isDeemedPositive}, got ${eGot.isDeemedPositive}.`,
        );
      }
      if (eGot.amountPaise !== eExp.amountPaise) {
        mismatches.push(
          `Voucher #${i + 1} entry #${j + 1} amount mismatch: expected ${eExp.amountPaise}, got ${eGot.amountPaise}.`,
        );
      }
      voucherNet += eGot.amountPaise;

      if (eExp.isBankLine) {
        if (eGot.amountPaise > 0) parsedDrTotal = asPaise(parsedDrTotal + eGot.amountPaise);
        else if (eGot.amountPaise < 0) parsedCrTotal = asPaise(parsedCrTotal + -eGot.amountPaise);
      }
    }
    if (voucherNet !== 0) {
      mismatches.push(`Voucher #${i + 1} does not net to zero (${voucherNet} paise).`);
    }
  }

  if (parsedDrTotal !== expectedTotalDebitPaise) {
    mismatches.push(
      `Control total debit mismatch: expected ${expectedTotalDebitPaise}, parsed ${parsedDrTotal}.`,
    );
  }
  if (parsedCrTotal !== expectedTotalCreditPaise) {
    mismatches.push(
      `Control total credit mismatch: expected ${expectedTotalCreditPaise}, parsed ${parsedCrTotal}.`,
    );
  }

  return {
    passed: mismatches.length === 0,
    parsedVoucherCount: parsed.length,
    expectedVoucherCount: expectedVouchers.length,
    mismatches,
    status: mismatches.length === 0 ? 'passed' : 'failed_mismatch',
  };
}
