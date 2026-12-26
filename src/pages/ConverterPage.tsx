import { useEffect, useRef, useState } from 'react';
import { ConsentCard } from '../components/ConsentCard';
import { IconUpload } from '../components/Icons';
import { OcrPackCard } from '../components/OcrPackCard';
import { ReviewScreen } from '../components/ReviewScreen';
import { sendOrQueueReport, type DiagnosticConsentState } from '../diagnostics/consent';
import { triggerJsonDownload } from '../diagnostics/localReport';
import {
  buildConversionReportPayload,
  createTelemetrySession,
  type ConversionTelemetrySession,
} from '../diagnostics/reportBuilder';
import { detectCrossFileOverlaps } from '../domain/validation';
import { formatPaiseINR } from '../domain/money';
import type { OcrCandidate, OcrProgressEvent, PageQualityScore } from '../extraction/ocr/types';
import { PdfPasswordRequiredError } from '../extraction/pdfDigital';
import { detectFileType, processUploadedFile } from '../extraction/pipeline';
import { detectContraPairs } from '../ledger/contraPairing';
import type { ImportedMasterLedger } from '../ledger/mastersImport';
import type { RouteId } from '../lib/routes';
import type { BankTemplate } from '../templates/schema';
import type { ClientProfile, LedgerRuleRecord, LocalDiagnosticReport } from '../storage/db';
import type { OverlapWarning, StatementDocument } from '../types/statement';

interface ConverterPageProps {
  activeProfile: ClientProfile | null;
  sessionOnly: boolean;
  onToggleSessionOnly: (enabled: boolean) => Promise<void>;
  consent: DiagnosticConsentState;
  onChangeConsent: (consented: boolean) => Promise<void>;
  localReports: LocalDiagnosticReport[];
  customTemplates: BankTemplate[];
  knownMasterNames: string[];
  ledgerRules: LedgerRuleRecord[];
  previouslyExportedIds: Set<string>;
  onSaveTemplate: (template: BankTemplate) => Promise<void>;
  onImportMasters: (ledgers: ImportedMasterLedger[]) => Promise<void>;
  onSaveRule: (rule: LedgerRuleRecord) => Promise<void>;
  onRecordExport: (exportProfile: string, voucherIds: string[]) => Promise<void>;
  onRefreshReports: () => Promise<void>;
  onNavigate: (route: RouteId) => void;
}

interface PendingPasswordFile {
  file: File;
  incorrect: boolean;
}

export function ConverterPage({
  activeProfile,
  sessionOnly,
  onToggleSessionOnly,
  consent,
  onChangeConsent,
  localReports,
  customTemplates,
  knownMasterNames,
  ledgerRules,
  previouslyExportedIds,
  onSaveTemplate,
  onImportMasters,
  onSaveRule,
  onRecordExport,
  onRefreshReports,
  onNavigate,
}: ConverterPageProps) {
  const [docs, setDocs] = useState<StatementDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [passwordsByDocId, setPasswordsByDocId] = useState<Record<string, string>>({});
  const [pendingPassword, setPendingPassword] = useState<PendingPasswordFile | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [ocrProgress, setOcrProgress] = useState<OcrProgressEvent | null>(null);
  const [ocrAbort, setOcrAbort] = useState<AbortController | null>(null);
  const [qualityByDocId, setQualityByDocId] = useState<Record<string, PageQualityScore[]>>({});
  const [candidatesByDocId, setCandidatesByDocId] = useState<Record<string, Record<string, OcrCandidate[]>>>({});
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const docsRef = useRef<StatementDocument[]>([]);
  const telemetryRef = useRef<Map<string, ConversionTelemetrySession>>(new Map());
  docsRef.current = docs;

  // Send latest revision on tab close / hide (keepalive fetch) if edits/confirmations occurred after conversion.
  useEffect(() => {
    const flushDirty = () => {
      for (const d of docsRef.current) {
        const session = telemetryRef.current.get(d.id);
        if (!session || !session.dirty) continue;
        const payload = buildConversionReportPayload(session, d, 'session_end', 'success');
        void sendOrQueueReport(payload, { keepalive: true });
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushDirty();
    };
    window.addEventListener('pagehide', flushDirty);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flushDirty);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const overlaps: OverlapWarning[] = detectCrossFileOverlaps(docs);
  const contraPairs = detectContraPairs(docs);
  const activeDoc = docs.find((d) => d.id === activeDocId) ?? null;

  const handleMarkContraPair = (pairId: string) => {
    const pair = contraPairs.find((p) => p.id === pairId);
    if (!pair) return;
    setDocs((prev) =>
      prev.map((d) => {
        if (d.id !== pair.outDocId && d.id !== pair.inDocId) return d;
        const rows = d.rows.map((r) => {
          if (r.id === pair.outRowId) {
            return { ...r, voucherType: 'Contra' as const, ledger: 'Own Bank Transfer', flagReason: 'Paired Contra (leg 1 — post this entry).' };
          }
          if (r.id === pair.inRowId) {
            return { ...r, voucherType: 'Contra' as const, ledger: 'Own Bank Transfer', isFlagged: true, flagReason: 'Paired Contra (leg 2 — DO NOT double-post to Tally).' };
          }
          return r;
        });
        return { ...d, rows };
      }),
    );
  };

  const ingestFile = async (file: File, password?: string) => {
    setBusyMessage(`Reading ${file.name} locally…`);
    setErrorBanner(null);
    const kind = detectFileType(file.name);
    try {
      if (kind === 'jpg' || kind === 'png' || kind === 'tiff') {
        const controller = new AbortController();
        setOcrAbort(controller);
        const bytes = new Uint8Array(await file.arrayBuffer());
        setBusyMessage('Loading local OCR engines…');
        const { runDualEngineOcr } = await import('../extraction/ocr/ocrPipeline');
        const res = await runDualEngineOcr({
          fileName: file.name,
          bytes,
          fileType: kind,
          customTemplates,
          signal: controller.signal,
          onProgress: setOcrProgress,
        });
        setDocs((prev) => [...prev, res.doc]);
        setQualityByDocId((prev) => ({ ...prev, [res.doc.id]: res.qualityScores }));
        setCandidatesByDocId((prev) => ({ ...prev, [res.doc.id]: res.rowCandidates }));
        const ocrSession = createTelemetrySession(res.doc, {
          ocrStats: res.ocrStats,
          qualityScores: res.qualityScores,
          canvasDownscaled: res.doc.metadata.errorCodes.includes('OOM_RECOVERED'),
        });
        telemetryRef.current.set(res.doc.id, ocrSession);
        void sendOrQueueReport(
          buildConversionReportPayload(ocrSession, res.doc, 'conversion_complete', 'success'),
        );
        setActiveDocId(res.doc.id);
        await onRefreshReports();
        return;
      }

      const doc = await processUploadedFile({
        file,
        ...(password ? { password } : {}),
        customTemplates,
      });
      // Automatically route scanned PDFs (pages lacking a clean digital text layer) through dual-engine OCR.
      if (file.name.toLowerCase().endsWith('.pdf') && doc.metadata.pagesNeedingOcr.length > 0 && doc.rows.length === 0) {
        const controller = new AbortController();
        setOcrAbort(controller);
        setBusyMessage(`Running local OCR on ${doc.metadata.pagesNeedingOcr.length} scanned page(s)…`);
        const pdfBytes = new Uint8Array(await file.arrayBuffer());
        const { runDualEngineOcr } = await import('../extraction/ocr/ocrPipeline');
        const ocrRes = await runDualEngineOcr({
          fileName: file.name,
          bytes: pdfBytes,
          fileType: 'pdf',
          pdfPagesToOcr: doc.metadata.pagesNeedingOcr,
          ...(password ? { pdfPassword: password } : {}),
          customTemplates,
          signal: controller.signal,
          onProgress: setOcrProgress,
        });
        setDocs((prev) => [...prev, ocrRes.doc]);
        setQualityByDocId((prev) => ({ ...prev, [ocrRes.doc.id]: ocrRes.qualityScores }));
        setCandidatesByDocId((prev) => ({ ...prev, [ocrRes.doc.id]: ocrRes.rowCandidates }));
        const ocrSession = createTelemetrySession(ocrRes.doc, {
          ocrStats: ocrRes.ocrStats,
          qualityScores: ocrRes.qualityScores,
          canvasDownscaled: ocrRes.doc.metadata.errorCodes.includes('OOM_RECOVERED'),
        });
        telemetryRef.current.set(ocrRes.doc.id, ocrSession);
        void sendOrQueueReport(
          buildConversionReportPayload(ocrSession, ocrRes.doc, 'conversion_complete', 'success'),
        );
        if (password) {
          setPasswordsByDocId((prev) => ({ ...prev, [ocrRes.doc.id]: password }));
        }
        setActiveDocId(ocrRes.doc.id);
        await onRefreshReports();
        return;
      }
      setDocs((prev) => [...prev, doc]);
      const digSession = createTelemetrySession(doc);
      telemetryRef.current.set(doc.id, digSession);
      void sendOrQueueReport(
        buildConversionReportPayload(digSession, doc, 'conversion_complete', 'success'),
      );
      if (password) {
        // Held strictly in React component state (RAM only); cleared when doc closes.
        setPasswordsByDocId((prev) => ({ ...prev, [doc.id]: password }));
      }
      setActiveDocId(doc.id);
      await onRefreshReports();
    } catch (err: unknown) {
      if (err instanceof PdfPasswordRequiredError) {
        setPendingPassword({ file, incorrect: err.reason === 'incorrect' });
        setPasswordInput('');
      } else if (err instanceof DOMException && err.name === 'AbortError') {
        setErrorBanner('OCR cancelled.');
      } else {
        setErrorBanner(err instanceof Error ? err.message : 'Failed to read file.');
      }
    } finally {
      setBusyMessage(null);
      setOcrAbort(null);
      setOcrProgress(null);
    }
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    for (const file of files) {
      await ingestFile(file);
    }
    if (inputRef.current) inputRef.current.value = '';
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingPassword) return;
    const target = pendingPassword.file;
    const pwd = passwordInput;
    setPasswordInput('');
    setPendingPassword(null);
    await ingestFile(target, pwd);
  };

  if (activeDoc) {
    return (
      <ReviewScreen
        doc={activeDoc}
        activeProfile={activeProfile}
        knownMasterNames={knownMasterNames}
        ledgerRules={ledgerRules}
        previouslyExportedIds={previouslyExportedIds}
        overlaps={overlaps.filter(
          (o) => o.fileAId === activeDoc.id || o.fileBId === activeDoc.id,
        )}
        onChangeDoc={(updated) => {
          const session = telemetryRef.current.get(updated.id);
          if (session) session.dirty = true;
          setDocs((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
        }}
        onExportTelemetry={(exportProfile, rtStatus) => {
          const session = telemetryRef.current.get(activeDoc.id);
          if (!session) return;
          session.lastExportProfile = exportProfile;
          session.lastXmlRoundTrip = rtStatus;
          void sendOrQueueReport(
            buildConversionReportPayload(session, activeDoc, 'export', 'success'),
          );
        }}
        onSaveTemplate={onSaveTemplate}
        onImportMasters={onImportMasters}
        onSaveRule={onSaveRule}
        onRecordExport={onRecordExport}
        onClose={() => {
          const session = telemetryRef.current.get(activeDoc.id);
          if (session && session.dirty) {
            void sendOrQueueReport(
              buildConversionReportPayload(session, activeDoc, 'session_end', 'success'),
              { keepalive: true },
            );
          }
          setActiveDocId(null);
        }}
        {...(qualityByDocId[activeDoc.id] ? { qualityScores: qualityByDocId[activeDoc.id] } : {})}
        {...(candidatesByDocId[activeDoc.id] ? { candidatesByRow: candidatesByDocId[activeDoc.id] } : {})}
        {...(passwordsByDocId[activeDoc.id] ? { pdfPassword: passwordsByDocId[activeDoc.id] } : {})}
      />
    );
  }

  return (
    <div className="space-y-10">
      <div className="border-b border-rule pb-6">
        <p className="m-0 mb-2 text-xs font-medium tracking-[0.08em] uppercase text-ledger">
          Converter workspace · Beta · Offline-ready
        </p>
        <h1 className="m-0 font-serif text-4xl font-medium text-ink">
          Upload bank statements locally
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-muted">
          Drop digital PDFs, scanned PDFs, JPG/PNG/TIFF images, XLSX, XLS, or CSV statements.
          Everything runs in browser memory with exact integer-paise checks and verified Tally XML
          exports.
        </p>
      </div>

      {errorBanner && (
        <div role="alert" className="border-l-2 border-error bg-error-soft px-4 py-3 text-sm text-error">
          {errorBanner}
        </div>
      )}

      {busyMessage && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-l-2 border-ledger bg-ledger-soft px-4 py-3 text-sm text-ledger-dark">
          <span>
            {ocrProgress ? `${ocrProgress.message} (${ocrProgress.percent}%)` : busyMessage}
          </span>
          {ocrAbort && (
            <button
              type="button"
              onClick={() => ocrAbort.abort()}
              className="rounded-sm border border-error bg-paper-white px-2.5 py-1 text-xs font-medium text-error"
            >
              Cancel OCR
            </button>
          )}
        </div>
      )}

      {/* Upload dropzone */}
      <section
        aria-label="Upload bank statements"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          void handleFiles(e.dataTransfer.files);
        }}
        className={
          isDragging
            ? 'border-2 border-dashed border-ledger bg-ledger-soft/40 p-10 text-center'
            : 'border border-dashed border-rule-strong bg-paper-white p-10 text-center'
        }
      >
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-sm border border-rule bg-paper-deep text-ledger">
          <IconUpload className="h-5 w-5" />
        </div>
        <h2 className="m-0 font-serif text-2xl font-medium text-ink">
          Drop statements here
        </h2>
        <p className="mt-2 mb-5 text-sm text-ink-muted">
          Supports digital &amp; scanned <strong>.pdf</strong> (incl. password-protected),{' '}
          <strong>.jpg</strong>, <strong>.png</strong>, <strong>.tif/.tiff</strong>,{' '}
          <strong>.xlsx</strong>, <strong>.xls</strong>, and <strong>.csv</strong>. Passwords stay in
          memory only.
        </p>
        <label
          htmlFor="statement-file-input"
          className="inline-flex cursor-pointer items-center gap-2 rounded-sm bg-ledger px-5 py-2.5 text-sm font-medium text-paper hover:bg-ledger-dark"
        >
          Choose file(s)
        </label>
        <input
          id="statement-file-input"
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff,.xlsx,.xls,.csv,application/pdf,image/jpeg,image/png,image/tiff,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
          onChange={(e) => void handleFiles(e.target.files)}
          className="sr-only"
        />
      </section>

      {/* Loaded queue */}
      {docs.length > 0 && (
        <section aria-labelledby="queue-heading" className="space-y-3">
          <h2 id="queue-heading" className="m-0 font-serif text-2xl font-medium text-ink">
            Loaded files ({docs.length})
          </h2>
          {overlaps.length > 0 && (
            <div role="alert" className="border-l-2 border-error bg-error-soft px-4 py-2 text-sm text-error">
              {overlaps.map((o, i) => {
                const docA = docs.find((d) => d.id === o.fileAId);
                const docB = docs.find((d) => d.id === o.fileBId);
                const metaLabel = (d: StatementDocument | undefined) => {
                  if (!d) return '';
                  const parts: string[] = [];
                  if (d.metadata.periodStart && d.metadata.periodEnd) {
                    parts.push(`${d.metadata.periodStart} to ${d.metadata.periodEnd}`);
                  }
                  parts.push(`${Math.max(1, Math.round(d.metadata.fileSizeBytes / 1024))} KB`);
                  return ` (${parts.join(', ')})`;
                };
                return (
                  <div key={i}>
                    Overlap detected: <strong>{o.fileAName}</strong>
                    {metaLabel(docA)} &amp; <strong>{o.fileBName}</strong>
                    {metaLabel(docB)} — {o.reason}
                  </div>
                );
              })}
            </div>
          )}
          {contraPairs.length > 0 && (
            <div className="border border-ledger bg-ledger-soft/50 p-4 text-xs">
              <strong className="text-ledger">
                Detected {contraPairs.length} own-account transfer pair(s) (Contra):
              </strong>
              <ul className="m-0 mt-2 space-y-1.5 list-none p-0">
                {contraPairs.map((pair) => (
                  <li key={pair.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-1.5">
                    <span>
                      ₹{formatPaiseINR(pair.amountPaise)} · {pair.outDocName} ({pair.outDate}) → {pair.inDocName} ({pair.inDate}) — {pair.reason}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleMarkContraPair(pair.id)}
                      className="rounded-sm bg-ledger px-2.5 py-1 font-medium text-paper"
                    >
                      Mark pair as Contra
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="overflow-x-auto border border-rule bg-paper-white">
            <table className="ledger-table text-sm">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Period / size</th>
                  <th>Bank / template</th>
                  <th>Rows</th>
                  <th>Validation</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id}>
                    <td className="font-medium text-ink">{d.metadata.fileName}</td>
                    <td className="font-mono text-xs text-ink-muted">
                      {d.metadata.periodStart && d.metadata.periodEnd
                        ? `${d.metadata.periodStart} to ${d.metadata.periodEnd}`
                        : 'Period unknown'}{' '}
                      · {Math.max(1, Math.round(d.metadata.fileSizeBytes / 1024))} KB
                    </td>
                    <td className="font-mono text-xs text-ink-muted">
                      {d.metadata.detectedBankId} / {d.metadata.templateId}
                    </td>
                    <td className="font-mono tabular-nums text-ink">{d.rows.length}</td>
                    <td>
                      <span
                        className={
                          d.validation.exportLocked
                            ? 'inline-block rounded-sm bg-error-soft px-2 py-0.5 text-xs font-medium text-error'
                            : 'inline-block rounded-sm bg-ledger-soft px-2 py-0.5 text-xs font-medium text-ledger'
                        }
                      >
                        {d.validation.exportLocked
                          ? `Locked (${d.validation.lockReasons.length})`
                          : 'Verified'}
                      </span>
                    </td>
                    <td className="text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveDocId(d.id)}
                          className="rounded-sm bg-ledger px-3 py-1 text-xs font-medium text-paper hover:bg-ledger-dark"
                        >
                          Open review
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            telemetryRef.current.delete(d.id);
                            setDocs((prev) => prev.filter((item) => item.id !== d.id));
                            setPasswordsByDocId((prev) => {
                              const next = { ...prev };
                              delete next[d.id];
                              return next;
                            });
                            if (activeDocId === d.id) setActiveDocId(null);
                          }}
                          className="rounded-sm border border-rule-strong px-2.5 py-1 text-xs font-medium text-ink-muted hover:bg-paper-deep hover:text-error"
                        >
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Secondary workspace controls tucked cleanly out of the main upload flow */}
      <OcrPackCard />

      <ConsentCard consent={consent} onChange={onChangeConsent} onNavigate={onNavigate} compact />

      <details className="border border-rule bg-paper-white px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium text-ink">
          Settings &amp; local conversion reports
          {localReports.length > 0 ? ` (${localReports.length})` : ''}
        </summary>
        <div className="mt-4 space-y-5 border-t border-rule pt-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <h2 className="m-0 font-serif text-lg font-medium text-ink">Active client profile</h2>
              <p className="mt-1 mb-0 text-xs text-ink-muted">
                Current profile:{' '}
                <strong className="font-semibold text-ink">
                  {activeProfile?.name ?? 'Loading...'}
                </strong>{' '}
                · Date convention: <code>dd/mm</code> when confirmed, else asks once per file.
              </p>
            </div>
            <div>
              <h2 className="m-0 font-serif text-lg font-medium text-ink">Session-only storage</h2>
              <label className="mt-1 flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
                <input
                  type="checkbox"
                  checked={sessionOnly}
                  onChange={(e) => {
                    void onToggleSessionOnly(e.target.checked);
                  }}
                  className="h-4 w-4 accent-ledger"
                />
                <span>Session-only mode {sessionOnly ? '(ON — recommended)' : '(OFF — saves locally)'}</span>
              </label>
            </div>
          </div>

          <section aria-labelledby="local-reports-heading">
            <h2 id="local-reports-heading" className="m-0 mb-2 font-serif text-lg font-medium text-ink">
              On-device conversion reports
            </h2>
            {localReports.length === 0 ? (
              <p className="m-0 text-xs text-ink-muted">
                No local diagnostic reports yet. Upload a statement above to generate one on this device.
              </p>
            ) : (
              <div className="overflow-x-auto border border-rule">
                <table className="ledger-table text-xs">
                  <thead>
                    <tr>
                      <th>Report ID</th>
                      <th>Outcome</th>
                      <th>Summary</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {localReports.map((rep) => (
                      <tr key={rep.reportId}>
                        <td className="font-mono text-[0.7rem] text-ink">{rep.reportId}</td>
                        <td className="uppercase">{rep.outcome}</td>
                        <td className="text-ink-muted">{rep.summary}</td>
                        <td className="text-right">
                          <button
                            type="button"
                            onClick={() =>
                              triggerJsonDownload(`paperledger-report-${rep.reportId}.json`, rep.payloadJson)
                            }
                            className="rounded-sm border border-rule-strong px-2 py-0.5 text-[0.7rem] font-medium text-ink hover:bg-paper-deep"
                          >
                            Download JSON
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </details>

      {/* In-memory PDF password prompt */}
      {pendingPassword && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwd-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4"
        >
          <form
            onSubmit={(e) => void handlePasswordSubmit(e)}
            className="w-full max-w-md space-y-3 border border-rule-strong bg-paper-white p-6"
          >
            <h2 id="pwd-title" className="m-0 font-serif text-2xl font-medium text-ink">
              Unlock password-protected PDF
            </h2>
            <p className="m-0 text-sm text-ink-muted">
              File: <strong>{pendingPassword.file.name}</strong>. Your password stays strictly in
              browser memory and is never saved or included in any report.
            </p>
            {pendingPassword.incorrect && (
              <p role="alert" className="m-0 text-xs font-medium text-error">
                Incorrect password — please try again.
              </p>
            )}
            <label htmlFor="pdf-unlock-input" className="block text-xs font-medium text-ink">
              PDF password
            </label>
            <input
              id="pdf-unlock-input"
              type="password"
              required
              autoFocus
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-3 py-2 text-sm text-ink"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setPendingPassword(null);
                  setPasswordInput('');
                }}
                className="rounded-sm border border-rule-strong px-4 py-1.5 text-sm font-medium text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-sm bg-ledger px-4 py-1.5 text-sm font-medium text-paper"
              >
                Unlock &amp; read
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
