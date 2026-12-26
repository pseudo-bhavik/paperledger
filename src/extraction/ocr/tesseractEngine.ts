import { createWorker, type Worker as TesseractWorker } from 'tesseract.js';

export class LocalTesseractEngine {
  private worker: TesseractWorker | null = null;

  async init(): Promise<void> {
    if (this.worker) return;
    // Strictly self-hosted assets + workerBlobURL: false so `worker-src 'self'` needs no blob:
    this.worker = await createWorker('eng', 1, {
      workerPath: '/vendor/tesseract/worker.min.js',
      corePath: '/vendor/tesseract/core',
      langPath: '/vendor/tesseract/lang',
      workerBlobURL: false,
      gzip: false,
      cacheMethod: 'none',
    });
  }

  async recognizeCrop(
    imageData: ImageData,
    whitelist?: string,
  ): Promise<{ text: string; confidence: number }> {
    if (!this.worker) {
      await this.init();
    }
    const canvas = document.createElement('canvas');
    canvas.width = imageData.width;
    canvas.height = imageData.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { text: '', confidence: 0 };
    ctx.putImageData(imageData, 0, 0);

    try {
      await this.worker!.setParameters({
        tessedit_char_whitelist: whitelist ?? '',
      });
      const res = await this.worker!.recognize(canvas);
      const text = (res.data.text ?? '').replace(/\s+/g, ' ').trim();
      const conf = Math.round(Math.min(100, Math.max(0, res.data.confidence ?? 0)));
      return { text, confidence: conf };
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  async dispose(): Promise<void> {
    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
    }
  }
}
