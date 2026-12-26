import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { expect, test } from '@playwright/test';

const FIXTURE_DIR = path.resolve('test-results/scan-100-fixtures');

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
});

function sampleChromiumTreeMemory(): { wsMb: number; privMb: number; procs: number } {
  try {
    // Use Get-Process (works cleanly without WMI/CIM) to sum WorkingSet64 & PrivateMemorySize64 across Chromium processes.
    const script =
      "$p = Get-Process -Name 'chrome-headless-shell','chrome','chromium' -ErrorAction SilentlyContinue; if ($p) { [pscustomobject]@{ ws = ($p | Measure-Object WorkingSet64 -Sum).Sum; priv = ($p | Measure-Object PrivateMemorySize64 -Sum).Sum; n = $p.Count } | ConvertTo-Json -Compress }";
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    if (!out) return { wsMb: 0, privMb: 0, procs: 0 };
    const parsed = JSON.parse(out) as { ws?: number; priv?: number; n?: number };
    return {
      wsMb: (parsed.ws ?? 0) / (1024 * 1024),
      privMb: (parsed.priv ?? 0) / (1024 * 1024),
      procs: parsed.n ?? 0,
    };
  } catch {
    return { wsMb: 0, privMb: 0, procs: 0 };
  }
}

test('realistic 100-page scanned PDF (24 txns/page = 2,400 txns) runs to completion & reports total time + whole browser process peak memory', async ({
  page,
}) => {
  test.setTimeout(1_200_000); // 20 min ceiling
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

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');

  const fmt = (p: number) => {
    const neg = p < 0;
    const abs = Math.abs(p);
    const r = Math.floor(abs / 100);
    const ps = String(abs % 100).padStart(2, '0');
    const rs = String(r);
    const l3 = rs.slice(-3);
    const rest = rs.slice(0, -3);
    return `${neg ? '-' : ''}${rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${l3}` : l3}.${ps}`;
  };

  // Build 100 realistic A4 portrait pages with 24 transactions per page (= 2,400 transactions!)
  const ROWS_PER_PAGE = 24;
  const TOTAL_PAGES = 100;
  let bal = 500000000; // ₹50,00,000.00
  const openingStr = fmt(bal);

  // Reuse already-built 100-page PDF (24 txns/page = 2,400 txns) if present on disk.
  const pdfPath = path.join(FIXTURE_DIR, 'realistic-100pg-2400txns.pdf');
  if (!fs.existsSync(pdfPath)) {
    const pdfDoc = await PDFDocument.create();
    for (let p = 1; p <= TOTAL_PAGES; p++) {
      const rows: { date: string; narr: string; dr: string; cr: string; bal: string }[] = [];
      const baseMonth = 4 + Math.floor((p - 1) / 13);
      const year = 2026 + Math.floor((baseMonth - 1) / 12);
      const month = ((baseMonth - 1) % 12) + 1;

      for (let r = 0; r < ROWS_PER_PAGE; r++) {
        const day = 13 + (r % 16);
        const isDr = r % 3 !== 0;
        const amt = 125000 + ((p * 37 + r * 113) % 450000);
        bal = isDr ? bal - amt : bal + amt;
        rows.push({
          date: `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`,
          narr: `TXN P${p} R${r + 1} SUPPLIER`,
          dr: isDr ? fmt(amt) : '',
          cr: isDr ? '' : fmt(amt),
          bal: fmt(bal),
        });
      }

      const closingStr = p === TOTAL_PAGES ? fmt(bal) : '';
      const pngBytes = await page.evaluate(
        async (spec) => {
          const W = 1650;
          const H = 2334;
          const c = document.createElement('canvas');
          c.width = W;
          c.height = H;
          const ctx = c.getContext('2d')!;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, W, H);
          ctx.fillStyle = '#111111';

          let y = 78;
          if (spec.isFirst) {
            ctx.font = 'bold 30px sans-serif';
            ctx.fillText('HDFC BANK', 55, y);
            y += 42;
            ctx.font = '21px sans-serif';
            ctx.fillText(`Opening Balance: ${spec.opening}`, 55, y);
            y += 50;
          } else {
            ctx.font = 'bold 24px sans-serif';
            ctx.fillText(`Statement Ledger — Page ${spec.pageNum}`, 55, y);
            y += 56;
          }
          ctx.font = 'bold 22px sans-serif';
          ctx.fillText('Date', 55, y);
          ctx.fillText('Narration', 250, y);
          ctx.fillText('Debit', 915, y);
          ctx.fillText('Credit', 1135, y);
          ctx.fillText('Balance', 1355, y);
          y += 52;

          ctx.font = '21px sans-serif';
          for (const row of spec.rows) {
            ctx.fillText(row.date, 55, y);
            ctx.fillText(row.narr, 250, y);
            if (row.dr) ctx.fillText(row.dr, 915, y);
            if (row.cr) ctx.fillText(row.cr, 1135, y);
            ctx.fillText(row.bal, 1355, y);
            y += 76;
          }

          if (spec.isLast) {
            ctx.fillText(`Closing Balance: ${spec.closing}`, 55, Math.min(H - 90, y + 26));
          }
          ctx.font = '18px sans-serif';
          ctx.fillText(`Page ${spec.pageNum} of 100`, W - 190, H - 42);

          const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), 'image/png'));
          return Array.from(new Uint8Array(await blob.arrayBuffer()));
        },
        { pageNum: p, isFirst: p === 1, isLast: p === TOTAL_PAGES, opening: openingStr, closing: closingStr, rows },
      );

      const img = await pdfDoc.embedPng(Uint8Array.from(pngBytes));
      pdfDoc.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
    }
    fs.writeFileSync(pdfPath, await pdfDoc.save());
  }
  const fileSizeMb = (fs.statSync(pdfPath).size / (1024 * 1024)).toFixed(2);

  const baselineMem = sampleChromiumTreeMemory();
  let peakJsHeapBytes = 0;
  let peakUaSpecificMb = 0;
  let peakWsMb = baselineMem.wsMb;
  let peakPrivMb = baselineMem.privMb;
  let maxProcs = baselineMem.procs;
  let samplerDone = false;
  let sampleTick = 0;

  const sampleLoop = (async () => {
    while (!samplerDone) {
      sampleTick++;
      try {
        const metrics = await cdp.send('Performance.getMetrics');
        const used = metrics.metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
        if (used > peakJsHeapBytes) peakJsHeapBytes = used;
      } catch {
        // ignore transient CDP error
      }
      // W3C crossOriginIsolated total memory (includes main thread, Web Workers, AND WASM memory!)
      try {
        const totalBytes = await page.evaluate(async () => {
          const perf = performance as Performance & {
            measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
          };
          if (typeof perf.measureUserAgentSpecificMemory === 'function') {
            const res = await perf.measureUserAgentSpecificMemory();
            return res.bytes;
          }
          return 0;
        });
        const mb = totalBytes / (1024 * 1024);
        if (mb > peakUaSpecificMb) peakUaSpecificMb = mb;
      } catch {
        // measureUserAgentSpecificMemory may throttle if busy
      }
      const proc = sampleChromiumTreeMemory();
      if (proc.wsMb > peakWsMb) peakWsMb = proc.wsMb;
      if (proc.privMb > peakPrivMb) peakPrivMb = proc.privMb;
      if (proc.procs > maxProcs) maxProcs = proc.procs;
      if (sampleTick % 4 === 0) {
        const statusTxt = await page.getByRole('status').textContent().catch(() => '');
        console.log(`[100pg] ${statusTxt?.trim() ?? ''} | uaMemPeak=${peakUaSpecificMb.toFixed(1)}MB | osWsPeak=${peakWsMb.toFixed(1)}MB | osPrivPeak=${peakPrivMb.toFixed(1)}MB | procs=${proc.procs}`);
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
  })();

  const t0 = Date.now();
  await page.locator('#statement-file-input').setInputFiles(pdfPath);
  await page.getByTestId('export-lock-banner').waitFor({ state: 'visible', timeout: 1_100_000 });
  const totalMs = Date.now() - t0;
  samplerDone = true;
  await sampleLoop;

  await page.getByRole('button', { name: /Export options|Export Tally XML/i }).click();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Reconciliation report' }).click(),
  ]);
  const recPath = path.join(FIXTURE_DIR, 'realistic-100pg-rec.json');
  await dl.saveAs(recPath);
  const rec = JSON.parse(fs.readFileSync(recPath, 'utf8')) as {
    validation: { rowCount: number; balanceBreaks: unknown[]; exportLocked: boolean; gatesPassed: string[]; gatesFailed: string[] };
    auditTrail: { status: string }[];
  };
  const verifiedRows = rec.auditTrail.filter((r) => r.status === 'verified').length;

  console.log(
    `REALISTIC_100PG_SCAN: fileSizeMB=${fileSizeMb} rowsExpected=2400 rowsParsed=${rec.validation.rowCount} verifiedRows=${verifiedRows} balBreaks=${rec.validation.balanceBreaks.length} exportLocked=${rec.validation.exportLocked} totalMs=${totalMs} totalSec=${(totalMs / 1000).toFixed(1)} msPerPage=${Math.round(totalMs / 100)} peakJsHeapMB=${(peakJsHeapBytes / (1024 * 1024)).toFixed(1)} peakUaSpecificMemMB=${peakUaSpecificMb.toFixed(1)} baseWsMB=${baselineMem.wsMb.toFixed(1)} peakBrowserWsMB=${peakWsMb.toFixed(1)} basePrivMB=${baselineMem.privMb.toFixed(1)} peakBrowserPrivMB=${peakPrivMb.toFixed(1)} maxBrowserProcs=${maxProcs}`,
  );

  cspViolations.push(...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)));
  expect(pageErrors).toEqual([]);
  expect(cspViolations).toEqual([]);
  expect(rec.validation.rowCount).toBe(2400);
});
