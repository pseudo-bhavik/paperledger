import { useState } from 'react';
import { ConsentCard } from '../components/ConsentCard';
import { deleteRemoteReportById, type DiagnosticConsentState } from '../diagnostics/consent';
import { triggerJsonDownload } from '../diagnostics/localReport';
import type { LocalDiagnosticReport } from '../storage/db';
import { REPORT_ENDPOINT_LIVE, REPORT_RETENTION_DAYS } from '../lib/version';

interface PrivacyPageProps {
  sessionOnly: boolean;
  onToggleSessionOnly: (enabled: boolean) => Promise<void>;
  consent: DiagnosticConsentState;
  onChangeConsent: (consented: boolean) => Promise<void>;
  localReports: LocalDiagnosticReport[];
  swReady: boolean;
  onDeleteAll: () => Promise<void>;
}

export function PrivacyPage({
  sessionOnly,
  onToggleSessionOnly,
  consent,
  onChangeConsent,
  localReports,
  swReady,
  onDeleteAll,
}: PrivacyPageProps) {
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [wipedMessage, setWipedMessage] = useState(false);
  const [deleteReportId, setDeleteReportId] = useState('');
  const [deleteReportStatus, setDeleteReportStatus] = useState<string | null>(null);
  const isolated = typeof self !== 'undefined' && self.crossOriginIsolated === true;

  const handleConfirmDelete = async () => {
    await onDeleteAll();
    setConfirmWipe(false);
    setWipedMessage(true);
  };

  return (
    <div className="space-y-10">
      <div className="border-b border-rule pb-6">
        <p className="m-0 mb-2 text-xs font-medium tracking-[0.08em] uppercase text-ledger">
          Privacy &amp; security architecture
        </p>
        <h1 className="m-0 font-serif text-4xl font-medium text-ink">
          Your statements stay on your device
        </h1>
        <p className="mt-2 max-w-3xl text-sm text-ink-muted">
          Statement parsing, OCR, balance verification, ledger mapping, and Tally export run inside
          your browser. There is one narrow, optional exception for Beta quality improvement:
          sanitised diagnostic reports sent to same-origin <code>/api/report</code> only if you
          explicitly opt in (
          {REPORT_ENDPOINT_LIVE
            ? 'requires deployed database configuration; sends strictly when opted in'
            : 'not yet active'}
          ). When opted in, reports are sent on conversion completion/failure/cancel, on export,
          and when closing the review or tab (<code>keepalive</code>) using a monotonic{' '}
          <code>revision</code> so edits/reverted auto-heals/confirmations update the record and
          late retries cannot overwrite newer data.
        </p>
      </div>

      {wipedMessage && (
        <div role="status" className="border-l-2 border-ledger bg-ledger-soft px-4 py-3 text-sm text-ledger-dark">
          All local PaperLedger data (profiles, settings, queued reports, local reports, sessions,
          and web storage) has been deleted.
        </div>
      )}

      <section className="grid gap-6 md:grid-cols-2">
        <div className="border border-rule bg-paper-white p-5 sm:p-6">
          <h2 className="m-0 mb-2 font-serif text-xl font-medium text-ink">Never sent anywhere</h2>
          <p className="m-0 text-sm text-ink-muted">
            Files, page images, extracted text, narrations, amounts, balances, dates, account
            numbers, IFSC codes, UPI IDs, UTRs, personal/company/ledger names, filenames, PDF
            passwords, IP addresses (never stored in the DB), raw user-agent strings, and error
            message text.
          </p>
        </div>

        <div className="border border-rule bg-paper-white p-5 sm:p-6">
          <h2 className="m-0 mb-2 font-serif text-xl font-medium text-ink">
            Allowed only with opt-in
          </h2>
          <p className="m-0 text-sm text-ink-muted">
            Random report ID, app/parser version, browser/OS/memory class, file type/page count/size
            band, digital vs scanned &amp; quality scores, detected bank/template ID, row/gate/error
            counts, OCR disagreement &amp; confusion totals, timings, memory flags, export profile,
            XML round-trip result, and sanitised app stack frames without error messages. Auto-purged
            after {REPORT_RETENTION_DAYS} days; deletable by report ID.
          </p>
        </div>
      </section>

      <section className="border border-rule bg-paper-white p-5 sm:p-6">
        <h2 className="m-0 mb-2 font-serif text-xl font-medium text-ink">
          Separate opt-in for layout bugs &amp; Tally feedback
        </h2>
        <ul className="m-0 list-disc space-y-1.5 pl-5 text-sm text-ink-muted">
          <li>
            <strong>Masked layout skeleton (separate opt-in per report):</strong> sends only column
            positions, allowlisted header words, and token shapes (digits → <code>9</code>, letters
            → <code>A</code>). You see the exact JSON payload before sending.
          </li>
          <li>
            <strong>Post-export Tally feedback:</strong> Tally version, yes/no import result, and a
            chosen error category—no free text.
          </li>
          <li>
            <strong>Offline queue:</strong> queued sanitised reports are dropped immediately if you
            withdraw consent below.
          </li>
          <li>
            <strong>Host logs &amp; database backups:</strong> The hosting provider (Vercel) can see
            IP addresses at the network layer and may log them transiently in infrastructure logs,
            though we never store IP addresses in our database. Automated database backups may
            retain deleted or expired rows for a limited rotation period before being purged.
          </li>
          <li>
            <strong>Deletion by report ID:</strong> When remote reporting is enabled, deletion sends
            the report ID in the <code>DELETE</code> request body (not the URL) so it stays out of
            request logs.
          </li>
        </ul>
      </section>

      <ConsentCard consent={consent} onChange={onChangeConsent} />

      <section className="border border-rule bg-paper-white p-5 sm:p-6">
        <h2 className="m-0 mb-2 font-serif text-xl font-medium text-ink">
          Delete a submitted diagnostic report by ID
        </h2>
        <p className="mt-0 mb-3 text-xs text-ink-muted">
          Sends your report ID inside the <code>DELETE</code> request body (never the URL) to
          remove all stored entries (<code>conversion_report</code>, <code>layout_skeleton</code>,
          and <code>tally_feedback</code>) matching that ID.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = deleteReportId.trim();
            if (!trimmed) return;
            void deleteRemoteReportById(trimmed)
              .then((res) => {
                setDeleteReportStatus(
                  res.ok
                    ? 'Deleted matching report entries from server.'
                    : res.status === 404
                      ? 'No report found with that ID (may already be expired or deleted).'
                      : `Deletion failed (HTTP ${res.status}).`,
                );
              })
              .catch(() => setDeleteReportStatus('Endpoint unreachable.'));
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <label htmlFor="delete-report-id" className="sr-only">Report ID</label>
          <input
            id="delete-report-id"
            value={deleteReportId}
            onChange={(e) => setDeleteReportId(e.target.value)}
            placeholder="UUID v4 report ID"
            className="w-80 rounded-sm border border-rule-strong bg-paper px-3 py-1.5 font-mono text-xs text-ink"
          />
          <button
            type="submit"
            className="rounded-sm border border-error px-3 py-1.5 text-xs font-medium text-error hover:bg-error-soft"
          >
            Delete from server
          </button>
          {deleteReportStatus && (
            <span role="status" className="text-xs text-ink-muted">{deleteReportStatus}</span>
          )}
        </form>
      </section>

      <section className="grid gap-6 md:grid-cols-2">
        <div className="border border-rule bg-paper-white p-5 sm:p-6">
          <h2 className="m-0 mb-3 font-serif text-xl font-medium text-ink">Local runtime checks</h2>
          <dl className="m-0 grid grid-cols-2 gap-y-2 text-sm">
            <dt className="text-ink-muted">Cross-origin isolated</dt>
            <dd className="m-0 text-right font-mono text-xs text-ink">
              {isolated ? 'true' : 'false'}
            </dd>
            <dt className="text-ink-muted">Offline service worker</dt>
            <dd className="m-0 text-right font-mono text-xs text-ink">
              {swReady ? 'active' : 'not yet active'}
            </dd>
            <dt className="text-ink-muted">Session-only mode</dt>
            <dd className="m-0 text-right font-mono text-xs text-ink">
              {sessionOnly ? 'ON' : 'OFF'}
            </dd>
            <dt className="text-ink-muted">Queued sanitised reports</dt>
            <dd className="m-0 text-right font-mono text-xs tabular-nums text-ink">
              {consent.queuedCount}
            </dd>
          </dl>
          <label className="mt-4 flex cursor-pointer items-center gap-2 border-t border-rule pt-4 text-sm text-ink">
            <input
              type="checkbox"
              checked={sessionOnly}
              onChange={(e) => void onToggleSessionOnly(e.target.checked)}
              className="h-4 w-4 accent-ledger"
            />
            <span>Keep statement rows and images session-only (recommended)</span>
          </label>
        </div>

        <div className="border border-error bg-paper-white p-5 sm:p-6">
          <h2 className="m-0 mb-2 font-serif text-xl font-medium text-error">Delete all my data</h2>
          <p className="mt-0 mb-4 text-sm text-ink-muted">
            Clears every client profile, setting, rule, master list, export history, queued report,
            on-device diagnostic report, saved session, and browser web storage entry.
          </p>
          {!confirmWipe ? (
            <button
              type="button"
              onClick={() => setConfirmWipe(true)}
              className="rounded-sm border border-error px-4 py-2 text-sm font-medium text-error hover:bg-error-soft"
            >
              Delete all my data
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="rounded-sm bg-error px-4 py-2 text-sm font-medium text-paper"
              >
                Confirm permanent delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmWipe(false)}
                className="rounded-sm border border-rule-strong px-4 py-2 text-sm font-medium text-ink hover:bg-paper-deep"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </section>

      {localReports.length > 0 && (
        <section>
          <h2 className="m-0 mb-2 font-serif text-2xl font-medium text-ink">
            On-device diagnostic reports
          </h2>
          <ul className="m-0 list-none divide-y divide-rule border border-rule bg-paper-white p-0">
            {localReports.map((r) => (
              <li key={r.reportId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <div>
                  <span className="font-mono text-xs text-ink">{r.reportId}</span>
                  <span className="ml-3 text-ink-muted">{r.summary}</span>
                </div>
                <button
                  type="button"
                  onClick={() => triggerJsonDownload(`paperledger-report-${r.reportId}.json`, r.payloadJson)}
                  className="rounded-sm border border-rule-strong px-2.5 py-1 text-xs font-medium text-ink hover:bg-paper-deep"
                >
                  Download
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
