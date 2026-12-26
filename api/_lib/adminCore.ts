import type { ConversionReport } from '../../src/diagnostics/schema.js';
import type { NormalizedRequest, NormalizedResponse } from './reportCore.js';
import {
  ADMIN_COOKIE_NAME,
  clearRateLimitBucket,
  extractEphemeralIpHint,
  isAllowedOrigin,
  isBucketLocked,
  makeDailyBucketKey,
  parseCookieHeader,
  recordAdminLoginFailure,
  signAdminSessionCookie,
  timingSafeEqualStr,
  verifyAdminSessionCookie,
  type DbExecutor,
} from './security.js';

export interface AdminHandlerDeps {
  db: DbExecutor;
  allowedOrigins: string[];
  adminPassword: string;
  sessionSecret: string;
  rateLimitSecret: string;
  dailyReportCap?: number;
  secureCookie?: boolean;
  now?: () => Date;
}

export async function handleAdminRequest(
  req: NormalizedRequest,
  deps: AdminHandlerDeps,
): Promise<NormalizedResponse> {
  const now = deps.now ? deps.now() : new Date();
  const method = req.method.toUpperCase();
  const secureFlag = deps.secureCookie !== false ? '; Secure' : '';

  if (method === 'POST') {
    if (!isAllowedOrigin(req.headers['origin'], deps.allowedOrigins)) {
      return { status: 403, body: { error: 'origin_rejected' } };
    }
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(req.rawBody) as Record<string, unknown>;
    } catch {
      return { status: 400, body: { error: 'invalid_json' } };
    }

    if (body['action'] === 'logout') {
      return {
        status: 200,
        headers: {
          'Set-Cookie': `${ADMIN_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0${secureFlag}`,
        },
        body: { ok: true, authenticated: false },
      };
    }

    if (body['action'] !== 'login') {
      return { status: 400, body: { error: 'unknown_action' } };
    }
    if (!deps.adminPassword || !deps.sessionSecret) {
      return { status: 503, body: { error: 'admin_not_configured' } };
    }

    // Both global 'admin_login' bucket AND daily-HMAC caller bucket lock out brute force across serverless cold starts.
    const globalBucket = 'admin_login:global';
    const callerBucket = makeDailyBucketKey(
      'admin_login',
      extractEphemeralIpHint(req.headers),
      deps.rateLimitSecret,
      now,
    );
    const [gLock, cLock] = await Promise.all([
      isBucketLocked(deps.db, globalBucket, now),
      isBucketLocked(deps.db, callerBucket, now),
    ]);
    if (gLock.locked || cLock.locked) {
      return {
        status: 429,
        headers: { 'Retry-After': String(Math.max(gLock.retryAfterSec, cLock.retryAfterSec)) },
        body: { error: 'admin_login_locked' },
      };
    }

    const supplied = typeof body['password'] === 'string' ? body['password'] : '';
    if (!timingSafeEqualStr(supplied, deps.adminPassword)) {
      await Promise.all([
        recordAdminLoginFailure(deps.db, globalBucket, 10, 900, now),
        recordAdminLoginFailure(deps.db, callerBucket, 5, 900, now),
      ]);
      return { status: 401, body: { error: 'invalid_credentials' } };
    }

    await Promise.all([
      clearRateLimitBucket(deps.db, globalBucket),
      clearRateLimitBucket(deps.db, callerBucket),
    ]);

    const token = signAdminSessionCookie(deps.sessionSecret, 43_200, now.getTime());
    return {
      status: 200,
      headers: {
        'Set-Cookie': `${ADMIN_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=43200${secureFlag}`,
      },
      body: { ok: true, authenticated: true },
    };
  }

  if (method !== 'GET') {
    return { status: 405, headers: { Allow: 'GET, POST' }, body: { error: 'method_not_allowed' } };
  }

  const cookieVal = parseCookieHeader(req.headers['cookie'], ADMIN_COOKIE_NAME);
  if (!verifyAdminSessionCookie(cookieVal, deps.sessionSecret, now.getTime())) {
    return { status: 401, body: { error: 'unauthorized' } };
  }

  const startOfDayIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();

  // 1. PRIORITY 0 (PINNED FIRST): any verifiedEditedByUser > 0 OR autoHealsReverted > 0
  const [priorityRes, groupsRes, fpRes, tallyRes, totalsRes] = await Promise.all([
    deps.db.query<{
      report_id: string;
      revision: number;
      trigger: string | null;
      bank_id: string | null;
      app_version: string;
      release_id: string | null;
      verified_edited_total: number;
      auto_heals_reverted_total: number;
      all_flagged_confirmed: boolean | null;
      updated_at: string | Date;
      payload: ConversionReport;
    }>(
      `SELECT report_id, revision, trigger, bank_id, app_version, release_id,
              verified_edited_total, auto_heals_reverted_total, all_flagged_confirmed,
              updated_at, payload
       FROM diagnostic_reports
       WHERE kind = 'conversion_report'
         AND (verified_edited_total > 0 OR auto_heals_reverted_total > 0)
       ORDER BY verified_edited_total DESC, auto_heals_reverted_total DESC, updated_at DESC
       LIMIT 100`,
    ),
    deps.db.query<{
      bank_id: string | null;
      app_version: string;
      primary_error_code: string | null;
      report_count: string | number;
      verified_edited_sum: string | number;
      auto_heals_reverted_sum: string | number;
    }>(
      `SELECT bank_id, app_version, primary_error_code,
              COUNT(*) AS report_count,
              SUM(verified_edited_total) AS verified_edited_sum,
              SUM(auto_heals_reverted_total) AS auto_heals_reverted_sum
       FROM diagnostic_reports
       WHERE kind = 'conversion_report'
       GROUP BY bank_id, app_version, primary_error_code
       ORDER BY verified_edited_sum DESC, auto_heals_reverted_sum DESC, report_count DESC
       LIMIT 100`,
    ),
    deps.db.query<{
      layout_fingerprint: string;
      bank_id: string | null;
      cnt: string | number;
    }>(
      `SELECT layout_fingerprint, bank_id, COUNT(*) AS cnt
       FROM diagnostic_reports
       WHERE kind = 'layout_skeleton' AND layout_fingerprint IS NOT NULL
       GROUP BY layout_fingerprint, bank_id
       ORDER BY cnt DESC
       LIMIT 50`,
    ),
    deps.db.query<{
      export_profile: string | null;
      tally_version: string | null;
      imported: string | null;
      error_category: string | null;
      cnt: string | number;
    }>(
      `SELECT payload->>'exportProfile' AS export_profile,
              payload->>'tallyVersion' AS tally_version,
              payload->>'imported' AS imported,
              payload->>'errorCategory' AS error_category,
              COUNT(*) AS cnt
       FROM diagnostic_reports
       WHERE kind = 'tally_feedback'
       GROUP BY export_profile, tally_version, imported, error_category
       ORDER BY cnt DESC
       LIMIT 100`,
    ),
    deps.db.query<{
      total_rows: string | number;
      today_rows: string | number;
      verified_edited_reports: string | number;
      auto_heals_reverted_reports: string | number;
    }>(
      `SELECT COUNT(*) AS total_rows,
              COUNT(*) FILTER (WHERE created_at >= $1::timestamptz) AS today_rows,
              COUNT(*) FILTER (WHERE kind = 'conversion_report' AND verified_edited_total > 0) AS verified_edited_reports,
              COUNT(*) FILTER (WHERE kind = 'conversion_report' AND auto_heals_reverted_total > 0) AS auto_heals_reverted_reports
       FROM diagnostic_reports`,
      [startOfDayIso],
    ),
  ]);

  const t = totalsRes.rows[0];
  return {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
    body: {
      totals: {
        totalReports: Number(t?.total_rows ?? 0),
        todayReports: Number(t?.today_rows ?? 0),
        dailyCap: deps.dailyReportCap ?? 5000,
        verifiedEditedReports: Number(t?.verified_edited_reports ?? 0),
        autoHealsRevertedReports: Number(t?.auto_heals_reverted_reports ?? 0),
      },
      priorityFailures: priorityRes.rows.map((r) => ({
        reportId: r.report_id,
        revision: Number(r.revision),
        trigger: r.trigger,
        bankId: r.bank_id ?? 'unknown',
        appVersion: r.app_version,
        releaseId: r.release_id,
        verifiedEditedTotal: Number(r.verified_edited_total),
        autoHealsRevertedTotal: Number(r.auto_heals_reverted_total),
        allFlaggedConfirmed: r.all_flagged_confirmed,
        verifiedEditedByUser: r.payload.fieldFeedback.verifiedEditedByUser,
        autoHealsReverted: r.payload.fieldFeedback.autoHealsReverted,
        updatedAt: new Date(r.updated_at).toISOString(),
      })),
      failureGroups: groupsRes.rows.map((r) => ({
        bankId: r.bank_id ?? 'unknown',
        appVersion: r.app_version,
        errorCode: r.primary_error_code ?? 'none',
        count: Number(r.report_count),
        verifiedEditedSum: Number(r.verified_edited_sum),
        autoHealsRevertedSum: Number(r.auto_heals_reverted_sum),
      })),
      unknownBankFingerprints: fpRes.rows.map((r) => ({
        fingerprint: r.layout_fingerprint,
        bankId: r.bank_id ?? 'unknown',
        count: Number(r.cnt),
      })),
      tallyFeedbackMatrix: tallyRes.rows.map((r) => ({
        exportProfile: r.export_profile ?? 'unknown',
        tallyVersion: r.tally_version ?? 'unknown',
        imported: r.imported === 'true',
        errorCategory: r.error_category ?? 'none',
        count: Number(r.cnt),
      })),
    },
  };
}
