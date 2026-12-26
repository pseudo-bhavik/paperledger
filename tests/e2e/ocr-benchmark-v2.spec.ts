import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { expect, test } from '@playwright/test';

const FIXTURE_DIR = path.resolve('test-results/ocr-benchmark-v2-fixtures');
const RESULTS_PATH = path.resolve('test-results/ocr-benchmark-v2-results.json');

interface GtRow {
  dateIso: string;
  dateDisp: string;
  narrationLine1: string;
  narrationLine2?: string;
  ref?: string;
  debitPaise: number;
  creditPaise: number;
  balancePaise: number;
  balDisp: string;
}

interface HeldoutSuite {
  id: string;
  layoutKind: 'standard_6col' | 'borderless_drcr' | 'multiline_serif' | 'negative_od' | 'skew_sweep' | 'mixed_degraded';
  degradation: string;
  bankHeading: string;
  acctLine: string;
  fontFamily: string;
  fontSize: number;
  headers: { label: string; x: number }[];
  hasRef: boolean;
  borderless: boolean;
  multiLine: boolean;
  pages: {
    skewDeg: number;
    blurPx: number;
    lowDpi: boolean;
    shadowSpeckle: boolean;
    rows: GtRow[];
  }[];
  openingDisp: string;
  closingDisp: string;
  expectedRows: GtRow[];
  seed: number;
}

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function fmtINR(paise: number, mode: 'plain' | 'drcr'): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const r = Math.floor(abs / 100);
  const ps = String(abs % 100).padStart(2, '0');
  const rs = String(r);
  const last3 = rs.slice(-3);
  const rest = rs.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  if (mode === 'drcr') {
    return `${grouped}.${ps} ${neg ? 'Dr' : 'Cr'}`;
  }
  return `${neg ? '-' : ''}${grouped}.${ps}`;
}

// Hard digit amounts stressing 6/8, 1/7, 0/8 confusion pairs!
const HARD_AMOUNTS = [
  1786081, 617808, 1087617, 8160768, 1806178, 718600, 860175, 1680710,
  2871650, 6081725, 1708600, 810670, 7618050, 1876010, 681705, 1068781,
];

const NARRATIONS = [
  'NEFT SUPPLIER SETTLEMENT',
  'UPI MERCHANT PAYMENT',
  'RTGS TRADE REMITTANCE',
  'IMPS VENDOR TRANSFER',
  'GST CHALLAN DEPOSIT',
  'OFFICE LEASE INSTALLMENT',
  'UTILITY POWER BILL',
  'CLIENT INVOICE RECEIPT',
];

function buildRows(opts: {
  count: number;
  startBalPaise: number;
  seed: number;
  balMode: 'plain' | 'drcr';
  forceNegativeDip?: boolean;
  multiLine?: boolean;
  hasRef?: boolean;
  monthStart?: number;
}): { rows: GtRow[]; closingPaise: number } {
  const rand = lcg(opts.seed);
  let bal = opts.startBalPaise;
  const rows: GtRow[] = [];
  let month = opts.monthStart ?? 4;
  let day = 13;

  for (let i = 0; i < opts.count; i++) {
    if (day > 28) {
      day = 13;
      month++;
    }
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    const dateIso = `2026-${mm}-${dd}`;
    const dateDisp = `${dd}/${mm}/2026`;
    day += i % 2 === 0 ? 1 : 0;

    const amt = HARD_AMOUNTS[Math.floor(rand() * HARD_AMOUNTS.length)]!;
    const isDebit = opts.forceNegativeDip ? i % 3 !== 2 : rand() < 0.55;
    const dr = isDebit ? amt : 0;
    const cr = isDebit ? 0 : amt;
    bal = bal + cr - dr;

    const narr = NARRATIONS[Math.floor(rand() * NARRATIONS.length)]!;
    rows.push({
      dateIso,
      dateDisp,
      narrationLine1: narr,
      ...(opts.multiLine ? { narrationLine2: `INV2026/${1086 + i} REF` } : {}),
      ...(opts.hasRef ? { ref: `UTR${187600 + i * 7}` } : {}),
      debitPaise: dr,
      creditPaise: cr,
      balancePaise: bal,
      balDisp: fmtINR(bal, opts.balMode),
    });
  }
  return { rows, closingPaise: bal };
}

function buildSuites(): HeldoutSuite[] {
  const suites: HeldoutSuite[] = [];

  // 1. Kotak clean multi-page PDF (5 pages x 24 rows = 120 rows = 480 cells)
  {
    const opening = 45000000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: 41001, balMode: 'plain', hasRef: true });
    const pages = Array.from({ length: 5 }, (_, p) => ({
      skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
      rows: built.rows.slice(p * 24, (p + 1) * 24),
    }));
    suites.push({
      id: 'kotak_clean_5pg',
      layoutKind: 'standard_6col',
      degradation: 'clean_0deg',
      bankHeading: 'KOTAK MAHINDRA BANK',
      acctLine: 'Account No: 41110088176081   IFSC: KKBK0004101',
      fontFamily: 'sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Date', x: 50 },
        { label: 'Description', x: 225 },
        { label: 'Ref No', x: 660 },
        { label: 'Debit', x: 920 },
        { label: 'Credit', x: 1140 },
        { label: 'Balance', x: 1365 },
      ],
      hasRef: true,
      borderless: false,
      multiLine: false,
      pages,
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: 41001,
    });
  }

  // 2. ICICI borderless + Dr/Cr balances multi-page (5 pages x 24 rows = 120 rows = 480 cells)
  {
    const opening = 21000000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: 42002, balMode: 'drcr', forceNegativeDip: true });
    const pages = Array.from({ length: 5 }, (_, p) => ({
      skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
      rows: built.rows.slice(p * 24, (p + 1) * 24),
    }));
    suites.push({
      id: 'icici_borderless_drcr_5pg',
      layoutKind: 'borderless_drcr',
      degradation: 'borderless_0deg',
      bankHeading: 'ICICI BANK',
      acctLine: 'Account No: 00110500718602   IFSC: ICIC0004202',
      fontFamily: 'Arial, sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Txn Date', x: 55 },
        { label: 'Particulars', x: 250 },
        { label: 'Withdrawal', x: 870 },
        { label: 'Deposit', x: 1105 },
        { label: 'Balance', x: 1320 },
      ],
      hasRef: false,
      borderless: true,
      multiLine: false,
      pages,
      openingDisp: fmtINR(opening, 'drcr'),
      closingDisp: fmtINR(built.closingPaise, 'drcr'),
      expectedRows: built.rows,
      seed: 42002,
    });
  }

  // 3. Bank of Baroda multi-line narration serif (5 pages x 16 rows = 80 rows = 320 cells)
  {
    const opening = 32000000;
    const built = buildRows({ count: 80, startBalPaise: opening, seed: 43003, balMode: 'plain', multiLine: true });
    const pages = Array.from({ length: 5 }, (_, p) => ({
      skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
      rows: built.rows.slice(p * 16, (p + 1) * 16),
    }));
    suites.push({
      id: 'bob_multiline_serif_5pg',
      layoutKind: 'multiline_serif',
      degradation: 'multiline_0deg',
      bankHeading: 'BANK OF BARODA',
      acctLine: 'Account No: 29100200068173   IFSC: BARB0004303',
      fontFamily: 'Georgia, serif',
      fontSize: 22,
      headers: [
        { label: 'Date', x: 55 },
        { label: 'Narration', x: 255 },
        { label: 'Debit', x: 920 },
        { label: 'Credit', x: 1140 },
        { label: 'Balance', x: 1365 },
      ],
      hasRef: false,
      borderless: true,
      multiLine: true,
      pages,
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: 43003,
    });
  }

  // 4. PNB negative overdraft balances (5 pages x 24 rows = 120 rows = 480 cells)
  {
    const opening = -1000000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: 44004, balMode: 'plain', forceNegativeDip: true });
    const pages = Array.from({ length: 5 }, (_, p) => ({
      skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
      rows: built.rows.slice(p * 24, (p + 1) * 24),
    }));
    suites.push({
      id: 'pnb_negative_od_5pg',
      layoutKind: 'negative_od',
      degradation: 'overdraft_minus_0deg',
      bankHeading: 'PUNJAB NATIONAL BANK',
      acctLine: 'Account No: 01870021006187   IFSC: PUNB0004404',
      fontFamily: 'sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Date', x: 55 },
        { label: 'Narration', x: 255 },
        { label: 'Debit', x: 910 },
        { label: 'Credit', x: 1135 },
        { label: 'Balance', x: 1355 },
      ],
      hasRef: false,
      borderless: false,
      multiLine: false,
      pages,
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: 44004,
    });
  }

  // 5. Canara skew sweep -5..+5 deg (10 pages x 24 rows = 240 rows = 960 cells)
  const skewAngles = [-5.0, -3.8, -2.2, -1.1, 0, 1.2, 2.4, 3.5, 4.3, 5.0];
  skewAngles.forEach((ang, idx) => {
    const seed = 45005 + idx;
    const opening = 50000000;
    const built = buildRows({ count: 24, startBalPaise: opening, seed, balMode: 'plain' });
    suites.push({
      id: `canara_skew_${ang >= 0 ? 'p' : 'm'}${Math.abs(ang)}`,
      layoutKind: 'skew_sweep',
      degradation: `skew_${ang}deg`,
      bankHeading: 'CANARA BANK',
      acctLine: 'Account No: 11008671804505   IFSC: CNRB0004505',
      fontFamily: 'sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Date', x: 60 },
        { label: 'Narration', x: 260 },
        { label: 'Debit', x: 915 },
        { label: 'Credit', x: 1135 },
        { label: 'Balance', x: 1360 },
      ],
      hasRef: false,
      borderless: false,
      multiLine: false,
      pages: [{ skewDeg: ang, blurPx: 0, lowDpi: false, shadowSpeckle: false, rows: built.rows }],
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed,
    });
  });

  // 6. Union mixed degradations (3 suites x 5 pages x 24 rows = 360 rows = 1,440 cells)
  const degModes: { id: string; blurPx: number; lowDpi: boolean; shadowSpeckle: boolean; skewDeg: number; seed: number }[] = [
    { id: 'mild_blur_5pg', blurPx: 0.6, lowDpi: false, shadowSpeckle: false, skewDeg: 1.0, seed: 46007 },
    { id: 'low_dpi_5pg', blurPx: 0, lowDpi: true, shadowSpeckle: false, skewDeg: 0, seed: 46008 },
    { id: 'shadow_speckle_5pg', blurPx: 0, lowDpi: false, shadowSpeckle: true, skewDeg: 0, seed: 46009 },
  ];
  for (const dm of degModes) {
    const opening = 60000000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: dm.seed, balMode: 'plain' });
    const pages = Array.from({ length: 5 }, (_, p) => ({
      skewDeg: dm.skewDeg,
      blurPx: dm.blurPx,
      lowDpi: dm.lowDpi,
      shadowSpeckle: dm.shadowSpeckle,
      rows: built.rows.slice(p * 24, (p + 1) * 24),
    }));
    suites.push({
      id: `union_${dm.id}`,
      layoutKind: 'mixed_degraded',
      degradation: dm.id,
      bankHeading: 'UNION BANK OF INDIA',
      acctLine: 'Account No: 52010125678109   IFSC: UBIN0004607',
      fontFamily: 'sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Date', x: 55 },
        { label: 'Narration', x: 255 },
        { label: 'Debit', x: 915 },
        { label: 'Credit', x: 1135 },
        { label: 'Balance', x: 1360 },
      ],
      hasRef: false,
      borderless: false,
      multiLine: false,
      pages,
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: dm.seed,
    });
  }

  return suites;
}

interface SuiteResult {
  id: string;
  layoutKind: string;
  degradation: string;
  pages: number;
  cellsTested: number;
  wrongVerified: number;
  wrongAutoFixes: number;
  cellsAutoVerified: number;
  cellsFlagged: number;
  flaggedRatePct: number;
  rowsMissed: number;
  rowsInvented: number;
  timePerPageMs: number;
  errorSamples: string[];
}

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
});

test('NEW held-out benchmark v2 (fresh seeds, multi-page, Dr/Cr, multi-line, borderless, negative OD, skew -5..+5, >=3000 auto-verified cells)', async ({
  page,
}) => {
  test.setTimeout(900_000);
  const suites = buildSuites();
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

  const results: SuiteResult[] = [];

  for (const suite of suites) {
    const renderedPagePngs: Uint8Array[] = [];
    for (let pi = 0; pi < suite.pages.length; pi++) {
      const pg = suite.pages[pi]!;
      const isFirst = pi === 0;
      const isLast = pi === suite.pages.length - 1;

      const bytes = await page.evaluate(
        async (args) => {
          const { suite: S, pg: P, isFirst: first, isLast: last, pageNum, totalPages } = args;
          const W = 1650;
          const H = 2334;
          const base = document.createElement('canvas');
          base.width = W;
          base.height = H;
          const ctx = base.getContext('2d')!;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, W, H);
          ctx.fillStyle = '#111111';

          let y = 78;
          if (first) {
            ctx.font = `bold ${S.fontSize + 10}px ${S.fontFamily}`;
            ctx.fillText(S.bankHeading, 55, y);
            y += 42;
            ctx.font = `${S.fontSize - 1}px ${S.fontFamily}`;
            ctx.fillText(S.acctLine, 55, y);
            y += 38;
            ctx.fillText(`Opening Balance: ${S.openingDisp}`, 55, y);
            y += 58;
          } else {
            ctx.font = `bold ${S.fontSize + 2}px ${S.fontFamily}`;
            ctx.fillText(`${S.bankHeading} (contd.)`, 55, y);
            y += 66;
          }

          // Header row
          ctx.font = `bold ${S.fontSize}px ${S.fontFamily}`;
          for (const h of S.headers) ctx.fillText(h.label, h.x, y);
          if (!S.borderless) {
            ctx.strokeStyle = '#333333';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(45, y + 12);
            ctx.lineTo(W - 45, y + 12);
            ctx.stroke();
          }
          y += 58;

          // Rows
          ctx.font = `${S.fontSize}px ${S.fontFamily}`;
          const pitch = S.multiLine ? 106 : 76;
          for (const row of P.rows) {
            ctx.fillText(row.dateDisp, S.headers[0]!.x, y);
            ctx.fillText(row.narrationLine1, S.headers[1]!.x, y);
            if (S.multiLine && row.narrationLine2) {
              ctx.fillText(row.narrationLine2, S.headers[1]!.x, y + 30);
            }
            const drStr = row.debitPaise > 0 ? (() => {
              const r = Math.floor(row.debitPaise / 100);
              const ps = String(row.debitPaise % 100).padStart(2, '0');
              const rs = String(r);
              const l3 = rs.slice(-3);
              const rest = rs.slice(0, -3);
              return (rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + l3 : l3) + '.' + ps;
            })() : '';
            const crStr = row.creditPaise > 0 ? (() => {
              const r = Math.floor(row.creditPaise / 100);
              const ps = String(row.creditPaise % 100).padStart(2, '0');
              const rs = String(r);
              const l3 = rs.slice(-3);
              const rest = rs.slice(0, -3);
              return (rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + l3 : l3) + '.' + ps;
            })() : '';

            if (S.hasRef && row.ref) {
              ctx.fillText(row.ref, S.headers[2]!.x, y);
              if (drStr) ctx.fillText(drStr, S.headers[3]!.x, y);
              if (crStr) ctx.fillText(crStr, S.headers[4]!.x, y);
              ctx.fillText(row.balDisp, S.headers[5]!.x, y);
            } else {
              if (drStr) ctx.fillText(drStr, S.headers[2]!.x, y);
              if (crStr) ctx.fillText(crStr, S.headers[3]!.x, y);
              ctx.fillText(row.balDisp, S.headers[4]!.x, y);
            }
            if (!S.borderless) {
              ctx.strokeStyle = '#bbbbbb';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(45, y + (S.multiLine ? 46 : 20));
              ctx.lineTo(W - 45, y + (S.multiLine ? 46 : 20));
              ctx.stroke();
            }
            y += pitch;
          }

          if (last) {
            ctx.font = `${S.fontSize}px ${S.fontFamily}`;
            ctx.fillText(`Closing Balance: ${S.closingDisp}`, 55, Math.min(H - 95, y + 28));
          }
          ctx.font = '18px sans-serif';
          ctx.fillText(`Page ${pageNum} of ${totalPages}`, W - 180, H - 45);

          const out = document.createElement('canvas');
          out.width = W;
          out.height = H;
          const octx = out.getContext('2d')!;
          octx.fillStyle = P.skewDeg !== 0 ? '#f4f2ec' : '#ffffff';
          octx.fillRect(0, 0, W, H);

          const srcCanvas = P.lowDpi
            ? (() => {
                const sm = document.createElement('canvas');
                sm.width = Math.round(W * 0.5);
                sm.height = Math.round(H * 0.5);
                sm.getContext('2d')!.drawImage(base, 0, 0, sm.width, sm.height);
                return sm;
              })()
            : base;

          if (P.blurPx > 0) octx.filter = `blur(${P.blurPx}px)`;
          if (P.skewDeg !== 0) {
            octx.translate(W / 2, H / 2);
            octx.rotate((P.skewDeg * Math.PI) / 180);
            octx.drawImage(srcCanvas, -W / 2, -H / 2, W, H);
            octx.setTransform(1, 0, 0, 1, 0, 0);
          } else {
            octx.drawImage(srcCanvas, 0, 0, W, H);
          }
          octx.filter = 'none';

          if (P.shadowSpeckle) {
            const g = octx.createLinearGradient(0, 0, W, H);
            g.addColorStop(0, 'rgba(30,25,20,0.20)');
            g.addColorStop(0.5, 'rgba(30,25,20,0.02)');
            g.addColorStop(1, 'rgba(30,25,20,0.16)');
            octx.fillStyle = g;
            octx.fillRect(0, 0, W, H);
            let s = S.seed + pageNum * 31;
            const r = () => {
              s = (s * 1664525 + 1013904223) >>> 0;
              return s / 0xffffffff;
            };
            octx.fillStyle = 'rgba(40,40,40,0.4)';
            for (let i = 0; i < 200; i++) {
              octx.fillRect(Math.floor(r() * W), Math.floor(r() * H), 2, 2);
            }
          }

          const blob = await new Promise<Blob>((res) => out.toBlob((b) => res(b!), 'image/png'));
          return Array.from(new Uint8Array(await blob.arrayBuffer()));
        },
        { suite, pg, isFirst, isLast, pageNum: pi + 1, totalPages: suite.pages.length },
      );
      renderedPagePngs.push(Uint8Array.from(bytes));
    }

    // Wrap single-page suites as PNG and multi-page suites as real image-only PDFs!
    let uploadPath: string;
    if (renderedPagePngs.length === 1) {
      uploadPath = path.join(FIXTURE_DIR, `${suite.id}.png`);
      fs.writeFileSync(uploadPath, renderedPagePngs[0]!);
    } else {
      const pdfDoc = await PDFDocument.create();
      for (const pBytes of renderedPagePngs) {
        const embedded = await pdfDoc.embedPng(pBytes);
        const pagePdf = pdfDoc.addPage([595, 842]);
        pagePdf.drawImage(embedded, { x: 0, y: 0, width: 595, height: 842 });
      }
      uploadPath = path.join(FIXTURE_DIR, `${suite.id}.pdf`);
      fs.writeFileSync(uploadPath, await pdfDoc.save());
    }

    const t0 = Date.now();
    await page.locator('#statement-file-input').setInputFiles(uploadPath);
    await page.getByTestId('export-lock-banner').waitFor({ state: 'visible', timeout: 180_000 });
    const elapsedMs = Date.now() - t0;

    const ddmmBtn = page.getByRole('button', { name: 'Use dd/mm (Indian)' });
    if ((await ddmmBtn.count()) > 0) {
      await ddmmBtn.click();
      await page.waitForTimeout(80);
    }

    await page.getByRole('button', { name: /Export options|Export Tally XML/i }).click();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Reconciliation report' }).click(),
    ]);
    const recPath = path.join(FIXTURE_DIR, `${suite.id}-rec.json`);
    await dl.saveAs(recPath);
    const rec = JSON.parse(fs.readFileSync(recPath, 'utf8')) as {
      auditTrail: {
        date: string | null;
        debitPaise: number | null;
        creditPaise: number | null;
        balancePaise: number | null;
        status: 'verified' | 'needs_review' | 'failed';
        events: { source: string; field: string }[];
      }[];
    };
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Back to queue' }).click();

    const gt = suite.expectedRows;
    const ext = rec.auditTrail;
    const rowsMissed = Math.max(0, gt.length - ext.length);
    const rowsInvented = Math.max(0, ext.length - gt.length);
    const cellsTested = gt.length * 4;
    let wrongVerified = 0;
    let wrongAutoFixes = 0;
    let cellsAutoVerified = 0;
    let cellsFlagged = rowsMissed * 4;
    const errorSamples: string[] = [];

    for (let i = 0; i < Math.min(gt.length, ext.length); i++) {
      const g = gt[i]!;
      const e = ext[i]!;
      const checks: [string, boolean, unknown, unknown][] = [
        ['date', e.date === g.dateIso, e.date, g.dateIso],
        ['debit', (e.debitPaise ?? 0) === g.debitPaise, e.debitPaise ?? 0, g.debitPaise],
        ['credit', (e.creditPaise ?? 0) === g.creditPaise, e.creditPaise ?? 0, g.creditPaise],
        ['balance', (e.balancePaise ?? 0) === g.balancePaise, e.balancePaise ?? 0, g.balancePaise],
      ];
      for (const [fn, ok, got, exp] of checks) {
        if (e.status === 'verified') {
          cellsAutoVerified++;
          if (!ok) {
            wrongVerified++;
            if (errorSamples.length < 5) errorSamples.push(`r${i}.${fn}: got ${String(got)} exp ${String(exp)}`);
          }
        } else {
          cellsFlagged++;
        }
        if (e.events.some((ev) => ev.source === 'self_heal' && ev.field === fn) && !ok) {
          wrongAutoFixes++;
          if (errorSamples.length < 5) errorSamples.push(`BAD_HEAL r${i}.${fn}`);
        }
      }
    }

    results.push({
      id: suite.id,
      layoutKind: suite.layoutKind,
      degradation: suite.degradation,
      pages: suite.pages.length,
      cellsTested,
      wrongVerified,
      wrongAutoFixes,
      cellsAutoVerified,
      cellsFlagged,
      flaggedRatePct: Math.round((cellsFlagged / Math.max(cellsTested, 1)) * 1000) / 10,
      rowsMissed,
      rowsInvented,
      timePerPageMs: Math.round(elapsedMs / suite.pages.length),
      errorSamples,
    });
  }

  cspViolations.push(...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)));
  fs.writeFileSync(RESULTS_PATH, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), 'utf8');

  console.log('\n=== NEW HELD-OUT BENCHMARK V2 (UN-TUNED) ===');
  console.log('| Suite | Layout | Degradation | Pgs | Cells | Wrong Ver | Wrong Fix | Auto-Ver | Flagged (%) | Missed | Invented | ms/pg |');
  console.log('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of results) {
    console.log(
      `| ${r.id} | ${r.layoutKind} | ${r.degradation} | ${r.pages} | ${r.cellsTested} | ${r.wrongVerified} | ${r.wrongAutoFixes} | ${r.cellsAutoVerified} | ${r.cellsFlagged} (${r.flaggedRatePct}%) | ${r.rowsMissed} | ${r.rowsInvented} | ${r.timePerPageMs} |`,
    );
    if (r.errorSamples.length > 0) console.log(`  ERRORS ${r.id}: ${r.errorSamples.join('; ')}`);
  }

  const totalCells = results.reduce((s, r) => s + r.cellsTested, 0);
  const totalAutoVer = results.reduce((s, r) => s + r.cellsAutoVerified, 0);
  const totalFlagged = results.reduce((s, r) => s + r.cellsFlagged, 0);
  const totalWrongVer = results.reduce((s, r) => s + r.wrongVerified, 0);
  const totalWrongFix = results.reduce((s, r) => s + r.wrongAutoFixes, 0);
  const totalMissed = results.reduce((s, r) => s + r.rowsMissed, 0);
  const totalInvented = results.reduce((s, r) => s + r.rowsInvented, 0);

  console.log(
    `TOTALS: cells=${totalCells}, autoVerified=${totalAutoVer}, flagged=${totalFlagged} (${((totalFlagged / totalCells) * 100).toFixed(1)}%), wrongVerified=${totalWrongVer}, wrongAutoFixes=${totalWrongFix}, missed=${totalMissed}, invented=${totalInvented}`,
  );

  expect(externalRequests).toEqual([]);
  expect(cspViolations).toEqual([]);
  expect(totalWrongVer, 'RELEASE BLOCKER: wrong values shown as verified').toBe(0);
  expect(totalWrongFix, 'RELEASE BLOCKER: wrong auto-fixes').toBe(0);
  expect(totalAutoVer, 'Benchmark must auto-verify >= 3,000 critical cells').toBeGreaterThanOrEqual(3000);
});
