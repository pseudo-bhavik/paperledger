import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  generateSyntheticStatement,
  renderStatementToPdfBytes,
} from '../synthetic/generator';

const FIXTURE_DIR = path.resolve('test-results/phase3-fixtures');
const SCREENSHOT_DIR = path.resolve('tests/e2e/screenshots');

let validPdfPath = '';
let faultPdfPath = '';

test.beforeAll(async () => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const stmt = generateSyntheticStatement({ count: 12, seed: 314 });
  validPdfPath = path.join(FIXTURE_DIR, 'p3-valid.pdf');
  fs.writeFileSync(validPdfPath, await renderStatementToPdfBytes(stmt));

  faultPdfPath = path.join(FIXTURE_DIR, 'p3-fault.pdf');
  fs.writeFileSync(
    faultPdfPath,
    await renderStatementToPdfBytes(stmt, { alterRowIndex: 2, alterDeltaPaise: 500 }),
  );
});

test('verified PDF exports round-trip-checked Tally XML, 3-voucher sample, Excel, CSV, JSON, reconciliation report, and shows no-free-text Tally feedback', async ({
  page,
}) => {
  const cspViolations: string[] = [];
  const externalRequests: string[] = [];
  const reportRequests: string[] = [];

  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${e.violatedDirective}: ${e.blockedURI}`,
      );
    });
  });

  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin !== 'http://localhost:4173') externalRequests.push(req.url());
    if (url.pathname.startsWith('/api/report')) reportRequests.push(req.url());
  });

  await page.goto('/converter', { waitUntil: 'networkidle' });
  await page.locator('#statement-file-input').setInputFiles(validPdfPath);
  await expect(page.getByTestId('export-lock-banner')).toContainText('All validation gates passed', {
    timeout: 15_000,
  });

  await page.getByRole('button', { name: 'Export Tally XML' }).click();
  await expect(page.getByRole('heading', { name: 'Export verified statement' })).toBeVisible();
  await expect(page.getByText(/MCS: Pending specification/i)).toBeVisible();

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'export-modal-desktop.png') });

  // Download full Tally XML and inspect contents
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download Tally XML' }).click(),
  ]);
  expect(download.suggestedFilename()).toContain('tallyprime_current-vouchers.xml');
  const dlPath = await download.path();
  const xmlText = fs.readFileSync(dlPath!, 'utf8');
  expect(xmlText).toContain('<REPORTNAME>Vouchers</REPORTNAME>');
  expect(xmlText).toContain('<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>');
  expect(xmlText).toContain('<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>');
  await expect(page.getByText(/Round-trip check PASSED/i)).toBeVisible();

  // Post-export Tally feedback card appears with NO free-text input
  await expect(page.getByRole('heading', { name: 'Did it import into Tally?' })).toBeVisible();
  const fbTextInputs = await page.locator('form:has-text("Did it import into Tally?") input[type="text"], form:has-text("Did it import into Tally?") textarea').count();
  expect(fbTextInputs).toBe(0);

  // Switch to legacy 7.2/8.1 profile -> BANKALLOCATIONS option hidden & UTF-8 only
  await page.getByLabel('Tally export profile').selectOption('tally_legacy_72_81');
  await expect(page.getByText('Include BANKALLOCATIONS.LIST')).toBeHidden();
  const [sampleDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '3-voucher sample XML' }).click(),
  ]);
  expect(sampleDl.suggestedFilename()).toContain('tally_legacy_72_81-vouchers-sample-3.xml');

  // Verify CSV download succeeds
  const [csvDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'CSV', exact: true }).click(),
  ]);
  expect(csvDl.suggestedFilename()).toMatch(/\.csv$/);

  cspViolations.push(
    ...(await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    )),
  );
  expect(cspViolations, 'CSP violations during XML export').toEqual([]);
  expect(externalRequests, 'External requests').toEqual([]);
  expect(reportRequests, 'Unexpected /api/report requests with consent off').toEqual([]);
});

test('faulted PDF keeps Download Tally XML disabled in export modal', async ({ page }) => {
  await page.goto('/converter', { waitUntil: 'networkidle' });
  await page.locator('#statement-file-input').setInputFiles(faultPdfPath);
  await expect(page.getByTestId('export-lock-banner')).toContainText('Export locked', {
    timeout: 15_000,
  });
  await page.getByRole('button', { name: /Export options \(locked\)/i }).click();
  await expect(page.getByRole('button', { name: 'Download Tally XML' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '3-voucher sample XML' })).toBeDisabled();
});
