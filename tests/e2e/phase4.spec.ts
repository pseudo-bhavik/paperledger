import path from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve('tests/e2e/screenshots');

test('self-hosted OCR asset pack downloads with SHA-256 verification into Cache API under strict CSP and zero external requests', async ({
  page,
}) => {
  const cspViolations: string[] = [];
  const externalRequests: string[] = [];
  const cdnHits: string[] = [];

  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${e.violatedDirective}: ${e.blockedURI}`,
      );
    });
  });

  page.on('request', (req) => {
    const url = req.url();
    const parsed = new URL(url);
    if (parsed.origin !== 'http://localhost:4173') {
      externalRequests.push(url);
    }
    if (/jsdelivr|unpkg|bcebos|githubusercontent|googleapis/i.test(url)) {
      cdnHits.push(url);
    }
  });

  await page.goto('/converter', { waitUntil: 'networkidle' });
  await expect(page.getByText('Offline scan OCR pack (PaddleOCR.js + Tesseract.js)')).toBeVisible();
  await expect(page.getByText('Mode: WASM multi-thread / WebGPU')).toBeVisible();

  await page.getByRole('button', { name: 'Download offline OCR pack' }).click();
  await expect(page.getByText('Cached offline (verified)')).toBeVisible({ timeout: 30_000 });

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ocr-pack-desktop.png'), fullPage: true });

  // Verify Cache API holds the exact self-hosted models
  const cachedCount = await page.evaluate(async () => {
    const cache = await caches.open('paperledger-ocr-pack-v1');
    const keys = await cache.keys();
    return keys.length;
  });
  expect(cachedCount).toBe(6);

  cspViolations.push(
    ...(await page.evaluate(
      () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
    )),
  );
  expect(cspViolations, 'CSP violations during OCR asset caching').toEqual([]);
  expect(externalRequests, 'External origin requests').toEqual([]);
  expect(cdnHits, 'CDN requests blocked').toEqual([]);
});
