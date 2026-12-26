import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve('tests/e2e/screenshots');

test.beforeAll(() => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
});

test('headers, crossOriginIsolated, zero CSP violations, zero external requests, and zero report posts', async ({
  page,
}) => {
  const cspViolations: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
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

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin !== 'http://localhost:4173') {
      externalRequests.push(req.url());
    }
    if (url.pathname.startsWith('/api/report')) {
      reportRequests.push(`${req.method()} ${req.url()}`);
    }
  });

  const resp = await page.goto('/', { waitUntil: 'networkidle' });
  expect(resp?.headers()['cross-origin-opener-policy']).toBe('same-origin');
  expect(resp?.headers()['cross-origin-embedder-policy']).toBe('require-corp');
  expect(resp?.headers()['x-content-type-options']).toBe('nosniff');
  expect(resp?.headers()['referrer-policy']).toBe('no-referrer');
  expect(resp?.headers()['content-security-policy']).toContain("default-src 'self'");
  expect(resp?.headers()['content-security-policy']).toContain("'wasm-unsafe-eval'");

  const isolated = await page.evaluate(() => self.crossOriginIsolated);
  expect(isolated).toBe(true);

  await expect(page.getByText('PaperLedger', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Beta', { exact: true }).first()).toBeVisible();

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'home-desktop.png'), fullPage: true });

  // Visit every route cleanly WITHOUT injecting axe-core so CSP checks test the pure app.
  const navLabels = ['Converter', 'Supported banks', 'Ledger rules', 'Guides', 'Privacy'];
  for (const label of navLabels) {
    await page.getByRole('link', { name: label }).first().click();
    await page.waitForTimeout(150);
    const slug = label.toLowerCase().replace(/\s+/g, '-');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${slug}-desktop.png`), fullPage: true });
  }

  // Verify honest Beta / unverified labels
  await page.getByRole('link', { name: 'Supported banks' }).first().click();
  await expect(page.getByText('Not yet verified with real files').first()).toBeVisible();
  await expect(page.getByText('Pending specification & sample file')).toBeVisible();

  const collectedViolations = await page.evaluate(
    () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
  );
  cspViolations.push(...collectedViolations);

  expect(cspViolations, 'CSP violations').toEqual([]);
  expect(consoleErrors, 'Console errors').toEqual([]);
  expect(pageErrors, 'Page errors').toEqual([]);
  expect(externalRequests, 'External origin requests').toEqual([]);
  expect(reportRequests, 'Unexpected /api/report requests with consent off').toEqual([]);
});

test('WCAG 2.1 AA accessibility audit across all routes', async ({ page }) => {
  await page.goto('/', { waitUntil: 'networkidle' });
  const homeAxe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(homeAxe.violations, 'Axe violations on Home').toEqual([]);

  const navLabels = ['Converter', 'Supported banks', 'Ledger rules', 'Guides', 'Privacy'];
  for (const label of navLabels) {
    await page.getByRole('link', { name: label }).first().click();
    await page.waitForTimeout(150);
    const axeResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(axeResults.violations, `Axe violations on ${label}`).toEqual([]);
  }
});

test('interactive profile, session-only default, consent unticked default, delete-all, and mobile layout', async ({
  page,
}) => {
  await page.goto('/converter', { waitUntil: 'networkidle' });

  // Session-only ON by default, consent OFF by default
  const sessionCheckbox = page.getByLabel(/Session-only mode/i);
  await expect(sessionCheckbox).toBeChecked();
  const consentCheckbox = page.getByLabel(/Help improve PaperLedger Beta/i);
  await expect(consentCheckbox).not.toBeChecked();

  // Create profile & switch
  await page.getByRole('link', { name: 'Ledger rules' }).first().click();
  await page.getByLabel('Company / client label').fill('Synthetic Traders LLP');
  await page.getByLabel(/Default Tally bank ledger/i).fill('SBI Current A/c');
  await page.getByRole('button', { name: 'Create local profile' }).click();
  await expect(page.getByRole('cell', { name: /Synthetic Traders LLP/ })).toBeVisible();

  // Toggle consent on then withdraw on Privacy page
  await page.getByRole('link', { name: 'Privacy' }).first().click();
  await page.getByLabel(/Help improve PaperLedger Beta/i).check();
  await expect(page.getByText('Opted in', { exact: true })).toBeVisible();
  await page.getByLabel(/Help improve PaperLedger Beta/i).uncheck();
  await expect(page.getByText('Off (default)')).toBeVisible();

  // Delete all my data confirmation flow
  await page.getByRole('button', { name: 'Delete all my data' }).click();
  await page.getByRole('button', { name: 'Confirm permanent delete' }).click();
  await expect(page.getByText(/has been deleted/i)).toBeVisible();

  // Mobile responsive check (no horizontal overflow)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'PaperLedger Beta home' }).click();
  await page.waitForTimeout(150);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'home-mobile.png'), fullPage: true });
});

test('service worker activates and serves the app offline', async ({ page, context }) => {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.waitForFunction(async () => {
    if (!('serviceWorker' in navigator)) return false;
    const reg = await navigator.serviceWorker.ready;
    return !!reg.active;
  });

  // Reload once so the active SW controls the page, then go offline.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await expect(page.getByText('Offline cache: Ready')).toBeVisible();

  await context.setOffline(true);
  await page.goto('/guides', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: /Importing into TallyPrime/i })).toBeVisible();
  await expect(page.getByText('Network: Offline')).toBeVisible();
  await context.setOffline(false);
});
