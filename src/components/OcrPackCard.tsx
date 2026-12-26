import { useEffect, useState } from 'react';
import {
  clearOcrPackCache,
  downloadAndCacheOcrPack,
  isOcrPackCached,
  type OcrPackProgress,
} from '../extraction/ocr/modelManager';

export function OcrPackCard() {
  const [cached, setCached] = useState<boolean | null>(null);
  const [progress, setProgress] = useState<OcrPackProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isolated = typeof self !== 'undefined' && self.crossOriginIsolated === true;

  useEffect(() => {
    void isOcrPackCached().then(setCached);
  }, []);

  const handleDownload = async () => {
    setBusy(true);
    setError(null);
    try {
      await downloadAndCacheOcrPack(setProgress);
      setCached(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed caching OCR assets.');
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    await clearOcrPackCache();
    setCached(false);
    setProgress(null);
  };

  return (
    <section className="border border-rule bg-paper-white p-5 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 font-serif text-xl font-medium text-ink">
          Offline scan OCR pack (PaddleOCR.js + Tesseract.js)
        </h2>
        <span className="font-mono text-xs text-ink-muted">
          {isolated ? 'Mode: WASM multi-thread / WebGPU' : 'Mode: WASM single-thread fallback'}
        </span>
      </div>

      <p className="mt-2 mb-3 text-sm text-ink-muted">
        All OCR models and WASM binaries (~33 MB total) are self-hosted on this origin under{' '}
        <code>/vendor/</code>. Download once to cache for offline scanning of scanned PDFs, JPG,
        PNG, and TIFF files.
      </p>

      {error && (
        <div role="alert" className="mb-3 border-l-2 border-error bg-error-soft px-3 py-2 text-xs text-error">
          {error}
        </div>
      )}

      {progress && (
        <div className="mb-3 space-y-1 text-xs text-ink-muted">
          <div className="flex justify-between">
            <span>{progress.currentLabel}</span>
            <span className="font-mono tabular-nums">{progress.percent}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-sm bg-paper-deep">
            <div
              className="h-full bg-ledger transition-all"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {!cached ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDownload()}
            className="rounded-sm bg-ledger px-4 py-1.5 text-xs font-medium text-paper hover:bg-ledger-dark disabled:opacity-50"
          >
            {busy ? 'Downloading & verifying SHA-256…' : 'Download offline OCR pack'}
          </button>
        ) : (
          <>
            <span className="inline-block rounded-sm bg-ledger-soft px-2 py-1 text-xs font-medium text-ledger">
              Cached offline (verified)
            </span>
            <button
              type="button"
              onClick={() => void handleClear()}
              className="rounded-sm border border-rule-strong px-3 py-1 text-xs font-medium text-ink hover:bg-paper-deep"
            >
              Clear OCR cache
            </button>
          </>
        )}
      </div>
    </section>
  );
}
