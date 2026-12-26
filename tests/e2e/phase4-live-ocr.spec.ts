import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const FIXTURE_DIR = path.resolve('test-results/phase4-fixtures');

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
});

test('real local OCR engines (PaddleOCR.js + Tesseract.js) initialize & run on a synthetic scanned PNG under strict CSP with zero external/CDN requests', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const cspViolations: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const externalRequests: string[] = [];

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
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin !== 'http://localhost:4173') {
      externalRequests.push(req.url());
    }
  });

  await page.goto('/converter', { waitUntil: 'networkidle' });

  // Synthesize a clean high-contrast HDFC bank statement PNG via browser canvas
  const pngBytes = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1600;
    c.height = 700;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#111111';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('HDFC BANK', 60, 80);
    ctx.font = '24px sans-serif';
    ctx.fillText('Account No: 50100012345678   IFSC: HDFC0001234', 60, 130);
    ctx.fillText('Opening Balance: 10,000.00', 60, 175);
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText('Date', 60, 250);
    ctx.fillText('Narration', 260, 250);
    ctx.fillText('Debit', 880, 250);
    ctx.fillText('Credit', 1080, 250);
    ctx.fillText('Balance', 1280, 250);
    ctx.font = '24px sans-serif';
    ctx.fillText('01/04/2026', 60, 310);
    ctx.fillText('OFFICE RENT', 260, 310);
    ctx.fillText('2,500.00', 880, 310);
    ctx.fillText('7,500.00', 1280, 310);
    ctx.fillText('02/04/2026', 60, 370);
    ctx.fillText('UPI RECEIPT', 260, 370);
    ctx.fillText('1,000.00', 1080, 370);
    ctx.fillText('8,500.00', 1280, 370);
    ctx.fillText('Closing Balance: 8,500.00', 60, 460);

    const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });

  const pngPath = path.join(FIXTURE_DIR, 'synthetic-scan-hdfc.png');
  fs.writeFileSync(pngPath, Buffer.from(pngBytes));

  await page.locator('#statement-file-input').setInputFiles(pngPath);

  // Wait for ReviewScreen after real dual-engine OCR finishes!
  await page.getByTestId('export-lock-banner').waitFor({ state: 'visible', timeout: 75_000 });

  // Resolve once-per-file date ambiguity prompt if triggered by 01/04 & 02/04
  const ddmmBtn = page.getByRole('button', { name: 'Use dd/mm (Indian)' });
  if ((await ddmmBtn.count()) > 0) {
    await ddmmBtn.click();
    await page.waitForTimeout(200);
  }

  await page.screenshot({
    path: path.resolve('tests/e2e/screenshots/ocr-live-review-desktop.png'),
    fullPage: true,
  });

  const bannerText = await page.getByTestId('export-lock-banner').textContent();
  const bodySnippet = await page.locator('h1').textContent();
  console.log('LIVE_OCR_RESULT:', JSON.stringify({ heading: bodySnippet, bannerText }));

  cspViolations.push(
    ...(await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    )),
  );
  console.log('LIVE_OCR_DIAG:', JSON.stringify({ cspViolations, consoleErrors, pageErrors, externalRequests }));

  expect(externalRequests, 'External origin requests during live OCR').toEqual([]);
  expect(cspViolations, 'CSP violations during live OCR').toEqual([]);
  expect(pageErrors, 'Page errors during live OCR').toEqual([]);
  expect(bannerText).not.toBeNull();
});
