import { sha256Hex } from '../domain/validation';
import { solveAnyBankLayout } from '../templates/anyBankSolver';
import { extractHeaderFooterMeta } from '../templates/autoDetect';
import { detectTemplateFromText, matchHeaderRow } from '../templates/registry';
import type { BankTemplate, ColumnRole } from '../templates/schema';
import { isHarmlessSummaryFooterLine, isKnownSummaryOrPageLine, lineContainsDateOrAmount } from './ignoredLines';
import { buildRowsFromGrid, revalidateDocument } from './rowBuilder';
import type {
  DateOrderPreference,
  IgnoredLine,
  InputFileType,
  RawTableGrid,
  StatementDocument,
  StatementMetadata,
} from '../types/statement';

export class SpreadsheetExtractionError extends Error {
  constructor(
    public readonly errorCode: string,
    message: string,
  ) {
    super(message);
    this.name = 'SpreadsheetExtractionError';
  }
}

export async function parseSpreadsheetInWorker(
  bytes: Uint8Array,
  fileType: 'xlsx' | 'xls' | 'csv',
): Promise<string[][]> {
  const worker = new Worker(new URL('../workers/spreadsheet.worker.ts', import.meta.url), {
    type: 'module',
  });
  const id = globalThis.crypto.randomUUID();
  const transferBuf = bytes.slice().buffer;

  return new Promise<string[][]>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<{ id: string; ok: boolean; errorCode?: string; errorMessage?: string; rows?: string[][] }>) => {
      worker.terminate();
      if (event.data.ok && event.data.rows) {
        resolve(event.data.rows);
      } else {
        reject(
          new SpreadsheetExtractionError(
            event.data.errorCode ?? 'PARSE_ERROR',
            event.data.errorMessage ?? 'Could not parse spreadsheet.',
          ),
        );
      }
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new SpreadsheetExtractionError('WORKER_ABORTED', 'Spreadsheet worker failed.'));
    };
    worker.postMessage({ id, fileType, buffer: transferBuf }, [transferBuf]);
  });
}

export function buildDocumentFromSpreadsheetRows(opts: {
  allRows: string[][];
  fileName: string;
  fileSizeBytes: number;
  inputType: Extract<InputFileType, 'xlsx' | 'xls' | 'csv'>;
  contentFingerprint: string;
  loadMs: number;
  customTemplates?: BankTemplate[];
  dateOverride?: DateOrderPreference | null;
}): StatementDocument {
  const tParseStart = performance.now();
  const nonEmpty = opts.allRows.filter((r) => r.some((c) => c.trim().length > 0));
  const joinedLines = nonEmpty.map((r) => r.join(' '));
  const fullText = joinedLines.join('\n');

  const template = detectTemplateFromText(fullText, opts.customTemplates ?? []);
  const headerMeta = extractHeaderFooterMeta(joinedLines);

  let headerIdx = -1;
  let mapping: Record<number, ColumnRole> | null = null;
  for (let i = 0; i < Math.min(nonEmpty.length, 80); i++) {
    const m = matchHeaderRow(nonEmpty[i] ?? [], template);
    if (m) {
      headerIdx = i;
      mapping = m;
      break;
    }
  }

  const headers = headerIdx >= 0 ? (nonEmpty[headerIdx] ?? []) : [];
  const dataCandidates = headerIdx >= 0 ? nonEmpty.slice(headerIdx + 1) : nonEmpty;
  const ignoredLines: IgnoredLine[] = [];
  const dataRows: string[][] = [];
  let inSummaryFooter = false;

  for (let ri = 0; ri < dataCandidates.length; ri++) {
    const cells = dataCandidates[ri]!;
    const joined = cells.map((c) => c.trim()).filter(Boolean).join(' ').trim();
    if (!joined) continue;

    // Detect universal summary / disclaimer / end-of-statement section starts so
    // trailing metadata rows never become bogus transactions, while staying visible in ignoredLines.
    const isKnownSummary = isKnownSummaryOrPageLine(joined);
    const startsSummaryBlock =
      /^(?:statement\s*summary|account\s*summary|end\s*of\s*statement|disclaimer|important\s*(?:note|information)|legend|abbreviations)\b/i.test(
        joined,
      );
    if (startsSummaryBlock) {
      inSummaryFooter = true;
    }

    if (isKnownSummary || inSummaryFooter) {
      ignoredLines.push({
        id: globalThis.crypto.randomUUID(),
        page: 1,
        y: (headerIdx + 1 + ri) / Math.max(nonEmpty.length, 1),
        text: joined,
        reason: 'footer_summary',
        hasDateOrAmount: !isHarmlessSummaryFooterLine(joined) && lineContainsDateOrAmount(joined),
        bbox: null,
      });
      continue;
    }

    dataRows.push(cells);
  }

  const grid: RawTableGrid = {
    headers,
    rows: dataRows.map((cells) => ({ page: 1, bbox: null, cells })),
  };

  let templateId = template?.templateId ?? 'generic';
  let manualMappingRequired = false;
  let orderOverride: StatementMetadata['detectedOrder'] | null = null;
  const errorCodes: string[] = [];

  if (!mapping && grid.rows.length >= 2) {
    const solved = solveAnyBankLayout(grid);
    if (solved.status === 'unique' && solved.chosen) {
      mapping = solved.chosen.mapping;
      orderOverride = solved.chosen.order;
      templateId = 'any_bank_solver';
    } else {
      manualMappingRequired = true;
      templateId = 'manual';
      errorCodes.push('LAYOUT_AMBIGUOUS');
    }
  } else if (!mapping) {
    manualMappingRequired = true;
    templateId = 'manual';
    errorCodes.push('LAYOUT_AMBIGUOUS');
  }

  const built = mapping
    ? buildRowsFromGrid({
        grid,
        mapping,
        source: 'spreadsheet',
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
  if (built.dateAmbiguityPending && !errorCodes.includes('DATE_AMBIGUOUS')) {
    errorCodes.push('DATE_AMBIGUOUS');
  }
  if (!built.hasBalanceColumn && built.rows.length > 0 && !errorCodes.includes('NO_BALANCE_COL')) {
    errorCodes.push('NO_BALANCE_COL');
  }

  const tValStart = performance.now();
  const metadata: StatementMetadata = {
    fileName: opts.fileName,
    fileSizeBytes: opts.fileSizeBytes,
    inputType: opts.inputType,
    extractionMode: 'spreadsheet',
    passwordProtected: false,
    pageCount: 1,
    pageNumbersSeen: [1],
    declaredPageTotal: 1,
    pagesNeedingOcr: [],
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
    rawGridForMapping: grid,
    ignoredLines,
    errorCodes,
    contentFingerprint: opts.contentFingerprint,
    timingsMs: { load: opts.loadMs, parse: parseMs, validate: 0 },
  };

  const revalidated = revalidateDocument(built.rows, metadata);
  metadata.timingsMs.validate = Math.round(performance.now() - tValStart);

  if (revalidated.validation.gatesFailed.includes('BAL_CHAIN') && !metadata.errorCodes.includes('BAL_MISMATCH')) {
    metadata.errorCodes.push('BAL_MISMATCH');
  }

  return {
    id: globalThis.crypto.randomUUID(),
    reportId: globalThis.crypto.randomUUID(),
    metadata,
    rows: revalidated.rows,
    validation: revalidated.validation,
    sourcePdfBytes: null,
    sourcePageDimensions: [],
    createdAt: new Date().toISOString(),
  };
}

export async function extractSpreadsheet(opts: {
  bytes: Uint8Array;
  fileName: string;
  fileType: 'xlsx' | 'xls' | 'csv';
  customTemplates?: BankTemplate[];
  dateOverride?: DateOrderPreference | null;
}): Promise<StatementDocument> {
  const tLoadStart = performance.now();
  const hashCopy = new Uint8Array(new ArrayBuffer(opts.bytes.byteLength));
  hashCopy.set(opts.bytes);
  const contentFingerprint = await sha256Hex(hashCopy);

  const allRows = await parseSpreadsheetInWorker(opts.bytes, opts.fileType);
  const loadMs = Math.round(performance.now() - tLoadStart);

  return buildDocumentFromSpreadsheetRows({
    allRows,
    fileName: opts.fileName,
    fileSizeBytes: opts.bytes.byteLength,
    inputType: opts.fileType,
    contentFingerprint,
    loadMs,
    ...(opts.customTemplates ? { customTemplates: opts.customTemplates } : {}),
    ...(opts.dateOverride ? { dateOverride: opts.dateOverride } : {}),
  });
}
