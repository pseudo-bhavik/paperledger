import { asPaise, ZERO_PAISE } from '../domain/money';
import type { Paise, StatementRow, VoucherType } from '../types/statement';
import {
  TALLY_EXPORT_PROFILES,
  type ExportProfileId,
  type TallyEncoding,
  type TallyGroupName,
} from './tallyProfiles';

export interface TallyExportOptions {
  profileId: ExportProfileId;
  companyName: string; // Optional; omitted if blank so Tally uses currently open company
  bankLedgerName: string;
  encoding: TallyEncoding;
  voucherTypeOverride: VoucherType | 'auto';
  numberingMode: 'auto' | 'manual';
  voucherNumberPrefix: string;
  narrationTemplate: string; // Supports {narration}, {ref}, {date}, {utr}
  includeRefInNarration: boolean;
  includeBankAllocations: boolean;
  defaultLedgerGroup: TallyGroupName;
  bankLedgerGroup: TallyGroupName;
  ledgerGroupOverrides?: Record<string, TallyGroupName>;
  dateFrom?: string; // ISO YYYY-MM-DD
  dateTo?: string;
}

export interface TallyVoucherEntryPlan {
  ledgerName: string;
  isDeemedPositive: 'Yes' | 'No';
  amountPaise: Paise; // Negative for debit (Yes), positive for credit (No)
  isBankLine: boolean;
}

export interface TallyVoucherPlan {
  stableId: string;
  rowId: string;
  dateYyyymmdd: string; // YYYYMMDD
  voucherType: VoucherType;
  voucherNumber: string | null;
  narration: string;
  reference: string;
  entries: TallyVoucherEntryPlan[];
}

export interface TallyMasterPlan {
  name: string;
  parentGroup: TallyGroupName;
}

/**
 * Strips XML 1.0 illegal control characters (keeping tab, LF, CR) and optional non-ASCII for legacy profiles.
 */
export function sanitiseXmlText(raw: string, asciiOnly = false): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd)
    ) {
      if (asciiOnly && code > 0x7e) {
        out += code === 0x20b9 ? 'INR ' : ' ';
      } else {
        out += raw[i]!;
      }
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function escapeXml(raw: string, asciiOnly = false): string {
  return sanitiseXmlText(raw, asciiOnly)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Formats integer paise strictly as "[-]1234.56" (no commas, never floating point).
 */
export function formatPaiseForXml(paise: Paise): string {
  const neg = paise < 0;
  const abs = neg ? BigInt(-paise) : BigInt(paise);
  const rupees = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${rupees.toString()}.${frac}`;
}

export function isoToTallyDate(iso: string | null): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    throw new Error(`Invalid ISO date for Tally XML: "${String(iso)}"`);
  }
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
}

/**
 * Pure deterministic SHA-256-free or async SHA-256 stable ID for duplicate detection.
 * Here we use a synchronous dual-32-bit FNV-1a hex digest so golden tests & previews stay pure.
 */
export function computeStableVoucherId(
  bankLedger: string,
  dateIso: string,
  debitPaise: Paise,
  creditPaise: Paise,
  reference: string,
  narration: string,
  ordinal: number,
): string {
  const input = [bankLedger.trim(), dateIso, debitPaise, creditPaise, reference.trim(), narration.trim(), ordinal].join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const partA = h1.toString(16).padStart(8, '0');
  const partB = h2.toString(16).padStart(8, '0');
  const partC = ((h1 ^ h2) >>> 0).toString(16).padStart(8, '0');
  const partD = ((h1 + h2) >>> 0).toString(16).padStart(8, '0');
  return `PL-${partA}-${partB.slice(0, 4)}-${partB.slice(4, 8)}-${partC.slice(0, 4)}-${partC.slice(4, 8)}${partD}`;
}

function renderNarration(row: StatementRow, opts: TallyExportOptions, asciiOnly: boolean): string {
  const baseNarr = row.narration.rawText.trim();
  const ref = row.reference.rawText.trim();
  let result = (opts.narrationTemplate || '{narration}')
    .replaceAll('{narration}', baseNarr)
    .replaceAll('{ref}', ref)
    .replaceAll('{utr}', ref)
    .replaceAll('{date}', row.date.value ?? '');

  if (opts.includeRefInNarration && ref && !result.includes(ref)) {
    result = `${result} [Ref: ${ref}]`;
  }
  return sanitiseXmlText(result, asciiOnly);
}

/**
 * Builds verified double-entry voucher plans from statement rows.
 * Enforces exact net-zero paise balance on every voucher.
 */
export function buildVoucherPlans(
  rows: StatementRow[],
  opts: TallyExportOptions,
): { vouchers: TallyVoucherPlan[]; masters: TallyMasterPlan[]; totalDebitPaise: Paise; totalCreditPaise: Paise } {
  const profile = TALLY_EXPORT_PROFILES[opts.profileId];
  const bankLedger = sanitiseXmlText(opts.bankLedgerName || 'Bank Account', profile.asciiOnly);

  const filtered = rows.filter((r) => {
    const d = r.date.value;
    if (!d) return false;
    if (opts.dateFrom && d < opts.dateFrom) return false;
    if (opts.dateTo && d > opts.dateTo) return false;
    return true;
  });

  const masterMap = new Map<string, TallyGroupName>();
  masterMap.set(bankLedger, opts.bankLedgerGroup);

  const vouchers: TallyVoucherPlan[] = [];
  let totalDebit: Paise = ZERO_PAISE;
  let totalCredit: Paise = ZERO_PAISE;

  for (let i = 0; i < filtered.length; i++) {
    const row = filtered[i]!;
    const dr = row.debitPaise.value ?? ZERO_PAISE;
    const cr = row.creditPaise.value ?? ZERO_PAISE;
    if ((dr > 0) === (cr > 0)) {
      throw new Error(`Row #${row.rowIndex + 1} must have strictly one positive debit or credit before XML export.`);
    }

    const amount = dr > 0 ? dr : cr;
    const isMoneyOut = dr > 0;
    const counterLedger = sanitiseXmlText(row.ledger.trim() || 'Suspense', profile.asciiOnly);
    const vchType: VoucherType =
      opts.voucherTypeOverride === 'auto' ? row.voucherType : opts.voucherTypeOverride;

    if (!masterMap.has(counterLedger)) {
      const override = opts.ledgerGroupOverrides?.[counterLedger];
      masterMap.set(
        counterLedger,
        override ?? (counterLedger.toLowerCase() === 'suspense' ? 'Suspense A/c' : opts.defaultLedgerGroup),
      );
    }

    // Tally sign rule:
    // Debit entry:  ISDEEMEDPOSITIVE=Yes, negative AMOUNT
    // Credit entry: ISDEEMEDPOSITIVE=No,  positive AMOUNT
    // Payment / bank outflow: debit counter-ledger, credit bank
    // Receipt / bank inflow:  debit bank, credit counter-ledger
    const entries: TallyVoucherEntryPlan[] = isMoneyOut
      ? [
          {
            ledgerName: counterLedger,
            isDeemedPositive: 'Yes',
            amountPaise: asPaise(-amount),
            isBankLine: false,
          },
          {
            ledgerName: bankLedger,
            isDeemedPositive: 'No',
            amountPaise: amount,
            isBankLine: true,
          },
        ]
      : [
          {
            ledgerName: bankLedger,
            isDeemedPositive: 'Yes',
            amountPaise: asPaise(-amount),
            isBankLine: true,
          },
          {
            ledgerName: counterLedger,
            isDeemedPositive: 'No',
            amountPaise: amount,
            isBankLine: false,
          },
        ];

    const net = entries.reduce((sum, e) => sum + e.amountPaise, 0);
    if (net !== 0) {
      throw new Error(`Voucher for row #${row.rowIndex + 1} does not net to zero (${net} paise).`);
    }

    totalDebit = asPaise(totalDebit + dr);
    totalCredit = asPaise(totalCredit + cr);

    const dateIso = row.date.value!;
    const ref = sanitiseXmlText(row.reference.rawText, profile.asciiOnly);
    const narration = renderNarration(row, opts, profile.asciiOnly);
    const stableId = computeStableVoucherId(bankLedger, dateIso, dr, cr, ref, narration, i);

    vouchers.push({
      stableId,
      rowId: row.id,
      dateYyyymmdd: isoToTallyDate(dateIso),
      voucherType: vchType,
      voucherNumber:
        opts.numberingMode === 'manual' ? `${opts.voucherNumberPrefix}${i + 1}` : null,
      narration,
      reference: ref,
      entries,
    });
  }

  const masters: TallyMasterPlan[] = Array.from(masterMap.entries()).map(([name, parentGroup]) => ({
    name,
    parentGroup,
  }));

  return { vouchers, masters, totalDebitPaise: totalDebit, totalCreditPaise: totalCredit };
}

function buildEnvelope(
  reportName: 'Vouchers' | 'All Masters',
  companyName: string,
  bodyMessages: string[],
  encoding: TallyEncoding,
  asciiOnly: boolean,
): string {
  const xmlDecl =
    encoding === 'utf-16le'
      ? '<?xml version="1.0" encoding="UTF-16"?>'
      : '<?xml version="1.0" encoding="UTF-8"?>';
  const cleanCompany = sanitiseXmlText(companyName, asciiOnly);
  const staticVars = cleanCompany
    ? [
        '        <STATICVARIABLES>',
        `          <SVCURRENTCOMPANY>${escapeXml(cleanCompany, asciiOnly)}</SVCURRENTCOMPANY>`,
        '        </STATICVARIABLES>',
      ].join('\n')
    : '';

  return [
    xmlDecl,
    '<ENVELOPE>',
    '  <HEADER>',
    '    <TALLYREQUEST>Import Data</TALLYREQUEST>',
    '  </HEADER>',
    '  <BODY>',
    '    <IMPORTDATA>',
    '      <REQUESTDESC>',
    `        <REPORTNAME>${reportName}</REPORTNAME>`,
    ...(staticVars ? [staticVars] : []),
    '      </REQUESTDESC>',
    '      <REQUESTDATA>',
    ...bodyMessages,
    '      </REQUESTDATA>',
    '    </IMPORTDATA>',
    '  </BODY>',
    '</ENVELOPE>',
    '',
  ].join('\n');
}

function inferBankTransactionType(narration: string, reference: string): string {
  const upper = `${narration} ${reference}`.toUpperCase();
  if (/\b(?:CHQ|CHEQUE)\b/.test(upper) || /^\d{6}$/.test(reference.trim())) {
    return 'Cheque';
  }
  if (/\b(?:NEFT|RTGS|IMPS|UPI|NACH|ECS|E-FUND)\b/.test(upper)) {
    return 'Inter Bank Transfer';
  }
  return 'Others';
}

export function generateVouchersXml(
  vouchers: TallyVoucherPlan[],
  opts: TallyExportOptions,
): string {
  const profile = TALLY_EXPORT_PROFILES[opts.profileId];
  const esc = (s: string) => escapeXml(s, profile.asciiOnly);

  const messages = vouchers.map((v) => {
    const attrs: string[] = [];
    if (profile.supportsRemoteId) {
      attrs.push(`REMOTEID="${esc(v.stableId)}"`);
    }
    attrs.push(`VCHTYPE="${esc(v.voucherType)}"`);
    attrs.push('ACTION="Create"');
    if (profile.supportsPersistedView) {
      attrs.push('OBJVIEW="Accounting Voucher View"');
    }

    const lines: string[] = [
      '        <TALLYMESSAGE xmlns:UDF="TallyUDF">',
      `          <VOUCHER ${attrs.join(' ')}>`,
      `            <DATE>${v.dateYyyymmdd}</DATE>`,
    ];
    if (profile.supportsEffectiveDate) {
      lines.push(`            <EFFECTIVEDATE>${v.dateYyyymmdd}</EFFECTIVEDATE>`);
    }
    if (profile.supportsGuid) {
      lines.push(`            <GUID>${esc(v.stableId)}</GUID>`);
    }
    lines.push(`            <VOUCHERTYPENAME>${esc(v.voucherType)}</VOUCHERTYPENAME>`);
    if (v.voucherNumber !== null) {
      lines.push(`            <VOUCHERNUMBER>${esc(v.voucherNumber)}</VOUCHERNUMBER>`);
    }
    if (profile.supportsPersistedView) {
      lines.push('            <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>');
    }
    if (v.narration) {
      lines.push(`            <NARRATION>${esc(v.narration)}</NARRATION>`);
    }

    for (const entry of v.entries) {
      lines.push('            <ALLLEDGERENTRIES.LIST>');
      lines.push(`              <LEDGERNAME>${esc(entry.ledgerName)}</LEDGERNAME>`);
      lines.push(`              <ISDEEMEDPOSITIVE>${entry.isDeemedPositive}</ISDEEMEDPOSITIVE>`);
      lines.push(`              <AMOUNT>${formatPaiseForXml(entry.amountPaise)}</AMOUNT>`);
      if (entry.isBankLine && opts.includeBankAllocations && profile.supportsBankAllocations) {
        const txnType = inferBankTransactionType(v.narration, v.reference);
        lines.push('              <BANKALLOCATIONS.LIST>');
        lines.push(`                <DATE>${v.dateYyyymmdd}</DATE>`);
        lines.push(`                <INSTRUMENTDATE>${v.dateYyyymmdd}</INSTRUMENTDATE>`);
        lines.push(`                <TRANSACTIONTYPE>${esc(txnType)}</TRANSACTIONTYPE>`);
        lines.push('                <PAYMENTMODE>Transacted</PAYMENTMODE>');
        if (v.reference) {
          lines.push(`                <INSTRUMENTNUMBER>${esc(v.reference)}</INSTRUMENTNUMBER>`);
        }
        lines.push(`                <AMOUNT>${formatPaiseForXml(entry.amountPaise)}</AMOUNT>`);
        lines.push('              </BANKALLOCATIONS.LIST>');
      }
      lines.push('            </ALLLEDGERENTRIES.LIST>');
    }

    lines.push('          </VOUCHER>');
    lines.push('        </TALLYMESSAGE>');
    return lines.join('\n');
  });

  return buildEnvelope('Vouchers', opts.companyName, messages, opts.encoding, profile.asciiOnly);
}

export function generateMastersXml(
  masters: TallyMasterPlan[],
  opts: TallyExportOptions,
): string {
  const profile = TALLY_EXPORT_PROFILES[opts.profileId];
  const esc = (s: string) => escapeXml(s, profile.asciiOnly);

  const messages = masters.map((m) =>
    [
      '        <TALLYMESSAGE xmlns:UDF="TallyUDF">',
      `          <LEDGER NAME="${esc(m.name)}" ACTION="Create">`,
      `            <NAME>${esc(m.name)}</NAME>`,
      `            <PARENT>${esc(m.parentGroup)}</PARENT>`,
      '          </LEDGER>',
      '        </TALLYMESSAGE>',
    ].join('\n'),
  );

  return buildEnvelope('All Masters', opts.companyName, messages, opts.encoding, profile.asciiOnly);
}

/**
 * Encodes an XML string strictly into UTF-8 (no BOM) or UTF-16 LE (with FF FE BOM).
 */
export function encodeXmlBytes(xml: string, encoding: TallyEncoding): Uint8Array {
  if (encoding === 'utf-8') {
    return new TextEncoder().encode(xml);
  }
  const out = new Uint8Array(2 + xml.length * 2);
  out[0] = 0xff; // UTF-16 LE BOM
  out[1] = 0xfe;
  for (let i = 0; i < xml.length; i++) {
    const code = xml.charCodeAt(i);
    out[2 + i * 2] = code & 0xff;
    out[3 + i * 2] = (code >>> 8) & 0xff;
  }
  return out;
}

/**
 * Builds a 3-voucher sample plan so users can test a profile in a dummy company first.
 */
export function buildSampleThreeVouchers(
  vouchers: TallyVoucherPlan[],
  opts: TallyExportOptions,
): { vouchers: TallyVoucherPlan[]; masters: TallyMasterPlan[] } {
  const sample = vouchers.slice(0, 3);
  const masterSet = new Map<string, TallyGroupName>();
  const bankName = sanitiseXmlText(opts.bankLedgerName || 'Bank Account', TALLY_EXPORT_PROFILES[opts.profileId].asciiOnly);
  masterSet.set(bankName, opts.bankLedgerGroup);
  for (const v of sample) {
    for (const e of v.entries) {
      if (!masterSet.has(e.ledgerName)) {
        masterSet.set(
          e.ledgerName,
          e.ledgerName.toLowerCase() === 'suspense' ? 'Suspense A/c' : opts.defaultLedgerGroup,
        );
      }
    }
  }
  return {
    vouchers: sample,
    masters: Array.from(masterSet.entries()).map(([name, parentGroup]) => ({ name, parentGroup })),
  };
}

export function splitVouchers(
  vouchers: TallyVoucherPlan[],
  mode: 'single' | 'by_month' | 'by_size',
  maxPerFile = 250,
): { label: string; vouchers: TallyVoucherPlan[] }[] {
  if (mode === 'single' || vouchers.length === 0) {
    return [{ label: 'all', vouchers }];
  }
  if (mode === 'by_month') {
    const map = new Map<string, TallyVoucherPlan[]>();
    for (const v of vouchers) {
      const key = `${v.dateYyyymmdd.slice(0, 4)}-${v.dateYyyymmdd.slice(4, 6)}`;
      const arr = map.get(key) ?? [];
      arr.push(v);
      map.set(key, arr);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, list]) => ({ label, vouchers: list }));
  }
  const chunk = Math.max(1, maxPerFile);
  const out: { label: string; vouchers: TallyVoucherPlan[] }[] = [];
  for (let i = 0; i < vouchers.length; i += chunk) {
    out.push({
      label: `part-${Math.floor(i / chunk) + 1}`,
      vouchers: vouchers.slice(i, i + chunk),
    });
  }
  return out;
}
