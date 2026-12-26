# Neon Postgres & Vercel Preview Deployment Guide

> Never paste real secrets, connection strings, or passwords into git, source files, or chat.

## 1. Create a Separate Neon Test Database (for Preview)
1. Sign in to [Neon](https://neon.tech) (or install **Neon** from the **Vercel Marketplace** on your project).
2. Create a dedicated **Preview / Test** project or branch (e.g., `paperledger-preview`) — keep it strictly separate from Production.
3. Open **SQL Editor** on that test branch and paste/run the contents of [`db/migrations/001_diagnostic_reports.sql`](../db/migrations/001_diagnostic_reports.sql).
4. Verify both tables exist (`diagnostic_reports` and `rate_limits`) and zero sample/IP columns exist.
5. Copy the **pooled** Postgres connection string (`DATABASE_URL`).

## 2. Generate Strong Secrets Locally
Generate 3 independent random secrets (never reuse values across environments):
- `CRON_SECRET` — 32+ random bytes (hex or base64url)
- `ADMIN_SESSION_SECRET` — 32+ random bytes
- `RATE_LIMIT_SECRET` — 32+ random bytes
- `ADMIN_PASSWORD` — strong unique passphrase (20+ chars)

Example in PowerShell 5.1:
```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes)
```

## 3. Configure Vercel Environment Variables (Preview Scope)
In **Vercel Dashboard → Project → Settings → Environment Variables**, add these for **Preview** (and separate values later for **Production**):
| Variable | Value |
|---|---|
| `DATABASE_URL` | Pooled Neon connection string for the **preview test DB** |
| `CRON_SECRET` | Random secret (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`) |
| `ADMIN_PASSWORD` | Strong unique admin passphrase |
| `ADMIN_SESSION_SECRET` | Independent random secret |
| `RATE_LIMIT_SECRET` | Independent random secret |
| `ALLOWED_ORIGINS` | Exact preview origin(s), e.g. `https://<your-preview-url>.vercel.app` (comma-separated, no trailing slash). `VERCEL_URL` is also auto-included, but setting `ALLOWED_ORIGINS` explicitly guarantees custom alias preview URLs work. |
| `DAILY_REPORT_CAP` | Optional (default `5000`; use e.g. `100` on preview) |
| `VITE_RELEASE_ID` | Optional build tag (e.g. `beta-20261226-01`) used by `scripts/archive-sourcemaps.mjs` |

## 4. Build & Deploy Preview
1. Push your branch or run `npx vercel` to create a Preview deployment.
2. Confirm `postbuild` archived `.js.map` files outside `dist/` and exited `0` (zero `.js.map` files remain in `dist/`).
3. Archive `.private-sourcemaps/<VITE_RELEASE_ID>/` in private encrypted storage if deploying from CI.

## 5. Run the Automated Preview Verification Script
Run locally against the preview URL and test DB (**never** against production — it exercises the 5-failure admin lockout!):
```powershell
$env:PREVIEW_URL = "https://<your-preview-url>.vercel.app"
$env:CRON_SECRET = "<same-preview-cron-secret>"
$env:ADMIN_PASSWORD = "<same-preview-admin-password>"
node scripts/verify-deployment.mjs
```
It verifies:
1. Security headers (`COOP`, `COEP`, `CORP`, `CSP`, `X-Content-Type-Options`, `Referrer-Policy`).
2. `Origin` check rejects missing/mismatched origins (`403`).
3. `POST /api/report` submit (`revision: 1`), newer revision (`revision: 2`), stale retry ignored (`revision: 1`).
4. `DELETE /api/report` rejects query-string ID (`400`) and deletes via JSON body (`200`).
5. `GET /api/report` cron purge rejects wrong token (`401`) and accepts `Bearer $CRON_SECRET` (`200`).
6. `/api/admin` unauthenticated `401`, wrong passwords lock out (`429` after 5 attempts).
7. Manually verify `self.crossOriginIsolated === true` in DevTools Console on the preview URL, then clear the `rate_limits` lockout row in your preview DB so you can sign in to `/admin`.

> Note: Vercel Cron runs only on Production deployments by default; calling `GET /api/report` with `Bearer $CRON_SECRET` manually verifies the exact same purge handler on Preview.
