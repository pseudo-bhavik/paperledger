import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as XLSX from 'xlsx';
import { addPaise, asPaise, formatPaiseINR, subPaise, ZERO_PAISE } from '../../src/domain/money';
import type { Paise } from '../../src/types/statement';

export interface GroundTruthTxn {
  dateDisplay: string;
  dateIso: string;
  narration: string;
  reference: string;
  debitPaise: Paise;
  creditPaise: Paise;
  balancePaise: Paise;
}

export interface SyntheticStatement {
  bankName: string;
  ifsc: string;
  accountNo: string;
  periodLabel: string;
  openingPaise: Paise;
  closingPaise: Paise;
  totalDebitPaise: Paise;
  totalCreditPaise: Paise;
  txns: GroundTruthTxn[];
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GenerateOptions {
  seed?: number;
  bankName?: string;
  ifsc?: string;
  count?: number;
  openingPaise?: number;
  includeMarkers?: boolean;
  ambiguousDatesOnly?: boolean;
  newestFirst?: boolean;
  dateStyle?: 'dd/mm/yyyy' | 'dd-MMM-yyyy';
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function generateSyntheticStatement(opts: GenerateOptions = {}): SyntheticStatement {
  const rng = mulberry32(opts.seed ?? 42);
  const count = opts.count ?? 25;
  const bankName = opts.bankName ?? 'HDFC BANK';
  const ifsc = opts.ifsc ?? 'HDFC0001234';
  const openingPaise = asPaise(opts.openingPaise ?? 25_00_000); // ₹25,000.00
  let running = openingPaise;
  let totalDr: Paise = ZERO_PAISE;
  let totalCr: Paise = ZERO_PAISE;

  const txns: GroundTruthTxn[] = [];
  const merchants = [
    'UPI/SWIGGY/FOOD ORDER',
    'NEFT/ACME SUPPLIERS PVT LTD',
    'RTGS/METRO TRADERS',
    'IMPS/OFFICE RENT APRIL',
    'ATM WDL/MUMBAI FORT',
    'BANK CHARGES/SMS ALERT',
    'SALARY CREDIT/SYNTHETIC CORP',
    'GST PAYMENT/CHALLAN',
    'ELECTRICITY BILL/BEST',
    'INTEREST CREDIT',
  ];

  for (let i = 0; i < count; i++) {
    const day = opts.ambiguousDatesOnly
      ? Math.min(1 + Math.floor((i * 10) / Math.max(count, 1)), 11)
      : Math.min(1 + Math.floor((i * 28) / Math.max(count, 1)), 28);
    const month = opts.ambiguousDatesOnly ? 4 : 4;
    const year = 2026;
    const dateIso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dateDisplay =
      opts.dateStyle === 'dd-MMM-yyyy'
        ? `${String(day).padStart(2, '0')}-${MONTHS_SHORT[month - 1]}-${year}`
        : `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;

    const isCredit = i % 4 === 0;
    const amtNum =
      opts.includeMarkers && i === 0
        ? 42_198_50 // MARKER amount ₹42,198.50
        : Math.floor(10_000 + rng() * 900_000);
    const amt = asPaise(amtNum);
    const debitPaise = isCredit ? ZERO_PAISE : amt;
    const creditPaise = isCredit ? amt : ZERO_PAISE;

    running = subPaise(addPaise(running, creditPaise), debitPaise);
    totalDr = addPaise(totalDr, debitPaise);
    totalCr = addPaise(totalCr, creditPaise);

    const rrn = String(400000000000 + i * 137 + Math.floor(rng() * 100));
    const narrationBase =
      opts.includeMarkers && i === 0
        ? `UPI/MARKER_NARR_Z8Q2M/${rrn}/MARKER_NAME_9X7K2`
        : `${merchants[i % merchants.length]} ${rrn}`;

    txns.push({
      dateDisplay,
      dateIso,
      narration: narrationBase,
      reference: opts.includeMarkers && i === 0 ? rrn : rrn,
      debitPaise,
      creditPaise,
      balancePaise: running,
    });
  }

  const orderedTxns = opts.newestFirst ? [...txns].reverse() : txns;
  return {
    bankName,
    ifsc,
    accountNo: opts.includeMarkers ? '98765432104219' : '50100012345678',
    periodLabel: opts.ambiguousDatesOnly ? '' : '01/04/2026 to 30/04/2026',
    openingPaise,
    closingPaise: running,
    totalDebitPaise: totalDr,
    totalCreditPaise: totalCr,
    txns: orderedTxns,
  };
}

export interface PdfFaultOptions {
  alterRowIndex?: number;
  alterDeltaPaise?: number;
  missingRowIndex?: number;
  swapDrCrRowIndex?: number;
  dropPageIndex?: number; // 1-based page number to omit from PDF
  compensatingPair?: [number, number]; // adds +10000 paise to debit of A, -10000 paise to debit of B? Better: add +10000 Dr to A and +10000 Cr to A's neighbour so closing matches
  omitBalanceColumn?: boolean;
  wrapNarrationRowIndex?: number;
}

export async function renderStatementToPdfBytes(
  stmt: SyntheticStatement,
  faults: PdfFaultOptions = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595;
  const pageHeight = 842;
  const rowsPerPage = 25;

  const workingRows = stmt.txns
    .map((t) => ({ ...t }))
    .filter((_, idx) => idx !== faults.missingRowIndex);

  if (faults.alterRowIndex !== undefined && workingRows[faults.alterRowIndex]) {
    const r = workingRows[faults.alterRowIndex]!;
    const delta = asPaise(faults.alterDeltaPaise ?? 100);
    if (r.debitPaise > 0) r.debitPaise = addPaise(r.debitPaise, delta);
    else r.creditPaise = addPaise(r.creditPaise, delta);
  }
  if (faults.swapDrCrRowIndex !== undefined && workingRows[faults.swapDrCrRowIndex]) {
    const r = workingRows[faults.swapDrCrRowIndex]!;
    const tmp = r.debitPaise;
    r.debitPaise = r.creditPaise;
    r.creditPaise = tmp;
  }

  // Compensating error: shift debit & credit by same amount on two rows so closing balances still match!
  if (faults.compensatingPair) {
    const [iA, iB] = faults.compensatingPair;
    if (workingRows[iA] && workingRows[iB]) {
      const shift = asPaise(10_000);
      if (workingRows[iA]!.debitPaise > 0) {
        workingRows[iA]!.debitPaise = addPaise(workingRows[iA]!.debitPaise, shift);
        workingRows[iB]!.creditPaise = addPaise(workingRows[iB]!.creditPaise, shift);
        // Keep printed balances artificially shifted to simulate hidden compensating error.
        if (workingRows[iB]!.debitPaise > 0) {
          workingRows[iB]!.debitPaise = ZERO_PAISE;
        }
      }
    }
  }

  const totalPages = Math.max(1, Math.ceil(workingRows.length / rowsPerPage));

  const cols = faults.omitBalanceColumn
    ? [
        { x: 35, label: 'Date' },
        { x: 105, label: 'Narration' },
        { x: 300, label: 'Ref No' },
        { x: 395, label: 'Debit' },
        { x: 485, label: 'Credit' },
      ]
    : [
        { x: 35, label: 'Date' },
        { x: 100, label: 'Narration' },
        { x: 280, label: 'Ref No' },
        { x: 360, label: 'Debit' },
        { x: 430, label: 'Credit' },
        { x: 500, label: 'Balance' },
      ];

  for (let p = 0; p < totalPages; p++) {
    const printedPageNum = p + 1;
    if (faults.dropPageIndex === printedPageNum) continue;

    const page = doc.addPage([pageWidth, pageHeight]);
    let y = 805;

    if (p === 0) {
      page.drawText(stmt.bankName, { x: 35, y, size: 13, font: bold, color: rgb(0.13, 0.12, 0.11) });
      y -= 16;
      page.drawText(`Account No: ${stmt.accountNo}   IFSC: ${stmt.ifsc}`, { x: 35, y, size: 9, font });
      y -= 14;
      if (stmt.periodLabel) {
        page.drawText(`Statement Period: ${stmt.periodLabel}`, { x: 35, y, size: 9, font });
        y -= 14;
      }
      if (!faults.omitBalanceColumn) {
        page.drawText(`Opening Balance: ${formatPaiseINR(stmt.openingPaise)}`, { x: 35, y, size: 9, font });
        y -= 18;
      } else {
        y -= 6;
      }
    } else {
      page.drawText(`${stmt.bankName} — Statement Continuation`, { x: 35, y, size: 10, font: bold });
      y -= 20;
    }

    // Table header
    for (const c of cols) {
      page.drawText(c.label, { x: c.x, y, size: 8.5, font: bold });
    }
    y -= 15;

    const slice = workingRows.slice(p * rowsPerPage, (p + 1) * rowsPerPage);
    for (let i = 0; i < slice.length; i++) {
      const globalIdx = p * rowsPerPage + i;
      const r = slice[i]!;
      const wrap = faults.wrapNarrationRowIndex === globalIdx;
      const narr1 = wrap ? r.narration.slice(0, 18) : r.narration.slice(0, 34);
      const narr2 = wrap ? r.narration.slice(18, 42) : '';

      page.drawText(r.dateDisplay, { x: cols[0]!.x, y, size: 7.5, font });
      page.drawText(narr1, { x: cols[1]!.x, y, size: 7.5, font });
      page.drawText(r.reference, { x: cols[2]!.x, y, size: 7.5, font });
      if (r.debitPaise > 0) {
        page.drawText(formatPaiseINR(r.debitPaise), { x: cols[3]!.x, y, size: 7.5, font });
      }
      if (r.creditPaise > 0) {
        page.drawText(formatPaiseINR(r.creditPaise), { x: cols[4]!.x, y, size: 7.5, font });
      }
      if (!faults.omitBalanceColumn && cols[5]) {
        page.drawText(formatPaiseINR(r.balancePaise), { x: cols[5].x, y, size: 7.5, font });
      }
      y -= 14;

      if (wrap && narr2) {
        page.drawText(narr2, { x: cols[1]!.x, y, size: 7.5, font });
        y -= 13;
      }
    }

    if (p === totalPages - 1 && !faults.omitBalanceColumn) {
      y -= 8;
      page.drawText(`Closing Balance: ${formatPaiseINR(stmt.closingPaise)}`, { x: 35, y, size: 8.5, font: bold });
      y -= 13;
      page.drawText(
        `Total Debits: ${formatPaiseINR(stmt.totalDebitPaise)}   Total Credits: ${formatPaiseINR(stmt.totalCreditPaise)}   Total Transactions: ${stmt.txns.length}`,
        { x: 35, y, size: 8, font },
      );
    }

    page.drawText(`Page ${printedPageNum} of ${totalPages}`, { x: 500, y: 28, size: 8, font });
  }

  return await doc.save();
}

export function renderStatementToCsv(stmt: SyntheticStatement): string {
  const lines = [
    `${stmt.bankName}`,
    `"Account No: ${stmt.accountNo}","IFSC: ${stmt.ifsc}"`,
    stmt.periodLabel ? `"Statement Period: ${stmt.periodLabel}"` : '',
    `"Opening Balance: ${formatPaiseINR(stmt.openingPaise)}"`,
    'Date,Narration,Ref No,Debit,Credit,Balance',
  ].filter(Boolean);

  for (const t of stmt.txns) {
    lines.push(
      [
        t.dateDisplay,
        `"${t.narration.replace(/"/g, '""')}"`,
        t.reference,
        t.debitPaise > 0 ? `"${formatPaiseINR(t.debitPaise)}"` : '',
        t.creditPaise > 0 ? `"${formatPaiseINR(t.creditPaise)}"` : '',
        `"${formatPaiseINR(t.balancePaise)}"`,
      ].join(','),
    );
  }
  lines.push(`"Closing Balance: ${formatPaiseINR(stmt.closingPaise)}"`);
  return lines.join('\n');
}

export function renderStatementToXlsxBytes(stmt: SyntheticStatement): Uint8Array {
  const aoa: string[][] = [
    [stmt.bankName],
    [`Account No: ${stmt.accountNo}`, `IFSC: ${stmt.ifsc}`],
    ...(stmt.periodLabel ? [[`Statement Period: ${stmt.periodLabel}`]] : []),
    [`Opening Balance: ${formatPaiseINR(stmt.openingPaise)}`],
    ['Date', 'Narration', 'Ref No', 'Debit', 'Credit', 'Balance'],
    ...stmt.txns.map((t) => [
      t.dateDisplay,
      t.narration,
      t.reference,
      t.debitPaise > 0 ? formatPaiseINR(t.debitPaise) : '',
      t.creditPaise > 0 ? formatPaiseINR(t.creditPaise) : '',
      formatPaiseINR(t.balancePaise),
    ]),
    [`Closing Balance: ${formatPaiseINR(stmt.closingPaise)}`],
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  XLSX.utils.book_append_sheet(wb, ws, 'Statement');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new Uint8Array(out);
}
