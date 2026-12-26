import { z } from 'zod';

z.config({ jitless: true });

export const ColumnRoleSchema = z.enum([
  'date',
  'valueDate',
  'narration',
  'reference',
  'debit',
  'credit',
  'amount',
  'drcr',
  'balance',
  'ignore',
]);

export type ColumnRole = z.infer<typeof ColumnRoleSchema>;

export const BankTemplateSchema = z.strictObject({
  templateId: z.string().regex(/^[a-z0-9_]+$/),
  bankId: z.enum([
    'sbi',
    'hdfc',
    'icici',
    'axis',
    'kotak',
    'bob',
    'pnb',
    'canara',
    'union',
    'idfc_first',
    'generic',
  ]),
  displayName: z.string().min(2).max(80),
  version: z.number().int().min(1),
  verifiedWithRealFiles: z.boolean(),
  detectPatterns: z.array(z.string().min(2)).min(1),
  headerKeywords: z.object({
    date: z.array(z.string()),
    valueDate: z.array(z.string()).default([]),
    narration: z.array(z.string()),
    reference: z.array(z.string()).default([]),
    debit: z.array(z.string()).default([]),
    credit: z.array(z.string()).default([]),
    amount: z.array(z.string()).default([]),
    drcr: z.array(z.string()).default([]),
    balance: z.array(z.string()),
  }),
  columnMapping: z.record(z.string(), ColumnRoleSchema).optional(),
  defaultOrder: z.enum(['oldest_first', 'newest_first']).default('oldest_first'),
  singleAmountMode: z.boolean().default(false),
});

export type BankTemplate = z.infer<typeof BankTemplateSchema>;
