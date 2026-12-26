import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const OUT_PADDLE = path.resolve('public/vendor/models/paddleocr');
const OUT_TESS = path.resolve('public/vendor/tesseract/lang');
fs.mkdirSync(OUT_PADDLE, { recursive: true });
fs.mkdirSync(OUT_TESS, { recursive: true });

const DOWNLOADS = [
  {
    name: 'PP-OCRv5_mobile_det.tar',
    urls: [
      'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv5_mobile_det_onnx_infer.tar',
    ],
    dest: path.join(OUT_PADDLE, 'PP-OCRv5_mobile_det.tar'),
  },
  {
    name: 'en_PP-OCRv5_mobile_rec.tar',
    urls: [
      'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/en_PP-OCRv5_mobile_rec_onnx_infer.tar',
      'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv5_mobile_rec_onnx_infer.tar',
    ],
    dest: path.join(OUT_PADDLE, 'en_PP-OCRv5_mobile_rec.tar'),
  },
  {
    name: 'eng.traineddata',
    urls: [
      'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata',
    ],
    dest: path.join(OUT_TESS, 'eng.traineddata'),
  },
];

const manifest = {};

for (const item of DOWNLOADS) {
  let ok = false;
  for (const url of item.urls) {
    console.log(`Fetching ${item.name} from ${url} ...`);
    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.warn(`  HTTP ${res.status} for ${url}`);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(item.dest, buf);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      manifest[item.name] = {
        path: '/' + path.relative(path.resolve('public'), item.dest).replaceAll('\\', '/'),
        bytes: buf.length,
        sha256,
        source: url,
      };
      console.log(`  OK: ${(buf.length / 1024 / 1024).toFixed(2)} MiB  sha256=${sha256}`);
      ok = true;
      break;
    } catch (err) {
      console.warn(`  Error for ${url}:`, err.message);
    }
  }
  if (!ok) {
    throw new Error(`Failed to fetch ${item.name} from all candidate URLs.`);
  }
}

fs.writeFileSync(
  path.join(OUT_PADDLE, 'manifest.json'),
  JSON.stringify(manifest, null, 2),
  'utf8',
);
console.log('Wrote OCR model manifest.json');
