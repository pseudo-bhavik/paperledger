import * as pdfjsLib from 'pdfjs-dist';
import { useEffect, useRef, useState } from 'react';
import { ensurePdfJsConfigured } from '../extraction/pdfDigital';
import type { BBox } from '../types/statement';

interface PdfPageViewerProps {
  pdfBytes: Uint8Array | null;
  imageUrl?: string | undefined;
  pageNumber: number;
  pageCount: number;
  pageDimension?: { width: number; height: number } | undefined;
  password?: string;
  highlightBox: BBox | null;
  onChangePage: (page: number) => void;
}

export function PdfPageViewer({
  pdfBytes,
  imageUrl,
  pageNumber,
  pageCount,
  pageDimension,
  password,
  highlightBox,
  onChangePage,
}: PdfPageViewerProps) {
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const expandedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [renderedPage, setRenderedPage] = useState<number | null>(null);
  const [zoom, setZoom] = useState<number>(1.0);
  const [expanded, setExpanded] = useState(false);
  const [containerWidth, setContainerWidth] = useState<number>(640);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [renderedSize, setRenderedSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    const el = scrollBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 120) setContainerWidth(Math.floor(w - 24));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!pdfBytes) {
      setPdfDoc(null);
      return;
    }
    ensurePdfJsConfigured();
    let cancelled = false;
    let activeDoc: pdfjsLib.PDFDocumentProxy | null = null;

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

    task.promise
      .then((doc) => {
        if (cancelled) {
          void task.destroy();
          return;
        }
        activeDoc = doc;
        setPdfDoc(doc);
        setRenderError(null);
      })
      .catch(() => {
        if (!cancelled) setRenderError('Could not render PDF source page.');
      });

    return () => {
      cancelled = true;
      if (activeDoc) {
        void task.destroy();
      }
    };
  }, [pdfBytes, password]);

  // Render HiDPI canvas scaled to real CSS width (`fitWidth * zoom`), never squished back to `w-full`.
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    const safePage = Math.min(Math.max(1, pageNumber), pdfDoc.numPages);
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    pdfDoc
      .getPage(safePage)
      .then((page) => {
        if (cancelled || !canvasRef.current) return;
        const baseVp = page.getViewport({ scale: 1 });
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2.5);
        // Ensure a crisp minimum readable width so landscape statements aren't squeezed tiny.
        const fitScale = Math.max(0.85, containerWidth / Math.max(baseVp.width, 1));
        const cssScale = fitScale * zoom;
        const cssW = Math.round(baseVp.width * cssScale);
        const cssH = Math.round(baseVp.height * cssScale);
        const renderScale = cssScale * dpr;
        const viewport = page.getViewport({ scale: renderScale });

        const canvas = canvasRef.current;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        return renderTask.promise.then(() => {
          if (!cancelled) {
            setRenderedSize({ w: cssW, h: cssH });
            setRenderedPage(safePage);
          }
          page.cleanup();
        });
      })
      .catch((err: unknown) => {
        if (!cancelled && (err as { name?: string })?.name !== 'RenderingCancelledException') {
          setRenderError('Failed rendering page.');
        }
      });

    return () => {
      cancelled = true;
      if (renderTask) renderTask.cancel();
    };
  }, [pdfDoc, pageNumber, zoom, containerWidth]);

  // Render full-width HiDPI expanded modal when user clicks Expand.
  useEffect(() => {
    if (!expanded || !pdfDoc || !expandedCanvasRef.current) return;
    const safePage = Math.min(Math.max(1, pageNumber), pdfDoc.numPages);
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    pdfDoc
      .getPage(safePage)
      .then((page) => {
        if (cancelled || !expandedCanvasRef.current) return;
        const baseVp = page.getViewport({ scale: 1 });
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const targetCssW = Math.min(1380, Math.max(820, window.innerWidth - 96));
        const cssScale = Math.max(1, targetCssW / Math.max(baseVp.width, 1));
        const cssW = Math.round(baseVp.width * cssScale);
        const cssH = Math.round(baseVp.height * cssScale);
        const viewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = expandedCanvasRef.current;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        return renderTask.promise.then(() => page.cleanup());
      })
      .catch(() => {
        // Ignore cancel errors on close
      });

    return () => {
      cancelled = true;
      if (renderTask) renderTask.cancel();
    };
  }, [expanded, pdfDoc, pageNumber]);

  // Auto-scroll highlighted row into view inside the viewer pane.
  useEffect(() => {
    if (!highlightBox || !scrollBoxRef.current || renderedSize.h <= 0) return;
    const box = scrollBoxRef.current;
    const targetY = highlightBox.y0 * renderedSize.h;
    const desiredTop = Math.max(0, targetY - box.clientHeight * 0.35);
    box.scrollTo({ top: desiredTop, behavior: 'smooth' });
  }, [highlightBox, renderedSize.h, pageNumber]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  if (!pdfBytes && imageUrl) {
    return (
      <div className="flex flex-col border border-rule bg-paper-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-paper-deep/60 px-3 py-2 text-xs">
          <span className="text-ink-muted">Scanned source image (page 1)</span>
          <div className="inline-flex items-center gap-1.5">
            <button type="button" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-mono text-ink">−</button>
            <span className="font-mono tabular-nums text-ink-muted">{Math.round(zoom * 100)}%</span>
            <button type="button" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-mono text-ink">+</button>
            <button type="button" onClick={() => setExpanded(true)} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-medium text-ink">Expand</button>
          </div>
        </div>
        <div className="max-h-[76vh] overflow-auto bg-paper-deep/30 p-3">
          <div className="relative" style={{ width: `${Math.round(zoom * 100)}%`, minWidth: '100%' }}>
            <img src={imageUrl} alt="Scanned bank statement page" className="block h-auto w-full border border-rule bg-white" />
            {highlightBox && (
              <div
                aria-hidden="true"
                data-testid="pdf-row-highlight"
                className="pointer-events-none absolute border-2 border-ledger bg-ledger/15"
                style={{
                  left: `${Math.max(0, highlightBox.x0 * 100 - 0.5)}%`,
                  top: `${Math.max(0, highlightBox.y0 * 100 - 0.3)}%`,
                  width: `${Math.min(100, (highlightBox.x1 - highlightBox.x0) * 100 + 1)}%`,
                  height: `${Math.min(100, (highlightBox.y1 - highlightBox.y0) * 100 + 0.6)}%`,
                }}
              />
            )}
          </div>
        </div>
        {expanded && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Expanded source image"
            onClick={() => setExpanded(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-ink/70 p-4"
          >
            <div onClick={(e) => e.stopPropagation()} className="max-h-[94vh] max-w-[96vw] overflow-auto border border-rule-strong bg-paper-white p-3">
              <div className="mb-2 flex justify-end">
                <button type="button" onClick={() => setExpanded(false)} className="rounded-sm border border-rule-strong px-3 py-1 text-xs font-medium text-ink">Close (Esc)</button>
              </div>
              <img src={imageUrl} alt="Expanded scanned statement page" className="block h-auto max-w-none bg-white" />
            </div>
          </div>
        )}
      </div>
    );
  }

  if (!pdfBytes) {
    return (
      <div className="flex h-64 items-center justify-center border border-rule bg-paper-deep/40 p-6 text-center text-sm text-ink-muted">
        Source preview is shown for PDF and image uploads. Spreadsheet rows have no page image.
      </div>
    );
  }

  return (
    <div className="flex flex-col border border-rule bg-paper-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-paper-deep/60 px-3 py-2 text-xs">
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            disabled={pageNumber <= 1}
            onClick={() => onChangePage(Math.max(1, pageNumber - 1))}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-medium text-ink disabled:opacity-40"
          >
            Prev
          </button>
          <span className="font-mono tabular-nums text-ink">
            Page {pageNumber} / {pageCount}
          </span>
          <button
            type="button"
            disabled={pageNumber >= pageCount}
            onClick={() => onChangePage(Math.min(pageCount, pageNumber + 1))}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-medium text-ink disabled:opacity-40"
          >
            Next
          </button>
        </div>

        <div className="inline-flex flex-wrap items-center gap-1">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-mono text-ink"
          >
            −
          </button>
          <span className="min-w-[3rem] text-center font-mono tabular-nums text-ink-muted">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(3.0, Number((z + 0.25).toFixed(2))))}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-mono text-ink"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => setZoom(1.0)}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 text-[0.7rem] text-ink hover:bg-paper-deep"
          >
            Fit
          </button>
          <button
            type="button"
            onClick={() => setZoom(1.5)}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 text-[0.7rem] text-ink hover:bg-paper-deep"
          >
            150%
          </button>
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="rounded-sm bg-ink px-2 py-0.5 text-[0.7rem] font-medium text-paper"
          >
            Expand
          </button>
        </div>
      </div>

      {renderError ? (
        <div className="p-4 text-sm text-error">{renderError}</div>
      ) : (
        <div ref={scrollBoxRef} className="max-h-[76vh] overflow-auto bg-paper-deep/35 p-3">
          <div
            className="relative mx-auto"
            style={
              renderedSize.w > 0
                ? { width: `${renderedSize.w}px`, height: `${renderedSize.h}px` }
                : pageDimension
                  ? { width: '100%', aspectRatio: `${pageDimension.width} / ${pageDimension.height}` }
                  : { width: '100%' }
            }
          >
            <canvas
              ref={canvasRef}
              data-rendered={renderedPage === pageNumber ? 'true' : 'false'}
              className="block border border-rule bg-white shadow-sm"
            />
            {renderedPage !== pageNumber && (
              <div className="absolute inset-0 flex items-center justify-center bg-paper-white/85 text-xs text-ink-muted">
                Rendering page {pageNumber}…
              </div>
            )}
            {highlightBox && renderedPage === pageNumber && (
              <div
                aria-hidden="true"
                data-testid="pdf-row-highlight"
                className="pointer-events-none absolute border-2 border-ledger bg-ledger/15"
                style={{
                  left: `${Math.max(0, highlightBox.x0 * 100 - 0.4)}%`,
                  top: `${Math.max(0, highlightBox.y0 * 100 - 0.25)}%`,
                  width: `${Math.min(100, (highlightBox.x1 - highlightBox.x0) * 100 + 0.8)}%`,
                  height: `${Math.min(100, (highlightBox.y1 - highlightBox.y0) * 100 + 0.5)}%`,
                }}
              />
            )}
          </div>
        </div>
      )}

      {expanded && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Expanded PDF page ${pageNumber}`}
          onClick={() => setExpanded(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/70 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[95vh] max-w-[96vw] flex-col border border-rule-strong bg-paper-white"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule bg-paper-deep px-4 py-2 text-xs">
              <div className="inline-flex items-center gap-2">
                <button
                  type="button"
                  disabled={pageNumber <= 1}
                  onClick={() => onChangePage(Math.max(1, pageNumber - 1))}
                  className="rounded-sm border border-rule-strong bg-paper-white px-2.5 py-1 font-medium text-ink disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="font-mono text-ink">
                  Page {pageNumber} / {pageCount}
                </span>
                <button
                  type="button"
                  disabled={pageNumber >= pageCount}
                  onClick={() => onChangePage(Math.min(pageCount, pageNumber + 1))}
                  className="rounded-sm border border-rule-strong bg-paper-white px-2.5 py-1 font-medium text-ink disabled:opacity-40"
                >
                  Next
                </button>
              </div>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="rounded-sm border border-rule-strong bg-paper-white px-3 py-1 font-medium text-ink hover:bg-paper-deep"
              >
                Close (Esc)
              </button>
            </div>
            <div className="overflow-auto bg-paper-deep/40 p-4">
              <div className="relative mx-auto w-fit">
                <canvas ref={expandedCanvasRef} className="block border border-rule bg-white shadow-sm" />
                {highlightBox && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute border-2 border-ledger bg-ledger/15"
                    style={{
                      left: `${Math.max(0, highlightBox.x0 * 100 - 0.4)}%`,
                      top: `${Math.max(0, highlightBox.y0 * 100 - 0.25)}%`,
                      width: `${Math.min(100, (highlightBox.x1 - highlightBox.x0) * 100 + 0.8)}%`,
                      height: `${Math.min(100, (highlightBox.y1 - highlightBox.y0) * 100 + 0.5)}%`,
                    }}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Renders a crisp, unclipped, full-width HiDPI crop directly via PDF.js canvas transform
 * (zero intermediate full-page canvas — faster and avoids clipping wide landscape rows).
 */
export async function renderPdfCellCropBlobUrl(
  pdfBytes: Uint8Array,
  pageNumber: number,
  bbox: BBox,
  password?: string,
): Promise<string | null> {
  try {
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
    const doc = await task.promise;
    const page = await doc.getPage(Math.min(Math.max(1, pageNumber), doc.numPages));
    const baseVp = page.getViewport({ scale: 1 });
    const padX = 0.012;
    const padY = 0.005;
    const x0 = Math.max(0, bbox.x0 - padX);
    const y0 = Math.max(0, bbox.y0 - padY);
    const x1 = Math.min(1, bbox.x1 + padX);
    const y1 = Math.min(1, bbox.y1 + padY);
    const rawCropW = Math.max(0.05, x1 - x0) * baseVp.width;
    // Target ~1400px crisp width, safely capped at 1800px so full landscape rows NEVER clip!
    const scale = Math.min(3.2, Math.max(1.8, 1400 / Math.max(rawCropW, 1)));
    const viewport = page.getViewport({ scale });
    const sx = Math.max(0, Math.floor(x0 * viewport.width));
    const sy = Math.max(0, Math.floor(y0 * viewport.height));
    const sw = Math.max(48, Math.min(1800, Math.ceil((x1 - x0) * viewport.width)));
    const sh = Math.max(28, Math.min(360, Math.ceil((y1 - y0) * viewport.height)));

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    const cCtx = cropCanvas.getContext('2d');
    if (!cCtx) return null;
    cCtx.fillStyle = '#ffffff';
    cCtx.fillRect(0, 0, sw, sh);
    await page.render({
      canvas: cropCanvas,
      canvasContext: cCtx,
      viewport,
      transform: [1, 0, 0, 1, -sx, -sy],
    }).promise;

    page.cleanup();
    await task.destroy();

    return await new Promise<string | null>((resolve) => {
      cropCanvas.toBlob((blob) => {
        resolve(blob ? URL.createObjectURL(blob) : null);
      }, 'image/png');
    });
  } catch {
    return null;
  }
}
