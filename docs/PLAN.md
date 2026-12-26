# PaperLedger Beta — Updated Implementation Plan

This plan incorporates all approved overrides from 2026-12-26 (see [Antigravity Bank to Tally Prompt.md](../Antigravity%20Bank%20to%20Tally%20Prompt.md)).

## Key Decisions Locked In
- **Brand & status:** Serif "PaperLedger" wordmark, visible **"Beta"** badge, every bank layout & Tally profile labeled **"Not yet verified with real files"**.
- **Privacy defaults:** Session-only mode **ON by default** for statement rows and rendered page images. Passwords strictly memory-only. Backups support optional **Web Crypto** (AES-GCM + PBKDF2) passphrase encryption.
- **Dates:** Use `dd/mm` when file or statement period confirms it; otherwise flag and ask once per file.
- **Hosting & CSP:** Vercel (default domain) + Netlify `_headers`. `script-src 'self' 'wasm-unsafe-eval'`; avoid `blob:` workers unless unavoidable (and document why).
- **No samples yet:** Build & test with synthetic digital statements and synthetic degraded scans. Do **not** build MCS until spec/sample arrives.
- **Beta diagnostic reports:** Local detailed report generated on-device after every conversion. Remote sanitised reports via same-origin `/api/report` + Neon Postgres built **only after** [diagnostic-report-schema.md](./diagnostic-report-schema.md) is approved.

## Phases
1. **Shell, Design System, CSP, Offline PWA & Local Diagnostics UI** (current phase)
   - Paper design system, self-hosted OFL fonts, responsive shell, WCAG AA contrast, keyboard navigation
   - Pages: Home, Converter (upload shell with clear Phase 2/4 status — zero fake actions), Supported Banks, Ledger Rules, Guides, Privacy (accurately documenting opt-in sanitised reports)
   - Dexie schema, client profiles, session-only default toggle, Web Crypto encrypted backup/restore, "Delete all my data"
   - Diagnostic consent preferences (unticked by default, withdrawable any time, drops offline queue), on-device detailed report viewer/downloader
   - `vercel.json` + `public/_headers` (COOP, COEP, CSP, `nosniff`, `no-referrer`), `vite-plugin-pwa` lightweight shell precache
   - Tests: unit (crypto backup, redaction/consent queue, storage wipe), Playwright (COOP/COEP `crossOriginIsolated`, CSP violations = 0, external requests = 0, offline reload, WCAG/contrast, responsive)
2. **Digital PDF, Excel/CSV Extraction, Review Table & Validation Gates**
   - Multi-file drag-drop queue, in-memory PDF password prompt, `pdfjs-dist` self-hosted extraction + garble heuristic
   - SheetJS (vendored `0.20.3` Apache-2.0 tarball) & Papa Parse workers
   - Integer-paise money, date ambiguity (once-per-file prompt), UTR/IFSC/UPI/cheque cross-check
   - 10 starter JSON bank templates (all labeled unverified with real files) + generic auto-detector + Any-bank solver + manual column mapper
   - Split-pane Review screen (TanStack Table + Virtual + page highlight overlay), full editing/undo/redo/shortcuts, focused review queue, live validation gates + forward/backward solver + audit trail
   - Synthetic digital generator + seeded-fault tests + `fast-check` property/fuzz tests + marker-leak Playwright tests
3. **Tally XML & Multi-Format Export**
   - Custom TS generator verified against `help.tallysolutions.com`; TallyPrime / ERP 9 / Tally 9 / legacy 7.2–8.1 profiles (all labeled "Not yet verified with real files")
   - Pre-flight check, 3-voucher test files, XML round-trip verifier, export history duplicate warning, post-export Tally feedback UI (no free text)
   - Excel, CSV (with formula-injection guard), JSON, Reconciliation Report; MCS omitted until spec provided
   - Golden-file + `fast-check` + mutated-XML block tests
4. **OCR for Scans & Dual-Read Verification**
   - Self-hosted lazy-downloaded OCR asset pack (OpenCV.js, `onnxruntime-web`, PaddleOCR PP-OCRv5 `det` + `en` `rec`, Tesseract.js, `utif2`)
   - Scan quality gate, preprocessing, table/column detection, on-demand 450 DPI crop multi-pass dual-read, conservative self-healing solver
   - Synthetic degraded-scan generator (including 100+ page scans) + accuracy benchmark + zero-false-verified / zero-false-fix release blockers
5. **Ledger Rules, Profiles, Batch Queue & Post-Import Reconciliation**
   - Per-company rules engine (keyword/regex with ReDoS guard/amount/direction + mode hints + learning + JSON import/export), Suspense counter, Contra pairing
   - Multi-file batch queue, post-import Tally bank ledger reconciliation
   - `/api/report` Vercel function + Neon Postgres + 90-day purge + user delete-by-ID + password-protected admin view (once schema is approved; can also ship right after approval)
6. **Guides, Polish, Performance, Security Review & Final Verification**
   - Complete Guides, Supported Banks, Privacy audit, README, `docs/adding-a-bank-template.md`, `docs/tally-import-checklist.md`, `docs/known-limitations.md`
   - Full benchmark, offline & marker-leak audit, security review, single-thread WASM memory test, honest release report
