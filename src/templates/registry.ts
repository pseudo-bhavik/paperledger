import sbiJson from './banks/sbi.json';
import hdfcJson from './banks/hdfc.json';
import iciciJson from './banks/icici.json';
import axisJson from './banks/axis.json';
import kotakJson from './banks/kotak.json';
import bobJson from './banks/bob.json';
import pnbJson from './banks/pnb.json';
import canaraJson from './banks/canara.json';
import unionJson from './banks/union.json';
import idfcFirstJson from './banks/idfc-first.json';
import { BankTemplateSchema, type BankTemplate } from './schema';

const RAW_TEMPLATES = [
  sbiJson,
  hdfcJson,
  iciciJson,
  axisJson,
  kotakJson,
  bobJson,
  pnbJson,
  canaraJson,
  unionJson,
  idfcFirstJson,
];

export const BUILTIN_TEMPLATES: BankTemplate[] = RAW_TEMPLATES.map((t) =>
  BankTemplateSchema.parse(t),
);

export function detectTemplateFromText(
  fullText: string,
  customTemplates: BankTemplate[] = [],
): BankTemplate | null {
  const upper = fullText.toUpperCase();
  const candidates = [...customTemplates, ...BUILTIN_TEMPLATES];
  for (const tpl of candidates) {
    if (tpl.detectPatterns.some((pat) => upper.includes(pat.toUpperCase()))) {
      return tpl;
    }
  }
  return null;
}

export function matchHeaderRow(
  rowCells: string[],
  template?: BankTemplate | null,
): Record<number, import('./schema').ColumnRole> | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9./ ]/g, ' ').replace(/\s+/g, ' ').trim();
  const fallbackKw = {
    date: ['txn date', 'tran date', 'transaction date', 'date'],
    valueDate: ['value date', 'value dt', 'val date'],
    narration: ['particulars', 'narration', 'description', 'transaction remarks', 'remarks'],
    reference: ['chq./ref.no.', 'ref no./cheque no.', 'chq/ref no', 'cheque number', 'cheque no', 'chq no', 'ref no', 'utr', 'tran id', 'instrument id'],
    debit: ['withdrawal amt.', 'withdrawal amount', 'withdrawal amt', 'withdrawal', 'debit', 'dr'],
    credit: ['deposit amt.', 'deposit amount', 'deposit amt', 'deposit', 'credit', 'cr'],
    amount: ['amount', 'txn amount'],
    drcr: ['dr / cr', 'dr/cr', 'type'],
    balance: ['closing balance', 'running balance', 'balance'],
  };
  const mergeKw = (primary: string[] | undefined, fallback: string[]) =>
    primary && primary.length > 0 ? Array.from(new Set([...primary, ...fallback])) : fallback;
  const kw = template
    ? {
        date: mergeKw(template.headerKeywords.date, fallbackKw.date),
        valueDate: mergeKw(template.headerKeywords.valueDate, fallbackKw.valueDate),
        narration: mergeKw(template.headerKeywords.narration, fallbackKw.narration),
        reference: mergeKw(template.headerKeywords.reference, fallbackKw.reference),
        debit: mergeKw(template.headerKeywords.debit, fallbackKw.debit),
        credit: mergeKw(template.headerKeywords.credit, fallbackKw.credit),
        amount: template.headerKeywords.amount.length > 0 ? mergeKw(template.headerKeywords.amount, fallbackKw.amount) : [],
        drcr: template.headerKeywords.drcr.length > 0 ? mergeKw(template.headerKeywords.drcr, fallbackKw.drcr) : [],
        balance: mergeKw(template.headerKeywords.balance, fallbackKw.balance),
      }
    : fallbackKw;

  const roles: Record<number, import('./schema').ColumnRole> = {};
  let hasDate = false;
  let hasAmountSide = false;
  let hasNarr = false;
  let hasBal = false;

  const matchesList = (cell: string, list: string[]) =>
    list.some((k) => {
      const nk = norm(k);
      return cell === nk || (nk.length >= 4 && cell.includes(nk));
    });

  for (let i = 0; i < rowCells.length; i++) {
    const c = norm(rowCells[i] ?? '');
    if (!c) continue;
    // Check more specific headers before generic ones!
    if (matchesList(c, kw.valueDate)) {
      roles[i] = 'valueDate';
    } else if (!hasDate && matchesList(c, kw.date)) {
      roles[i] = 'date';
      hasDate = true;
    } else if (matchesList(c, kw.drcr)) {
      roles[i] = 'drcr';
    } else if (matchesList(c, kw.reference)) {
      roles[i] = 'reference';
    } else if (matchesList(c, kw.debit)) {
      roles[i] = 'debit';
      hasAmountSide = true;
    } else if (matchesList(c, kw.credit)) {
      roles[i] = 'credit';
      hasAmountSide = true;
    } else if (matchesList(c, kw.balance)) {
      roles[i] = 'balance';
      hasBal = true;
    } else if (matchesList(c, kw.amount)) {
      roles[i] = 'amount';
      hasAmountSide = true;
    } else if (matchesList(c, kw.narration)) {
      roles[i] = 'narration';
      hasNarr = true;
    }
  }

  if (hasDate && hasAmountSide && (hasNarr || hasBal)) {
    return roles;
  }
  return null;
}
