import { useEffect, useState } from 'react';
import { formatPaiseINR } from '../domain/money';
import type { OcrCandidate } from '../extraction/ocr/types';
import type { StatementRow } from '../types/statement';
import { renderPdfCellCropBlobUrl } from './PdfPageViewer';

interface FocusedQueueProps {
  rows: StatementRow[];
  pdfBytes: Uint8Array | null;
  pdfPassword?: string;
  candidatesByRow?: Record<string, OcrCandidate[]>;
  onUpdateRow: (
    rowId: string,
    patch: Partial<{
      dateText: string;
      debitText: string;
      creditText: string;
      balanceText: string;
      narration: string;
      reference: string;
      userConfirmed: boolean;
      isFlagged: boolean;
    }>,
  ) => void;
  onClose: () => void;
}

export function FocusedQueue({
  rows,
  pdfBytes,
  pdfPassword,
  candidatesByRow,
  onUpdateRow,
  onClose,
}: FocusedQueueProps) {
  const queue = rows.filter((r) => r.status !== 'verified' || (r.isFlagged && !r.userConfirmed));
  const [cursor, setCursor] = useState(0);
  const current = queue[Math.min(cursor, Math.max(0, queue.length - 1))];

  const [dateVal, setDateVal] = useState('');
  const [drVal, setDrVal] = useState('');
  const [crVal, setCrVal] = useState('');
  const [balVal, setBalVal] = useState('');
  const [refVal, setRefVal] = useState('');
  const [cropUrl, setCropUrl] = useState<string | null>(null);
  const [cropZoomed, setCropZoomed] = useState(false);

  useEffect(() => {
    if (!current) return;
    setDateVal(current.date.value ?? current.date.rawText);
    setDrVal(current.debitPaise.value !== null ? formatPaiseINR(current.debitPaise.value) : '');
    setCrVal(current.creditPaise.value !== null ? formatPaiseINR(current.creditPaise.value) : '');
    setBalVal(current.balancePaise.value !== null ? formatPaiseINR(current.balancePaise.value) : '');
    setRefVal(current.reference.value ?? current.reference.rawText);
  }, [current?.id]);

  useEffect(() => {
    let activeUrl: string | null = null;
    let cancelled = false;
    if (!pdfBytes || !current?.rowBBox) {
      setCropUrl(null);
      return;
    }
    void renderPdfCellCropBlobUrl(pdfBytes, current.page, current.rowBBox, pdfPassword).then(
      (url) => {
        if (cancelled) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        activeUrl = url;
        setCropUrl(url);
      },
    );
    return () => {
      cancelled = true;
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [pdfBytes, current?.id, current?.page, pdfPassword]);

  if (!current) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
        <div className="w-full max-w-md border border-rule-strong bg-paper-white p-6">
          <h2 className="m-0 font-serif text-2xl text-ink">Focused review queue clear</h2>
          <p className="mt-2 mb-4 text-sm text-ink-muted">
            Every flagged or unresolved row has been verified or confirmed.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="rounded-sm bg-ledger px-4 py-2 text-sm font-medium text-paper"
          >
            Back to table
          </button>
        </div>
      </div>
    );
  }

  const handleSaveAndConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateRow(current.id, {
      dateText: dateVal,
      debitText: drVal,
      creditText: crVal,
      balanceText: balVal,
      reference: refVal,
      userConfirmed: true,
      isFlagged: false,
    });
    setCursor((c) => Math.min(c, Math.max(0, queue.length - 2)));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="fq-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4"
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto border border-rule-strong bg-paper-white p-6">
        <div className="flex items-start justify-between gap-4 border-b border-rule pb-3">
          <div>
            <h2 id="fq-title" className="m-0 font-serif text-2xl font-medium text-ink">
              Focused review ({cursor + 1} of {queue.length})
            </h2>
            <p className="mt-1 mb-0 text-xs text-ink-muted">
              Row #{current.rowIndex + 1} · Page {current.page} · {current.status.replace('_', ' ')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-sm border border-rule-strong px-3 py-1 text-xs font-medium text-ink hover:bg-paper-deep"
          >
            Close
          </button>
        </div>

        {current.flagReason && (
          <div className="mt-4 border-l-2 border-error bg-error-soft px-3 py-2 text-sm text-error">
            {current.flagReason}
          </div>
        )}

        {cropUrl && (
          <div className="mt-4 border border-rule-strong bg-paper-deep/40 p-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[0.7rem] font-medium uppercase tracking-wider text-ink-muted">
              <span>Source crop from page {current.page}</span>
              <button
                type="button"
                onClick={() => setCropZoomed(true)}
                className="normal-case tracking-normal text-ledger underline underline-offset-2 hover:text-ledger-dark"
              >
                Enlarge
              </button>
            </div>
            <div className="overflow-x-auto border border-rule bg-white p-1">
              <img
                src={cropUrl}
                alt={`Source crop for row ${current.rowIndex + 1}`}
                onClick={() => setCropZoomed(true)}
                className="block h-auto max-h-40 w-full cursor-zoom-in bg-white object-contain object-left"
              />
            </div>
          </div>
        )}
        {cropZoomed && cropUrl && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Enlarged source crop for row ${current.rowIndex + 1}`}
            onClick={() => setCropZoomed(false)}
            className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/80 p-4"
          >
            <div onClick={(e) => e.stopPropagation()} className="max-h-[90vh] max-w-[96vw] overflow-auto border border-rule-strong bg-paper-white p-4">
              <div className="mb-2 flex items-center justify-between gap-4 text-xs">
                <span className="text-ink-muted">Row #{current.rowIndex + 1} · Page {current.page}</span>
                <button type="button" onClick={() => setCropZoomed(false)} className="rounded-sm border border-rule-strong px-3 py-1 font-medium text-ink">Close</button>
              </div>
              <img src={cropUrl} alt={`Enlarged crop for row ${current.rowIndex + 1}`} className="block h-auto min-w-[700px] max-w-none border border-rule bg-white" />
            </div>
          </div>
        )}

        <p className="mt-4 mb-2 text-xs text-ink-muted">
          <strong>Narration:</strong> {current.narration.rawText || '—'}
        </p>

        {candidatesByRow && (candidatesByRow[current.id]?.length ?? 0) > 0 && (
          <div className="mt-3 border border-rule bg-paper-deep/40 p-3">
            <div className="mb-1.5 text-[0.7rem] font-medium uppercase tracking-wider text-ink-muted">
              Dual-engine OCR candidates (click to inspect/apply)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {candidatesByRow[current.id]!.slice(0, 8).map((c, idx) => (
                <button
                  key={`${c.engine}-${c.variant}-${idx}`}
                  type="button"
                  onClick={() => {
                    if (/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(c.text.trim())) {
                      setDateVal(c.text.trim());
                    } else {
                      setBalVal(c.text.trim());
                    }
                  }}
                  className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-mono text-[0.7rem] text-ink hover:bg-ledger-soft"
                >
                  {c.text} <span className="text-ink-muted">({c.engine} {c.confidence}%)</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={handleSaveAndConfirm} className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="fq-date" className="mb-1 block text-xs font-medium text-ink">
              Date (YYYY-MM-DD or dd/mm/yyyy)
            </label>
            <input
              id="fq-date"
              type="text"
              value={dateVal}
              onChange={(e) => setDateVal(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 font-mono text-sm text-ink"
            />
          </div>
          <div>
            <label htmlFor="fq-ref" className="mb-1 block text-xs font-medium text-ink">
              Reference / UTR / Chq
            </label>
            <input
              id="fq-ref"
              type="text"
              value={refVal}
              onChange={(e) => setRefVal(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 font-mono text-sm text-ink"
            />
          </div>
          <div>
            <label htmlFor="fq-dr" className="mb-1 block text-xs font-medium text-ink">
              Debit (₹)
            </label>
            <input
              id="fq-dr"
              type="text"
              value={drVal}
              onChange={(e) => setDrVal(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 font-mono text-sm tabular-nums text-ink"
            />
          </div>
          <div>
            <label htmlFor="fq-cr" className="mb-1 block text-xs font-medium text-ink">
              Credit (₹)
            </label>
            <input
              id="fq-cr"
              type="text"
              value={crVal}
              onChange={(e) => setCrVal(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 font-mono text-sm tabular-nums text-ink"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="fq-bal" className="mb-1 block text-xs font-medium text-ink">
              Balance (₹)
            </label>
            <input
              id="fq-bal"
              type="text"
              value={balVal}
              onChange={(e) => setBalVal(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 font-mono text-sm tabular-nums text-ink"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 sm:col-span-2">
            <div className="inline-flex gap-2">
              <button
                type="button"
                disabled={cursor <= 0}
                onClick={() => setCursor((c) => Math.max(0, c - 1))}
                className="rounded-sm border border-rule-strong px-3 py-1.5 text-xs font-medium text-ink disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={cursor >= queue.length - 1}
                onClick={() => setCursor((c) => Math.min(queue.length - 1, c + 1))}
                className="rounded-sm border border-rule-strong px-3 py-1.5 text-xs font-medium text-ink disabled:opacity-40"
              >
                Skip to next
              </button>
            </div>
            <button
              type="submit"
              className="rounded-sm bg-ledger px-4 py-2 text-sm font-medium text-paper hover:bg-ledger-dark"
            >
              Confirm &amp; next
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
