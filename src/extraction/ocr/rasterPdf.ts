import * as pdfjsLib from 'pdfjs-dist';
import { ensurePdfJsConfigured } from '../pdfDigital';
import type { BBox } from '../../types/statement';
import { rgbaToGrayscale, type GrayscaleImage } from '../qualityGate';

export interface RenderedPdfPage {
  page: number;
  width: number;
  height: number;
  gray: GrayscaleImage;
  rgba: Uint8ClampedArray;
}

/**
 * Renders a PDF page at 300 DPI (capped safely if canvas exceeds browser pixel safety limit).
 */
export async function renderPdfPageForOcr(
  pdfBytes: Uint8Array,
  pageNumber: number,
  targetDpi = 300,
  password?: string,
): Promise<{ page: RenderedPdfPage; downscaled: boolean }> {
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

  try {
    const doc = await task.promise;
    const page = await doc.getPage(pageNumber);
    const baseVp = page.getViewport({ scale: 1 });
    let scale = targetDpi / 72; // PDF user space = 72 pt/in
    let downscaled = false;

    const MAX_DIM = 4096;
    const maxEdge = Math.max(baseVp.width * scale, baseVp.height * scale);
    if (maxEdge > MAX_DIM) {
      scale = (MAX_DIM / maxEdge) * scale;
      downscaled = true;
    }

    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to create 2D canvas context for OCR render.');

    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const gray = rgbaToGrayscale(imgData.data, imgData.width, imgData.height);

    // Release canvas backing memory immediately
    canvas.width = 0;
    canvas.height = 0;
    page.cleanup();

    return {
      page: {
        page: pageNumber,
        width: imgData.width,
        height: imgData.height,
        gray,
        rgba: imgData.data,
      },
      downscaled,
    };
  } finally {
    await task.destroy();
  }
}

/**
 * Renders ONLY a single cell crop directly at 450 DPI using PDF.js viewport offset transform.
 * Avoids allocating ~78 MB full-page 450 DPI canvases on weak devices!
 */
export async function renderPdfCellCrop450Dpi(
  pdfBytes: Uint8Array,
  pageNumber: number,
  bbox: BBox,
  password?: string,
): Promise<GrayscaleImage | null> {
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

  try {
    const doc = await task.promise;
    const page = await doc.getPage(pageNumber);
    const scale = 450 / 72;
    const vp = page.getViewport({ scale });
    const padX = 0.01;
    const padY = 0.008;
    const x0 = Math.max(0, Math.floor((bbox.x0 - padX) * vp.width));
    const y0 = Math.max(0, Math.floor((bbox.y0 - padY) * vp.height));
    const w = Math.max(16, Math.min(Math.ceil((bbox.x1 - bbox.x0 + padX * 2) * vp.width), 1200));
    const h = Math.max(16, Math.min(Math.ceil((bbox.y1 - bbox.y0 + padY * 2) * vp.height), 400));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    await page.render({
      canvas,
      canvasContext: ctx,
      viewport: vp,
      transform: [1, 0, 0, 1, -x0, -y0],
    }).promise;

    const imgData = ctx.getImageData(0, 0, w, h);
    const gray = rgbaToGrayscale(imgData.data, w, h);
    canvas.width = 0;
    canvas.height = 0;
    page.cleanup();
    return gray;
  } catch {
    return null;
  } finally {
    await task.destroy();
  }
}
