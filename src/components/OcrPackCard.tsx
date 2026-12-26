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
    <section className="flex flex-wrap items-center justify-between gap-3 border border-rule bg-paper-white px-4 py-3 text-xs">
      <div className="space-y-0.5">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="m-0 font-serif text-base font-medium text-ink">
            Offline scan OCR pack (PaddleOCR.js + Tesseract.js)
          </h2>
          <span className="font-mono text-[0.7rem] text-ink-muted">
            {isolated ? 'Mode: WASM multi-thread / WebGPU' : 'Mode: WASM single-thread fallback'}
          </span>
        </div>
        {error && (
          <div role="alert" className="text-error">
            {error}
          </div>
        )}
        {progress && (
          <div className="mt-1 flex items-center gap-2 text-ink-muted">
            <span>{progress.currentLabel}</span>
            <span className="font-mono tabular-nums">{progress.percent}%</span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {!cached ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDownload()}
            className="rounded-sm bg-ledger px-3.5 py-1.5 text-xs font-medium text-paper hover:bg-ledger-dark disabled:opacity-50"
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
              className="rounded-sm border border-rule-strong px-2.5 py-1 text-xs font-medium text-ink hover:bg-paper-deep"
            >
              Clear OCR cache
            </button>
          </>
        )}
      </div>
    </section>
  );
}
