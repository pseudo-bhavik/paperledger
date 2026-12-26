import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const FIXTURE_DIR = path.resolve('test-results/ocr-benchmark-fixtures');
const RESULTS_PATH = path.resolve('test-results/ocr-benchmark-results.json');

interface GroundTruthRow {
  dateIso: string;
  dateDisp: string;
  narration: string;
  ref?: string;
  debitPaise: number;
  creditPaise: number;
  balancePaise: number;
}

interface LayoutSpec {
  id: string;
  seed: number;
  bankHeading: string;
  acctLine: string;
  openingDisp: string;
  closingDisp: string;
  fontFamily: string;
  fontSize: number;
  headers: { label: string; x: number }[];
  rows: GroundTruthRow[];
  hasRef: boolean;
}

const HELDOUT_LAYOUTS: LayoutSpec[] = [
  {
    id: 'hdfc_classic',
    seed: 9101,
    bankHeading: 'HDFC BANK',
    acctLine: 'Account No: 50100088119101   IFSC: HDFC0001910',
    openingDisp: '45,000.00',
    closingDisp: '38,650.25',
    fontFamily: 'sans-serif',
    fontSize: 24,
    hasRef: false,
    headers: [
      { label: 'Date', x: 60 },
      { label: 'Narration', x: 260 },
      { label: 'Debit', x: 960 },
      { label: 'Credit', x: 1190 },
      { label: 'Balance', x: 1420 },
    ],
    rows: [
      { dateIso: '2026-04-14', dateDisp: '14/04/2026', narration: 'OFFICE LEASE APRIL', debitPaise: 1450000, creditPaise: 0, balancePaise: 3050000 },
      { dateIso: '2026-04-17', dateDisp: '17/04/2026', narration: 'NEFT CLIENT REMITTANCE', debitPaise: 0, creditPaise: 925075, balancePaise: 3975075 },
      { dateIso: '2026-04-21', dateDisp: '21/04/2026', narration: 'UPI UTILITY BILL', debitPaise: 184050, creditPaise: 0, balancePaise: 3791025 },
      { dateIso: '2026-04-26', dateDisp: '26/04/2026', narration: 'IMPS VENDOR REFUND', debitPaise: 0, creditPaise: 74000, balancePaise: 3865025 },
    ],
  },
  {
    id: 'sbi_ref_6col',
    seed: 9202,
    bankHeading: 'STATE BANK OF INDIA',
    acctLine: 'Account No: 30990077229202   IFSC: SBIN0009202',
    openingDisp: '82,500.50',
    closingDisp: '94,180.00',
    fontFamily: 'Arial, sans-serif',
    fontSize: 22,
    hasRef: true,
    headers: [
      { label: 'Txn Date', x: 50 },
      { label: 'Description', x: 225 },
      { label: 'Ref No', x: 675 },
      { label: 'Debit', x: 980 },
      { label: 'Credit', x: 1190 },
      { label: 'Balance', x: 1420 },
    ],
    rows: [
      { dateIso: '2026-05-15', dateDisp: '15/05/2026', narration: 'RTGS SUPPLIER PAY', ref: 'RTGS920211', debitPaise: 2100000, creditPaise: 0, balancePaise: 6150050 },
      { dateIso: '2026-05-19', dateDisp: '19/05/2026', narration: 'NEFT INWARD TRADE', ref: 'NEFT920222', debitPaise: 0, creditPaise: 3640000, balancePaise: 9790050 },
      { dateIso: '2026-05-23', dateDisp: '23/05/2026', narration: 'ATM CASH WITHDRAWAL', ref: 'ATM920233', debitPaise: 500000, creditPaise: 0, balancePaise: 9290050 },
      { dateIso: '2026-05-28', dateDisp: '28/05/2026', narration: 'INTEREST CREDIT', ref: 'INT920244', debitPaise: 0, creditPaise: 127950, balancePaise: 9418000 },
    ],
  },
  {
    id: 'axis_lakh_alt',
    seed: 9303,
    bankHeading: 'AXIS BANK',
    acctLine: 'Account No: 91802000339303   IFSC: UTIB0009303',
    openingDisp: '2,15,000.00',
    closingDisp: '1,62,899.50',
    fontFamily: 'Georgia, serif',
    fontSize: 23,
    hasRef: false,
    headers: [
      { label: 'Date', x: 60 },
      { label: 'Particulars', x: 265 },
      { label: 'Withdrawal', x: 930 },
      { label: 'Deposit', x: 1185 },
      { label: 'Balance', x: 1410 },
    ],
    rows: [
      { dateIso: '2026-06-13', dateDisp: '13/06/2026', narration: 'GST CHALLAN PAYMENT', debitPaise: 3845050, creditPaise: 0, balancePaise: 17654950 },
      { dateIso: '2026-06-18', dateDisp: '18/06/2026', narration: 'RTGS EXPORT PROCEEDS', debitPaise: 0, creditPaise: 12540050, balancePaise: 30195000 },
      { dateIso: '2026-06-24', dateDisp: '24/06/2026', narration: 'PAYROLL BATCH JUNE', debitPaise: 14050000, creditPaise: 0, balancePaise: 16145000 },
      { dateIso: '2026-06-29', dateDisp: '29/06/2026', narration: 'NEFT INSURANCE REFUND', debitPaise: 0, creditPaise: 144950, balancePaise: 16289950 },
    ],
  },
];

type DegradationLevel =
  | 'clean_300dpi'
  | 'low_dpi_150'
  | 'skew_2_5deg'
  | 'blur_mild'
  | 'shadow_speckle_stamp';

const DEGRADATIONS: DegradationLevel[] = [
  'clean_300dpi',
  'low_dpi_150',
  'skew_2_5deg',
  'blur_mild',
  'shadow_speckle_stamp',
];

function fmtPaise(p: number): string {
  if (p === 0) return '';
  const neg = p < 0;
  const abs = Math.abs(p);
  const r = Math.floor(abs / 100);
  const ps = String(abs % 100).padStart(2, '0');
  const s = String(r);
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${neg ? '-' : ''}${grouped}.${ps}`;
}

interface BenchmarkRowResult {
  layout: string;
  degradation: DegradationLevel;
  cellsTested: number;
  wrongVerified: number;
  wrongAutoFixes: number;
  cellsAutoVerified: number;
  cellsFlagged: number;
  flaggedRatePct: number;
  rowsMissed: number;
  rowsInvented: number;
  timeMs: number;
  errorSamples: string[];
}

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
});

test('held-out real-browser degraded-scan accuracy benchmark (3 layouts x 5 degradations, zero mocks)', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const cspViolations: string[] = [];
  const externalRequests: string[] = [];

  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective}: ${e.blockedURI}`);
    });
  });
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.origin !== 'http://localhost:4173') externalRequests.push(req.url());
  });

  await page.goto('/converter', { waitUntil: 'networkidle' });

  const results: BenchmarkRowResult[] = [];

  for (const layout of HELDOUT_LAYOUTS) {
    for (const deg of DEGRADATIONS) {
      const renderData = {
        layout,
        deg,
        formattedRows: layout.rows.map((r) => ({
          dateDisp: r.dateDisp,
          narration: r.narration,
          ref: r.ref ?? '',
          dr: fmtPaise(r.debitPaise),
          cr: fmtPaise(r.creditPaise),
          bal: fmtPaise(r.balancePaise),
        })),
      };

      const pngBytes = await page.evaluate(async (payload) => {
        const { layout: L, deg: D, formattedRows } = payload;
        const W = 1750;
        const H = 820;
        const base = document.createElement('canvas');
        base.width = W;
        base.height = H;
        const ctx = base.getContext('2d')!;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#111111';
        ctx.font = `bold ${L.fontSize + 10}px ${L.fontFamily}`;
        ctx.fillText(L.bankHeading, 60, 82);
        ctx.font = `${L.fontSize}px ${L.fontFamily}`;
        ctx.fillText(L.acctLine, 60, 132);
        ctx.fillText(`Opening Balance: ${L.openingDisp}`, 60, 180);

        ctx.font = `bold ${L.fontSize}px ${L.fontFamily}`;
        for (const h of L.headers) {
          ctx.fillText(h.label, h.x, 260);
        }
        ctx.font = `${L.fontSize}px ${L.fontFamily}`;
        let y = 330;
        for (const row of formattedRows) {
          if (L.hasRef) {
            ctx.fillText(row.dateDisp, L.headers[0]!.x, y);
            ctx.fillText(row.narration, L.headers[1]!.x, y);
            ctx.fillText(row.ref, L.headers[2]!.x, y);
            if (row.dr) ctx.fillText(row.dr, L.headers[3]!.x, y);
            if (row.cr) ctx.fillText(row.cr, L.headers[4]!.x, y);
            ctx.fillText(row.bal, L.headers[5]!.x, y);
          } else {
            ctx.fillText(row.dateDisp, L.headers[0]!.x, y);
            ctx.fillText(row.narration, L.headers[1]!.x, y);
            if (row.dr) ctx.fillText(row.dr, L.headers[2]!.x, y);
            if (row.cr) ctx.fillText(row.cr, L.headers[3]!.x, y);
            ctx.fillText(row.bal, L.headers[4]!.x, y);
          }
          y += 72;
        }
        ctx.fillText(`Closing Balance: ${L.closingDisp}`, 60, y + 36);

        const out = document.createElement('canvas');
        out.width = W;
        out.height = H;
        const octx = out.getContext('2d')!;
        octx.fillStyle = D === 'skew_2_5deg' ? '#f2efe8' : '#ffffff';
        octx.fillRect(0, 0, W, H);

        if (D === 'low_dpi_150') {
          const small = document.createElement('canvas');
          small.width = Math.round(W * 0.5);
          small.height = Math.round(H * 0.5);
          small.getContext('2d')!.drawImage(base, 0, 0, small.width, small.height);
          octx.drawImage(small, 0, 0, W, H);
        } else if (D === 'skew_2_5deg') {
          octx.translate(W / 2, H / 2);
          octx.rotate((2.5 * Math.PI) / 180);
          octx.drawImage(base, -W / 2, -H / 2);
          octx.setTransform(1, 0, 0, 1, 0, 0);
        } else if (D === 'blur_mild') {
          octx.filter = 'blur(0.9px)';
          octx.drawImage(base, 0, 0);
          octx.filter = 'none';
        } else if (D === 'shadow_speckle_stamp') {
          octx.drawImage(base, 0, 0);
          const grad = octx.createLinearGradient(0, 0, W, H);
          grad.addColorStop(0, 'rgba(30,25,20,0.22)');
          grad.addColorStop(0.55, 'rgba(30,25,20,0.03)');
          grad.addColorStop(1, 'rgba(30,25,20,0.16)');
          octx.fillStyle = grad;
          octx.fillRect(0, 0, W, H);
          // Deterministic PRNG speckle noise
          let s = L.seed;
          const nextRand = () => {
            s = (s * 1664525 + 1013904223) >>> 0;
            return s / 0xffffffff;
          };
          octx.fillStyle = 'rgba(40,40,40,0.45)';
          for (let i = 0; i < 180; i++) {
            const px = Math.floor(nextRand() * W);
            const py = Math.floor(nextRand() * H);
            octx.fillRect(px, py, 2, 2);
          }
          // Subtle margin stamp
          octx.save();
          octx.translate(1540, 160);
          octx.rotate(-0.22);
          octx.strokeStyle = 'rgba(170,40,40,0.45)';
          octx.lineWidth = 3;
          octx.strokeRect(-75, -24, 150, 48);
          octx.fillStyle = 'rgba(170,40,40,0.45)';
          octx.font = 'bold 20px sans-serif';
          octx.fillText('RECEIVED', -52, 7);
          octx.restore();
        } else {
          octx.drawImage(base, 0, 0);
        }

        const blob = await new Promise<Blob>((res) => out.toBlob((b) => res(b!), 'image/png'));
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
      }, renderData);

      const filePath = path.join(FIXTURE_DIR, `${layout.id}-${deg}.png`);
      fs.writeFileSync(filePath, Buffer.from(pngBytes));

      const t0 = Date.now();
      await page.locator('#statement-file-input').setInputFiles(filePath);
      await page.getByTestId('export-lock-banner').waitFor({ state: 'visible', timeout: 75_000 });
      const timeMs = Date.now() - t0;

      // Resolve date prompt if triggered
      const ddmmBtn = page.getByRole('button', { name: 'Use dd/mm (Indian)' });
      if ((await ddmmBtn.count()) > 0) {
        await ddmmBtn.click();
        await page.waitForTimeout(100);
      }

      // Download reconciliation JSON (never locked!) to inspect exact parsed rows, statuses & self-heal events
      await page.getByRole('button', { name: /Export options|Export Tally XML/i }).click();
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Reconciliation report' }).click(),
      ]);
      const recPath = path.join(FIXTURE_DIR, `${layout.id}-${deg}-rec.json`);
      await dl.saveAs(recPath);
      const rec = JSON.parse(fs.readFileSync(recPath, 'utf8')) as {
        auditTrail: {
          rowIndex: number;
          date: string | null;
          debitPaise: number | null;
          creditPaise: number | null;
          balancePaise: number | null;
          status: 'verified' | 'needs_review' | 'failed';
          events: { source: string; field: string; note: string }[];
        }[];
      };
      await page.getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'Back to queue' }).click();

      const extracted = rec.auditTrail;
      const gt = layout.rows;
      const matchedPairs = Math.min(extracted.length, gt.length);
      const rowsMissed = Math.max(0, gt.length - extracted.length);
      const rowsInvented = Math.max(0, extracted.length - gt.length);

      let cellsTested = gt.length * 4;
      let wrongVerified = 0;
      let wrongAutoFixes = 0;
      let cellsAutoVerified = 0;
      let cellsFlagged = 0;
      const errorSamples: string[] = [];

      // Count missed GT rows as flagged (never verified!)
      cellsFlagged += rowsMissed * 4;

      for (let i = 0; i < matchedPairs; i++) {
        const g = gt[i]!;
        const e = extracted[i]!;
        const checks: { name: string; ok: boolean; got: unknown; exp: unknown }[] = [
          { name: 'date', ok: e.date === g.dateIso, got: e.date, exp: g.dateIso },
          { name: 'debit', ok: (e.debitPaise ?? 0) === g.debitPaise, got: e.debitPaise ?? 0, exp: g.debitPaise },
          { name: 'credit', ok: (e.creditPaise ?? 0) === g.creditPaise, got: e.creditPaise ?? 0, exp: g.creditPaise },
          { name: 'balance', ok: (e.balancePaise ?? 0) === g.balancePaise, got: e.balancePaise ?? 0, exp: g.balancePaise },
        ];

        for (const ch of checks) {
          if (e.status === 'verified') {
            cellsAutoVerified++;
            if (!ch.ok) {
              wrongVerified++;
              errorSamples.push(`row${i}.${ch.name}: got ${String(ch.got)}, exp ${String(ch.exp)}`);
            }
          } else {
            cellsFlagged++;
          }
          const healed = e.events.some((ev) => ev.source === 'self_heal' && ev.field === ch.name);
          if (healed && !ch.ok) {
            wrongAutoFixes++;
            errorSamples.push(`BAD_HEAL row${i}.${ch.name}: got ${String(ch.got)}, exp ${String(ch.exp)}`);
          }
        }
      }

      results.push({
        layout: layout.id,
        degradation: deg,
        cellsTested,
        wrongVerified,
        wrongAutoFixes,
        cellsAutoVerified,
        cellsFlagged,
        flaggedRatePct: Math.round((cellsFlagged / Math.max(cellsTested, 1)) * 1000) / 10,
        rowsMissed,
        rowsInvented,
        timeMs,
        errorSamples,
      });
    }
  }

  cspViolations.push(...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)));
  fs.writeFileSync(RESULTS_PATH, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), 'utf8');

  console.log('\n=== HELD-OUT DEGRADED-SCAN BENCHMARK ===');
  console.log('| Layout | Degradation | Cells | Wrong Verified | Wrong Auto-Fix | Auto-Verified | Flagged (%) | Missed | Invented | Time/pg |');
  console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of results) {
    console.log(
      `| ${r.layout} | ${r.degradation} | ${r.cellsTested} | ${r.wrongVerified} | ${r.wrongAutoFixes} | ${r.cellsAutoVerified} | ${r.cellsFlagged} (${r.flaggedRatePct}%) | ${r.rowsMissed} | ${r.rowsInvented} | ${r.timeMs}ms |`,
    );
    if (r.errorSamples.length > 0) {
      console.log(`  DETAILS ${r.layout}/${r.degradation}: ${r.errorSamples.join('; ')}`);
    }
  }

  const totalWrongVerified = results.reduce((s, r) => s + r.wrongVerified, 0);
  const totalWrongAutoFixes = results.reduce((s, r) => s + r.wrongAutoFixes, 0);
  console.log(`TOTALS: wrongVerified=${totalWrongVerified}, wrongAutoFixes=${totalWrongAutoFixes}`);

  expect(externalRequests, 'External origin requests during benchmark').toEqual([]);
  expect(cspViolations, 'CSP violations during benchmark').toEqual([]);
  // Release blockers — never loosen these!
  expect(totalWrongVerified, 'RELEASE BLOCKER: wrong values shown as verified').toBe(0);
  expect(totalWrongAutoFixes, 'RELEASE BLOCKER: wrong auto-fixes').toBe(0);
});
