# PaperLedger (Beta)

Browser-only, offline-capable Indian bank statement to Tally XML converter. Statement files, images, extracted text, narrations, amounts, balances, dates, account numbers, IFSC, UPI IDs, UTRs, names, filenames, and passwords **never leave the device**.

> **Beta Status:** All 10 bundled bank layouts and all 5 Tally export profiles are labeled **"Not yet verified with real files"** until real redacted statements and Tally exports are tested. MCS export is intentionally unbuilt pending specification and sample files.

## Key Capabilities
- **Local parsing & dual-engine OCR:** Digital PDFs (`pdfjs-dist`), spreadsheets (`xlsx`/`papaparse` inside a Web Worker), and scanned PDF/JPG/PNG/TIFF via self-hosted **PaddleOCR PP-OCRv5 ONNX** (`onnxruntime-web/wasm`) + **Tesseract.js** under strict CSP (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`).
- **Exact integer-paise validation:** 10 validation gates (`BAL_CHAIN`, `OPEN_CLOSE`, `SUMMARY_TOTALS` marked `notRun` when unprinted, `ONE_SIDE_AMOUNT`, `DATE_PERIOD`, `DATE_ORDER`, `PAGE_CONT`, `NO_DUPES`, `REF_CROSSCHECK`, `CONFIDENCE_OK`), conservative Section 6A self-healing, and hard export lock until verified or every flagged row is explicitly confirmed.
- **Tally XML & reconciliation:** Golden-tested profiles (`tallyprime_current`, `tallyprime_earlier`, `tally_erp9`, `tally_9`, `tally_legacy_72_81`), mandatory XML round-trip check before download, XLSX/CSV/JSON exports, per-company ledger rules, batch Contra pairing, and post-import Tally reconciliation.
- **Privacy & optional Beta diagnostics:** Session-only mode ON by default; optional AES-256-GCM + PBKDF2-SHA256 encrypted backups; optional opt-in sanitised diagnostic reports to same-origin `/api/report` (see [docs/diagnostic-report-schema.md](docs/diagnostic-report-schema.md)).

## Commands
```bash
npm install
npm run typecheck      # tsc --noEmit
npm run test           # Vitest unit + real Postgres (PGlite) suite
npm run build          # Copies vendor assets, builds dist/, archives & removes .js.map files
npm run test:e2e       # Playwright E2E suite (incl. live OCR & /admin axe audit)
```

## Documentation
- [Diagnostic report schema (v2 + 3 conditions)](docs/diagnostic-report-schema.md)
- [Neon & Vercel preview deployment guide](docs/deployment-neon-vercel.md)
- [Adding a bank template](docs/adding-a-bank-template.md)
- [Known limitations & verification status](docs/known-limitations.md)
- [Tally import checklist](docs/tally-import-checklist.md)
