// Verification script for a Vercel PREVIEW deployment with a SEPARATE test Neon database.
// NEVER run against production (intentionally triggers the 5-failure admin login lockout).
// Usage: PREVIEW_URL=... CRON_SECRET=... ADMIN_PASSWORD=... node scripts/verify-deployment.mjs

const base = (process.env.PREVIEW_URL || '').replace(/\/+$/, '');
const cronSecret = process.env.CRON_SECRET || '';
const adminPassword = process.env.ADMIN_PASSWORD || '';

if (!base || !cronSecret) {
  console.error('Set PREVIEW_URL and CRON_SECRET environment variables first.');
  process.exit(1);
}

const zeroFields = { date: 0, debit: 0, credit: 0, balance: 0, reference: 0, narration: 0 };
const reportId = '99999999-8888-4777-8666-555555555555';

function makePayload(revision, trigger) {
  return {
    schemaVersion: 2,
    consentVersion: '2026-12-26.v1',
    kind: 'conversion_report',
    reportId,
    revision,
    trigger,
    appVersion: '0.1.0-beta.1',
    parserVersion: '0.1.0',
    releaseId: 'preview-smoke',
    outcome: 'success',
    environment: { browser: 'chromium', browserMajor: 141, os: 'windows', memoryClass: '8GB' },
    input: { type: 'csv', pageCount: 1, sizeBand: '<100KB', mode: 'spreadsheet', passwordProtected: false, scanQuality: null },
    bank: { detectedBankId: 'hdfc', templateId: 'hdfc_v1' },
    extraction: { rowCount: 1, rowsFlagged: 0, rowsAutoHealed: 0, rowsEdited: 0 },
    validation: {
      initialGatesFailed: [],
      initialGatesNotRun: ['SUMMARY_TOTALS'],
      finalGatesPassed: ['BAL_CHAIN', 'OPEN_CLOSE', 'ONE_SIDE_AMOUNT', 'DATE_PERIOD', 'DATE_ORDER', 'PAGE_CONT', 'NO_DUPES', 'CONFIDENCE_OK', 'REF_CROSSCHECK'],
      finalGatesFailed: [],
      finalGatesNotRun: ['SUMMARY_TOTALS'],
      flaggedRowsTotal: 0,
      flaggedRowsConfirmed: 0,
      allFlaggedConfirmed: true,
      failedRowCountsByGate: { BAL_CHAIN: 0, OPEN_CLOSE: 0, SUMMARY_TOTALS: 0, ONE_SIDE_AMOUNT: 0, DATE_PERIOD: 0, DATE_ORDER: 0, PAGE_CONT: 0, NO_DUPES: 0, CONFIDENCE_OK: 0, REF_CROSSCHECK: 0 },
    },
    initialErrorCodes: [],
    finalErrorCodes: [],
    fieldFeedback: { verifiedEditedByUser: zeroFields, autoHealsReverted: zeroFields, flaggedConfirmedUnchanged: zeroFields },
    ocr: null,
    timingsMs: { load: 1, parse: 1, qualityGate: 0, preprocess: 0, ocrPaddle: 0, ocrTesseract: 0, validate: 1, heal: 0, export: 0, roundTrip: 0 },
    memory: { failures: 0, oomRecovered: false, canvasDownscaled: false },
    export: { profile: 'none', xmlRoundTrip: 'not_run' },
    stackFrames: [],
  };
}

async function assertRes(res, cond, msg) {
  if (!cond) {
    const text = (await res.text().catch(() => '')).slice(0, 400);
    throw new Error(`CHECK FAILED: ${msg} (got HTTP ${res.status}, body: ${text})`);
  }
  console.log(`PASS: ${msg}`);
}

function assert(cond, msg) {
  if (!cond) throw new Error(`CHECK FAILED: ${msg}`);
  console.log(`PASS: ${msg}`);
}

const home = await fetch(`${base}/`);
assert(home.headers.get('cross-origin-opener-policy') === 'same-origin', 'COOP header is same-origin');
assert(home.headers.get('cross-origin-embedder-policy') === 'require-corp', 'COEP header is require-corp');
assert(home.headers.get('cross-origin-resource-policy') === 'same-origin', 'CORP header is same-origin');
assert((home.headers.get('content-security-policy') || '').includes("connect-src 'self'"), 'Strict CSP connect-src self');

const evil = await fetch(`${base}/api/report`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
  body: JSON.stringify(makePayload(1, 'conversion_complete')),
});
await assertRes(evil, evil.status === 403, 'Origin check rejects https://evil.example (403)');

const r1 = await fetch(`${base}/api/report`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify(makePayload(1, 'conversion_complete')),
});
assert(r1.status === 201, 'POST revision 1 accepted (201)');

const r2 = await fetch(`${base}/api/report`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify(makePayload(2, 'session_end')),
});
assert(r2.status === 201, 'POST revision 2 replaces older (201)');

const stale = await fetch(`${base}/api/report`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify(makePayload(1, 'conversion_complete')),
});
const staleBody = await stale.json();
assert(stale.status === 200 && staleBody.stored === false, 'Stale revision 1 ignored');

const badDel = await fetch(`${base}/api/report?reportId=${reportId}`, {
  method: 'DELETE',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify({ reportId }),
});
assert(badDel.status === 400, 'DELETE rejects query-string reportId (400)');

const goodDel = await fetch(`${base}/api/report`, {
  method: 'DELETE',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify({ reportId }),
});
assert(goodDel.status === 200, 'DELETE accepts JSON body reportId (200)');

const badCron = await fetch(`${base}/api/report`, {
  headers: { Authorization: 'Bearer wrong-token' },
});
assert(badCron.status === 401, 'Cron purge rejects invalid Bearer token (401)');

const okCron = await fetch(`${base}/api/report`, {
  headers: { Authorization: `Bearer ${cronSecret}` },
});
assert(okCron.status === 200, 'Cron purge accepts valid CRON_SECRET (200)');

const unauthAdmin = await fetch(`${base}/api/admin`);
assert(unauthAdmin.status === 401, 'GET /api/admin rejects unauthenticated (401)');

for (let i = 0; i < 5; i++) {
  const f = await fetch(`${base}/api/admin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ action: 'login', password: 'wrong-preview-password' }),
  });
  assert(f.status === 401, `Admin bad login #${i + 1} rejected (401)`);
}
const lockCheck = await fetch(`${base}/api/admin`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base },
  body: JSON.stringify({ action: 'login', password: adminPassword || 'still-wrong' }),
});
assert(lockCheck.status === 429, 'Admin login locked out after 5 failures (429)');

console.log('ALL PREVIEW CHECKS PASSED. Clear rate_limits on the test DB before signing into /admin.');
