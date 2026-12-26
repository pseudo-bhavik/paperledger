import * as pdfjsLib from 'pdfjs-dist';
import {
  extractHeaderFooterMeta,
  extractPageNumber,
} from '../templates/autoDetect';
import { solveAnyBankLayout } from '../templates/anyBankSolver';
import { detectTemplateFromText, matchHeaderRow } from '../templates/registry';
import type { BankTemplate, ColumnRole } from '../templates/schema';
import { parseStatementDate } from '../domain/dates';
import { parseIndianMoneyToPaise } from '../domain/money';
import { sha256Hex } from '../domain/validation';
import { isKnownSummaryOrPageLine, lineContainsDateOrAmount } from './ignoredLines';
import { buildRowsFromGrid, revalidateDocument } from './rowBuilder';
import type {
  BBox,
  DateOrderPreference,
  IgnoredLine,
  RawTableGrid,
  StatementDocument,
  StatementMetadata,
  TextFragment,
} from '../types/statement';

let pdfWorkerConfigured = false;

export function ensurePdfJsConfigured(): void {
  if (pdfWorkerConfigured) return;
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
  pdfWorkerConfigured = true;
}

export class PdfPasswordRequiredError extends Error {
  constructor(public readonly reason: 'needed' | 'incorrect') {
    super(reason === 'needed' ? 'PDF_PASSWORD_REQUIRED' : 'PDF_PASSWORD_INCORRECT');
    this.name = 'PdfPasswordRequiredError';
  }
}

export interface GarbleCheckResult {
  usable: boolean;
  reasons: string[];
}

/**
 * Decides per page whether the PDF text layer is clean and usable or garbled/missing (needs Phase 4 OCR).
 */
export function assessTextLayerUsability(items: TextFragment[]): GarbleCheckResult {
  if (items.length === 0) {
    return { usable: false, reasons: ['empty_text_layer'] };
  }
  const fullText = items.map((i) => i.text).join(' ');
  const trimmed = fullText.replace(/\s+/g, '');
  if (trimmed.length < 15) {
    return { usable: false, reasons: ['insufficient_text'] };
  }

  let replacementOrPua = 0;
  let controlChars = 0;
  let printableAscii = 0;
  for (let i = 0; i < fullText.length; i++) {
    const code = fullText.charCodeAt(i);
    if (code === 0xfffd || (code >= 0xe000 && code <= 0xf8ff)) {
      replacementOrPua++;
    } else if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      controlChars++;
    } else if (code >= 0x20 && code <= 0x7e) {
      printableAscii++;
    }
  }

  const reasons: string[] = [];
  if (replacementOrPua / Math.max(trimmed.length, 1) > 0.02) {
    reasons.push('unicode_replacement_or_pua');
  }
  if (controlChars / Math.max(trimmed.length, 1) > 0.02) {
    reasons.push('control_characters');
  }
  // Indian bank statements use mostly ASCII/digits plus ₹ symbol.
  if (printableAscii / Math.max(fullText.length, 1) < 0.72) {
    reasons.push('low_printable_ratio');
  }

  // Detect extreme single-character fragmentation (broken ToUnicode spacing)
  const singleCharItems = items.filter((it) => it.text.trim().length === 1).length;
  if (items.length >= 25 && singleCharItems / items.length > 0.75) {
    reasons.push('excessive_char_fragmentation');
  }

  return { usable: reasons.length === 0, reasons };
}

interface TextLine {
  page: number;
  y: number;
  yBottom: number;
  items: TextFragment[];
  text: string;
}

function groupFragmentsIntoLines(items: TextFragment[]): TextLine[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: TextLine[] = [];

  for (const item of sorted) {
    if (!item.text.trim()) continue;
    const tol = Math.max(3, item.h * 0.45);
    const existing = lines.find((l) => l.page === item.page && Math.abs(l.y - item.y) <= tol);
    if (existing) {
      existing.items.push(item);
      existing.yBottom = Math.max(existing.yBottom, item.y + item.h);
    } else {
      lines.push({
        page: item.page,
        y: item.y,
        yBottom: item.y + item.h,
        items: [item],
        text: '',
      });
    }
  }

  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    line.text = line.items.map((it) => it.text.trim()).filter(Boolean).join(' ');
  }

  return lines.sort((a, b) => a.page - b.page || a.y - b.y);
}

interface ColumnBand {
  index: number;
  x0: number;
  x1: number;
  headerText: string;
}

function buildColumnBandsFromHeader(line: TextLine, pageWidth: number): ColumnBand[] {
  // Cluster closely spaced fragments (same column header phrase) into bands.
  const sorted = [...line.items].sort((a, b) => a.x - b.x);
  const groups: TextFragment[][] = [];
  for (const item of sorted) {
    const prev = groups[groups.length - 1];
    if (!prev) {
      groups.push([item]);
      continue;
    }
    const last = prev[prev.length - 1]!;
    const gap = item.x - (last.x + last.w);
    if (gap <= Math.max(10, last.h * 0.9)) {
      prev.push(item);
    } else {
      groups.push([item]);
    }
  }

  return groups.map((grp, idx) => {
    const first = grp[0]!;
    const last = grp[grp.length - 1]!;
    const prevGrpLast = idx > 0 ? groups[idx - 1]![groups[idx - 1]!.length - 1]! : null;
    const nextGrpFirst = idx + 1 < groups.length ? groups[idx + 1]![0]! : null;
    const midLeft = prevGrpLast ? (prevGrpLast.x + prevGrpLast.w + first.x) / 2 : 0;
    const midRight = nextGrpFirst ? (last.x + last.w + nextGrpFirst.x) / 2 : pageWidth;
    return {
      index: idx,
      x0: midLeft,
      x1: midRight,
      headerText: grp.map((t) => t.text.trim()).join(' '),
    };
  });
}

function assignLineToBands(
  line: TextLine,
  bands: ColumnBand[],
  pageWidth: number,
  pageHeight: number,
): { cells: string[]; cellBBoxes: (BBox | null)[]; rowBBox: BBox } {
  const cells = bands.map(() => '');
  const boxes: (BBox | null)[] = bands.map(() => null);

  let minX = pageWidth;
  let minY = pageHeight;
  let maxX = 0;
  let maxY = 0;

  for (const item of line.items) {
    const cx = item.x + item.w / 2;
    let bandIdx = bands.findIndex((b) => cx >= b.x0 && cx <= b.x1);
    if (bandIdx === -1) {
      // Nearest band fallback
      let bestDist = Infinity;
      for (let i = 0; i < bands.length; i++) {
        const b = bands[i]!;
        const mid = (b.x0 + b.x1) / 2;
        const d = Math.abs(cx - mid);
        if (d < bestDist) {
          bestDist = d;
          bandIdx = i;
        }
      }
    }
    if (bandIdx >= 0) {
      cells[bandIdx] = cells[bandIdx] ? `${cells[bandIdx]} ${item.text.trim()}` : item.text.trim();
      const prevBox = boxes[bandIdx];
      boxes[bandIdx] = prevBox
        ? {
            x0: Math.min(prevBox.x0, item.bbox.x0),
            y0: Math.min(prevBox.y0, item.bbox.y0),
            x1: Math.max(prevBox.x1, item.bbox.x1),
            y1: Math.max(prevBox.y1, item.bbox.y1),
          }
        : { ...item.bbox };
    }
    minX = Math.min(minX, item.x);
    minY = Math.min(minY, item.y);
    maxX = Math.max(maxX, item.x + item.w);
    maxY = Math.max(maxY, item.y + item.h);
  }

  return {
    cells,
    cellBBoxes: boxes,
    rowBBox: {
      x0: Math.max(0, minX / pageWidth),
      y0: Math.max(0, minY / pageHeight),
      x1: Math.min(1, maxX / pageWidth),
      y1: Math.min(1, maxY / pageHeight),
    },
  };
}

function unionBBox(a: BBox | null, b: BBox | null): BBox | null {
  if (!a) return b;
  if (!b) return a;
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

function isBoilerplateFooterOrHeader(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  return isKnownSummaryOrPageLine(t);
}

function cellLooksNumericAmount(raw: string): boolean {
  const t = raw.trim();
  if (!t || /^[-–—]+$/.test(t)) return false;
  return parseIndianMoneyToPaise(t) !== null;
}

export interface ExtractPdfOptions {
  bytes: Uint8Array;
  fileName: string;
  password?: string;
  customTemplates?: BankTemplate[];
  dateOverride?: DateOrderPreference | null;
}

export async function extractDigitalPdf(opts: ExtractPdfOptions): Promise<StatementDocument> {
  ensurePdfJsConfigured();
  const tLoadStart = performance.now();

  // Pass a copy because PDF.js transfers the buffer to its worker and detaches the original.
  const workerBytes = new Uint8Array(opts.bytes.byteLength);
  workerBytes.set(opts.bytes);

  const hashCopy = new Uint8Array(new ArrayBuffer(opts.bytes.byteLength));
  hashCopy.set(opts.bytes);
  const contentFingerprint = await sha256Hex(hashCopy);

  let passwordProtected = false;
  const loadingTask = pdfjsLib.getDocument({
    data: workerBytes,
    password: opts.password,
    cMapUrl: '/vendor/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
    wasmUrl: '/vendor/pdfjs/wasm/',
  });

  let pdf: pdfjsLib.PDFDocumentProxy;
  try {
    pdf = await loadingTask.promise;
  } catch (err: unknown) {
    const code = (err as { name?: string; code?: number })?.name;
    const numCode = (err as { code?: number })?.code;
    if (code === 'PasswordException') {
      passwordProtected = true;
      // code 1 = NEED_PASSWORD, code 2 = INCORRECT_PASSWORD
      throw new PdfPasswordRequiredError(numCode === 2 ? 'incorrect' : 'needed');
    }
    throw err;
  }
  if (opts.password && opts.password.length > 0) {
    passwordProtected = true;
  }
  const loadMs = Math.round(performance.now() - tLoadStart);

  const tParseStart = performance.now();
  const pageCount = pdf.numPages;
  const pageDimensions: { width: number; height: number }[] = [];
  const allLines: TextLine[] = [];
  const pagesNeedingOcr: number[] = [];
  const pageNumbersSeen: number[] = [];
  let declaredPageTotal: number | null = null;
  const errorCodes: string[] = [];

  for (let p = 1; p <= pageCount; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    pageDimensions.push({ width: viewport.width, height: viewport.height });

    const textContent = await page.getTextContent();
    const fragments: TextFragment[] = [];
    for (const item of textContent.items) {
      if (!('str' in item)) continue;
      const str = item.str;
      if (!str || !str.trim()) continue;
      const tx = item.transform;
      // Convert bottom-up PDF coordinates to top-down.
      const x = tx[4] ?? 0;
      const baselineY = viewport.height - (tx[5] ?? 0);
      const h = Math.max(Math.abs(item.height || 0), Math.abs(tx[3] || 0), 8);
      const y = baselineY - h;
      const w = Math.max(Math.abs(item.width || 0), str.length * (h * 0.45));
      fragments.push({
        text: str,
        page: p,
        x,
        y,
        w,
        h,
        bbox: {
          x0: Math.max(0, x / viewport.width),
          y0: Math.max(0, y / viewport.height),
          x1: Math.min(1, (x + w) / viewport.width),
          y1: Math.min(1, (y + h) / viewport.height),
        },
      });
    }

    const usability = assessTextLayerUsability(fragments);
    if (!usability.usable) {
      pagesNeedingOcr.push(p);
      if (!errorCodes.includes('PDF_GARBLED_TEXT')) errorCodes.push('PDF_GARBLED_TEXT');
      page.cleanup();
      continue;
    }

    const lines = groupFragmentsIntoLines(fragments);
    const pgInfo = extractPageNumber(lines.map((l) => l.text));
    if (pgInfo.pageNum !== null) {
      pageNumbersSeen.push(pgInfo.pageNum);
    } else {
      pageNumbersSeen.push(p);
    }
    if (pgInfo.total !== null && (declaredPageTotal === null || pgInfo.total > declaredPageTotal)) {
      declaredPageTotal = pgInfo.total;
    }

    allLines.push(...lines);
    page.cleanup();
  }

  await loadingTask.destroy();

  const fullText = allLines.map((l) => l.text).join('\n');
  const template = detectTemplateFromText(fullText, opts.customTemplates ?? []);
  const headerMeta = extractHeaderFooterMeta(allLines.map((l) => l.text));
  if (declaredPageTotal === null && headerMeta.declaredPageTotal !== null) {
    declaredPageTotal = headerMeta.declaredPageTotal;
  }

  // Locate header line(s) and build column bands.
  let bands: ColumnBand[] = [];
  let headerMapping: Record<number, ColumnRole> | null = null;
  const headerSignatures = new Set<string>();
  const rawGridRows: RawTableGrid['rows'] = [];
  const ignoredLines: IgnoredLine[] = [];
  let lastPageWithHeader = 1;
  let inSummaryFooter = false;

  for (const line of allLines) {
    const dim = pageDimensions[line.page - 1] ?? { width: 595, height: 842 };
    const candidateBands = buildColumnBandsFromHeader(line, dim.width);
    const matched = matchHeaderRow(
      candidateBands.map((b) => b.headerText),
      template,
    );

    if (matched) {
      if (bands.length === 0) {
        bands = candidateBands;
        headerMapping = matched;
      }
      lastPageWithHeader = line.page;
      inSummaryFooter = false;
      headerSignatures.add(
        candidateBands
          .map((b) => b.headerText.toLowerCase().trim())
          .join('|'),
      );
      if (rawGridRows.length > 0) {
        ignoredLines.push({
          id: globalThis.crypto.randomUUID(),
          page: line.page,
          y: line.y / Math.max(dim.height, 1),
          text: line.text,
          reason: 'repeated_header',
          hasDateOrAmount: false,
          bbox: {
            x0: Math.max(0, Math.min(...line.items.map((it) => it.bbox.x0))),
            y0: Math.max(0, Math.min(...line.items.map((it) => it.bbox.y0))),
            x1: Math.min(1, Math.max(...line.items.map((it) => it.bbox.x1))),
            y1: Math.min(1, Math.max(...line.items.map((it) => it.bbox.y1))),
          },
        });
      }
      continue;
    }

    if (bands.length === 0) continue;

    // Skip repeated headers on subsequent pages (record visibly).
    const lineSig = candidateBands
      .map((b) => b.headerText.toLowerCase().trim())
      .join('|');
    const assigned = assignLineToBands(line, bands, dim.width, dim.height);
    if (headerSignatures.has(lineSig)) {
      ignoredLines.push({
        id: globalThis.crypto.randomUUID(),
        page: line.page,
        y: line.y / Math.max(dim.height, 1),
        text: line.text,
        reason: 'repeated_header',
        hasDateOrAmount: false,
        bbox: assigned.rowBBox,
      });
      continue;
    }

    const startsSummaryBlock =
      /^(?:statement\s*summary|account\s*summary|end\s*of\s*statement|disclaimer|important\s*(?:note|information)|legend|abbreviations)\b/i.test(
        line.text.trim(),
      );
    if (startsSummaryBlock) {
      inSummaryFooter = true;
    }

    if (isBoilerplateFooterOrHeader(line.text) || inSummaryFooter) {
      ignoredLines.push({
        id: globalThis.crypto.randomUUID(),
        page: line.page,
        y: line.y / Math.max(dim.height, 1),
        text: line.text,
        reason: 'footer_summary',
        hasDateOrAmount: !isBoilerplateFooterOrHeader(line.text) && lineContainsDateOrAmount(line.text),
        bbox: assigned.rowBBox,
      });
      continue;
    }

    const dateColIdx = headerMapping
      ? Object.entries(headerMapping).find(([, r]) => r === 'date')?.[0]
      : undefined;
    const dateText = dateColIdx !== undefined ? (assigned.cells[Number(dateColIdx)] ?? '').trim() : '';
    const startsWithDate =
      dateText.length > 0 &&
      (parseStatementDate(dateText, 'dd/mm').kind !== 'invalid' ||
        parseStatementDate(dateText, 'mm/dd').kind !== 'invalid');

    // Only treat a numeric column cell as an amount if it actually parses as money
    // (never spawn fake rows just because footer/header text lands in a numeric column band!).
    const hasAnyAmount = headerMapping
      ? Object.entries(headerMapping).some(
          ([idx, r]) =>
            (r === 'debit' || r === 'credit' || r === 'amount' || r === 'balance') &&
            cellLooksNumericAmount(assigned.cells[Number(idx)] ?? ''),
        )
      : false;

    if (!startsWithDate && !hasAnyAmount && rawGridRows.length > 0) {
      // Only merge if it looks like narration continuation on the same page or immediately after a page header break.
      const prev = rawGridRows[rawGridRows.length - 1]!;
      const sameOrNextPage = line.page === prev.page || (line.page === prev.page + 1 && line.page <= lastPageWithHeader + 1);
      if (sameOrNextPage) {
        const narrIdxs = headerMapping
          ? Object.entries(headerMapping)
              .filter(([, r]) => r === 'narration')
              .map(([idx]) => Number(idx))
          : [];
        const targetText = assigned.cells.map((c) => c.trim()).filter(Boolean).join(' ');
        if (narrIdxs.length > 0 && targetText && !isKnownSummaryOrPageLine(targetText)) {
          const ni = narrIdxs[0]!;
          prev.cells[ni] = prev.cells[ni] ? `${prev.cells[ni]} ${targetText}` : targetText;
          // Only union bbox if on the same page (keep original row page highlight accurate).
          if (line.page === prev.page) {
            prev.bbox = unionBBox(prev.bbox, assigned.rowBBox);
          }
          continue;
        }
      }
    }

    if (startsWithDate || hasAnyAmount) {
      rawGridRows.push({
        page: line.page,
        bbox: assigned.rowBBox,
        cells: assigned.cells,
        cellBBoxes: assigned.cellBBoxes,
      });
    } else {
      ignoredLines.push({
        id: globalThis.crypto.randomUUID(),
        page: line.page,
        y: line.y / Math.max(dim.height, 1),
        text: line.text,
        reason: 'unparsed_line',
        hasDateOrAmount: lineContainsDateOrAmount(line.text),
        bbox: assigned.rowBBox,
      });
    }
  }

  const rawGrid: RawTableGrid = {
    headers: bands.map((b) => b.headerText),
    rows: rawGridRows,
  };
  if (pageDimensions[0]) {
    rawGrid.pageWidth = pageDimensions[0].width;
    rawGrid.pageHeight = pageDimensions[0].height;
  }

  // If no template header matched, try the Any-bank balance-equation solver!
  let activeMapping: Record<number, ColumnRole> | null = headerMapping;
  let templateId = template?.templateId ?? 'generic';
  let manualMappingRequired = false;
  let orderOverride: StatementMetadata['detectedOrder'] | null = null;

  if (!activeMapping && rawGridRows.length >= 2) {
    const solved = solveAnyBankLayout(rawGrid);
    if (solved.status === 'unique' && solved.chosen) {
      activeMapping = solved.chosen.mapping;
      orderOverride = solved.chosen.order;
      templateId = 'any_bank_solver';
    } else {
      manualMappingRequired = true;
      templateId = 'manual';
      errorCodes.push('LAYOUT_AMBIGUOUS');
    }
  } else if (!activeMapping) {
    manualMappingRequired = pagesNeedingOcr.length === 0;
    templateId = pagesNeedingOcr.length > 0 ? 'none' : 'manual';
  }

  const built = activeMapping
    ? buildRowsFromGrid({
        grid: rawGrid,
        mapping: activeMapping,
        source: 'digital_text',
        periodStart: headerMeta.periodStart,
        periodEnd: headerMeta.periodEnd,
        dateOverride: opts.dateOverride ?? null,
        orderOverride,
        openingBalanceOverride: headerMeta.openingBalancePaise,
        closingBalanceOverride: headerMeta.closingBalancePaise,
      })
    : {
        rows: [],
        dateFormatUsed: 'unknown' as const,
        dateAmbiguityPending: false,
        detectedOrder: 'oldest_first' as const,
        hasBalanceColumn: false,
        openingBalancePaise: headerMeta.openingBalancePaise,
        closingBalancePaise: headerMeta.closingBalancePaise,
      };

  const parseMs = Math.round(performance.now() - tParseStart);
  const tValStart = performance.now();

  if (built.dateAmbiguityPending && !errorCodes.includes('DATE_AMBIGUOUS')) {
    errorCodes.push('DATE_AMBIGUOUS');
  }
  if (!built.hasBalanceColumn && built.rows.length > 0 && !errorCodes.includes('NO_BALANCE_COL')) {
    errorCodes.push('NO_BALANCE_COL');
  }

  const extractionMode =
    pagesNeedingOcr.length === 0
      ? 'digital'
      : pagesNeedingOcr.length === pageCount
        ? 'scanned'
        : 'hybrid';

  const metadata: StatementMetadata = {
    fileName: opts.fileName,
    fileSizeBytes: opts.bytes.byteLength,
    inputType: 'pdf',
    extractionMode,
    passwordProtected,
    pageCount,
    pageNumbersSeen,
    declaredPageTotal,
    pagesNeedingOcr,
    detectedBankId: template?.bankId ?? 'unknown',
    templateId,
    maskedAccountNo: headerMeta.maskedAccountNo,
    ifsc: headerMeta.ifsc,
    periodStart: headerMeta.periodStart,
    periodEnd: headerMeta.periodEnd,
    openingBalancePaise: built.openingBalancePaise,
    closingBalancePaise: built.closingBalancePaise,
    printedTotalDebitPaise: headerMeta.printedTotalDebitPaise,
    printedTotalCreditPaise: headerMeta.printedTotalCreditPaise,
    printedTxnCount: headerMeta.printedTxnCount,
    detectedOrder: built.detectedOrder,
    hasBalanceColumn: built.hasBalanceColumn,
    dateFormatUsed: built.dateFormatUsed,
    dateAmbiguityPending: built.dateAmbiguityPending,
    manualMappingRequired,
    rawGridForMapping: rawGrid,
    ignoredLines,
    errorCodes,
    contentFingerprint,
    timingsMs: { load: loadMs, parse: parseMs, validate: 0 },
  };

  const revalidated = revalidateDocument(built.rows, metadata);
  metadata.timingsMs.validate = Math.round(performance.now() - tValStart);

  if (revalidated.validation.gatesFailed.includes('BAL_CHAIN') && !metadata.errorCodes.includes('BAL_MISMATCH')) {
    metadata.errorCodes.push('BAL_MISMATCH');
  }
  if (revalidated.validation.gatesFailed.includes('PAGE_CONT') && !metadata.errorCodes.includes('MISSING_PAGE')) {
    metadata.errorCodes.push('MISSING_PAGE');
  }

  // Keep a clean copy of the PDF bytes in memory for left-pane source rendering.
  const viewerBytes = new Uint8Array(opts.bytes.byteLength);
  viewerBytes.set(opts.bytes);

  return {
    id: globalThis.crypto.randomUUID(),
    reportId: globalThis.crypto.randomUUID(),
    metadata,
    rows: revalidated.rows,
    validation: revalidated.validation,
    sourcePdfBytes: viewerBytes,
    sourcePageDimensions: pageDimensions,
    createdAt: new Date().toISOString(),
  };
}
