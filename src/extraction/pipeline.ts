import { saveLocalDetailedReport } from '../diagnostics/localReport';
import { extractDigitalPdf } from './pdfDigital';
import { extractSpreadsheet } from './spreadsheet';
import type { BankTemplate } from '../templates/schema';
import type { DateOrderPreference, StatementDocument } from '../types/statement';

export function detectFileType(fileName: string): 'pdf' | 'xlsx' | 'xls' | 'csv' | 'jpg' | 'png' | 'tiff' | 'unsupported' {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  switch (ext) {
    case 'pdf':
      return 'pdf';
    case 'xlsx':
      return 'xlsx';
    case 'xls':
      return 'xls';
    case 'csv':
      return 'csv';
    case 'jpg':
    case 'jpeg':
      return 'jpg';
    case 'png':
      return 'png';
    case 'tif':
    case 'tiff':
      return 'tiff';
    default:
      return 'unsupported';
  }
}

export async function processUploadedFile(opts: {
  file: File;
  password?: string;
  customTemplates?: BankTemplate[];
  dateOverride?: DateOrderPreference | null;
}): Promise<StatementDocument> {
  const fileType = detectFileType(opts.file.name);
  if (fileType === 'jpg' || fileType === 'png' || fileType === 'tiff') {
    await saveLocalDetailedReport({
      outcome: 'failed',
      summary: `Image/TIFF input (${fileType}) awaits Phase 4 OCR`,
      details: {
        fileName: opts.file.name,
        fileType,
        reason: 'OCR_PHASE_4_PENDING',
      },
    });
    throw new Error(
      `Image/TIFF OCR (${fileType.toUpperCase()}) activates in Phase 4. In Phase 2, upload digital PDF, XLSX, XLS, or CSV statements.`,
    );
  }
  if (fileType === 'unsupported') {
    throw new Error(`Unsupported file extension for "${opts.file.name}".`);
  }

  const buffer = await opts.file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  const doc =
    fileType === 'pdf'
      ? await extractDigitalPdf({
          bytes,
          fileName: opts.file.name,
          ...(opts.password ? { password: opts.password } : {}),
          ...(opts.customTemplates ? { customTemplates: opts.customTemplates } : {}),
          ...(opts.dateOverride ? { dateOverride: opts.dateOverride } : {}),
        })
      : await extractSpreadsheet({
          bytes,
          fileName: opts.file.name,
          fileType,
          ...(opts.customTemplates ? { customTemplates: opts.customTemplates } : {}),
          ...(opts.dateOverride ? { dateOverride: opts.dateOverride } : {}),
        });

  // Always save an on-device detailed diagnostic report (no passwords ever!).
  await saveLocalDetailedReport({
    reportId: doc.reportId,
    outcome: doc.validation.exportLocked ? 'success' : 'success',
    summary: `${doc.metadata.fileName}: ${doc.rows.length} row(s), ${doc.validation.gatesFailed.length} gate(s) failed`,
    details: {
      reportId: doc.reportId,
      fileName: doc.metadata.fileName,
      inputType: doc.metadata.inputType,
      extractionMode: doc.metadata.extractionMode,
      pageCount: doc.metadata.pageCount,
      pagesNeedingOcr: doc.metadata.pagesNeedingOcr,
      detectedBankId: doc.metadata.detectedBankId,
      templateId: doc.metadata.templateId,
      maskedAccountNo: doc.metadata.maskedAccountNo,
      ifsc: doc.metadata.ifsc,
      periodStart: doc.metadata.periodStart,
      periodEnd: doc.metadata.periodEnd,
      rowCount: doc.rows.length,
      gatesPassed: doc.validation.gatesPassed,
      gatesFailed: doc.validation.gatesFailed,
      lockReasons: doc.validation.lockReasons,
      errorCodes: doc.metadata.errorCodes,
      timingsMs: doc.metadata.timingsMs,
      passwordProtected: doc.metadata.passwordProtected,
      note: 'Stored locally on device only. Never transmitted unless you opt in to sanitised /api/report.',
    },
  });

  return doc;
}
