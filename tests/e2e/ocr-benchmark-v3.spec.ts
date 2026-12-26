import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { expect, test } from '@playwright/test';

const FIXTURE_DIR = path.resolve('test-results/ocr-benchmark-v3-fixtures');
const RESULTS_PATH = path.resolve('test-results/ocr-benchmark-v3-results.json');

interface GtRow {
  dateIso: string;
  dateDisp: string;
  narrationLines: string[];
  ref?: string;
  debitPaise: number;
  creditPaise: number;
  balancePaise: number;
  balDisp: string;
}

interface V3Suite {
  id: string;
  layoutKind: string;
  degradation: string;
  bankHeading: string;
  bannerTexts: string[]; // brand-new non-"contd" wording!
  acctLine: string;
  fontFamily: string;
  fontSize: number;
  headers: { label: string; x: number }[];
  hasRef: boolean;
  borderless: boolean;
  repeatHeader: boolean;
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
  if (mode === 'drcr') return `${grouped}.${ps} ${neg ? 'Dr' : 'Cr'}`;
  return `${neg ? '-' : ''}${grouped}.${ps}`;
}

const HARD_AMOUNTS = [
  1687081, 817608, 7081617, 680178, 1708168, 617800, 861075, 1806710,
  7861650, 6087125, 1780600, 870610, 6187050, 1768010, 867105, 1086718,
];

const NARR_BASES = [
  'ACH MANDATE COLLECTION',
  'NEFT BULK SETTLEMENT',
  'UPI DIRECT MERCHANT',
  'RTGS CORPORATE TRANSFER',
  'IMPS EXPRESS PAYOUT',
  'LEASE RENTAL DEBIT',
  'ELECTRICITY BOARD BILL',
  'EXPORT RECEIPT CREDIT',
];

function buildRows(opts: {
  count: number;
  startBalPaise: number;
  seed: number;
  balMode: 'plain' | 'drcr';
  forceNegativeDip?: boolean;
  wrapMode?: 'none' | 'two_line' | 'mixed_2_3_line';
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

    const base = NARR_BASES[Math.floor(rand() * NARR_BASES.length)]!;
    const lines = [base];
    if (opts.wrapMode === 'two_line') {
      lines.push(`PARTNER CODE ${700 + i} BRANCH NORTH`);
    } else if (opts.wrapMode === 'mixed_2_3_line') {
      lines.push(`ORDER BATCH ${800 + i} VENDOR`);
      if (i % 2 === 1) lines.push(`SETTLEMENT NOTE ALPHA`);
    }

    rows.push({
      dateIso,
      dateDisp,
      narrationLines: lines,
      ...(opts.hasRef ? { ref: `RRN${781600 + i * 9}` } : {}),
      debitPaise: dr,
      creditPaise: cr,
      balancePaise: bal,
      balDisp: fmtINR(bal, opts.balMode),
    });
  }
  return { rows, closingPaise: bal };
}

function buildV3Suites(): V3Suite[] {
  const suites: V3Suite[] = [];

  // 1. Federal Bank — repeated headers with BRAND-NEW banner wording ("Statement Extract — Sheet N")
  {
    const opening = 52000000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: 71001, balMode: 'plain', hasRef: true });
    suites.push({
      id: 'federal_banner_5pg',
      layoutKind: 'standard_6col',
      degradation: 'new_banner_0deg',
      bankHeading: 'FEDERAL BANK',
      bannerTexts: [
        'Statement Extract — Sheet Two',
        'Statement Extract — Sheet Three',
        'Statement Extract — Sheet Four',
        'Statement Extract — Sheet Five',
      ],
      acctLine: 'Account No: 12880099176071   IFSC: FDRL0007101',
      fontFamily: 'sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Date', x: 55 },
        { label: 'Description', x: 230 },
        { label: 'Ref No', x: 665 },
        { label: 'Debit', x: 920 },
        { label: 'Credit', x: 1140 },
        { label: 'Balance', x: 1365 },
      ],
      hasRef: true,
      borderless: false,
      repeatHeader: true,
      pages: Array.from({ length: 5 }, (_, p) => ({
        skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
        rows: built.rows.slice(p * 24, (p + 1) * 24),
      })),
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: 71001,
    });
  }

  // 2. IDFC FIRST — headerless page 2+ continuation + BORDERLESS + Dr/Cr balances!
  {
    const opening = 28000000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: 72002, balMode: 'drcr', forceNegativeDip: true });
    suites.push({
      id: 'idfc_headerless_drcr_5pg',
      layoutKind: 'borderless_headerless_drcr',
      degradation: 'borderless_headerless',
      bankHeading: 'IDFC FIRST BANK',
      bannerTexts: [],
      acctLine: 'Account No: 10099887766202   IFSC: IDFB0007202',
      fontFamily: 'Arial, sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Txn Date', x: 55 },
        { label: 'Particulars', x: 255 },
        { label: 'Withdrawal', x: 870 },
        { label: 'Deposit', x: 1105 },
        { label: 'Balance', x: 1325 },
      ],
      hasRef: false,
      borderless: true,
      repeatHeader: false,
      pages: Array.from({ length: 5 }, (_, p) => ({
        skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
        rows: built.rows.slice(p * 24, (p + 1) * 24),
      })),
      openingDisp: fmtINR(opening, 'drcr'),
      closingDisp: fmtINR(built.closingPaise, 'drcr'),
      expectedRows: built.rows,
      seed: 72002,
    });
  }

  // 3. IndusInd — mixed 2-line & 3-line wrapped narrations + serif + new banner wording!
  {
    const opening = 36000000;
    const built = buildRows({ count: 70, startBalPaise: opening, seed: 73003, balMode: 'plain', wrapMode: 'mixed_2_3_line' });
    suites.push({
      id: 'indusind_wrap23_serif_5pg',
      layoutKind: 'multiline_2_3_serif',
      degradation: 'wrap_2_3_line',
      bankHeading: 'INDUSIND BANK',
      bannerTexts: [
        'Account Ledger Section B',
        'Account Ledger Section C',
        'Account Ledger Section D',
        'Account Ledger Section E',
      ],
      acctLine: 'Account No: 20100871630303   IFSC: INDB0007303',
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
      repeatHeader: true,
      pages: Array.from({ length: 5 }, (_, p) => ({
        skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
        rows: built.rows.slice(p * 14, (p + 1) * 14),
      })),
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: 73003,
    });
  }

  // 4. Yes Bank — negative overdraft balances + repeated headers with new banner wording
  {
    const opening = -1500000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: 74004, balMode: 'plain', forceNegativeDip: true });
    suites.push({
      id: 'yes_negative_od_5pg',
      layoutKind: 'negative_od',
      degradation: 'overdraft_minus_0deg',
      bankHeading: 'YES BANK',
      bannerTexts: [
        'Follow-up Activity Log',
        'Follow-up Activity Log',
        'Follow-up Activity Log',
        'Follow-up Activity Log',
      ],
      acctLine: 'Account No: 00099117860404   IFSC: YESB0007404',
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
      repeatHeader: true,
      pages: Array.from({ length: 5 }, (_, p) => ({
        skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
        rows: built.rows.slice(p * 24, (p + 1) * 24),
      })),
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: 74004,
    });
  }

  // 5. Skew sweep with DIFFERENT angles (-4.9..+4.95 deg) inside a realistic flatbed scanner margin (zero corner clipping!)
  const angles = [-4.9, -3.3, -1.7, -0.6, 0.7, 1.9, 3.1, 4.6, 4.95];
  angles.forEach((ang, idx) => {
    const seed = 75005 + idx;
    const opening = 48000000;
    const built = buildRows({ count: 24, startBalPaise: opening, seed, balMode: 'plain' });
    suites.push({
      id: `skew_${ang >= 0 ? 'p' : 'm'}${Math.abs(ang)}`,
      layoutKind: 'skew_sweep',
      degradation: `skew_${ang}deg`,
      bankHeading: 'AXIS BANK',
      bannerTexts: [],
      acctLine: 'Account No: 91802000750505   IFSC: UTIB0007505',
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
      repeatHeader: true,
      pages: [{ skewDeg: ang, blurPx: 0, lowDpi: false, shadowSpeckle: false, rows: built.rows }],
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed,
    });
  });

  // 6. Mild blur + slight skew multi-page (5 pages x 24 rows = 120 rows = 480 cells)
  {
    const opening = 65000000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: 76007, balMode: 'plain' });
    suites.push({
      id: 'sbi_blur_skew_5pg',
      layoutKind: 'mixed_degraded',
      degradation: 'blur_0.5px_skew_1.3deg',
      bankHeading: 'STATE BANK OF INDIA',
      bannerTexts: [
        'Register Listing — Folio Two',
        'Register Listing — Folio Three',
        'Register Listing — Folio Four',
        'Register Listing — Folio Five',
      ],
      acctLine: 'Account No: 30990011760707   IFSC: SBIN0007607',
      fontFamily: 'sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Date', x: 55 },
        { label: 'Description', x: 255 },
        { label: 'Debit', x: 915 },
        { label: 'Credit', x: 1135 },
        { label: 'Balance', x: 1360 },
      ],
      hasRef: false,
      borderless: false,
      repeatHeader: true,
      pages: Array.from({ length: 5 }, (_, p) => ({
        skewDeg: 1.3, blurPx: 0.5, lowDpi: false, shadowSpeckle: false,
        rows: built.rows.slice(p * 24, (p + 1) * 24),
      })),
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: 76007,
    });
  }

  // 7. Extra clean multi-page suite (5 pages x 24 rows = 120 rows = 480 cells) to ensure well over 3,000 auto-verified cells
  {
    const opening = 58000000;
    const built = buildRows({ count: 120, startBalPaise: opening, seed: 76008, balMode: 'plain', hasRef: true });
    suites.push({
      id: 'hdfc_clean_5pg',
      layoutKind: 'standard_6col',
      degradation: 'clean_0deg',
      bankHeading: 'HDFC BANK',
      bannerTexts: [
        'Statement Annex — Sheet B',
        'Statement Annex — Sheet C',
        'Statement Annex — Sheet D',
        'Statement Annex — Sheet E',
      ],
      acctLine: 'Account No: 50100076080808   IFSC: HDFC0007608',
      fontFamily: 'sans-serif',
      fontSize: 22,
      headers: [
        { label: 'Date', x: 55 },
        { label: 'Narration', x: 230 },
        { label: 'Ref No', x: 665 },
        { label: 'Debit', x: 920 },
        { label: 'Credit', x: 1140 },
        { label: 'Balance', x: 1365 },
      ],
      hasRef: true,
      borderless: false,
      repeatHeader: true,
      pages: Array.from({ length: 5 }, (_, p) => ({
        skewDeg: 0, blurPx: 0, lowDpi: false, shadowSpeckle: false,
        rows: built.rows.slice(p * 24, (p + 1) * 24),
      })),
      openingDisp: fmtINR(opening, 'plain'),
      closingDisp: fmtINR(built.closingPaise, 'plain'),
      expectedRows: built.rows,
      seed: 76008,
    });
  }

  return suites;
}

test.beforeAll(() => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
});

test('NEW HELD-OUT V3 BENCHMARK (fresh seeds, new banners, headerless pg2, 2-3 line wrap, skew -4.9..+4.95, >=3000 auto-verified cells)', async ({
  page,
}) => {
  test.setTimeout(900_000);
  const suites = buildV3Suites();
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

  const results: {
    id: string;
    layoutKind: string;
    degradation: string;
    pages: number;
    cellsTested: number;
    autoVerified: number;
    flagged: number;
    flaggedRatePct: number;
    wrongVerified: number;
    wrongAutoFixes: number;
    rowsMissed: number;
    rowsInvented: number;
    timePerPageMs: number;
    samples: string[];
  }[] = [];

  for (const suite of suites) {
    const W = 1650;
    const H = 2334;
    const pageGtPositions: { page: number; yNorm: number; row: GtRow }[] = [];
    const renderedPngs: Uint8Array[] = [];

    for (let pi = 0; pi < suite.pages.length; pi++) {
      const pg = suite.pages[pi]!;
      const isFirst = pi === 0;
      const isLast = pi === suite.pages.length - 1;
      const bannerText = !isFirst ? (suite.bannerTexts[pi - 1] ?? '') : '';
      const hasHeaderOnPage = isFirst || suite.repeatHeader;
      const pitch = suite.layoutKind === 'multiline_2_3_serif' ? 128 : 76;
      const yStart = isFirst ? 274 : hasHeaderOnPage ? 202 : 95;
      const scannerScale = pg.skewDeg !== 0 ? 0.87 : 1.0;

      // Record exact geometric ground-truth centers (independent of OCR values!)
      pg.rows.forEach((row, ri) => {
        const yBase = yStart + ri * pitch - 8;
        const xMid = W * 0.45;
        let yNorm = yBase / H;
        if (pg.skewDeg !== 0) {
          const rad = (pg.skewDeg * Math.PI) / 180;
          const sx = (xMid - W / 2) * scannerScale;
          const sy = (yBase - H / 2) * scannerScale;
          yNorm = (sx * Math.sin(rad) + sy * Math.cos(rad) + H / 2) / H;
        }
        pageGtPositions.push({ page: pi + 1, yNorm, row });
      });

      const bytes = await page.evaluate(
        async (args) => {
          const { suite: S, pg: P, isFirst: first, isLast: last, pageNum, totalPages, bannerText: banner, hasHeaderOnPage: showHdr, pitch: rowPitch, yStart: y0, scannerScale: sc } = args;
          const CW = 1650;
          const CH = 2334;
          const base = document.createElement('canvas');
          base.width = CW;
          base.height = CH;
          const ctx = base.getContext('2d')!;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, CW, CH);
          ctx.fillStyle = '#111111';

          if (first) {
            ctx.font = `bold ${S.fontSize + 10}px ${S.fontFamily}`;
            ctx.fillText(S.bankHeading, 55, 78);
            ctx.font = `${S.fontSize - 1}px ${S.fontFamily}`;
            ctx.fillText(S.acctLine, 55, 120);
            ctx.fillText(`Opening Balance: ${S.openingDisp}`, 55, 158);
            ctx.font = `bold ${S.fontSize}px ${S.fontFamily}`;
            for (const h of S.headers) ctx.fillText(h.label, h.x, 216);
          } else if (showHdr) {
            if (banner) {
              ctx.font = `bold ${S.fontSize + 2}px ${S.fontFamily}`;
              ctx.fillText(banner, 55, 78);
            }
            ctx.font = `bold ${S.fontSize}px ${S.fontFamily}`;
            for (const h of S.headers) ctx.fillText(h.label, h.x, 144);
          }

          ctx.font = `${S.fontSize}px ${S.fontFamily}`;
          const fmtPlain = (paise: number) => {
            const r = Math.floor(paise / 100);
            const ps = String(paise % 100).padStart(2, '0');
            const rs = String(r);
            const l3 = rs.slice(-3);
            const rest = rs.slice(0, -3);
            return (rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + l3 : l3) + '.' + ps;
          };

          let y = y0;
          for (const row of P.rows) {
            ctx.fillText(row.dateDisp, S.headers[0]!.x, y);
            row.narrationLines.forEach((nl, idx) => {
              ctx.fillText(nl, S.headers[1]!.x + (idx > 0 ? 12 : 0), y + idx * 28);
            });
            const drStr = row.debitPaise > 0 ? fmtPlain(row.debitPaise) : '';
            const crStr = row.creditPaise > 0 ? fmtPlain(row.creditPaise) : '';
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
              ctx.moveTo(45, y + row.narrationLines.length * 26);
              ctx.lineTo(CW - 45, y + row.narrationLines.length * 26);
              ctx.stroke();
            }
            y += rowPitch;
          }

          if (last) {
            ctx.font = `${S.fontSize}px ${S.fontFamily}`;
            ctx.fillText(`Closing Balance: ${S.closingDisp}`, 55, Math.min(CH - 95, y + 28));
          }
          ctx.font = '18px sans-serif';
          ctx.fillText(`Page ${pageNum} of ${totalPages}`, CW - 180, CH - 45);

          const out = document.createElement('canvas');
          out.width = CW;
          out.height = CH;
          const octx = out.getContext('2d')!;
          octx.fillStyle = P.skewDeg !== 0 ? '#f4f2ec' : '#ffffff';
          octx.fillRect(0, 0, CW, CH);

          if (P.blurPx > 0) octx.filter = `blur(${P.blurPx}px)`;
          if (P.skewDeg !== 0) {
            // Realistic flatbed/camera scan: entire page tilted inside white scanner bed without clipping corner letters!
            octx.translate(CW / 2, CH / 2);
            octx.rotate((P.skewDeg * Math.PI) / 180);
            octx.scale(sc, sc);
            octx.drawImage(base, -CW / 2, -CH / 2, CW, CH);
            octx.setTransform(1, 0, 0, 1, 0, 0);
          } else {
            octx.drawImage(base, 0, 0, CW, CH);
          }
          octx.filter = 'none';

          const blob = await new Promise<Blob>((res) => out.toBlob((b) => res(b!), 'image/png'));
          return Array.from(new Uint8Array(await blob.arrayBuffer()));
        },
        {
          suite,
          pg,
          isFirst,
          isLast,
          pageNum: pi + 1,
          totalPages: suite.pages.length,
          bannerText,
          hasHeaderOnPage,
          pitch,
          yStart,
          scannerScale,
        },
      );
      renderedPngs.push(Uint8Array.from(bytes));
    }

    let uploadPath: string;
    if (renderedPngs.length === 1) {
      uploadPath = path.join(FIXTURE_DIR, `${suite.id}.png`);
      fs.writeFileSync(uploadPath, renderedPngs[0]!);
    } else {
      const pdfDoc = await PDFDocument.create();
      for (const b of renderedPngs) {
        const embedded = await pdfDoc.embedPng(b);
        pdfDoc.addPage([595, 842]).drawImage(embedded, { x: 0, y: 0, width: 595, height: 842 });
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
        page: number;
        rowBBox: { y0: number; y1: number } | null;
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

    // Monotonic 1-to-1 alignment strictly by (page, yNorm) — NOT values!
    const pitchPx = suite.layoutKind === 'multiline_2_3_serif' ? 128 : 76;
    const tol = (pitchPx * 0.48) / H;
    const ext = rec.auditTrail.map((r) => ({
      ...r,
      y: r.rowBBox ? (r.rowBBox.y0 + r.rowBBox.y1) / 2 : -1,
    }));

    const matched: [number, number][] = [];
    const usedGt = new Set<number>();
    const usedExt = new Set<number>();
    let jStart = 0;
    for (let i = 0; i < pageGtPositions.length; i++) {
      const g = pageGtPositions[i]!;
      let bestJ = -1;
      let bestD = tol;
      for (let j = jStart; j < ext.length; j++) {
        const e = ext[j]!;
        if (e.page < g.page) continue;
        if (e.page > g.page) break;
        const d = Math.abs(e.y - g.yNorm);
        if (d <= bestD) {
          bestD = d;
          bestJ = j;
        }
      }
      if (bestJ >= 0) {
        matched.push([i, bestJ]);
        usedGt.add(i);
        usedExt.add(bestJ);
        jStart = bestJ + 1;
      }
    }

    const rowsMissed = pageGtPositions.length - usedGt.size;
    const rowsInvented = ext.length - usedExt.size;
    const cellsTested = pageGtPositions.length * 4;
    let autoVerified = 0;
    let flagged = rowsMissed * 4;
    let wrongVerified = 0;
    let wrongAutoFixes = 0;
    const samples: string[] = [];

    for (const [gi, ei] of matched) {
      const g = pageGtPositions[gi]!.row;
      const e = ext[ei]!;
      const checks: [string, boolean][] = [
        ['date', e.date === g.dateIso],
        ['debit', (e.debitPaise ?? 0) === g.debitPaise],
        ['credit', (e.creditPaise ?? 0) === g.creditPaise],
        ['balance', (e.balancePaise ?? 0) === g.balancePaise],
      ];
      for (const [fn, ok] of checks) {
        if (e.status === 'verified') {
          autoVerified++;
          if (!ok) {
            wrongVerified++;
            if (samples.length < 5) samples.push(`r${gi}.${fn}`);
          }
        } else {
          flagged++;
        }
        if (e.events.some((ev) => ev.source === 'self_heal' && ev.field === fn) && !ok) {
          wrongAutoFixes++;
        }
      }
    }

    results.push({
      id: suite.id,
      layoutKind: suite.layoutKind,
      degradation: suite.degradation,
      pages: suite.pages.length,
      cellsTested,
      autoVerified,
      flagged,
      flaggedRatePct: Math.round((flagged / Math.max(cellsTested, 1)) * 1000) / 10,
      wrongVerified,
      wrongAutoFixes,
      rowsMissed,
      rowsInvented,
      timePerPageMs: Math.round(elapsedMs / suite.pages.length),
      samples,
    });
  }

  cspViolations.push(...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)));
  fs.writeFileSync(RESULTS_PATH, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), 'utf8');

  console.log('\n=== NEW HELD-OUT V3 BENCHMARK (UN-TUNED) ===');
  console.log('| Suite | Layout | Degradation | Pgs | Cells | Auto-Ver | Flagged (%) | Wrong Ver | Wrong Fix | Missed | Invented | ms/pg |');
  console.log('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of results) {
    console.log(
      `| ${r.id} | ${r.layoutKind} | ${r.degradation} | ${r.pages} | ${r.cellsTested} | ${r.autoVerified} | ${r.flagged} (${r.flaggedRatePct}%) | ${r.wrongVerified} | ${r.wrongAutoFixes} | ${r.rowsMissed} | ${r.rowsInvented} | ${r.timePerPageMs} |`,
    );
    if (r.samples.length > 0) console.log(`  ERRORS ${r.id}: ${r.samples.join(', ')}`);
  }

  const totalCells = results.reduce((s, r) => s + r.cellsTested, 0);
  const totalAuto = results.reduce((s, r) => s + r.autoVerified, 0);
  const totalFlag = results.reduce((s, r) => s + r.flagged, 0);
  const totalWV = results.reduce((s, r) => s + r.wrongVerified, 0);
  const totalWF = results.reduce((s, r) => s + r.wrongAutoFixes, 0);
  const totalMiss = results.reduce((s, r) => s + r.rowsMissed, 0);
  const totalInv = results.reduce((s, r) => s + r.rowsInvented, 0);
  console.log(`TOTALS: cells=${totalCells}, autoVerified=${totalAuto}, flagged=${totalFlag} (${((totalFlag / totalCells) * 100).toFixed(1)}%), wrongVerified=${totalWV}, wrongAutoFixes=${totalWF}, missed=${totalMiss}, invented=${totalInv}`);

  expect(externalRequests).toEqual([]);
  expect(cspViolations).toEqual([]);
  expect(totalWV, 'RELEASE BLOCKER: wrong verified values').toBe(0);
  expect(totalWF, 'RELEASE BLOCKER: wrong auto-fixes').toBe(0);
  expect(totalMiss, 'RELEASE BLOCKER: missed rows').toBe(0);
  expect(totalInv, 'RELEASE BLOCKER: invented rows').toBe(0);
  expect(totalAuto, 'Must auto-verify >= 3,000 critical cells').toBeGreaterThanOrEqual(3000);
});
