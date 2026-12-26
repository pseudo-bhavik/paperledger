import { z } from 'zod';
import type { LedgerRuleRecord } from '../storage/db';
import type { Paise, StatementRow, VoucherType } from '../types/statement';

z.config({ jitless: true });

export type PaymentModeHint =
  | 'UPI'
  | 'NEFT'
  | 'RTGS'
  | 'IMPS'
  | 'NACH'
  | 'ECS'
  | 'ATM'
  | 'CHEQUE'
  | 'BANK_CHARGES'
  | 'INTEREST'
  | 'GST'
  | 'TDS'
  | 'SALARY'
  | 'RENT'
  | 'EMI'
  | 'UNKNOWN';

const MODE_PATTERNS: [PaymentModeHint, RegExp][] = [
  ['UPI', /\bUPI\b/i],
  ['NEFT', /\bNEFT\b/i],
  ['RTGS', /\bRTGS\b/i],
  ['IMPS', /\bIMPS\b/i],
  ['NACH', /\bNACH\b/i],
  ['ECS', /\bECS\b/i],
  ['ATM', /\bATM\b/i],
  ['CHEQUE', /\b(?:CHQ|CHEQUE|CLG)\b/i],
  ['BANK_CHARGES', /\b(?:BANK\s*CHARGES?|SMS\s*CHARG(?:E|ES)?|FOLIO\s*CHARG(?:E|ES)?|SERVICE\s*CHARG(?:E|ES)?|ANNUAL\s*FEE|AMC)\b/i],
  ['INTEREST', /\b(?:INT\.?\s*PD|INTEREST|INT\s*COLL)\b/i],
  ['GST', /\b(?:GST|CGST|SGST|IGST|GSTN)\b/i],
  ['TDS', /\bTDS\b/i],
  ['SALARY', /\b(?:SALARY|SAL\s+CR|PAYROLL)\b/i],
  ['RENT', /\bRENT\b/i],
  ['EMI', /\bEMI\b/i],
];

/**
 * Payment mode is a HINT ONLY — counterparty / user rules always decide the ledger.
 */
export function detectPaymentModeHint(narration: string): PaymentModeHint {
  for (const [hint, re] of MODE_PATTERNS) {
    if (re.test(narration)) return hint;
  }
  return 'UNKNOWN';
}

/**
 * Rejects regex patterns prone to catastrophic backtracking (ReDoS) or excessive length.
 */
export function validateSafeRegex(pattern: string): { safe: boolean; error?: string } {
  if (!pattern || pattern.length > 160) {
    return { safe: false, error: 'Regex pattern must be 1–160 characters.' };
  }
  // Block nested quantifiers like (a+)+, (.*)*, ([a-z]+){2,} and backreferences
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern) || /\\[1-9]/.test(pattern)) {
    return { safe: false, error: 'Pattern rejected for safety (nested quantifier or backreference).' };
  }
  try {
    new RegExp(pattern, 'i');
    return { safe: true };
  } catch {
    return { safe: false, error: 'Invalid regular expression syntax.' };
  }
}

export function ruleMatchesRow(rule: LedgerRuleRecord, row: StatementRow): boolean {
  const dr = row.debitPaise.value ?? 0;
  const cr = row.creditPaise.value ?? 0;
  const amt = dr > 0 ? dr : cr;
  const dir = dr > 0 ? 'debit' : cr > 0 ? 'credit' : null;

  if (rule.direction !== 'both' && dir !== rule.direction) {
    return false;
  }
  if (rule.minPaise !== null && amt < rule.minPaise) return false;
  if (rule.maxPaise !== null && amt > rule.maxPaise) return false;

  // Bounded input length protects against slow regex evaluation.
  const hay = `${row.narration.rawText} ${row.reference.rawText}`.slice(0, 500);
  if (rule.isRegex) {
    const check = validateSafeRegex(rule.pattern);
    if (!check.safe) return false;
    try {
      return new RegExp(rule.pattern, 'i').test(hay);
    } catch {
      return false;
    }
  }

  return hay.toLowerCase().includes(rule.pattern.trim().toLowerCase());
}

/**
 * Applies per-company ledger rules in descending priority order (learned rules / highest priority win).
 * Unmatched rows go explicitly to "Suspense".
 */
export function applyLedgerRulesToRows(
  rows: StatementRow[],
  rules: LedgerRuleRecord[],
): { rows: StatementRow[]; matchedCount: number; suspenseCount: number } {
  const sorted = [...rules].sort(
    (a, b) =>
      b.priority - a.priority ||
      (a.source === 'learned' ? -1 : b.source === 'learned' ? 1 : 0),
  );

  let matchedCount = 0;
  let suspenseCount = 0;

  const updated = rows.map((row) => {
    const hit = sorted.find((rule) => ruleMatchesRow(rule, row));
    if (hit) {
      matchedCount++;
      return {
        ...row,
        ledger: hit.ledgerName,
        voucherType: hit.voucherType,
      };
    }
    const keptLedger = row.ledger.trim() || 'Suspense';
    if (keptLedger.toLowerCase() === 'suspense') suspenseCount++;
    return { ...row, ledger: keptLedger };
  });

  return { rows: updated, matchedCount, suspenseCount };
}

/**
 * Extracts a concise counterparty keyword hint for "Remember this rule" learning from user edits.
 */
export function extractCounterpartyKeyword(narration: string): string {
  const tokens = narration
    .split(/[\/|\s,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3)
    .filter((t) => !/^(?:UPI|NEFT|RTGS|IMPS|NACH|ECS|ATM|CHQ|CHEQUE|WDL|DEP|CR|DR|TO|BY|REF|UTR|INR|MRS|MR)$/i.test(t))
    .filter((t) => !/^\d{6,}$/.test(t));
  return tokens.slice(0, 2).join(' ').slice(0, 48);
}

export function createLearnedRule(opts: {
  profileId: string;
  narration: string;
  ledgerName: string;
  voucherType: VoucherType;
  direction: 'debit' | 'credit' | 'both';
  minPaise?: Paise | null;
  maxPaise?: Paise | null;
}): LedgerRuleRecord {
  const pattern = extractCounterpartyKeyword(opts.narration) || opts.narration.trim().slice(0, 32);
  return {
    id: globalThis.crypto.randomUUID(),
    profileId: opts.profileId,
    pattern,
    isRegex: false,
    direction: opts.direction,
    minPaise: opts.minPaise ?? null,
    maxPaise: opts.maxPaise ?? null,
    ledgerName: opts.ledgerName.trim(),
    voucherType: opts.voucherType,
    priority: 100,
    source: 'learned',
    createdAt: new Date().toISOString(),
  };
}

export const RulesExportSchema = z.strictObject({
  format: z.literal('paperledger_rules_v1'),
  exportedAt: z.string(),
  rules: z
    .array(
      z.strictObject({
        pattern: z.string().min(1).max(160),
        isRegex: z.boolean(),
        direction: z.enum(['debit', 'credit', 'both']),
        minPaise: z.number().int().min(0).nullable(),
        maxPaise: z.number().int().min(0).nullable(),
        ledgerName: z.string().min(1).max(120),
        voucherType: z.enum(['Payment', 'Receipt', 'Contra', 'Journal']),
        priority: z.number().int().min(0).max(1000),
        source: z.enum(['manual', 'learned']),
      }),
    )
    .max(5000),
});

export function exportRulesJson(rules: LedgerRuleRecord[]): string {
  return JSON.stringify(
    RulesExportSchema.parse({
      format: 'paperledger_rules_v1',
      exportedAt: new Date().toISOString(),
      rules: rules.map((r) => ({
        pattern: r.pattern,
        isRegex: r.isRegex,
        direction: r.direction,
        minPaise: r.minPaise,
        maxPaise: r.maxPaise,
        ledgerName: r.ledgerName,
        voucherType: r.voucherType,
        priority: r.priority,
        source: r.source,
      })),
    }),
    null,
    2,
  );
}

export function importRulesJson(rawJson: string, profileId: string): LedgerRuleRecord[] {
  const parsed = RulesExportSchema.parse(JSON.parse(rawJson));
  const now = new Date().toISOString();
  return parsed.rules.map((r) => {
    if (r.isRegex) {
      const check = validateSafeRegex(r.pattern);
      if (!check.safe) {
        throw new Error(`Unsafe regex in imported rules ("${r.pattern}"): ${check.error}`);
      }
    }
    return {
      id: globalThis.crypto.randomUUID(),
      profileId,
      pattern: r.pattern,
      isRegex: r.isRegex,
      direction: r.direction,
      minPaise: r.minPaise,
      maxPaise: r.maxPaise,
      ledgerName: r.ledgerName,
      voucherType: r.voucherType,
      priority: r.priority,
      source: r.source,
      createdAt: now,
    };
  });
}

export function countSuspenseRows(rows: StatementRow[]): number {
  return rows.filter((r) => !r.ledger.trim() || r.ledger.trim().toLowerCase() === 'suspense').length;
}
