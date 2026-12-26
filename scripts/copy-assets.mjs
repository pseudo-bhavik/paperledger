import fs from 'node:fs';
import path from 'node:path';

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function copyFile(src, dest) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return true;
}

// 1. PDF.js self-hosted assets
const pdfjsSrc = path.resolve('node_modules/pdfjs-dist');
const pdfjsOut = path.resolve('public/vendor/pdfjs');
if (fs.existsSync(pdfjsSrc)) {
  copyFile(path.join(pdfjsSrc, 'build', 'pdf.worker.min.mjs'), path.join(pdfjsOut, 'pdf.worker.min.mjs'));
  copyDir(path.join(pdfjsSrc, 'cmaps'), path.join(pdfjsOut, 'cmaps'));
  copyDir(path.join(pdfjsSrc, 'standard_fonts'), path.join(pdfjsOut, 'standard_fonts'));
  copyDir(path.join(pdfjsSrc, 'wasm'), path.join(pdfjsOut, 'wasm'));
  console.log('Copied PDF.js assets.');
}

// 2. ONNX Runtime Web WASM & MJS workers
const ortSrc = path.resolve('node_modules/onnxruntime-web/dist');
const ortOut = path.resolve('public/vendor/ort');
if (fs.existsSync(ortSrc)) {
  fs.mkdirSync(ortOut, { recursive: true });
  for (const f of fs.readdirSync(ortSrc)) {
    if (f.startsWith('ort-wasm') && (f.endsWith('.wasm') || f.endsWith('.mjs'))) {
      copyFile(path.join(ortSrc, f), path.join(ortOut, f));
    }
  }
  console.log('Copied ONNX Runtime Web WASM assets.');
}

// 3. Tesseract.js worker & core WASM binaries
const tessSrc = path.resolve('node_modules/tesseract.js/dist');
const tessCoreSrc = path.resolve('node_modules/tesseract.js-core');
const tessOut = path.resolve('public/vendor/tesseract');
if (fs.existsSync(tessSrc)) {
  copyFile(path.join(tessSrc, 'worker.min.js'), path.join(tessOut, 'worker.min.js'));
}
if (fs.existsSync(tessCoreSrc)) {
  const coreFiles = [
    'tesseract-core-lstm.js',
    'tesseract-core-lstm.wasm',
    'tesseract-core-lstm.wasm.js',
    'tesseract-core-simd-lstm.js',
    'tesseract-core-simd-lstm.wasm',
    'tesseract-core-simd-lstm.wasm.js',
    'tesseract-core-relaxedsimd-lstm.js',
    'tesseract-core-relaxedsimd-lstm.wasm',
    'tesseract-core-relaxedsimd-lstm.wasm.js',
  ];
  for (const f of coreFiles) {
    copyFile(path.join(tessCoreSrc, f), path.join(tessOut, 'core', f));
  }
  console.log('Copied Tesseract.js worker & core WASM assets.');
}

// 4. OpenCV.js
const cvSrc = path.resolve('node_modules/@techstark/opencv-js/dist/opencv.js');
if (copyFile(cvSrc, path.resolve('public/vendor/opencv/opencv.js'))) {
  console.log('Copied OpenCV.js asset.');
}
