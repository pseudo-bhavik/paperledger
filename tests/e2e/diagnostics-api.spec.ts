import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const FIXTURE_DIR = path.resolve('test-results/diag-api-fixtures');
const SHOT_DIR = path.resolve('tests/e2e/screenshots');
const MARKER_NAME = 'SECRET_CLIENT_ZZ9911';
const MARKER_NARR = 'SECRET_NARR_XX8822';
const MARKER_AMOUNT = '43219.87';
const MARKER_REF = 'UTR776655443322';

let markerCsvPath = '';

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  markerCsvPath = path.join(FIXTURE_DIR, 'marker-stmt.csv');
  fs.writeFileSync(
    markerCsvPath,
    [
      '"HDFC BANK"',
      `"Account Holder: ${MARKER_NAME}"`,
      '"Account No: 50100012345678"',
      '"Statement Period: 01/04/2026 to 30/04/2026"',
      '"Opening Balance: 1,00,000.00"',
      'Date,Narration,Chq/Ref No,Debit,Credit,Balance',
      `05/04/2026,"UPI/${MARKER_NARR}/${MARKER_NAME}",${MARKER_REF},${MARKER_AMOUNT},,56780.13`,
      '"Closing Balance: 56,780.13"',
    ].join('\n'),
    'utf8',
  );
});

test('with consent OFF, zero /api/report requests are made across upload, edit, and close', async ({
  page,
}) => {
  const reportRequests: string[] = [];
  await page.route('**/api/report', (route) => {
    reportRequests.push(route.request().postData() ?? '');
    void route.fulfill({ status: 201, contentType: 'application/json', body: '{"ok":true}' });
  });

  await page.goto('/converter', { waitUntil: 'networkidle' });
  await page.locator('#statement-file-input').setInputFiles(markerCsvPath);
  await expect(page.getByRole('heading', { name: 'marker-stmt.csv' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.locator('#ed-dr').fill('43220.00');
  await page.getByRole('button', { name: /Save & revalidate/i }).click();
  await page.getByRole('button', { name: 'Back to queue' }).click();

  expect(reportRequests).toEqual([]);
});

test('with consent ON, sends revision 1 on conversion, revision 2 on session_end with verifiedEditedByUser, masked skeleton, and zero marker leaks', async ({
  page,
}) => {
  const sentBodies: Record<string, unknown>[] = [];
  await page.route('**/api/report', (route) => {
    const raw = route.request().postData() ?? '{}';
    // Hard leak assertion: unique marker values MUST NEVER appear in any outgoing request!
    expect(raw).not.toContain(MARKER_NAME);
    expect(raw).not.toContain(MARKER_NARR);
    expect(raw).not.toContain(MARKER_AMOUNT);
    expect(raw).not.toContain(MARKER_REF);
    expect(raw).not.toContain('50100012345678');
    sentBodies.push(JSON.parse(raw) as Record<string, unknown>);
    void route.fulfill({ status: 201, contentType: 'application/json', body: '{"ok":true,"stored":true}' });
  });

  await page.goto('/converter', { waitUntil: 'networkidle' });
  await page.getByLabel(/Help improve PaperLedger Beta/i).check();
  await page.locator('#statement-file-input').setInputFiles(markerCsvPath);
  await expect(page.getByRole('heading', { name: 'marker-stmt.csv' })).toBeVisible({ timeout: 15_000 });

  // Wait for revision 1 (conversion_complete)
  await expect.poll(() => sentBodies.length).toBeGreaterThanOrEqual(1);
  const r1 = sentBodies[0] as {
    revision: number;
    trigger: string;
    consentVersion: string;
    validation: { finalGatesNotRun: string[] };
  };
  expect(r1.revision).toBe(1);
  expect(r1.trigger).toBe('conversion_complete');
  expect(r1.consentVersion).toBe('2026-12-26.v1');
  expect(r1.validation.finalGatesNotRun).toContain('SUMMARY_TOTALS');

  // Preview masked layout skeleton (separate per-report opt-in)
  await page.getByRole('button', { name: 'Preview layout skeleton' }).click();
  const preText = await page.locator('pre').textContent();
  expect(preText).toBeTruthy();
  expect(preText).not.toContain(MARKER_NAME);
  expect(preText).not.toContain(MARKER_NARR);
  expect(preText).not.toContain(MARKER_AMOUNT);
  await page.getByRole('button', { name: 'Send this exact skeleton' }).click();
  await expect(page.getByRole('status')).toContainText('Masked layout skeleton sent');
  await page.getByRole('button', { name: 'Close' }).click();

  // Edit a verified debit value -> closing review sends revision 2 with verifiedEditedByUser.debit === 1
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.locator('#ed-dr').fill('43220.00');
  await page.getByRole('button', { name: /Save & revalidate/i }).click();
  await page.getByRole('button', { name: 'Back to queue' }).click();

  await expect
    .poll(() =>
      sentBodies.some(
        (b) => b['kind'] === 'conversion_report' && b['revision'] === 2 && b['trigger'] === 'session_end',
      ),
    )
    .toBe(true);

  const r2 = sentBodies.find(
    (b) => b['kind'] === 'conversion_report' && b['revision'] === 2,
  ) as { fieldFeedback: { verifiedEditedByUser: { debit: number } } };
  expect(r2.fieldFeedback.verifiedEditedByUser.debit).toBe(1);
});

test('/admin signs in and pins both Priority-0 failures (verified edited & auto-heals reverted) at top', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let authed = false;
  await page.route('**/api/admin', (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData() ?? '{}') as { action: string };
      if (body.action === 'login') {
        authed = true;
        void route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"authenticated":true}' });
        return;
      }
      authed = false;
      void route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"authenticated":false}' });
      return;
    }
    if (!authed) {
      void route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthorized"}' });
      return;
    }
    void route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        totals: {
          totalReports: 12,
          todayReports: 3,
          dailyCap: 5000,
          verifiedEditedReports: 1,
          autoHealsRevertedReports: 1,
        },
        priorityFailures: [
          {
            reportId: 'cccc3333-3333-4333-8333-333333333333',
            revision: 2,
            trigger: 'session_end',
            bankId: 'hdfc',
            appVersion: '0.1.0-beta.1',
            releaseId: 'build-20261226-abc',
            verifiedEditedTotal: 1,
            autoHealsRevertedTotal: 0,
            allFlaggedConfirmed: true,
            verifiedEditedByUser: { date: 0, debit: 1, credit: 0, balance: 0, reference: 0, narration: 0 },
            autoHealsReverted: { date: 0, debit: 0, credit: 0, balance: 0, reference: 0, narration: 0 },
            updatedAt: '2026-12-26T12:00:00Z',
          },
          {
            reportId: 'bbbb2222-2222-4222-8222-222222222222',
            revision: 2,
            trigger: 'export',
            bankId: 'sbi',
            appVersion: '0.1.0-beta.1',
            releaseId: 'build-20261226-abc',
            verifiedEditedTotal: 0,
            autoHealsRevertedTotal: 2,
            allFlaggedConfirmed: true,
            verifiedEditedByUser: { date: 0, debit: 0, credit: 0, balance: 0, reference: 0, narration: 0 },
            autoHealsReverted: { date: 0, debit: 0, credit: 1, balance: 1, reference: 0, narration: 0 },
            updatedAt: '2026-12-26T11:55:00Z',
          },
        ],
        failureGroups: [
          { bankId: 'hdfc', appVersion: '0.1.0-beta.1', errorCode: 'BAL_MISMATCH', count: 2, verifiedEditedSum: 1, autoHealsRevertedSum: 0 },
          { bankId: 'sbi', appVersion: '0.1.0-beta.1', errorCode: 'OCR_DISAGREEMENT', count: 3, verifiedEditedSum: 0, autoHealsRevertedSum: 2 },
        ],
        unknownBankFingerprints: [{ fingerprint: '9c3f1a70b8e42d15', bankId: 'unknown', count: 4 }],
        tallyFeedbackMatrix: [{ exportProfile: 'tallyprime_current', tallyVersion: 'tallyprime_6_plus', imported: true, errorCategory: 'none', count: 5 }],
      }),
    });
  });

  await page.goto('/admin', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Admin sign in' })).toBeVisible();
  await page.getByLabel('Admin password').fill('test-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('heading', { name: /1\. Priority-0 release blockers/i })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Verified edited' }).first()).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Auto-heals reverted' }).first()).toBeVisible();
  await expect(page.getByText(/debit: 1/)).toBeVisible();
  await expect(page.getByText(/credit: 1, balance: 1/)).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'admin-desktop.png'), fullPage: true });
});
