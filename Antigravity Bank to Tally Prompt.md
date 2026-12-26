# BUILD BRIEF: Browser-only Bank Statement to Tally Converter (PaperLedger — Beta)

> **Approved Overrides & Addendum (2026-12-26):** Where anything below conflicts with the original brief, these decisions win:
> - **Brand & status:** Serif **"PaperLedger"** wordmark; label the app **"Beta"**; label every bank layout and Tally export profile **"Not yet verified with real files"** until tested against real statements/imports.
> - **Session-only mode:** **ON by default** for statement rows and rendered page images (never persisted to IndexedDB unless the user explicitly turns session-only off). Passwords remain memory-only always.
> - **Dates:** Use `dd/mm` when the file or statement period confirms it; otherwise flag the file and ask the user **once per file**.
> - **Backup:** Optional passphrase encryption using **Web Crypto** (AES-GCM + PBKDF2).
> - **Hosting:** Vercel, default domain for now (plus Netlify `_headers` equivalent).
> - **Libraries & CSP:** Use the newest stable, mutually compatible versions and pin exact versions (no `^`/`~`). `'wasm-unsafe-eval'` is approved. Add `blob:` workers only if unavoidable and document why.
> - **No real samples yet:** Build and test with synthetic statements (including degraded scans). Do **not** build MCS until a specification and sample file are provided.
> - **Beta diagnostic reports:** Explicit, sole exception to "no backend, no analytics" — see **Section 2A** below. Statement files and their contents still never leave the device.

## 1. Role and mission
You are a senior front-end engineer, document-AI engineer and Indian accounting (Tally) specialist. Build a production-ready website that converts bank statements (digital PDF, scanned PDF, photo, Excel, CSV) into Tally import files. All processing happens on the user's device.

Start by producing an implementation plan and task list. Then build phase by phase (section 11). Do not mark a phase done until its tests pass and you have checked it in the browser.

## 2. Non-negotiable rules
1. **Nothing sensitive leaves the device (one narrow opt-in exception: Section 2A).** No statement uploads, cloud OCR, LLM API, third-party analytics, third-party error tracking, external fonts or CDN scripts. Self-host all code, fonts, WASM and OCR models. Set a Content-Security-Policy with `default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'` (add `blob:` to `worker-src` only if unavoidable and documented). Install as a PWA that works fully offline after first load. The sole backend endpoint permitted is the same-origin `/api/report` for opt-in sanitised beta diagnostic reports (Section 2A).
2. **No unverified data is exported.** The goal is a negligible error rate, achieved by layers that check each other (sections 4, 6 and 6A): export stays locked until every check in section 6 passes or the user has explicitly confirmed each flagged item against the source image.
3. **Never guess or silently fix.** Never invent or drop a value. An amount or date may be corrected only under the self-healing rules in section 6A, and every correction is logged, highlighted and reversible.
4. **Money is stored as integer paise**, never floating point.
5. **No fake features, mock data in production paths, placeholder buttons or unverifiable claims** (such as "100% accurate") in the UI.

## 2A. Beta diagnostic reports (approved exception)
Statement files and their contents **still never leave the device**.

- **Local detailed report (always generated, on-device only):** After every conversion (success, failure, or cancel), create a detailed report the user can view and download locally. It may contain full local detail (still never containing passwords).
- **Remote sanitised report (strictly opt-in via same-origin `/api/report`):**
  - Ask clearly before the first conversion; consent checkbox is **unticked by default**; allow withdrawal at any time; app remains fully usable without consent.
  - **Allowed fields only:**
    - Random report ID, app version, parser version, browser, OS, device memory class
    - Input type, page count, file size band, digital or scanned, scan quality scores
    - Detected bank name and template ID
    - Row count, gates passed/failed, error codes, rows flagged / auto-healed / edited
    - OCR engine disagreement counts, confidence bands, single-character confusion pairs as totals
    - Stage timings, memory failures, export profile, XML round-trip result
    - Sanitised stack traces from our own code, **without error message text**
  - **Never send:** files, images, extracted text, narration, amounts, balances, dates, account numbers, IFSC, UPI IDs, UTRs, names, company or ledger names, file names, or passwords.
- **Second, separate opt-in per report (layout bugs):** Masked layout skeleton containing column positions, known header words, and token shapes (every digit → `9`, every other letter → `A`). Show the exact payload to the user before sending.
- **Post-export Tally feedback:** Ask "Did it import into Tally?" Collect Tally version, yes/no, and a chosen error category — **no free text**.
- **Endpoint & storage rules (build only after schema & sample payload are approved):**
  - Single same-origin Vercel function: `/api/report` (so `connect-src` stays `'self'`).
  - Postgres database (e.g., Neon via Vercel Marketplace); credentials stay server-side only.
  - Strict schema rejecting unknown fields, payload size limit, rate limit, **no IP addresses stored** in the database.
  - Auto-delete reports after 90 days. Allow users to delete their report by report ID.
  - Password-protected admin page grouping failures by bank, version, and error code.
  - Queue reports while offline; **drop the queue immediately if consent is withdrawn**.
  - Update the Privacy page and all "nothing leaves your device" wording accurately.
- **Privacy leak tests:**
  - Seed unique marker values into synthetic names, amounts, and narration; run every flow; fail the build if any marker appears in any outgoing request.
  - With consent off, assert zero report requests are made.

## 3. Tech stack and hosting
Use this stack. Do not add any server-based tool, API route, serverless function or hosted database other than `/api/report` and its Postgres store (Section 2A).

| Job | Tool |
|---|---|
| App | React, TypeScript (strict), Vite (static build) |
| Styling | Tailwind CSS, self-hosted fonts |
| PDF reading, rendering, passwords | PDF.js |
| Main OCR | PaddleOCR.js (`@paddleocr/paddleocr-js`) on ONNX Runtime Web |
| Second OCR reader | Tesseract.js |
| Image cleanup | OpenCV.js |
| TIFF input | UTIF |
| Speed | Web Workers, WebAssembly, WebGPU with WASM fallback |
| Excel and CSV | SheetJS, Papa Parse |
| Large review table | TanStack Table and TanStack Virtual |
| Local storage | IndexedDB through Dexie |
| Offline use | Service worker (vite-plugin-pwa) |
| Tally XML | Custom TypeScript generator |
| Testing | Vitest, Playwright, fast-check |

Check each library's current documentation, version and licence before installing it.

**Keeping data on the device**
- The server only delivers app code and OCR models. Statements are read and processed in browser memory.
- Self-host every asset, including OCR models, language data, WASM and worker files. Override library defaults that load from a CDN.
- A strict Content-Security-Policy blocks network requests to other origins. No analytics, cloud APIs or CDN scripts.

**Performance**
- Download OCR models once, show progress and cache them for offline use.
- Process long scanned files a few pages at a time, show progress, allow cancel and release memory after each page.
- Work on weak computers too: fall back to single-threaded WASM.

**Deployment: Vercel**
- Deploy the static build to Vercel. Add `vercel.json` headers for all paths: `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, the Content-Security-Policy, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- After deploying, confirm that `self.crossOriginIsolated` is `true` and that OCR runs under the CSP.
- Keep Vercel Analytics, Speed Insights and the preview toolbar off.
- Also provide an equivalent Netlify `_headers` file so the host can be changed without code changes.

## 4. Extraction pipeline
1. Inputs: one or many PDF, JPG, PNG, TIFF, XLSX, XLS, CSV files. Drag and drop, batch queue, password prompt (password held in memory only).
2. Decide **per page**: if a usable text layer exists, read it with coordinates; do not OCR it. If the text layer is garbled or missing, OCR the page.
3. Preprocess scans: render at 300 DPI or more, detect rotation, deskew, denoise, adaptive threshold, remove table lines, handle stamps and shadows.
4. Detect table regions and columns using ruling lines and text positions. Handle borderless tables, multi-line narration, rows split across pages, repeated headers, footers, brought-forward lines and newest-first order.
5. Read numeric and date cells twice (both engines, on the cell crop). Any disagreement is flagged.
6. Detect bank, account number (masked), IFSC, period, opening balance, closing balance and printed totals.
7. Parse Indian number grouping, Dr/Cr suffixes, negative and overdraft balances, and dd/mm/yy, dd-MMM-yyyy and similar dates. Flag ambiguous dates.
8. Bank templates are data files (JSON), not code. Provide a generic auto-detector plus a manual column-mapping screen that can be saved as a template. Start with SBI, HDFC, ICICI, Axis, Kotak, Bank of Baroda, PNB, Canara, Union and IDFC First. List a bank as supported only after it passes tests.
9. **Any-bank engine (for the long tail of Indian banks):** when no template matches, try candidate column assignments (date, narration, debit, credit, balance, or a single amount with Dr/Cr) and both row orders. Accept a layout only if it satisfies the balance equation across the statement and only one layout does. Otherwise open manual mapping. Save the confirmed layout as a new template.
10. **Multi-pass OCR:** read each numeric and date cell from several variants (300 and 450 DPI, grayscale, two threshold methods, contrast-enhanced) with both engines. Apply per-column character whitelists and handle known confusions (0/O/8, 1/7/I, 5/S, 6/8, comma/point, lost minus or Dr/Cr). Keep all candidates with confidence scores.
11. **Scan quality gate:** score blur, resolution, skew, cropping and shadow per page before reading. Tell the user which page to rescan and why.

## 5. Review screen (the heart of the product)
- Split view: source page on the left, editable table on the right. Selecting a row highlights its exact region on the page.
- Columns: date, value date, narration, reference/UTR/cheque no., debit, credit, balance, voucher type, ledger, status.
- Colour and icon for verified, needs review, failed. "Jump to next issue" button.
- Add, edit, delete, duplicate, split, merge, reorder, flag, swap debit/credit, bulk select, search, filter, find and replace, undo/redo, keyboard shortcuts.
- Checks re-run on every edit.

## 6. Validation gates
- Every row: previous balance + credit − debit = balance, to the paisa.
- Opening balance + total credits − total debits = closing balance.
- Totals and transaction counts match the statement's printed summary where present.
- Exactly one of debit or credit per row.
- Dates fall inside the statement period and follow statement order.
- Page numbers are continuous; warn about missing pages and gaps between files.
- Duplicate and overlapping-statement detection.
- Low-confidence or engine-disagreement cells.

The balance chain cannot catch a wrong date, narration or reference. Flag low-confidence values in those fields too. If a statement has no balance column or no opening/closing figure, say that it cannot be auto-verified and require row-by-row confirmation.

## 6A. Error-reduction logic
- **Agreement rule:** a numeric or date value is auto-verified only when independent evidence agrees: matching engine readings (or a digital text layer) and a passing balance chain.
- **Forward and backward solving:** run the balance chain from the opening balance down and from the closing balance up, to locate the exact broken row.
- **Self-healing:** when a row fails, search the OCR candidates for that row and its neighbours. Apply a fix automatically only if exactly one combination satisfies all checks, it uses values an engine actually read, and each changed value has a second reading. Otherwise ask the user, showing ranked candidates and the cropped image.
- **Missing and extra rows:** compare detected table lines, date anchors and text baselines with the parsed row count. On a balance gap, re-scan that region at higher resolution.
- **Compensating errors:** also check column totals, debit and credit counts, page carry-forward balances and printed summaries.
- **Dates:** check order, statement period, day/month ambiguity across the whole file and financial year boundaries.
- **References and narration:** validate UTR, IFSC, UPI ID and cheque number patterns, dual-read them, and cross-check the UPI/NEFT reference inside the narration against the reference column.
- **Focused review:** show all unresolved cells in one queue, with image crop, candidates and keyboard entry, so checking takes little time.
- **XML round trip:** parse the generated file back and compare every voucher, date, amount, sign and ledger, plus control totals, with the verified table. Block download on any difference.
- **Post-import check:** let the user upload the bank ledger exported from Tally after import. Reconcile it with the statement and list missing, duplicate or altered entries.
- **Audit trail:** for every value, keep its source page, region, readings, checks passed and edits. Include this in the reconciliation report.

## 7. Ledger mapping
- Import the user's existing ledger list from a Tally masters XML, Excel or CSV, so names match exactly.
- Rules by keyword, regex, amount and direction; learned from corrections; saved locally per company; export and import as JSON.
- Recognise UPI, NEFT, RTGS, IMPS, NACH, ECS, ATM, cheque, bank charges, interest, GST, TDS, salary, rent and EMI. Payment method is a hint; the counterparty decides the ledger.
- Unmatched rows go to "Suspense" and are counted visibly before export.
- Voucher types: Payment, Receipt, Contra (cash and own-account transfers), Journal. Detect both sides of an own-account transfer so it is not posted twice.

## 8. Tally export
Outputs:
- Tally XML: vouchers only; ledger masters only; masters plus vouchers (with import order explained, or as two files).
- Excel (.xlsx), CSV, JSON, and a reconciliation report.
- MCS: do not guess or build this format until a sample file and its specification are provided, then build it as an exporter and test it against the sample.

Options: company name, bank ledger name, date range, voucher type override, voucher numbering (auto or manual), narration template, include UTR/cheque number, group under Bank Accounts / Sundry Debtors / Sundry Creditors / expense groups, one file or split by month or size, UTF-8 or UTF-16 LE.

XML rules:
- Use the `ENVELOPE > HEADER > BODY > IMPORTDATA` import structure, `REPORTNAME` of `Vouchers` or `All Masters`.
- Dates as YYYYMMDD. Escape all XML characters and strip invalid control characters.
- Debit entry: `ISDEEMEDPOSITIVE=Yes`, negative `AMOUNT`. Credit entry: `ISDEEMEDPOSITIVE=No`, positive `AMOUNT`. Each voucher nets to zero.
- Payment: debit counter-ledger, credit bank. Receipt: debit bank, credit counter-ledger. Contra: debit the receiving cash/bank ledger, credit the paying one.
- Verify tags against help.tallysolutions.com before writing the generator.
- Warn that importing the same file twice can duplicate vouchers.

Compatibility target: every Tally version that can import the data.
- Export profiles: TallyPrime (current and earlier releases), Tally.ERP 9, Tally 9, and legacy (7.2 / 8.1). Research each profile's import requirements separately.
- The default profile uses only core voucher and ledger tags. Legacy profiles restrict characters and encoding as each version requires.
- Pre-flight check: compare every ledger name with the uploaded masters, and check dates against the company period, before download.
- Produce a 3-voucher test file per profile so the user can try it in a dummy company before the full import. Always offer Excel and CSV as a fallback.
- Give each voucher a stable ID and keep a local export history to warn about re-imports.
- Show a compatibility table in the app, marking every profile **"Not yet verified with real files"** until updated from real import results.
- After export, ask **"Did it import into Tally?"** (only sent if consent is on): Tally version, yes/no, and a chosen error category — no free text.

## 9. Product features and pages
Reference for feature scope only (do not copy its design, text, logo or code): https://filekey.in/bank-statement
- Home: "Beta" badge, serif "PaperLedger" wordmark, headline, upload box, how it works (Upload, Unlock and read, Review and classify, Export and import), accurate privacy explanation (statements stay on device; optional sanitised beta reports under Section 2A), FAQ.
- Converter, Supported banks (every layout labeled "Not yet verified with real files" until tested with real samples), Ledger rules, Guides (TallyPrime and ERP 9 import steps, common errors), Privacy (accurate description of session-only default, local detailed report, optional sanitised `/api/report`, separate per-report layout skeleton opt-in, 90-day retention, delete by report ID, consent withdrawal dropping offline queue).
- Multiple client profiles stored locally, session-only mode ON by default for statement rows and images, backup/restore with optional Web Crypto passphrase encryption, and "delete all my data".
- On-device detailed diagnostic report after every conversion (view/download locally), plus optional separate consent for sanitised `/api/report` (Section 2A) and password-protected admin view (built after schema approval).
- No login, no WhatsApp integration, no GSTR-1 module.

## 10. Design: clean, minimal, paper
Warm off-white background (#FAF7F0), ink text (#22201C), hairline rules (#DDD6C8), one accent (ledger green #2F5D50), red only for errors. Serif headings, readable sans body, tabular figures for amounts, all self-hosted. Subtle paper texture, ledger-ruled tables, generous space, almost no shadows or gradients. Responsive; WCAG AA contrast; keyboard accessible.

## 11. Phases
1. Shell, design system, CSP, offline support.
2. Digital PDF and Excel/CSV extraction, review table, balance checks.
3. Tally XML export with golden-file tests.
4. OCR for scans, dual-read verification.
5. Ledger rules, profiles, batch processing.
6. Guides, polish, performance, security review.

## 12. Testing and acceptance
- Generate synthetic statements with known ground truth, in digital and degraded-scan versions (skew, blur, low DPI, stamps, rotation), including 100+ page files.
- Unit tests for parsing, validation and XML; end-to-end browser tests.
- Publish measured accuracy per bank and scan quality. Target: zero wrong values that pass as "verified" on the test set. Any such case is a release blocker.
- Network & privacy leak tests: convert a file while offline, and confirm in the network log that no request carries file data or goes to another origin. Seed unique marker values into synthetic names, amounts, and narration, run every flow, and fail the build if any marker appears in any outgoing request. With diagnostic consent off, assert zero report requests are made.
- Seeded faults (missing row, changed digit, swapped debit/credit, missing page, two compensating errors) must all block export or be healed correctly.
- Property-based and fuzz tests for the parser and XML generator. Test self-healing for false fixes: any wrong automatic fix is a release blocker.
- After each OCR or parser change, rerun the full accuracy benchmark and reject regressions.
- Tally import test: give me a step-by-step checklist. I will import the files into my Tally versions and report the results. Note that Tally's Educational mode restricts voucher dates.

## 13. Deliverables
Working app, source code, tests, README with build and hosting steps (including security headers), a guide to adding a bank template, and a list of known limitations. Report honestly anything not built or not verified.
