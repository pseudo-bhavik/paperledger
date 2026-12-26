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
 * Renders the exact source image crop for an ignored line so users can visually confirm
 * whether it is a missed transaction or a harmless banner/summary before unlocking export.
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

  useEffect(() => {
    let cancelled = false;
    setRendered(false);
    const canvas = canvasRef.current;
    if (!canvas || !bbox) return;

    const padX = 0.015;
    const padY = 0.012;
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
        const sw = Math.max(16, Math.ceil((x1 - x0) * img.naturalWidth));
        const sh = Math.max(16, Math.ceil((y1 - y0) * img.naturalHeight));
        const targetW = Math.min(640, sw);
        const targetH = Math.max(24, Math.round((sh / sw) * targetW));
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
        const cropW = Math.max(0.05, x1 - x0) * baseVp.width;
        const scale = Math.min(3.5, Math.max(1.5, 560 / Math.max(cropW, 1)));
        const vp = page.getViewport({ scale });
        const sx = Math.floor(x0 * vp.width);
        const sy = Math.floor(y0 * vp.height);
        const sw = Math.max(32, Math.min(720, Math.ceil((x1 - x0) * vp.width)));
        const sh = Math.max(24, Math.min(200, Math.ceil((y1 - y0) * vp.height)));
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

  if (!bbox) return null;
  return (
    <canvas
      ref={canvasRef}
      data-testid="ignored-line-crop"
      data-rendered={rendered ? 'true' : 'false'}
      aria-label={`Source image crop for ignored line: ${label}`}
      className="mt-1.5 max-h-24 w-auto max-w-full border border-rule-strong bg-paper-white"
    />
  );
}
