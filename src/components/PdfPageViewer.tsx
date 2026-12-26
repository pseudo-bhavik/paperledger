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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [renderedPage, setRenderedPage] = useState<number | null>(null);
  const [zoom, setZoom] = useState<number>(1.3);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);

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

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    const safePage = Math.min(Math.max(1, pageNumber), pdfDoc.numPages);
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    pdfDoc
      .getPage(safePage)
      .then((page) => {
        if (cancelled || !canvasRef.current) return;
        const viewport = page.getViewport({ scale: zoom });
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);

        renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        return renderTask.promise.then(() => {
          if (!cancelled) setRenderedPage(safePage);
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
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, pageNumber, zoom]);

  if (!pdfBytes && imageUrl) {
    return (
      <div className="flex flex-col border border-rule bg-paper-white">
        <div className="border-b border-rule bg-paper-deep/60 px-3 py-2 text-xs text-ink-muted">
          Scanned source image (page 1)
        </div>
        <div className="max-h-[68vh] overflow-auto bg-paper-deep/30 p-3">
          <div className="relative w-full">
            <img src={imageUrl} alt="Scanned bank statement page" className="block h-auto w-full border border-rule bg-white" />
            {highlightBox && (
              <div
                aria-hidden="true"
                data-testid="pdf-row-highlight"
                className="pointer-events-none absolute border-2 border-ledger bg-ledger/15"
                style={{
                  left: `${Math.max(0, highlightBox.x0 * 100 - 0.5)}%`,
                  top: `${Math.max(0, highlightBox.y0 * 100 - 0.4)}%`,
                  width: `${Math.min(100, (highlightBox.x1 - highlightBox.x0) * 100 + 1)}%`,
                  height: `${Math.min(100, (highlightBox.y1 - highlightBox.y0) * 100 + 0.8)}%`,
                }}
              />
            )}
          </div>
        </div>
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

        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.7, Number((z - 0.2).toFixed(1))))}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-mono text-ink"
          >
            −
          </button>
          <span className="font-mono tabular-nums text-ink-muted">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(2.6, Number((z + 0.2).toFixed(1))))}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 font-mono text-ink"
          >
            +
          </button>
        </div>
      </div>

      {renderError ? (
        <div className="p-4 text-sm text-error">{renderError}</div>
      ) : (
        <div className="max-h-[68vh] overflow-auto bg-paper-deep/30 p-3">
          <div
            className="relative w-full"
            style={
              pageDimension && renderedPage !== pageNumber
                ? { aspectRatio: `${pageDimension.width} / ${pageDimension.height}` }
                : undefined
            }
          >
            <canvas
              ref={canvasRef}
              data-rendered={renderedPage === pageNumber ? 'true' : 'false'}
              className="block h-auto w-full border border-rule bg-white"
            />
            {renderedPage !== pageNumber && (
              <div className="absolute inset-0 flex items-center justify-center bg-paper-white/80 text-xs text-ink-muted">
                Rendering page {pageNumber}…
              </div>
            )}
            {highlightBox && renderedPage === pageNumber && (
              <div
                aria-hidden="true"
                data-testid="pdf-row-highlight"
                className="pointer-events-none absolute border-2 border-ledger bg-ledger/15"
                style={{
                  left: `${Math.max(0, highlightBox.x0 * 100 - 0.5)}%`,
                  top: `${Math.max(0, highlightBox.y0 * 100 - 0.4)}%`,
                  width: `${Math.min(100, (highlightBox.x1 - highlightBox.x0) * 100 + 1)}%`,
                  height: `${Math.min(100, (highlightBox.y1 - highlightBox.y0) * 100 + 0.8)}%`,
                }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Renders a zoomed crop of a single PDF cell bounding box for the Focused Review Queue.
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
    const scale = 3.0;
    const viewport = page.getViewport({ scale });
    const padX = 0.015;
    const padY = 0.012;
    const sx = Math.max(0, Math.floor((bbox.x0 - padX) * viewport.width));
    const sy = Math.max(0, Math.floor((bbox.y0 - padY) * viewport.height));
    const sw = Math.min(viewport.width - sx, Math.ceil((bbox.x1 - bbox.x0 + padX * 2) * viewport.width));
    const sh = Math.min(viewport.height - sy, Math.ceil((bbox.y1 - bbox.y0 + padY * 2) * viewport.height));

    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = Math.ceil(viewport.width);
    fullCanvas.height = Math.ceil(viewport.height);
    const fCtx = fullCanvas.getContext('2d');
    if (!fCtx) return null;
    await page.render({ canvas: fullCanvas, canvasContext: fCtx, viewport }).promise;

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = Math.max(1, sw);
    cropCanvas.height = Math.max(1, sh);
    const cCtx = cropCanvas.getContext('2d');
    if (!cCtx) return null;
    cCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);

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
