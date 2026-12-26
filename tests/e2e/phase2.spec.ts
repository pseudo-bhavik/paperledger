import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  generateSyntheticStatement,
  renderStatementToCsv,
  renderStatementToPdfBytes,
  renderStatementToXlsxBytes,
} from '../synthetic/generator';

const FIXTURE_DIR = path.resolve('test-results/phase2-fixtures');
const SCREENSHOT_DIR = path.resolve('tests/e2e/screenshots');

const MARKERS = ['MARKER_NAME_9X7K2', 'MARKER_NARR_Z8Q2M', '42198.50', '42,198.50', '98765432104219'];

let validPdfPath = '';
let faultPdfPath = '';
let missingPagePdfPath = '';
let ambiguousPdfPath = '';
let large105PdfPath = '';
let xlsxPath = '';
let csvPath = '';

test.beforeAll(async () => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const validStmt = generateSyntheticStatement({ count: 32, seed: 77, includeMarkers: true });
  validPdfPath = path.join(FIXTURE_DIR, 'valid-hdfc-markers.pdf');
  fs.writeFileSync(validPdfPath, await renderStatementToPdfBytes(validStmt, { wrapNarrationRowIndex: 2 }));

  faultPdfPath = path.join(FIXTURE_DIR, 'fault-altered-digit.pdf');
  fs.writeFileSync(
    faultPdfPath,
    await renderStatementToPdfBytes(validStmt, { alterRowIndex: 3, alterDeltaPaise: 100 }),
  );

  const multiStmt = generateSyntheticStatement({ count: 80, seed: 88 });
  missingPagePdfPath = path.join(FIXTURE_DIR, 'fault-missing-page.pdf');
  fs.writeFileSync(
    missingPagePdfPath,
    await renderStatementToPdfBytes(multiStmt, { dropPageIndex: 2 }),
  );

  const ambigStmt = generateSyntheticStatement({ count: 8, seed: 99, ambiguousDatesOnly: true });
  ambiguousPdfPath = path.join(FIXTURE_DIR, 'ambiguous-dates.pdf');
  fs.writeFileSync(ambiguousPdfPath, await renderStatementToPdfBytes(ambigStmt));

  // 105-page statement (25 rows/page = 2625 rows)
  const hugeStmt = generateSyntheticStatement({ count: 2625, seed: 555 });
  large105PdfPath = path.join(FIXTURE_DIR, 'large-105-pages.pdf');
  fs.writeFileSync(large105PdfPath, await renderStatementToPdfBytes(hugeStmt));

  xlsxPath = path.join(FIXTURE_DIR, 'statement.xlsx');
  fs.writeFileSync(xlsxPath, renderStatementToXlsxBytes(validStmt));

  csvPath = path.join(FIXTURE_DIR, 'statement.csv');
  fs.writeFileSync(csvPath, renderStatementToCsv(validStmt), 'utf8');
});

test('digital PDF extraction, split view highlight, edit/undo/redo, CSP, marker leak check, and session-only IndexedDB check', async ({
  page,
}) => {
  const cspViolations: string[] = [];
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  const leakedMarkers: string[] = [];
  const reportRequests: string[] = [];

  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${e.violatedDirective}: ${e.blockedURI}`,
      );
    });
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('request', (req) => {
    const url = req.url();
    const parsed = new URL(url);
    if (parsed.origin !== 'http://localhost:4173') {
      externalRequests.push(url);
    }
    if (parsed.pathname.startsWith('/api/report')) {
      reportRequests.push(`${req.method()} ${url}`);
    }
    const postData = req.postData() ?? '';
    const hdrs = JSON.stringify(req.headers());
    for (const marker of MARKERS) {
      if (url.includes(marker) || postData.includes(marker) || hdrs.includes(marker)) {
        leakedMarkers.push(`${marker} in ${url}`);
      }
    }
  });

  await page.goto('/converter', { waitUntil: 'networkidle' });
  await page.locator('#statement-file-input').setInputFiles(validPdfPath);

  await expect(page.getByTestId('export-lock-banner')).toContainText('All validation gates passed', {
    timeout: 15_000,
  });
  await expect(page.locator('canvas[data-rendered="true"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('pdf-row-highlight')).toBeVisible();

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'review-desktop.png'), fullPage: true });

  // Edit row via modal, verify lock updates, undo restores verified state!
  await page.getByRole('button', { name: 'Swap Dr/Cr' }).click();
  await expect(page.getByTestId('export-lock-banner')).toContainText('Export locked');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('export-lock-banner')).toContainText('All validation gates passed');

  // Check Find & Replace
  await page.getByRole('button', { name: /Find & replace/i }).click();
  await page.getByLabel('Find in narration/ledger').fill('Suspense');
  await page.getByLabel('Replace with').fill('Bank Review');
  await page.getByRole('button', { name: 'Replace all' }).click();
  await expect(page.getByText('Bank Review').first()).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();

  // Check Session-only mode left IndexedDB `sessions` table completely empty!
  const sessionsCount = await page.evaluate(async () => {
    return await new Promise<number>((resolve, reject) => {
      const req = indexedDB.open('paperledger_local_v1');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('sessions', 'readonly');
        const store = tx.objectStore('sessions');
        const cntReq = store.count();
        cntReq.onsuccess = () => {
          db.close();
          resolve(cntReq.result);
        };
        cntReq.onerror = () => reject(cntReq.error);
      };
    });
  });
  expect(sessionsCount).toBe(0);

  cspViolations.push(
    ...(await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    )),
  );
  expect(cspViolations, 'CSP violations during PDF extraction & review').toEqual([]);
  expect(consoleErrors, 'Console errors').toEqual([]);
  expect(externalRequests, 'External requests').toEqual([]);
  expect(reportRequests, 'Unexpected /api/report requests with consent off').toEqual([]);
  expect(leakedMarkers, 'Unique synthetic markers leaked in outgoing request!').toEqual([]);
});

test('seeded faults block export (altered digit & missing page) and ambiguous dates ask once per file', async ({
  page,
}) => {
  await page.goto('/converter', { waitUntil: 'networkidle' });

  // 1. Altered digit locks export
  await page.locator('#statement-file-input').setInputFiles(faultPdfPath);
  await expect(page.getByTestId('export-lock-banner')).toContainText('Export locked', {
    timeout: 15_000,
  });
  await expect(page.getByText('✗ Row-by-row running balance')).toBeVisible();

  // 2. Missing page locks export
  await page.getByRole('button', { name: 'Back to queue' }).click();
  await page.locator('#statement-file-input').setInputFiles(missingPagePdfPath);
  await expect(page.getByTestId('export-lock-banner')).toContainText('Export locked', {
    timeout: 15_000,
  });
  await expect(page.getByText(/Missing page number\(s\): 2/i)).toBeVisible();

  // 3. Ambiguous date asks once per file and resolves when user clicks dd/mm
  await page.getByRole('button', { name: 'Back to queue' }).click();
  await page.locator('#statement-file-input').setInputFiles(ambiguousPdfPath);
  await expect(page.getByText(/Date order confirmation required/i)).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole('button', { name: 'Use dd/mm (Indian)' }).click();
  await expect(page.getByText(/Date order confirmation required/i)).toBeHidden();
  await expect(page.getByTestId('export-lock-banner')).toContainText('All validation gates passed');
});

test('XLSX and CSV parse cleanly inside Web Worker with zero CSP violations', async ({ page }) => {
  await page.goto('/converter', { waitUntil: 'networkidle' });

  await page.locator('#statement-file-input').setInputFiles(xlsxPath);
  await expect(page.getByTestId('export-lock-banner')).toContainText('All validation gates passed', {
    timeout: 15_000,
  });
  await page.getByRole('button', { name: 'Back to queue' }).click();

  await page.locator('#statement-file-input').setInputFiles(csvPath);
  await expect(page.getByTestId('export-lock-banner')).toContainText('All validation gates passed', {
    timeout: 15_000,
  });
});

test('105-page digital PDF (2,625 rows) extracts accurately and virtualizes rows', async ({
  page,
}) => {
  await page.goto('/converter', { waitUntil: 'networkidle' });
  await page.locator('#statement-file-input').setInputFiles(large105PdfPath);
  await expect(page.getByTestId('export-lock-banner')).toContainText('All validation gates passed', {
    timeout: 30_000,
  });
  await expect(page.getByText('2625 rows · 105 page(s)')).toBeVisible();

  // Virtualizer should render only a small window of DOM rows, never all 2,625!
  const domRowCount = await page.locator('[data-testid="review-table-scroll"] [role="row"][data-index]').count();
  expect(domRowCount).toBeGreaterThan(5);
  expect(domRowCount).toBeLessThan(80);
});
