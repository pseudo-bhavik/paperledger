import { db, type LocalDiagnosticReport, type PaperLedgerDb } from '../storage/db';

const SENSITIVE_KEY_RE = /password|passphrase|secret|token/i;

export function stripSecretsRecursively(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripSecretsRecursively);
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = stripSecretsRecursively(v);
      }
    }
    return out;
  }
  return value;
}

export async function saveLocalDetailedReport(
  report: {
    reportId?: string;
    outcome: 'success' | 'failed' | 'cancelled';
    summary: string;
    details: Record<string, unknown>;
  },
  database: PaperLedgerDb = db,
): Promise<LocalDiagnosticReport> {
  const sanitised = stripSecretsRecursively(report.details);
  const record: LocalDiagnosticReport = {
    reportId: report.reportId ?? globalThis.crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    outcome: report.outcome,
    summary: report.summary,
    payloadJson: JSON.stringify(sanitised, null, 2),
    sentToServer: false,
  };
  await database.localReports.put(record);
  return record;
}

export function triggerJsonDownload(filename: string, jsonText: string): void {
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
