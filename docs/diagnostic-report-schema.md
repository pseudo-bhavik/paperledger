# PaperLedger Beta — `/api/report` Schema Specification (v2 Draft for Approval)

> **Status:** Approved (v2 + 3 conditions implemented on 2026-12-26).

## Approval Conditions Built In

1. **Exact send timing & monotonic `revision`:**
   - `conversion_report` is sent at:
     - **Revision 1** (`trigger: "conversion_complete" | "conversion_failed" | "conversion_cancelled"`) immediately after extraction/OCR finishes, fails, or cancels.
     - **Revision 2+** (`trigger: "export"`) immediately after export.
     - **Revision 2+** (`trigger: "session_end"`) when closing the review screen, hiding the tab (`visibilitychange === 'hidden'`), or closing the tab (`pagehide`) using `fetch('/api/report', { keepalive: true })` if any edit, reverted auto-heal, or confirmation happened since the previous revision.
   - Server upsert enforces `WHERE EXCLUDED.revision > diagnostic_reports.revision` so **late retries of an older revision never overwrite newer data** (same rule for `tally_feedback`).
2. **Priority-0 includes `autoHealsReverted`:**
   - Table includes column **`auto_heals_reverted_total INTEGER NOT NULL DEFAULT 0`**, indexed alongside `verified_edited_total`.
   - `/admin` Section 1 pins **both** `verifiedEditedByUser > 0` AND `autoHealsReverted > 0` at the top with dedicated columns.
3. **Complete gate partitioning (`notRun`) & `CONFIDENCE_OK` confirmation:**
   - `validation.initialGatesNotRun` and `validation.finalGatesNotRun` explicitly list gates that had no inputs to run (e.g. `SUMMARY_TOTALS` when no printed summary totals appear). Zod `.superRefine` guarantees `finalGatesPassed`, `finalGatesFailed`, and `finalGatesNotRun` are disjoint and cover all 10 gates.
   - Export stays **locked** while `CONFIDENCE_OK` is failing unless the user explicitly confirms **every** flagged/low-confidence row (`allFlaggedConfirmed: true`, `flaggedRowsConfirmed === flaggedRowsTotal`).

## Core Privacy, Retention & Endpoint Security Contract

1. **Same-origin only:** Single Vercel serverless function at `/api/report` (`connect-src 'self'` unchanged).
2. **Idempotent storage & single-table alignment:** Primary key is **`(report_id, kind)`** on a single table **`diagnostic_reports`**:
   - `conversion_report` and `layout_skeleton`: `ON CONFLICT (report_id, kind) DO NOTHING` (safe idempotent retry).
   - `tally_feedback`: `ON CONFLICT (report_id, kind) DO UPDATE` (newer feedback replaces older for the same report).
3. **Deletion via request body (never URL):** `DELETE /api/report` accepts JSON body `{ "reportId": "<uuid>" }` so the report ID never appears in HTTP access logs or query strings.
4. **Daily scheduled purge:** Vercel Cron calls `GET /api/report` daily with `Authorization: Bearer $CRON_SECRET` (checked via `timingSafeEqual`), executing `DELETE FROM diagnostic_reports WHERE expires_at < NOW()`. Opportunistic purge also runs optionally at most once/hour on writes.
5. **Endpoint protections (beyond weak in-memory limits):**
   - **Strict `Origin` check:** `POST` and `DELETE` reject any request whose `Origin` header is missing or does not exactly match the configured deployment origin.
   - **Postgres-backed daily cap:** Atomic check against a daily row cap (e.g. `5,000` reports/day across `diagnostic_reports`), immune to serverless cold starts.
   - **Postgres-backed rate limits (`rate_limits` table, zero IP stored):**
     - Submission/deletion throttling uses a daily-rotated random-salted HMAC bucket key purged after 24 hours.
     - **Admin login (`/admin`)** enforces Postgres-backed attempt tracking & lockout (e.g. max 5 failed attempts per 15 min, then exponential lockout), immune to cold starts.
6. **Consent versioning & accurate disclosures:**
   - Every payload carries `consentVersion` (e.g. `"2026-12-26.v1"`).
   - Privacy page discloses honestly that:
     - The host (**Vercel**) can see IP addresses at the network layer and may log them transiently (we never store IP addresses in our database).
     - Automated **Postgres backups / PITR snapshots** may retain deleted or expired rows for a limited rotation window after deletion.
7. **Strict allowlist validation:** Both client and server validate via `z.strictObject` rejecting unknown keys, enforcing hard byte caps (`<= 16 KB` conversion report, `<= 8 KB` layout skeleton, `<= 1 KB` tally feedback).
8. **Minified stack trace source-mapping:**
   - Vite builds with `sourcemap: 'hidden'` — `.map` files are **never deployed publicly** and are archived privately per `releaseId` / `buildCommit`.
   - Stack frames record `{ fn, chunk, line, col }` so minified locations can be mapped back to exact TypeScript source lines offline without leaking source code or error message text.

---

## 1. Conversion Report (`POST /api/report`, `kind: "conversion_report"`)

### Key Changes vs v1
- Added `consentVersion` (required literal `"2026-12-26.v1"`).
- Added `releaseId` (short build hash/tag for offline hidden-sourcemap lookup).
- Split validation state into **`initialState`** (right after extraction/OCR, before healing/edits) and **`finalState`** (right before export/close) — eliminates the `BAL_CHAIN` passed vs `BAL_MISMATCH` contradiction!
- Added **`failedRowCountsByGate`** (exact integer count of failed rows per gate code).
- Added **`fieldFeedback`** by field (`date`, `debit`, `credit`, `balance`, `reference`, `narration`) for:
  - **`verifiedEditedByUser`** (**PRIORITY-0 RELEASE-BLOCKER FAILURE** — shown **FIRST** on `/admin`!)
  - `autoHealsReverted`
  - `flaggedConfirmedUnchanged`
- Expanded **`detectedBankId`** to 60+ fixed Indian bank IDs (scheduled commercial, SFBs, payments banks, foreign banks, plus `other_coop`, `other_rrb`, `unknown`).

### Example Payload (`conversion_report`)

```json
{
  "schemaVersion": 2,
  "consentVersion": "2026-12-26.v1",
  "kind": "conversion_report",
  "reportId": "5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08",
  "appVersion": "0.1.0-beta.1",
  "parserVersion": "0.1.0",
  "releaseId": "build-20261226-a1b2c3",
  "outcome": "success",
  "environment": {
    "browser": "chromium",
    "browserMajor": 141,
    "os": "windows",
    "memoryClass": "8GB"
  },
  "input": {
    "type": "pdf",
    "pageCount": 4,
    "sizeBand": "100KB-1MB",
    "mode": "scanned",
    "passwordProtected": false,
    "scanQuality": {
      "minScore": 64,
      "medianScore": 81,
      "maxScore": 89,
      "warningCounts": {
        "blur": 1,
        "lowDpi": 0,
        "skew": 1,
        "cropped": 0,
        "shadow": 0
      }
    }
  },
  "bank": {
    "detectedBankId": "hdfc",
    "templateId": "hdfc_v1"
  },
  "extraction": {
    "rowCount": 142,
    "rowsFlagged": 3,
    "rowsAutoHealed": 1,
    "rowsEdited": 2
  },
  "validation": {
    "initialGatesFailed": ["BAL_CHAIN", "CONFIDENCE_OK"],
    "finalGatesPassed": [
      "BAL_CHAIN",
      "OPEN_CLOSE",
      "ONE_SIDE_AMOUNT",
      "DATE_PERIOD",
      "DATE_ORDER",
      "PAGE_CONT",
      "NO_DUPES",
      "REF_CROSSCHECK"
    ],
    "finalGatesFailed": ["CONFIDENCE_OK"],
    "failedRowCountsByGate": {
      "BAL_CHAIN": 0,
      "OPEN_CLOSE": 0,
      "SUMMARY_TOTALS": 0,
      "ONE_SIDE_AMOUNT": 0,
      "DATE_PERIOD": 0,
      "DATE_ORDER": 0,
      "PAGE_CONT": 0,
      "NO_DUPES": 0,
      "CONFIDENCE_OK": 2,
      "REF_CROSSCHECK": 0
    }
  },
  "initialErrorCodes": ["BAL_MISMATCH", "OCR_DISAGREEMENT"],
  "finalErrorCodes": ["OCR_DISAGREEMENT"],
  "fieldFeedback": {
    "verifiedEditedByUser": {
      "date": 0,
      "debit": 0,
      "credit": 0,
      "balance": 0,
      "reference": 0,
      "narration": 0
    },
    "autoHealsReverted": {
      "date": 0,
      "debit": 1,
      "credit": 0,
      "balance": 0,
      "reference": 0,
      "narration": 0
    },
    "flaggedConfirmedUnchanged": {
      "date": 0,
      "debit": 1,
      "credit": 0,
      "balance": 0,
      "reference": 1,
      "narration": 0
    }
  },
  "ocr": {
    "backend": "wasm_mt",
    "singleThreadFallback": false,
    "disagreements": {
      "debit": 2,
      "credit": 1,
      "balance": 1,
      "date": 0,
      "reference": 3
    },
    "confidenceBands": {
      "high": 691,
      "medium": 14,
      "low": 5
    },
    "confusionPairs": {
      "0_O": 1,
      "0_8": 2,
      "1_7": 0,
      "1_I": 1,
      "5_S": 0,
      "6_8": 1,
      "comma_dot": 1,
      "minus_lost": 0,
      "drcr_lost": 0
    }
  },
  "timingsMs": {
    "load": 180,
    "parse": 620,
    "qualityGate": 410,
    "preprocess": 2950,
    "ocrPaddle": 9140,
    "ocrTesseract": 7420,
    "validate": 18,
    "heal": 42,
    "export": 25,
    "roundTrip": 14
  },
  "memory": {
    "failures": 0,
    "oomRecovered": false,
    "canvasDownscaled": false
  },
  "export": {
    "profile": "tallyprime_current",
    "xmlRoundTrip": "passed"
  },
  "stackFrames": [
    { "fn": "r", "chunk": "assets/ocrPipeline-DPlhH4yS.js", "line": 1, "col": 14209 }
  ]
}
```

---

## 2. Masked Layout Skeleton (`POST /api/report`, `kind: "layout_skeleton"`)

Requires a **separate per-report opt-in**; exact JSON is displayed to the user before sending.

### Exact Character Masking Rule (All Unicode Code Points)
1. Any Unicode decimal digit (`\p{Nd}`, including Devanagari/Tamil/Gujarati digits) → `9`.
2. Any Unicode letter or combining mark (`\p{L}` or `\p{M}`, including Devanagari matras, Tamil vowel signs, Gujarati/Kannada/etc.) → `A`.
3. **Collapse every consecutive run of `A`s into a single `A` (`A+ → A`)** so personal/vendor name lengths are never revealed.
4. Keep only allowed structural characters: `9`, `A`, space, `,`, `/`, `:`, `-`, `(`, `)`.
5. **Every other character** (including `@`, `_`, `#`, `₹`, `$`, `&`, `;`, `.`, and any symbol outside `[9A ,/:\-()]`) becomes `.`.
6. Collapse repeated whitespace, trim, cap at 48 characters.
7. Regex strictly enforced: **`^[9A .,/:\-()]{0,48}$`**.
8. **`layoutFingerprint`**: 16-hex-char SHA-256 prefix computed **strictly** from allowlisted header words + column `x0`/`x1` rounded to nearest `50` (i.e. 5% of page width). Zero raw text!

### Examples of Masking
| Raw input | Masked output |
|---|---|
| `UPI/Ravi_Sharma#22/ravi@okhdfc/₹1,250.00` | `A/A.A.99/A.A/.9,999.99` |
| `नेफ्ट रमेश कुमार ₹४,५००.००` (Hindi/Devanagari) | `A A A .9,999.99` |
| `வணக்கம் 1234 #AB` (Tamil) | `A 9999 .A` |

### Example Payload (`layout_skeleton`)

```json
{
  "schemaVersion": 2,
  "consentVersion": "2026-12-26.v1",
  "kind": "layout_skeleton",
  "reportId": "5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08",
  "appVersion": "0.1.0-beta.1",
  "bankId": "saraswat_coop",
  "templateId": "any_bank_solver",
  "layoutFingerprint": "9c3f1a70b8e42d15",
  "pageWidthHeightRatio": 707,
  "columns": [
    { "index": 0, "x0": 42, "x1": 128, "headerWord": "date" },
    { "index": 1, "x0": 135, "x1": 495, "headerWord": "narration" },
    { "index": 2, "x0": 502, "x1": 598, "headerWord": "ref no" },
    { "index": 3, "x0": 605, "x1": 725, "headerWord": "debit" },
    { "index": 4, "x0": 732, "x1": 850, "headerWord": "credit" },
    { "index": 5, "x0": 858, "x1": 962, "headerWord": "balance" }
  ],
  "sampleRows": [
    {
      "y": 214,
      "lineCount": 2,
      "cells": [
        { "col": 0, "shape": "99/99/9999" },
        { "col": 1, "shape": "A/999999999999/A/A" },
        { "col": 2, "shape": "999999999999" },
        { "col": 3, "shape": "9,999.99" },
        { "col": 4, "shape": "" },
        { "col": 5, "shape": "99,999.99 A" }
      ]
    }
  ]
}
```

---

## 3. Post-Export Tally Feedback (`POST /api/report`, `kind: "tally_feedback"`)

Newer submission with same `(report_id, kind)` replaces older (`ON CONFLICT DO UPDATE`). No free text.

```json
{
  "schemaVersion": 2,
  "consentVersion": "2026-12-26.v1",
  "kind": "tally_feedback",
  "reportId": "5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08",
  "appVersion": "0.1.0-beta.1",
  "exportProfile": "tallyprime_current",
  "tallyVersion": "tallyprime_4_5",
  "imported": false,
  "errorCategory": "missing_ledger"
}
```

---

## 4. Deletion (`DELETE /api/report`)

Request body (NOT query parameter, keeping `reportId` out of HTTP access logs):

```json
{ "reportId": "5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08" }
```

Deletes **all rows matching `report_id`** across `conversion_report`, `layout_skeleton`, and `tally_feedback` in the single **`diagnostic_reports`** table.

Response: `{ "deleted": true, "deletedKinds": 3 }` (or `404` if not found / expired).

---

## 5. Postgres Schema (Neon) — Exact Tables

Single report table matching Section 4 exactly, plus an internal ephemeral `rate_limits` table (zero IP addresses stored in either table!).

```sql
CREATE TABLE diagnostic_reports (
  report_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('conversion_report', 'layout_skeleton', 'tally_feedback')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  trigger TEXT,
  consent_version TEXT NOT NULL,
  app_version TEXT NOT NULL,
  parser_version TEXT,
  release_id TEXT,
  bank_id TEXT,
  layout_fingerprint TEXT,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('success', 'failed', 'cancelled')),
  primary_error_code TEXT,
  verified_edited_total INTEGER NOT NULL DEFAULT 0 CHECK (verified_edited_total >= 0),
  auto_heals_reverted_total INTEGER NOT NULL DEFAULT 0 CHECK (auto_heals_reverted_total >= 0),
  all_flagged_confirmed BOOLEAN,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days'),
  PRIMARY KEY (report_id, kind)
);

CREATE INDEX idx_diag_expires ON diagnostic_reports (expires_at);
CREATE INDEX idx_diag_priority ON diagnostic_reports (verified_edited_total DESC, created_at DESC)
  WHERE kind = 'conversion_report';
CREATE INDEX idx_diag_group ON diagnostic_reports (kind, bank_id, app_version, primary_error_code);

CREATE TABLE rate_limits (
  bucket_key TEXT PRIMARY KEY,          -- daily-salted HMAC or fixed 'admin_login'
  hit_count INTEGER NOT NULL DEFAULT 0,
  window_reset_at TIMESTAMPTZ NOT NULL,
  locked_until TIMESTAMPTZ
);
```

### Admin Page (`/admin`) Ordering
1. **Section 1 (Pinned Top — Priority 0 Release Blockers):** Reports where `verified_edited_total > 0` (**any value that passed as "verified" and was later edited by the user**), grouped by `bank_id`, `app_version`, and edited field (`date`, `debit`, `credit`, `balance`, `reference`, `narration`).
2. **Section 2:** Auto-heals reverted (`autoHealsReverted`), grouped by bank/version.
3. **Section 3:** All failures grouped by `bank_id`, `app_version`, and `finalErrorCodes` / `initialErrorCodes`.
4. **Section 4:** Unknown / custom bank `layoutFingerprint` clusters sorted by frequency (to prioritize new templates) + Tally import feedback matrix.
