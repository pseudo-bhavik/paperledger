import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('/admin passes WCAG 2.1 AA accessibility audit on both login and authenticated views', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let authed = false;

  await page.route('**/api/admin', (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      authed = true;
      void route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"authenticated":true}' });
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
        totals: { totalReports: 4, todayReports: 2, dailyCap: 5000, verifiedEditedReports: 1, autoHealsRevertedReports: 1 },
        priorityFailures: [
          {
            reportId: 'cccc3333-3333-4333-8333-333333333333',
            revision: 2,
            trigger: 'session_end',
            bankId: 'hdfc',
            appVersion: '0.1.0-beta.1',
            releaseId: 'build-local-beta1',
            verifiedEditedTotal: 1,
            autoHealsRevertedTotal: 1,
            allFlaggedConfirmed: true,
            verifiedEditedByUser: { date: 0, debit: 1, credit: 0, balance: 0, reference: 0, narration: 0 },
            autoHealsReverted: { date: 0, debit: 0, credit: 0, balance: 1, reference: 0, narration: 0 },
            updatedAt: '2026-12-26T12:00:00Z',
          },
        ],
        failureGroups: [{ bankId: 'hdfc', appVersion: '0.1.0-beta.1', errorCode: 'BAL_MISMATCH', count: 1, verifiedEditedSum: 1, autoHealsRevertedSum: 1 }],
        unknownBankFingerprints: [{ fingerprint: '0123456789abcdef', bankId: 'unknown', count: 2 }],
        tallyFeedbackMatrix: [{ exportProfile: 'tallyprime_current', tallyVersion: 'tallyprime_6_plus', imported: true, errorCategory: 'none', count: 3 }],
      }),
    });
  });

  await page.goto('/admin', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Admin sign in' })).toBeVisible();
  const loginAudit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(loginAudit.violations, `/admin login axe violations`).toEqual([]);

  await page.getByLabel('Admin password').fill('pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /1\. Priority-0 release blockers/i })).toBeVisible();

  const dashAudit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(dashAudit.violations, `/admin dashboard axe violations`).toEqual([]);
});

test('dist/ contains zero publicly exposed .js.map files after build', async () => {
  const distDir = path.resolve('dist');
  const maps: string[] = [];
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith('.js.map')) maps.push(full);
    }
  };
  walk(distDir);
  expect(maps, 'No .js.map files may remain in dist/').toEqual([]);
});
