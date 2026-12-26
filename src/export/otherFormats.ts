import * as XLSX from 'xlsx';
import { formatPaiseINR } from '../domain/money';
import type { StatementDocument } from '../types/statement';

/**
 * Guards CSV/Excel text cells against spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR).
 */
export function guardSpreadsheetFormula(value: string): string {
  if (/^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function exportStatementToCsv(doc: StatementDocument): string {
  const header = [
    'Date',
    'Value Date',
    'Narration',
    'Reference / UTR / Cheque',
    'Debit (INR)',
    'Credit (INR)',
    'Balance (INR)',
    'Voucher Type',
    'Ledger',
    'Status',
  ];
  const escCsv = (s: string) => {
    const guarded = guardSpreadsheetFormula(s);
    if (/[",\n\r]/.test(guarded)) {
      return `"${guarded.replace(/"/g, '""')}"`;
    }
    return guarded;
  };
  const lines = [header.join(',')];
  for (const r of doc.rows) {
    lines.push(
      [
        r.date.value ?? r.date.rawText,
        r.valueDate.value ?? r.valueDate.rawText,
        r.narration.rawText,
        r.reference.rawText,
        r.debitPaise.value !== null ? formatPaiseINR(r.debitPaise.value) : '',
        r.creditPaise.value !== null ? formatPaiseINR(r.creditPaise.value) : '',
        r.balancePaise.value !== null ? formatPaiseINR(r.balancePaise.value) : '',
        r.voucherType,
        r.ledger,
        r.status,
      ]
        .map(escCsv)
        .join(','),
    );
  }
  return lines.join('\n');
}

export function exportStatementToXlsxBytes(doc: StatementDocument): Uint8Array {
  const rows: string[][] = [
    [
      'Date',
      'Value Date',
      'Narration',
      'Reference / UTR / Cheque',
      'Debit (INR)',
      'Credit (INR)',
      'Balance (INR)',
      'Voucher Type',
      'Ledger',
      'Status',
    ],
    ...doc.rows.map((r) => [
      guardSpreadsheetFormula(r.date.value ?? r.date.rawText),
      guardSpreadsheetFormula(r.valueDate.value ?? r.valueDate.rawText),
      guardSpreadsheetFormula(r.narration.rawText),
      guardSpreadsheetFormula(r.reference.rawText),
      r.debitPaise.value !== null ? formatPaiseINR(r.debitPaise.value) : '',
      r.creditPaise.value !== null ? formatPaiseINR(r.creditPaise.value) : '',
      r.balancePaise.value !== null ? formatPaiseINR(r.balancePaise.value) : '',
      r.voucherType,
      guardSpreadsheetFormula(r.ledger),
      r.status,
    ]),
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, 'Verified Statement');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new Uint8Array(buf);
}

export function exportStatementToJson(doc: StatementDocument): string {
  return JSON.stringify(
    {
      format: 'paperledger_statement_v1',
      exportedAt: new Date().toISOString(),
      metadata: {
        fileName: doc.metadata.fileName,
        detectedBankId: doc.metadata.detectedBankId,
        templateId: doc.metadata.templateId,
        maskedAccountNo: doc.metadata.maskedAccountNo,
        ifsc: doc.metadata.ifsc,
        periodStart: doc.metadata.periodStart,
        periodEnd: doc.metadata.periodEnd,
        openingBalancePaise: doc.metadata.openingBalancePaise,
        closingBalancePaise: doc.metadata.closingBalancePaise,
      },
      totals: {
        rowCount: doc.rows.length,
        totalDebitPaise: doc.validation.computedTotalDebitPaise,
        totalCreditPaise: doc.validation.computedTotalCreditPaise,
      },
      rows: doc.rows.map((r) => ({
        date: r.date.value,
        valueDate: r.valueDate.value,
        narration: r.narration.rawText,
        reference: r.reference.rawText,
        debitPaise: r.debitPaise.value ?? 0,
        creditPaise: r.creditPaise.value ?? 0,
        balancePaise: r.balancePaise.value,
        voucherType: r.voucherType,
        ledger: r.ledger,
        status: r.status,
        userConfirmed: r.userConfirmed,
      })),
    },
    null,
    2,
  );
}

export function exportReconciliationReportJson(
  doc: StatementDocument,
  xmlRoundTripStatus?: string,
  exportProfile?: string,
): string {
  return JSON.stringify(
    {
      format: 'paperledger_reconciliation_report_v1',
      generatedAt: new Date().toISOString(),
      reportId: doc.reportId,
      fileName: doc.metadata.fileName,
      detectedBankId: doc.metadata.detectedBankId,
      templateId: doc.metadata.templateId,
      exportProfile: exportProfile ?? 'none',
      xmlRoundTripStatus: xmlRoundTripStatus ?? 'not_run',
      validation: doc.validation,
      ignoredLines: doc.metadata.ignoredLines ?? [],
      auditTrail: doc.rows.map((r) => ({
        rowIndex: r.rowIndex,
        page: r.page,
        date: r.date.value,
        dateRaw: r.date.rawText,
        dateConf: r.date.confidence,
        dateAgreed: r.date.dualReadAgreed,
        debitPaise: r.debitPaise.value,
        debitRaw: r.debitPaise.rawText,
        debitConf: r.debitPaise.confidence,
        debitAgreed: r.debitPaise.dualReadAgreed,
        creditPaise: r.creditPaise.value,
        creditRaw: r.creditPaise.rawText,
        creditConf: r.creditPaise.confidence,
        creditAgreed: r.creditPaise.dualReadAgreed,
        balancePaise: r.balancePaise.value,
        balanceRaw: r.balancePaise.rawText,
        balanceConf: r.balancePaise.confidence,
        balanceAgreed: r.balancePaise.dualReadAgreed,
        narration: r.narration.rawText,
        reference: r.reference.rawText,
        rowBBox: r.rowBBox,
        status: r.status,
        userConfirmed: r.userConfirmed,
        events: r.auditTrail,
      })),
    },
    null,
    2,
  );
}

export function triggerBytesDownload(filename: string, bytes: Uint8Array, mimeType: string): void {
  const safeCopy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  safeCopy.set(bytes);
  const blob = new Blob([safeCopy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
