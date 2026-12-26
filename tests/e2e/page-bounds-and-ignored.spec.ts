import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { expect, test } from '@playwright/test';

const FIXTURE_DIR = path.resolve('test-results/page-bounds-fixtures');

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
});

async function renderPagePng(
  page: import('@playwright/test').Page,
  spec: {
    lines: { text: string; x: number; y: number; bold?: boolean; size?: number }[];
  },
): Promise<Uint8Array> {
  const bytes = await page.evaluate(async (s) => {
    const c = document.createElement('canvas');
    c.width = 1650;
    c.height = 2334;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#111111';
    for (const l of s.lines) {
      ctx.font = `${l.bold ? 'bold ' : ''}${l.size ?? 23}px sans-serif`;
      ctx.fillText(l.text, l.x, l.y);
    }
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, spec);
  return Uint8Array.from(bytes);
}

test('preserves real transactions at the very top of headerless page 2 and right above page-bottom footer', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/converter', { waitUntil: 'networkidle' });

  const p1 = await renderPagePng(page, {
    lines: [
      { text: 'HDFC BANK', x: 55, y: 80, bold: true, size: 32 },
      { text: 'Account No: 50100088112233   IFSC: HDFC0001122', x: 55, y: 124 },
      { text: 'Opening Balance: 20,000.00', x: 55, y: 168 },
      { text: 'Date', x: 55, y: 240, bold: true },
      { text: 'Narration', x: 260, y: 240, bold: true },
      { text: 'Debit', x: 920, y: 240, bold: true },
      { text: 'Credit', x: 1140, y: 240, bold: true },
      { text: 'Balance', x: 1360, y: 240, bold: true },
      { text: '14/04/2026', x: 55, y: 310 },
      { text: 'FIRST PAGE TOP TXN', x: 260, y: 310 },
      { text: '2,000.00', x: 920, y: 310 },
      { text: '18,000.00', x: 1360, y: 310 },
      // Real transaction RIGHT at the bottom of page 1 above Page 1 of 2!
      { text: '16/04/2026', x: 55, y: 2180 },
      { text: 'PAGE ONE BOTTOM TXN', x: 260, y: 2180 },
      { text: '1,500.00', x: 920, y: 2180 },
      { text: '16,500.00', x: 1360, y: 2180 },
      { text: 'Page 1 of 2', x: 1450, y: 2270, size: 18 },
    ],
  });

  // Page 2 has NO repeated header — a REAL transaction sits right at y=85!
  const p2 = await renderPagePng(page, {
    lines: [
      { text: '18/04/2026', x: 55, y: 85 },
      { text: 'HEADERLESS TOP TXN', x: 260, y: 85 },
      { text: '3,500.00', x: 1140, y: 85 },
      { text: '20,000.00', x: 1360, y: 85 },
      { text: '21/04/2026', x: 55, y: 2150 },
      { text: 'PAGE TWO BOTTOM TXN', x: 260, y: 2150 },
      { text: '500.00', x: 920, y: 2150 },
      { text: '19,500.00', x: 1360, y: 2150 },
      { text: 'Closing Balance: 19,500.00', x: 55, y: 2235 },
      { text: 'Page 2 of 2', x: 1450, y: 2285, size: 18 },
    ],
  });

  const pdfDoc = await PDFDocument.create();
  for (const b of [p1, p2]) {
    const img = await pdfDoc.embedPng(b);
    pdfDoc.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
  }
  const pdfPath = path.join(FIXTURE_DIR, 'bounds-headerless.pdf');
  fs.writeFileSync(pdfPath, await pdfDoc.save());

  await page.locator('#statement-file-input').setInputFiles(pdfPath);
  await page.getByTestId('export-lock-banner').waitFor({ state: 'visible', timeout: 90_000 });

  await page.getByRole('button', { name: /Export options|Export Tally XML/i }).click();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Reconciliation report' }).click(),
  ]);
  const recPath = path.join(FIXTURE_DIR, 'bounds-headerless-rec.json');
  await dl.saveAs(recPath);
  const rec = JSON.parse(fs.readFileSync(recPath, 'utf8')) as {
    auditTrail: { date: string | null; debitPaise: number | null; creditPaise: number | null; balancePaise: number | null }[];
  };
  expect(rec.auditTrail.length).toBe(4);
  expect(rec.auditTrail.map((r) => r.date)).toEqual([
    '2026-04-14',
    '2026-04-16',
    '2026-04-18',
    '2026-04-21',
  ]);
  expect(rec.auditTrail.map((r) => r.balancePaise)).toEqual([1800000, 1650000, 2000000, 1950000]);
});

test('shows ignored pre-header lines visibly and locks export if any ignored line contains a date or amount', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/converter', { waitUntil: 'networkidle' });

  const p1 = await renderPagePng(page, {
    lines: [
      { text: 'HDFC BANK', x: 55, y: 80, bold: true, size: 32 },
      { text: 'Opening Balance: 10,000.00', x: 55, y: 140 },
      { text: 'Date', x: 55, y: 215, bold: true },
      { text: 'Narration', x: 260, y: 215, bold: true },
      { text: 'Debit', x: 920, y: 215, bold: true },
      { text: 'Credit', x: 1140, y: 215, bold: true },
      { text: 'Balance', x: 1360, y: 215, bold: true },
      { text: '14/04/2026', x: 55, y: 290 },
      { text: 'RENT APRIL', x: 260, y: 290 },
      { text: '1,000.00', x: 920, y: 290 },
      { text: '9,000.00', x: 1360, y: 290 },
    ],
  });

  // Page 2 accidentally has a REAL transaction line placed ABOVE the repeated header!
  const p2 = await renderPagePng(page, {
    lines: [
      { text: '15/04/2026 STRAY TXN 250.00', x: 55, y: 85 },
      { text: 'Date', x: 55, y: 170, bold: true },
      { text: 'Narration', x: 260, y: 170, bold: true },
      { text: 'Debit', x: 920, y: 170, bold: true },
      { text: 'Credit', x: 1140, y: 170, bold: true },
      { text: 'Balance', x: 1360, y: 170, bold: true },
      { text: '16/04/2026', x: 55, y: 245 },
      { text: 'POWER BILL', x: 260, y: 245 },
      { text: '500.00', x: 920, y: 245 },
      { text: '8,500.00', x: 1360, y: 245 },
      { text: 'Closing Balance: 8,500.00', x: 55, y: 340 },
    ],
  });

  const pdfDoc = await PDFDocument.create();
  for (const b of [p1, p2]) {
    const img = await pdfDoc.embedPng(b);
    pdfDoc.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
  }
  const pdfPath = path.join(FIXTURE_DIR, 'ignored-risky-banner.pdf');
  fs.writeFileSync(pdfPath, await pdfDoc.save());

  await page.locator('#statement-file-input').setInputFiles(pdfPath);
  await page.getByTestId('export-lock-banner').waitFor({ state: 'visible', timeout: 90_000 });

  await expect(page.getByTestId('ignored-lines-panel')).toBeVisible();
  await expect(page.getByTestId('ignored-lines-panel')).toContainText('DATE/AMT');
  await expect(page.getByTestId('ignored-lines-panel')).toContainText('15/04/2026');
  await expect(page.getByTestId('export-lock-banner')).toContainText('Export locked');

  // Image crop renders from the source PDF page
  const crop = page.getByTestId('ignored-line-crop').first();
  await expect(crop).toHaveAttribute('data-rendered', 'true', { timeout: 10_000 });

  // Flow A: "Add as transaction" opens edit modal, logs resolution & re-runs checks
  await page.getByRole('button', { name: 'Add as transaction' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByText(/Added from ignored line/i).or(page.locator('#ed-narr'))).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).first().click();
  await expect(page.getByTestId('ignored-lines-panel')).toContainText(/Added as transaction/i);

  // Confirm resolution appears inside reconciliation JSON audit log
  await page.getByRole('button', { name: /Export options|Export Tally XML/i }).click();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Reconciliation report' }).click(),
  ]);
  const recPath = path.join(FIXTURE_DIR, 'ignored-added-rec.json');
  await dl.saveAs(recPath);
  const rec = JSON.parse(fs.readFileSync(recPath, 'utf8')) as {
    ignoredLines: { resolution?: string; hasDateOrAmount: boolean }[];
    validation: { rowCount: number };
  };
  expect(rec.validation.rowCount).toBe(3);
  expect(rec.ignoredLines.some((l) => l.hasDateOrAmount && l.resolution === 'added_as_txn')).toBe(true);
});

test('"Confirm not a transaction" shows crop, logs choice, removes ignored-line lock, and re-runs all checks', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/converter', { waitUntil: 'networkidle' });

  const p1 = await renderPagePng(page, {
    lines: [
      { text: 'HDFC BANK', x: 55, y: 80, bold: true, size: 32 },
      { text: 'Opening Balance: 10,000.00', x: 55, y: 140 },
      { text: 'Date', x: 55, y: 215, bold: true },
      { text: 'Narration', x: 260, y: 215, bold: true },
      { text: 'Debit', x: 920, y: 215, bold: true },
      { text: 'Credit', x: 1140, y: 215, bold: true },
      { text: 'Balance', x: 1360, y: 215, bold: true },
      { text: '14/04/2026', x: 55, y: 290 },
      { text: 'RENT APRIL', x: 260, y: 290 },
      { text: '1,000.00', x: 920, y: 290 },
      { text: '9,000.00', x: 1360, y: 290 },
    ],
  });

  // Page 2 has a harmless printed date stamp above the repeated header (triggers ignored-line lock until user confirms)
  const p2 = await renderPagePng(page, {
    lines: [
      { text: 'Generated On 16/04/2026', x: 55, y: 85 },
      { text: 'Date', x: 55, y: 170, bold: true },
      { text: 'Narration', x: 260, y: 170, bold: true },
      { text: 'Debit', x: 920, y: 170, bold: true },
      { text: 'Credit', x: 1140, y: 170, bold: true },
      { text: 'Balance', x: 1360, y: 170, bold: true },
      { text: '16/04/2026', x: 55, y: 245 },
      { text: 'POWER BILL', x: 260, y: 245 },
      { text: '500.00', x: 920, y: 245 },
      { text: '8,500.00', x: 1360, y: 245 },
      { text: 'Closing Balance: 8,500.00', x: 55, y: 340 },
    ],
  });

  const pdfDoc = await PDFDocument.create();
  for (const b of [p1, p2]) {
    const img = await pdfDoc.embedPng(b);
    pdfDoc.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
  }
  const pdfPath = path.join(FIXTURE_DIR, 'ignored-confirm-not-txn.pdf');
  fs.writeFileSync(pdfPath, await pdfDoc.save());

  await page.locator('#statement-file-input').setInputFiles(pdfPath);
  await page.getByTestId('export-lock-banner').waitFor({ state: 'visible', timeout: 90_000 });

  await expect(page.getByTestId('export-lock-banner')).toContainText('ignored line(s) contain a date or amount');
  await expect(page.getByTestId('ignored-line-crop').first()).toHaveAttribute('data-rendered', 'true', {
    timeout: 10_000,
  });

  await page.getByRole('button', { name: 'Confirm not a transaction' }).first().click();
  await expect(page.getByTestId('ignored-lines-panel')).toContainText(/Confirmed not a transaction/i);
  // Export banner must no longer cite ignored lines after resolution!
  await expect(page.getByTestId('export-lock-banner')).not.toContainText('ignored line(s) contain a date or amount');
});
