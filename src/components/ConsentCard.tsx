import { useId } from 'react';
import type { DiagnosticConsentState } from '../diagnostics/consent';
import { REPORT_ENDPOINT_LIVE, REPORT_RETENTION_DAYS } from '../lib/version';
import { ROUTE_PATHS, type RouteId } from '../lib/routes';

interface ConsentCardProps {
  consent: DiagnosticConsentState;
  onChange: (consented: boolean) => Promise<void>;
  onNavigate?: (route: RouteId) => void;
  compact?: boolean;
}

export function ConsentCard({ consent, onChange, onNavigate, compact = false }: ConsentCardProps) {
  const checkboxId = useId();

  return (
    <section
      aria-labelledby={`${checkboxId}-heading`}
      className="border border-rule-strong bg-paper-white p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`${checkboxId}-heading`} className="m-0 font-serif text-lg font-medium text-ink">
          Optional Beta Diagnostic Reports
        </h3>
        <span className="text-xs font-medium text-ink-muted">
          {consent.consented ? 'Opted in' : 'Off (default)'}
        </span>
      </div>

      <p className="mt-2 mb-3 text-sm text-ink-muted">
        Statement files, images, narrations, amounts, balances, dates, account numbers, IFSC, UPI
        IDs, UTRs, names, filenames, and passwords <strong className="font-semibold text-ink">never leave your device</strong>.
        After each conversion, a detailed diagnostic report is saved only locally for you to view or
        download.
      </p>

      {!compact && (
        <p className="mt-0 mb-3 text-sm text-ink-muted">
          If you opt in below, PaperLedger may prepare a separate sanitised report containing only
          technical totals (random report ID, app/parser version, browser/OS/memory class, file type
          &amp; size band, scan quality scores, detected bank ID, row/gate/error counts, OCR
          disagreement &amp; confusion totals, timings, export profile, XML round-trip result, and
          sanitised app stack frames without error messages). Reports expire after{' '}
          {REPORT_RETENTION_DAYS} days and can be deleted by report ID.
        </p>
      )}

      {!REPORT_ENDPOINT_LIVE && (
        <p className="mt-0 mb-3 border-l-2 border-warn bg-warn-soft px-3 py-2 text-xs text-warn">
          Remote transmission via <code>/api/report</code> is currently paused pending approval of
          the report schema. Changing this setting records your local preference only.
        </p>
      )}

      <div className="flex items-start gap-3">
        <input
          id={checkboxId}
          type="checkbox"
          checked={consent.consented}
          onChange={(e) => {
            void onChange(e.target.checked);
          }}
          className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-ledger"
        />
        <label htmlFor={checkboxId} className="cursor-pointer text-sm text-ink">
          Help improve PaperLedger Beta by allowing sanitised diagnostic totals (unticked by
          default; withdraw any time to drop any queued offline reports).
          {onNavigate && (
            <>
              {' '}
              <a
                href={ROUTE_PATHS.privacy}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('privacy');
                }}
                className="text-ledger underline underline-offset-4 hover:text-ledger-dark"
              >
                Read exact allowlist
              </a>
              .
            </>
          )}
        </label>
      </div>
    </section>
  );
}
