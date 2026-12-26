# Known Limitations & Honest Verification Status

> **Beta Status:** PaperLedger remains labeled **Beta** everywhere in the UI. All 10 bundled bank layouts and all 5 Tally export profiles remain labeled **"Not yet verified with real files"**.

## Synthetic-Only & Benchmark Scope Limitations
- **All results are synthetic only:** Every PDF, image, CSV, XLSX, encrypted PDF, and 100-page scanned statement tested so far is synthetically generated. No real bank statement scans or real Tally XML imports have been verified yet.
- **Narration and reference accuracy were NOT measured in the benchmark:** The held-out v3 benchmark scored only the four critical financial fields (`date`, `debit`, `credit`, `balance`). Transaction **narration** and **reference/UTR** OCR accuracy have **not** been benchmarked quantitatively (and dense `RRN...` reference strings caused higher flagged rates of `22.5%` / `25.0%` on 6-column suites).
- **Real bank & Tally files unverified:** Bank templates (`sbi_v1`, `hdfc_v1`, `icici_v1`, `axis_v1`, `kotak_v1`, `bob_v1`, `pnb_v1`, `canara_v1`, `union_v1`, `idfc_first_v1`) and all 5 Tally XML profiles (`tallyprime_current`, `tallyprime_earlier`, `tally_erp9`, `tally_9`, `tally_legacy_72_81`) are unverified against real bank/Tally exports.
- **Held-out v3 synthetic benchmark summary (un-tuned):** `3,544` critical cells across 39 pages (`federal`, `idfc`, `indusind`, `yes`, `axis` skew `-4.9°..+4.95°`, `sbi`, `hdfc`): **`3,184` auto-verified (`89.8%`)**, **`360` flagged (`10.2%`)**, **`0` wrong verified**, **`0` wrong auto-fixes**, **`0` missed**, **`0` invented**. *(Prior v2 set — now dev data — originally failed positional scoring with `wrongVerified=1,622`, `invented=110`, `missed=24`; position-aligned re-score showed `0` wrong verified across `date`/`debit`/`credit`/`balance`.)*

## Scale, Performance & Memory
- **Realistic 100-page scanned PDF (`24` txns/page = `2,400` txns, `14.47 MB`):** Completed in **`714.9 s` (~11 min 55 s, `7.15 s/page`)**, parsing **`2,400 / 2,400` rows**, **`2,144` auto-verified (`89.3%`)**, **`0` balance breaks**, `exportLocked: true` (256 rows awaiting confirmation), `0` page/CSP errors.
- **Whole browser process peak memory (all 4 Chromium processes — main, renderer, utility, workers/WASM via OS `Get-Process`):** Working Set **`841.5 MB`** (baseline `268.5 MB`), Private Bytes **`751.9 MB`** (baseline `115.0 MB`), main-thread JS heap **`15.8 MB`**. Low-memory mobile devices (`<=2 GB` RAM) may struggle with very long 100-page scanned PDFs.
- **Single-page rotation clipping:** Extremely skewed scans whose page edges/headers were already cropped off during scanning cannot be recovered by deskewing; they safely lock export for review.

## Other Limitations
- **MCS export:** Not built yet. Waiting for an official specification and redacted sample file.
- **Live cloud deployment pending:** `api/report.ts` and `api/admin.ts` have been tested against genuine Postgres compiled to WASM (**PGlite**), not yet deployed to a live Vercel Preview + Neon Postgres instance (`vercel` CLI is not installed in this build environment).
- **Non-Latin OCR:** Bundled PP-OCRv5 English (`₹` included) + Tesseract `eng` do not OCR Devanagari, Tamil, Gujarati, or other regional-script narrations yet.
- **ReDoS filter:** `validateSafeRegex` rejects nested quantifiers and backreferences and caps pattern length (160 chars) and target text (500 chars) rather than using a linear-time RE2 engine.
- **Source maps:** `vite build` runs with `sourcemap: 'hidden'`; `scripts/archive-sourcemaps.mjs` archives `.js.map` files privately to `.private-sourcemaps/<releaseId>/` and deletes them from `dist/`, failing the build if any remain.
- **Hosting & backups privacy note:** Vercel sees network-layer IP addresses and may transiently log them (our database stores zero IP addresses). Automated Neon/Postgres backups may retain deleted or expired rows for a limited rotation window.
