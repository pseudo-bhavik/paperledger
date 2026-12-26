import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { ensurePdfJsConfigured } from '../extraction/pdfDigital';
import type { BBox } from '../types/statement';

interface IgnoredLineCropProps {
  pdfBytes: Uint8Array | null;
  imageUrl?: string | undefined;
  pageNumber: number;
  bbox: BBox | null;
  password?: string | undefined;
  label: string;
}

/**
 * Renders the full-width, crisp HiDPI source crop for an ignored line (never clips the right edge),
 * with click-to-enlarge so users can inspect every digit clearly before unlocking export.
 */
export function IgnoredLineCrop({
  pdfBytes,
  imageUrl,
  pageNumber,
  bbox,
  password,
  label,
}: IgnoredLineCropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendered, setRendered] = useState(false);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRendered(false);
    const canvas = canvasRef.current;
    if (!canvas || !bbox) return;

    const padX = 0.012;
    const padY = 0.005;
    const x0 = Math.max(0, bbox.x0 - padX);
    const y0 = Math.max(0, bbox.y0 - padY);
    const x1 = Math.min(1, bbox.x1 + padX);
    const y1 = Math.min(1, bbox.y1 + padY);

    if (imageUrl && !pdfBytes) {
      const img = new Image();
      img.onload = () => {
        if (cancelled || !canvasRef.current) return;
        const sx = Math.floor(x0 * img.naturalWidth);
        const sy = Math.floor(y0 * img.naturalHeight);
        const sw = Math.max(24, Math.ceil((x1 - x0) * img.naturalWidth));
        const sh = Math.max(20, Math.ceil((y1 - y0) * img.naturalHeight));
        const targetW = Math.min(1400, sw);
        const targetH = Math.max(28, Math.round((sh / sw) * targetW));
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);
        setRendered(true);
      };
      img.src = imageUrl;
      return () => {
        cancelled = true;
      };
    }

    if (!pdfBytes) return;
    ensurePdfJsConfigured();
    const copy = new Uint8Array(pdfBytes.byteLength);
    copy.set(pdfBytes);
    const task = pdfjsLib.getDocument({
      data: copy,
      password,
      cMapUrl: '/vendor/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
      wasmUrl: '/vendor/pdfjs/wasm/',
    });

    void task.promise
      .then(async (doc) => {
        if (cancelled) return;
        const page = await doc.getPage(pageNumber);
        const baseVp = page.getViewport({ scale: 1 });
        const rawCropW = Math.max(0.05, x1 - x0) * baseVp.width;
        // Scale to ~1400px crisp width (capped safely at 1800px) so landscape rows never clip!
        const scale = Math.min(3.2, Math.max(1.8, 1400 / Math.max(rawCropW, 1)));
        const vp = page.getViewport({ scale });
        const sx = Math.floor(x0 * vp.width);
        const sy = Math.floor(y0 * vp.height);
        const sw = Math.max(48, Math.min(1800, Math.ceil((x1 - x0) * vp.width)));
        const sh = Math.max(28, Math.min(320, Math.ceil((y1 - y0) * vp.height)));
        if (cancelled || !canvasRef.current) return;
        canvas.width = sw;
        canvas.height = sh;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, sw, sh);
        await page.render({
          canvas,
          canvasContext: ctx,
          viewport: vp,
          transform: [1, 0, 0, 1, -sx, -sy],
        }).promise;
        page.cleanup();
        if (!cancelled) setRendered(true);
      })
      .catch(() => {
        // Keep silent if preview unavailable
      })
      .finally(() => {
        void task.destroy();
      });

    return () => {
      cancelled = true;
    };
  }, [bbox, imageUrl, pageNumber, password, pdfBytes]);

  useEffect(() => {
    if (!zoomSrc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomSrc(null);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      URL.revokeObjectURL(zoomSrc);
    };
  }, [zoomSrc]);

  const openEnlarged = () => {
    if (!rendered || !canvasRef.current) return;
    canvasRef.current.toBlob((blob) => {
      if (!blob) return;
      setZoomSrc((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
    }, 'image/png');
  };

  if (!bbox) return null;
  return (
    <>
      <div className="mt-1.5 space-y-1">
        <div className="overflow-x-auto border border-rule-strong bg-white p-1">
          <canvas
            ref={canvasRef}
            data-testid="ignored-line-crop"
            data-rendered={rendered ? 'true' : 'false'}
            aria-label={`Source image crop for ignored line: ${label}`}
            onClick={openEnlarged}
            className="block h-auto max-h-36 w-full cursor-zoom-in object-contain object-left bg-white"
          />
        </div>
        {rendered && (
          <button
            type="button"
            onClick={openEnlarged}
            className="font-sans text-[0.68rem] font-medium text-ledger underline underline-offset-2 hover:text-ledger-dark"
          >
            Click crop to enlarge
          </button>
        )}
      </div>
      {zoomSrc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Enlarged ignored line crop"
          onClick={() => setZoomSrc(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[96vw] overflow-auto border border-rule-strong bg-paper-white p-4"
          >
            <div className="mb-2 flex items-center justify-between gap-4 font-sans text-xs">
              <span className="truncate text-ink-muted">{label}</span>
              <button
                type="button"
                onClick={() => setZoomSrc(null)}
                className="shrink-0 rounded-sm border border-rule-strong px-3 py-1 font-medium text-ink"
              >
                Close (Esc)
              </button>
            </div>
            <img src={zoomSrc} alt={`Enlarged crop: ${label}`} className="block h-auto min-w-[640px] max-w-none border border-rule bg-white" />
          </div>
        </div>
      )}
    </>
  );
}
