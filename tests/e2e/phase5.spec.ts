import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { generateSyntheticStatement, renderStatementToCsv } from '../synthetic/generator';

const FIXTURE_DIR = path.resolve('test-results/phase5-fixtures');
const SHOT_DIR = path.resolve('tests/e2e/screenshots');

let csvPath = '';
let tallyReconcileCsvPath = '';
let contraOutCsvPath = '';
let contraInCsvPath = '';

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const stmt = generateSyntheticStatement({ count: 6, seed: 707 });
  csvPath = path.join(FIXTURE_DIR, 'p5-stmt.csv');
  fs.writeFileSync(csvPath, renderStatementToCsv(stmt), 'utf8');

  // Post-import Tally Bank Book CSV: omit row 5 (missing), duplicate row 0
  const lines = ['Date,Particulars,Ref No,Debit,Credit'];
  for (let i = 0; i < stmt.txns.length - 1; i++) {
    const t = stmt.txns[i]!;
    // Bank book orientation: stmt credit -> Tally Dr; stmt debit -> Tally Cr
    const tDr = t.creditPaise > 0 ? (t.creditPaise / 100).toFixed(2) : '';
    const tCr = t.debitPaise > 0 ? (t.debitPaise / 100).toFixed(2) : '';
    lines.push(`${t.dateDisplay},"${t.narration}",${t.reference},${tDr},${tCr}`);
    if (i === 0) {
      lines.push(`${t.dateDisplay},"${t.narration}",${t.reference},${tDr},${tCr}`);
    }
  }
  tallyReconcileCsvPath = path.join(FIXTURE_DIR, 'p5-tally-export.csv');
  fs.writeFileSync(tallyReconcileCsvPath, lines.join('\n'), 'utf8');

  // Two distinct own-account statements containing a matching ₹50,000.00 NEFT transfer 1 day apart
  contraOutCsvPath = path.join(FIXTURE_DIR, 'hdfc-self.csv');
  fs.writeFileSync(
    contraOutCsvPath,
    [
      '"HDFC BANK"',
      '"Account No: XXXXXXXX1111"',
      '"Statement Period: 01/04/2026 to 30/04/2026"',
      '"Opening Balance: 1,00,000.00"',
      'Date,Narration,Chq/Ref No,Debit,Credit,Balance',
      '05/04/2026,"NEFT SELF TRANSFER TO SBI",NEFT8877665544,50000.00,,50000.00',
      '"Closing Balance: 50,000.00"',
    ].join('\n'),
    'utf8',
  );
  contraInCsvPath = path.join(FIXTURE_DIR, 'sbi-self.csv');
  fs.writeFileSync(
    contraInCsvPath,
    [
      '"STATE BANK OF INDIA"',
      '"Account No: XXXXXXXX2222"',
      '"Statement Period: 01/04/2026 to 30/04/2026"',
      '"Opening Balance: 20,000.00"',
      'Txn Date,Description,Ref No,Debit,Credit,Balance',
      '06/04/2026,"NEFT CR OWN HDFC ACCOUNT",NEFT8877665544,,50000.00,70000.00',
      '"Closing Balance: 70,000.00"',
    ].join('\n'),
    'utf8',
  );
});

test('per-company ledger rule applies on statement, updates Suspense counter, and post-import reconciliation flags missing & duplicate entries', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/ledger-rules', { waitUntil: 'networkidle' });

  await page.getByLabel('Counterparty keyword or regex').fill('UPI');
  await page.getByLabel('Target Tally ledger').fill('UPI Clearing');
  await page.getByRole('button', { name: 'Save rule' }).click();
  await expect(page.getByRole('cell', { name: 'UPI Clearing' })).toBeVisible();

  await page.getByRole('link', { name: 'Converter' }).first().click();
  await page.locator('#statement-file-input').setInputFiles(csvPath);
  await expect(page.getByTestId('suspense-counter')).toContainText('Suspense: 6', {
    timeout: 15_000,
  });

  await page.getByRole('button', { name: /Apply rules \(1\)/i }).click();
  await expect(page.getByTestId('suspense-counter')).not.toContainText('Suspense: 6');

  // Run post-import Tally reconciliation
  await page.locator('#reconcile-file-input').setInputFiles(tallyReconcileCsvPath);
  const summary = page.getByTestId('reconcile-summary');
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('Matched: 5');
  await expect(summary).toContainText('Missing in Tally: 1');
  await expect(summary).toContainText('Duplicates: 1');
  await page.screenshot({ path: path.join(SHOT_DIR, 'phase5-reconcile-desktop.png'), fullPage: true });
});

test('rules JSON export/import round-trips rules and persists them in active profile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/ledger-rules', { waitUntil: 'networkidle' });

  await page.getByLabel('Counterparty keyword or regex').fill('ACME RENT');
  await page.getByLabel('Target Tally ledger').fill('Office Rent');
  await page.getByRole('button', { name: 'Save rule' }).click();
  await expect(page.getByRole('cell', { name: 'Office Rent' })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export rules JSON' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('paperledger-rules.json');
  const exportPath = path.join(FIXTURE_DIR, 'exported-rules.json');
  await download.saveAs(exportPath);
  const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
  expect(exported.format).toBe('paperledger_rules_v1');
  expect(exported.rules.some((r: { ledgerName: string }) => r.ledgerName === 'Office Rent')).toBe(
    true,
  );

  // Delete rule, then re-import JSON and confirm round-trip
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('cell', { name: 'Office Rent' })).not.toBeVisible();

  await page.locator('#rules-import-input').setInputFiles(exportPath);
  await expect(page.getByRole('status')).toContainText('Imported 1 rule(s)');
  await expect(page.getByRole('cell', { name: 'Office Rent' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'phase5-rules-desktop.png'), fullPage: true });
});

test('batch Contra pairing detects own-account transfer across two bank statements and marks leg 2 warning', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/converter', { waitUntil: 'networkidle' });

  // Upload first file, return to queue, upload second file
  await page.locator('#statement-file-input').setInputFiles(contraOutCsvPath);
  await expect(page.getByRole('heading', { name: 'hdfc-self.csv' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Back to queue' }).click();

  await page.locator('#statement-file-input').setInputFiles(contraInCsvPath);
  await expect(page.getByRole('heading', { name: 'sbi-self.csv' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Back to queue' }).click();

  await expect(page.getByText(/Detected 1 own-account transfer pair\(s\) \(Contra\)/i)).toBeVisible();
  await expect(page.getByText(/50,000\.00/)).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'phase5-contra-desktop.png'), fullPage: true });

  await page.getByRole('button', { name: 'Mark pair as Contra' }).click();
  // Open leg 2 (sbi-self.csv) and verify Contra voucher type & DO NOT double-post warning
  const sbiRow = page.getByRole('row').filter({ hasText: 'sbi-self.csv' });
  await sbiRow.getByRole('button', { name: 'Open review' }).click();
  await expect(page.getByRole('cell', { name: 'Contra' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Own Bank Transfer' })).toBeVisible();
  await page.getByRole('button', { name: 'Focused queue' }).click();
  await expect(page.getByText(/DO NOT double-post/i)).toBeVisible();
});

test('remember-this-counterparty checkbox in row edit modal saves a learned rule to active profile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/converter', { waitUntil: 'networkidle' });

  await page.locator('#statement-file-input').setInputFiles(csvPath);
  await expect(page.getByTestId('suspense-counter')).toContainText('Suspense: 6', { timeout: 15_000 });

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.locator('#ed-ledger').fill('Vendor Learned');
  await page
    .getByLabel('Remember this counterparty as a learned ledger rule for this company')
    .check();
  await page.screenshot({ path: path.join(SHOT_DIR, 'phase5-remember-modal-desktop.png') });
  await page.getByRole('button', { name: /Save & revalidate/i }).click();

  await expect(page.getByRole('status')).toContainText('Learned rule saved for "Vendor Learned"');

  await page.getByRole('link', { name: 'Ledger rules' }).first().click();
  await expect(page.getByRole('cell', { name: 'Vendor Learned' })).toBeVisible();
  await expect(page.getByText(/learned · p100/i)).toBeVisible();
});

test('Privacy page discloses host IP logs, backup retention, and delete-body method accurately', async ({
  page,
}) => {
  await page.goto('/privacy', { waitUntil: 'networkidle' });
  await expect(page.getByText(/Vercel\) can see IP addresses/i)).toBeVisible();
  await expect(page.getByText(/Automated database backups may retain deleted/i)).toBeVisible();
  await expect(page.getByText(/DELETE request body/i).first()).toBeVisible();
});
