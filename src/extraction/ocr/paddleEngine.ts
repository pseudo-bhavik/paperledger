import * as ort from 'onnxruntime-web/wasm';
import type { BBox } from '../../types/statement';
import { sameOriginCachedFetch } from './modelManager';

export interface PaddleLineBox {
  text: string;
  confidence: number; // 0..100
  x: number;
  y: number;
  w: number;
  h: number;
  bbox: BBox;
}

export interface PaddleRuntimeInfo {
  backend: 'webgpu' | 'wasm_mt' | 'wasm_st';
  singleThreadFallback: boolean;
}

function extractTarEntries(tarBytes: Uint8Array): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>();
  const dec = new TextDecoder('utf-8');
  let off = 0;
  while (off + 512 <= tarBytes.length) {
    const header = tarBytes.subarray(off, off + 512);
    if (header[0] === 0) break;
    const rawName = dec.decode(header.subarray(0, 100)).replace(/\0.*$/, '');
    const rawSize = dec.decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const size = rawSize ? Number.parseInt(rawSize, 8) : 0;
    const dataStart = off + 512;
    const dataEnd = dataStart + size;
    if (rawName && size > 0 && dataEnd <= tarBytes.length) {
      entries.set(rawName, tarBytes.subarray(dataStart, dataEnd));
    }
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function parseCharacterDictFromYaml(yamlText: string): string[] {
  const idx = yamlText.indexOf('character_dict:');
  if (idx < 0) return [];
  const after = yamlText.slice(idx + 'character_dict:'.length);
  const dict: string[] = [];
  for (const rawLine of after.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    // Stop when a top-level YAML key starts (no leading whitespace and not '-')
    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t') && !rawLine.startsWith('-')) {
      break;
    }
    const m = /^\s*-\s+(.*)$/.exec(rawLine);
    if (!m || m[1] === undefined) continue;
    let tok = m[1];
    if ((tok.startsWith("'") && tok.endsWith("'")) || (tok.startsWith('"') && tok.endsWith('"'))) {
      tok = tok.slice(1, -1);
      if (m[1].startsWith("'")) tok = tok.replace(/''/g, "'");
      else tok = tok.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    dict.push(tok);
  }
  return dict;
}

function resizeRgbaBilinear(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const xRatio = srcW / dstW;
  const yRatio = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, (y + 0.5) * yRatio - 0.5);
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = Math.max(0, sy - y0);
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, (x + 0.5) * xRatio - 0.5);
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = Math.max(0, sx - x0);
      const o = (y * dstW + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v00 = src[(y0 * srcW + x0) * 4 + c]!;
        const v10 = src[(y0 * srcW + x1) * 4 + c]!;
        const v01 = src[(y1 * srcW + x0) * 4 + c]!;
        const v11 = src[(y1 * srcW + x1) * 4 + c]!;
        const top = v00 + (v10 - v00) * fx;
        const bot = v01 + (v11 - v01) * fx;
        out[o + c] = Math.round(top + (bot - top) * fy);
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * Pure-JS zero-eval, zero-OpenCV PaddleOCR PP-OCRv5 engine powered directly by `onnxruntime-web/wasm`.
 * Keeps strict CSP (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`) completely intact
 * and avoids bundling `@techstark/opencv-js` (~11 MB x2) and its Embind `new Function()` calls.
 */
export class LocalPaddleEngine {
  private detSession: ort.InferenceSession | null = null;
  private recSession: ort.InferenceSession | null = null;
  private charDict: string[] = [];
  public runtime: PaddleRuntimeInfo = {
    backend: 'wasm_st',
    singleThreadFallback: true,
  };

  async init(forceSingleThread = false): Promise<PaddleRuntimeInfo> {
    if (this.detSession && this.recSession) return this.runtime;

    const isolated = typeof self !== 'undefined' && self.crossOriginIsolated === true;
    const useThreads = isolated && !forceSingleThread;

    // Self-hosted non-JSEP pure WASM binaries (0 new Function / 0 eval).
    ort.env.wasm.wasmPaths = {
      wasm: '/vendor/ort/ort-wasm-simd-threaded.wasm',
      mjs: '/vendor/ort/ort-wasm-simd-threaded.mjs',
    };
    ort.env.wasm.proxy = false;
    ort.env.wasm.simd = true;
    ort.env.logLevel = 'error';
    ort.env.wasm.numThreads = useThreads
      ? Math.min(Math.max((navigator.hardwareConcurrency || 2) - 1, 1), 4)
      : 1;

    const [detRes, recRes] = await Promise.all([
      sameOriginCachedFetch('/vendor/models/paddleocr/PP-OCRv5_mobile_det.tar'),
      sameOriginCachedFetch('/vendor/models/paddleocr/en_PP-OCRv5_mobile_rec.tar'),
    ]);
    if (!detRes.ok || !recRes.ok) {
      throw new Error('Failed loading self-hosted PP-OCRv5 ONNX archives.');
    }

    const [detTarBuf, recTarBuf] = await Promise.all([detRes.arrayBuffer(), recRes.arrayBuffer()]);
    const detEntries = extractTarEntries(new Uint8Array(detTarBuf));
    const recEntries = extractTarEntries(new Uint8Array(recTarBuf));

    const detOnnx = Array.from(detEntries.entries()).find(([k]) => k.endsWith('inference.onnx'))?.[1];
    const recOnnx = Array.from(recEntries.entries()).find(([k]) => k.endsWith('inference.onnx'))?.[1];
    const recYmlBytes = Array.from(recEntries.entries()).find(([k]) => k.endsWith('inference.yml'))?.[1];

    if (!detOnnx || !recOnnx || !recYmlBytes) {
      throw new Error('Self-hosted PP-OCRv5 tar archive is missing inference.onnx or inference.yml.');
    }

    this.charDict = parseCharacterDictFromYaml(new TextDecoder('utf-8').decode(recYmlBytes));

    // Create WASM sessions strictly on the CPU execution provider (no JSEP / no eval).
    this.detSession = await ort.InferenceSession.create(detOnnx, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      logSeverityLevel: 3,
    });
    this.recSession = await ort.InferenceSession.create(recOnnx, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      logSeverityLevel: 3,
    });

    this.runtime = {
      backend: useThreads ? 'wasm_mt' : 'wasm_st',
      singleThreadFallback: !useThreads,
    };
    return this.runtime;
  }

  private async runDet(imageData: ImageData): Promise<{ x0: number; y0: number; x1: number; y1: number; score: number }[]> {
    if (!this.detSession) await this.init();
    const { width: srcW, height: srcH, data: srcRgba } = imageData;
    const maxSide = 960;
    const ratio = Math.min(1, maxSide / Math.max(srcW, srcH));
    const resizeW = Math.max(32, Math.round((srcW * ratio) / 32) * 32);
    const resizeH = Math.max(32, Math.round((srcH * ratio) / 32) * 32);

    const resized = resizeRgbaBilinear(srcRgba, srcW, srcH, resizeW, resizeH);
    const plane = resizeW * resizeH;
    const input = new Float32Array(3 * plane);
    // PP-OCRv5 Det: BGR order, scale 1/255, mean [0.485, 0.456, 0.406], std [0.229, 0.224, 0.225]
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let i = 0; i < plane; i++) {
      const p = i * 4;
      const b = resized[p + 2]! / 255;
      const g = resized[p + 1]! / 255;
      const r = resized[p]! / 255;
      input[i] = (b - mean[0]!) / std[0]!;
      input[plane + i] = (g - mean[1]!) / std[1]!;
      input[2 * plane + i] = (r - mean[2]!) / std[2]!;
    }

    const inputName = this.detSession!.inputNames[0]!;
    const outName = this.detSession!.outputNames[0]!;
    const tensor = new ort.Tensor('float32', input, [1, 3, resizeH, resizeW]);
    const results = await this.detSession!.run({ [inputName]: tensor });
    const probMap = results[outName]!.data as Float32Array;
    tensor.dispose();

    // Pure-JS 4-connected BFS box extraction over DB probability map (thresh 0.3, box_thresh 0.5)
    const visited = new Uint8Array(plane);
    const queue = new Int32Array(plane);
    const thresh = 0.3;
    const boxes: { x0: number; y0: number; x1: number; y1: number; score: number }[] = [];
    const scaleX = srcW / resizeW;
    const scaleY = srcH / resizeH;

    for (let sy = 0; sy < resizeH; sy++) {
      for (let sx = 0; sx < resizeW; sx++) {
        const startIdx = sy * resizeW + sx;
        if (visited[startIdx] || probMap[startIdx]! < thresh) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = startIdx;
        visited[startIdx] = 1;

        let minX = sx;
        let maxX = sx;
        let minY = sy;
        let maxY = sy;
        let sumProb = 0;
        let count = 0;

        while (head < tail) {
          const cur = queue[head++]!;
          const cy = Math.floor(cur / resizeW);
          const cx = cur - cy * resizeW;
          sumProb += probMap[cur]!;
          count++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          if (cx > 0 && !visited[cur - 1] && probMap[cur - 1]! >= thresh) {
            visited[cur - 1] = 1;
            queue[tail++] = cur - 1;
          }
          if (cx + 1 < resizeW && !visited[cur + 1] && probMap[cur + 1]! >= thresh) {
            visited[cur + 1] = 1;
            queue[tail++] = cur + 1;
          }
          if (cy > 0 && !visited[cur - resizeW] && probMap[cur - resizeW]! >= thresh) {
            visited[cur - resizeW] = 1;
            queue[tail++] = cur - resizeW;
          }
          if (cy + 1 < resizeH && !visited[cur + resizeW] && probMap[cur + resizeW]! >= thresh) {
            visited[cur + resizeW] = 1;
            queue[tail++] = cur + resizeW;
          }
        }

        const avgProb = sumProb / Math.max(count, 1);
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (count < 8 || bw < 4 || bh < 3 || avgProb < 0.5) continue;

        // Mild expansion mimicking DBNet unclip_ratio so glyph edges aren't clipped
        const padX = Math.max(2, bh * 0.35);
        const padY = Math.max(2, bh * 0.25);
        boxes.push({
          x0: Math.max(0, Math.floor((minX - padX) * scaleX)),
          y0: Math.max(0, Math.floor((minY - padY) * scaleY)),
          x1: Math.min(srcW, Math.ceil((maxX + padX) * scaleX)),
          y1: Math.min(srcH, Math.ceil((maxY + padY) * scaleY)),
          score: avgProb,
        });
      }
    }

    return boxes.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  }

  private async runRecCrop(
    srcRgba: Uint8ClampedArray,
    srcW: number,
    _srcH: number,
    box: { x0: number; y0: number; x1: number; y1: number },
  ): Promise<{ text: string; confidence: number }> {
    if (!this.recSession) await this.init();
    const cw = Math.max(1, box.x1 - box.x0);
    const ch = Math.max(1, box.y1 - box.y0);
    const crop = new Uint8ClampedArray(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      const off = ((box.y0 + y) * srcW + box.x0) * 4;
      crop.set(srcRgba.subarray(off, off + cw * 4), y * cw * 4);
    }

    const targetH = 48;
    const targetW = Math.min(1600, Math.max(16, Math.round((cw / ch) * targetH)));
    const resized = resizeRgbaBilinear(crop, cw, ch, targetW, targetH);

    const plane = targetW * targetH;
    const input = new Float32Array(3 * plane);
    // PP-OCRv5 Rec: BGR order, normalized (pixel / 255 - 0.5) / 0.5
    for (let i = 0; i < plane; i++) {
      const p = i * 4;
      input[i] = (resized[p + 2]! / 255 - 0.5) / 0.5;
      input[plane + i] = (resized[p + 1]! / 255 - 0.5) / 0.5;
      input[2 * plane + i] = (resized[p]! / 255 - 0.5) / 0.5;
    }

    const inputName = this.recSession!.inputNames[0]!;
    const outName = this.recSession!.outputNames[0]!;
    const tensor = new ort.Tensor('float32', input, [1, 3, targetH, targetW]);
    const results = await this.recSession!.run({ [inputName]: tensor });
    const out = results[outName]!;
    const dims = out.dims as readonly number[];
    const seqLen = dims[1] ?? 0;
    const vocabSize = dims[2] ?? 0;
    const probs = out.data as Float32Array;
    tensor.dispose();

    // Greedy CTC decoding: 0 = blank, 1..dict.length = dict[idx-1], dict.length+1 = space
    let text = '';
    let prevIdx = 0;
    let confSum = 0;
    let confCount = 0;

    for (let t = 0; t < seqLen; t++) {
      const base = t * vocabSize;
      let bestIdx = 0;
      let bestProb = -Infinity;
      for (let c = 0; c < vocabSize; c++) {
        const val = probs[base + c]!;
        if (val > bestProb) {
          bestProb = val;
          bestIdx = c;
        }
      }
      if (bestIdx !== 0 && bestIdx !== prevIdx) {
        const charIdx = bestIdx - 1;
        const chOut =
          charIdx < this.charDict.length
            ? (this.charDict[charIdx] ?? '')
            : charIdx === this.charDict.length
              ? ' '
              : '';
        text += chOut;
        confSum += Math.min(1, Math.max(0, bestProb));
        confCount++;
      }
      prevIdx = bestIdx;
    }

    return {
      text: text.trim(),
      confidence: confCount === 0 ? 0 : Math.round((confSum / confCount) * 100),
    };
  }

  async recognizeImageData(
    imageData: ImageData,
    pageWidth: number,
    pageHeight: number,
  ): Promise<PaddleLineBox[]> {
    const boxes = await this.runDet(imageData);
    const out: PaddleLineBox[] = [];
    for (const b of boxes) {
      const rec = await this.runRecCrop(imageData.data, imageData.width, imageData.height, b);
      if (!rec.text) continue;
      out.push({
        text: rec.text,
        confidence: rec.confidence,
        x: b.x0,
        y: b.y0,
        w: Math.max(1, b.x1 - b.x0),
        h: Math.max(1, b.y1 - b.y0),
        bbox: {
          x0: b.x0 / Math.max(pageWidth, 1),
          y0: b.y0 / Math.max(pageHeight, 1),
          x1: b.x1 / Math.max(pageWidth, 1),
          y1: b.y1 / Math.max(pageHeight, 1),
        },
      });
    }
    return out;
  }

  async recognizeCrop(imageData: ImageData): Promise<{ text: string; confidence: number }> {
    return this.runRecCrop(imageData.data, imageData.width, imageData.height, {
      x0: 0,
      y0: 0,
      x1: imageData.width,
      y1: imageData.height,
    });
  }

  async dispose(): Promise<void> {
    if (this.detSession) {
      await this.detSession.release();
      this.detSession = null;
    }
    if (this.recSession) {
      await this.recSession.release();
      this.recSession = null;
    }
  }
}
