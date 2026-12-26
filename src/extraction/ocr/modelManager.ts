export const OCR_CACHE_NAME = 'paperledger-ocr-pack-v1';

export interface OcrAssetEntry {
  url: string;
  label: string;
  approxBytes: number;
  expectedSha256?: string;
}

export const OCR_CORE_ASSETS: OcrAssetEntry[] = [
  {
    url: '/vendor/models/paddleocr/PP-OCRv5_mobile_det.tar',
    label: 'PaddleOCR text detection model',
    approxBytes: 4_850_000,
  },
  {
    url: '/vendor/models/paddleocr/en_PP-OCRv5_mobile_rec.tar',
    label: 'PaddleOCR English recognition model',
    approxBytes: 8_000_000,
  },
  {
    url: '/vendor/tesseract/lang/eng.traineddata',
    label: 'Tesseract English language data',
    approxBytes: 4_100_000,
  },
  {
    url: '/vendor/tesseract/worker.min.js',
    label: 'Tesseract local worker',
    approxBytes: 120_000,
  },
  {
    url: '/vendor/tesseract/core/tesseract-core-simd-lstm.wasm',
    label: 'Tesseract WASM core',
    approxBytes: 3_900_000,
  },
  {
    url: '/vendor/ort/ort-wasm-simd-threaded.wasm',
    label: 'ONNX Runtime Web WASM',
    approxBytes: 12_000_000,
  },
];

export interface OcrPackProgress {
  loadedBytes: number;
  totalBytes: number;
  currentLabel: string;
  percent: number;
}

function assertSameOrigin(url: string): void {
  const resolved = new URL(url, globalThis.location?.origin ?? 'http://localhost');
  if (globalThis.location && resolved.origin !== globalThis.location.origin) {
    throw new Error(`Blocked non-self-origin OCR asset request: ${resolved.origin}`);
  }
}

export async function isOcrPackCached(): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(OCR_CACHE_NAME);
    const det = await cache.match('/vendor/models/paddleocr/PP-OCRv5_mobile_det.tar');
    const rec = await cache.match('/vendor/models/paddleocr/en_PP-OCRv5_mobile_rec.tar');
    const tess = await cache.match('/vendor/tesseract/lang/eng.traineddata');
    return Boolean(det && rec && tess);
  } catch {
    return false;
  }
}

async function fetchManifestHashes(): Promise<Record<string, { sha256: string; bytes: number }>> {
  try {
    const res = await fetch('/vendor/models/paddleocr/manifest.json');
    if (!res.ok) return {};
    return (await res.json()) as Record<string, { sha256: string; bytes: number }>;
  } catch {
    return {};
  }
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Downloads self-hosted OCR models & WASM assets ONCE from same-origin `/vendor/`,
 * verifies SHA-256 against manifest.json when present, and persists in Cache API for offline use.
 */
export async function downloadAndCacheOcrPack(
  onProgress?: (p: OcrPackProgress) => void,
): Promise<void> {
  const manifest = await fetchManifestHashes();
  const cache = typeof caches !== 'undefined' ? await caches.open(OCR_CACHE_NAME) : null;

  const totalBytes = OCR_CORE_ASSETS.reduce((s, a) => {
    const key = a.url.split('/').pop() ?? '';
    return s + (manifest[key]?.bytes ?? a.approxBytes);
  }, 0);
  let loadedBytes = 0;

  for (const asset of OCR_CORE_ASSETS) {
    assertSameOrigin(asset.url);
    const key = asset.url.split('/').pop() ?? '';
    const expected = manifest[key]?.sha256;

    if (cache) {
      const cached = await cache.match(asset.url);
      if (cached) {
        const size = manifest[key]?.bytes ?? asset.approxBytes;
        loadedBytes += size;
        onProgress?.({
          loadedBytes,
          totalBytes,
          currentLabel: `${asset.label} (cached)`,
          percent: Math.min(100, Math.round((loadedBytes / Math.max(totalBytes, 1)) * 100)),
        });
        continue;
      }
    }

    onProgress?.({
      loadedBytes,
      totalBytes,
      currentLabel: asset.label,
      percent: Math.min(99, Math.round((loadedBytes / Math.max(totalBytes, 1)) * 100)),
    });

    const res = await fetch(asset.url);
    if (!res.ok) {
      throw new Error(`Failed loading self-hosted asset ${asset.url} (HTTP ${res.status}).`);
    }
    const buf = await res.arrayBuffer();

    if (expected) {
      const actualSha = await computeSha256Hex(buf);
      if (actualSha !== expected) {
        throw new Error(`Integrity check failed for ${key} (expected ${expected.slice(0, 12)}…).`);
      }
    }

    if (cache) {
      const contentType = res.headers.get('Content-Type') ?? 'application/octet-stream';
      await cache.put(
        asset.url,
        new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
        }),
      );
    }

    loadedBytes += buf.byteLength;
    onProgress?.({
      loadedBytes,
      totalBytes,
      currentLabel: asset.label,
      percent: Math.min(100, Math.round((loadedBytes / Math.max(totalBytes, 1)) * 100)),
    });
  }
}

export async function clearOcrPackCache(): Promise<void> {
  if (typeof caches !== 'undefined') {
    await caches.delete(OCR_CACHE_NAME);
  }
}

/**
 * Same-origin Cache-first fetch wrapper injected into PaddleOCR.js so zero external requests can ever occur.
 */
export const sameOriginCachedFetch: typeof fetch = async (input, init) => {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  assertSameOrigin(urlStr);
  if (typeof caches !== 'undefined') {
    const cache = await caches.open(OCR_CACHE_NAME);
    const hit = await cache.match(urlStr);
    if (hit) return hit;
  }
  return fetch(input, init);
};
