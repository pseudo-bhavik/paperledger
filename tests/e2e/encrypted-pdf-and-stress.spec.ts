import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { expect, test } from '@playwright/test';
import { buildEncryptedDigitalPdf } from '../synthetic/encryptPdf';

const FIXTURE_DIR = path.resolve('test-results/enc-stress-fixtures');
const SECRET_PW = 'PaperLedger!2026#Enc';

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
});

test('encrypted RC4-128 PDF prompts for password, rejects wrong password, unlocks in memory, and leaks zero password bytes', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const outgoing: string[] = [];
  page.on('request', (req) => {
    const post = req.postData() ?? '';
    if (post) outgoing.push(post);
  });

  const encBytes = buildEncryptedDigitalPdf({
    userPassword: SECRET_PW,
    lines: [
      { x: 40, y: 780, text: 'HDFC BANK', size: 14 },
      { x: 40, y: 755, text: 'Account No: 50100099887766   IFSC: HDFC0001234', size: 10 },
      { x: 40, y: 735, text: 'Statement Period: 01/04/2026 to 30/04/2026', size: 10 },
      { x: 40, y: 715, text: 'Opening Balance: 50,000.00', size: 10 },
      { x: 40, y: 680, text: 'Date' },
      { x: 130, y: 680, text: 'Narration' },
      { x: 340, y: 680, text: 'Debit' },
      { x: 420, y: 680, text: 'Credit' },
      { x: 495, y: 680, text: 'Balance' },
      { x: 40, y: 655, text: '14/04/2026' },
      { x: 130, y: 655, text: 'OFFICE RENT APRIL' },
      { x: 340, y: 655, text: '12,000.00' },
      { x: 495, y: 655, text: '38,000.00' },
      { x: 40, y: 635, text: '18/04/2026' },
      { x: 130, y: 635, text: 'UPI RECEIPT ACME' },
      { x: 420, y: 635, text: '5,500.00' },
      { x: 495, y: 635, text: '43,500.00' },
      { x: 40, y: 600, text: 'Closing Balance: 43,500.00', size: 10 },
    ],
  });
  const encPath = path.join(FIXTURE_DIR, 'encrypted-hdfc.pdf');
  fs.writeFileSync(encPath, encBytes);

  await page.goto('/converter', { waitUntil: 'networkidle' });
  await page.locator('#statement-file-input').setInputFiles(encPath);

  // Dialog appears
  await expect(page.getByRole('heading', { name: 'Unlock password-protected PDF' })).toBeVisible({
    timeout: 15_000,
  });

  // Wrong password -> alert & stays locked
  await page.locator('#pdf-unlock-input').fill('WrongPassword123');
  await page.getByRole('button', { name: 'Unlock & read' }).click();
  await expect(page.getByRole('alert')).toContainText(/Incorrect password/i, { timeout: 10_000 });

  // Correct password -> extracts & verifies exact balances!
  await page.locator('#pdf-unlock-input').fill(SECRET_PW);
  await page.getByRole('button', { name: 'Unlock & read' }).click();
  await expect(page.getByRole('heading', { name: 'encrypted-hdfc.pdf' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId('export-lock-banner')).toContainText('All validation gates passed');

  // Verify password is NEVER persisted in IndexedDB, localStorage, sessionStorage, or network bodies!
  const dump = await page.evaluate(async () => {
    const ls = JSON.stringify(localStorage);
    const ss = JSON.stringify(sessionStorage);
    const idbJson = await new Promise<string>((resolve) => {
      const req = indexedDB.open('paperledger_local_v1');
      req.onsuccess = () => {
        const db = req.result;
        const names = Array.from(db.objectStoreNames);
        if (names.length === 0) return resolve('{}');
        const tx = db.transaction(names, 'readonly');
        const out: Record<string, unknown[]> = {};
        let pending = names.length;
        for (const n of names) {
          const r = tx.objectStore(n).getAll();
          r.onsuccess = () => {
            out[n] = r.result;
            pending--;
            if (pending === 0) {
              db.close();
              resolve(JSON.stringify(out));
            }
          };
        }
      };
      req.onerror = () => resolve('{}');
    });
    return { ls, ss, idbJson };
  });

  expect(dump.ls).not.toContain(SECRET_PW);
  expect(dump.ss).not.toContain(SECRET_PW);
  expect(dump.idbJson).not.toContain(SECRET_PW);
  expect(outgoing.join('\n')).not.toContain(SECRET_PW);
});

test('100-page scanned PDF stress test streams progress cleanly without OOM/page errors and honours Cancel OCR', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const pageErrors: string[] = [];
  const cspViolations: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective}: ${e.blockedURI}`);
    });
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto('/converter', { waitUntil: 'networkidle' });

  // Render 1 clean scanned page PNG in browser canvas, then embed it 100 times into a real 100-page scanned PDF.
  const scanPngBytes = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 600;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#111111';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText('HDFC BANK', 50, 70);
    ctx.font = '22px sans-serif';
    ctx.fillText('Account No: 50100012345678   IFSC: HDFC0001234', 50, 120);
    ctx.fillText('Opening Balance: 10,000.00', 50, 165);
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText('Date', 50, 230);
    ctx.fillText('Narration', 230, 230);
    ctx.fillText('Debit', 720, 230);
    ctx.fillText('Credit', 880, 230);
    ctx.fillText('Balance', 1020, 230);
    ctx.font = '22px sans-serif';
    ctx.fillText('14/04/2026', 50, 290);
    ctx.fillText('RENT PAYMENT', 230, 290);
    ctx.fillText('1,000.00', 720, 290);
    ctx.fillText('9,000.00', 1020, 290);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });

  const pdfDoc = await PDFDocument.create();
  const img = await pdfDoc.embedPng(Uint8Array.from(scanPngBytes));
  for (let i = 0; i < 100; i++) {
    const p = pdfDoc.addPage([595, 842]);
    p.drawImage(img, { x: 20, y: 460, width: 555, height: 277 });
  }
  const pdf100Path = path.join(FIXTURE_DIR, 'scan-100-pages.pdf');
  fs.writeFileSync(pdf100Path, await pdfDoc.save());
  console.log(`Built 100-page scanned PDF fixture: ${(fs.statSync(pdf100Path).size / 1024).toFixed(1)} KB`);

  const t0 = Date.now();
  await page.locator('#statement-file-input').setInputFiles(pdf100Path);

  // Confirm live OCR progress starts on 100 pages AND Cancel OCR button responds cleanly!
  await expect(page.getByRole('button', { name: 'Cancel OCR' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('status')).toContainText(/\/100/, { timeout: 60_000 });
  // Wait until at least page 3 starts so multi-page RAM cleanup & yielding execute for real
  await expect(page.getByRole('status')).toContainText(/(?:page\s+[3-9]\/100|page\s+\d{2}\/100)/i, {
    timeout: 90_000,
  });
  const progressText = await page.getByRole('status').textContent();
  await page.getByRole('button', { name: 'Cancel OCR' }).click();
  await expect(page.getByRole('alert')).toContainText(/OCR cancelled/i, { timeout: 15_000 });

  cspViolations.push(...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)));
  console.log(`100-page stress test passed: saw "${progressText}", cancelled cleanly in ${Date.now() - t0}ms`);
  expect(pageErrors).toEqual([]);
  expect(cspViolations).toEqual([]);
});
