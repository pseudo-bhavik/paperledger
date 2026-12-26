import { DeleteReportBodySchema, validateReportPayload, type ConversionReport } from '../../src/diagnostics/schema.js';
import {
  checkAndIncrementRateLimit,
  extractEphemeralIpHint,
  isAllowedOrigin,
  makeDailyBucketKey,
  timingSafeEqualStr,
  type DbExecutor,
} from './security.js';

export interface NormalizedRequest {
  method: string;
  headers: Record<string, string | undefined>;
  query: Record<string, string | undefined>;
  rawBody: string;
}

export interface NormalizedResponse {
  status: number;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
}

export interface ReportHandlerDeps {
  db: DbExecutor;
  allowedOrigins: string[];
  cronSecret: string;
  rateLimitSecret: string;
  dailyReportCap?: number;
  now?: () => Date;
}

const MAX_RAW_REQUEST_BYTES = 18 * 1024;
const DEFAULT_DAILY_CAP = 5000;

function sumFieldCounts(obj: ConversionReport['fieldFeedback']['verifiedEditedByUser']): number {
  return obj.date + obj.debit + obj.credit + obj.balance + obj.reference + obj.narration;
}

export async function handleReportRequest(
  req: NormalizedRequest,
  deps: ReportHandlerDeps,
): Promise<NormalizedResponse> {
  const now = deps.now ? deps.now() : new Date();
  const method = req.method.toUpperCase();

  // 1. Daily scheduled purge via Vercel Cron (GET /api/report)
  if (method === 'GET') {
    if (!deps.cronSecret) {
      return { status: 503, body: { error: 'cron_not_configured' } };
    }
    const authHeader = req.headers['authorization'] ?? '';
    const bearerPrefix = 'Bearer ';
    if (!authHeader.startsWith(bearerPrefix)) {
      return { status: 401, body: { error: 'unauthorized' } };
    }
    const supplied = authHeader.slice(bearerPrefix.length);
    if (!timingSafeEqualStr(supplied, deps.cronSecret)) {
      return { status: 401, body: { error: 'unauthorized' } };
    }

    const nowIso = now.toISOString();
    const repDel = await deps.db.query(
      `DELETE FROM diagnostic_reports WHERE expires_at < $1::timestamptz`,
      [nowIso],
    );
    const rlDel = await deps.db.query(
      `DELETE FROM rate_limits
       WHERE window_reset_at < $1::timestamptz
         AND (locked_until IS NULL OR locked_until < $1::timestamptz)`,
      [nowIso],
    );
    return {
      status: 200,
      body: {
        ok: true,
        purgedReports: repDel.rowCount,
        purgedRateLimits: rlDel.rowCount,
      },
    };
  }

  // All mutating methods (POST, DELETE) enforce strict Origin check.
  if (method !== 'POST' && method !== 'DELETE') {
    return { status: 405, headers: { Allow: 'GET, POST, DELETE' }, body: { error: 'method_not_allowed' } };
  }

  if (!isAllowedOrigin(req.headers['origin'], deps.allowedOrigins)) {
    return { status: 403, body: { error: 'origin_rejected' } };
  }

  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return { status: 415, body: { error: 'unsupported_media_type' } };
  }

  const rawByteLen = Buffer.byteLength(req.rawBody, 'utf8');
  if (rawByteLen === 0 || rawByteLen > MAX_RAW_REQUEST_BYTES) {
    return { status: 413, body: { error: 'payload_size_rejected' } };
  }

  // Postgres-backed rate limiting with daily-rotated HMAC bucket key (zero IP stored).
  const ipHint = extractEphemeralIpHint(req.headers);
  const bucketKey = makeDailyBucketKey(
    method === 'DELETE' ? 'del' : 'post',
    ipHint,
    deps.rateLimitSecret,
    now,
  );
  const rl = await checkAndIncrementRateLimit(
    deps.db,
    bucketKey,
    method === 'DELETE' ? 30 : 60,
    3600,
    now,
  );
  if (!rl.allowed) {
    return {
      status: 429,
      headers: { 'Retry-After': String(rl.retryAfterSec) },
      body: { error: 'rate_limited' },
    };
  }

  // 2. DELETE /api/report — reportId MUST be in request body, NEVER in URL query string!
  if (method === 'DELETE') {
    if (req.query['reportId'] || req.query['id'] || req.query['report_id']) {
      return { status: 400, body: { error: 'report_id_must_be_in_body' } };
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(req.rawBody);
    } catch {
      return { status: 400, body: { error: 'invalid_json' } };
    }
    const parsed = DeleteReportBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return { status: 400, body: { error: 'invalid_delete_body' } };
    }
    const delRes = await deps.db.query(
      `DELETE FROM diagnostic_reports WHERE report_id = $1::uuid`,
      [parsed.data.reportId],
    );
    if (delRes.rowCount === 0) {
      return { status: 404, body: { deleted: false, deletedKinds: 0 } };
    }
    return { status: 200, body: { deleted: true, deletedKinds: delRes.rowCount } };
  }

  // 3. POST /api/report — strict allowlist schema validation + monotonic revision upsert
  let jsonBody: unknown;
  try {
    jsonBody = JSON.parse(req.rawBody);
  } catch {
    return { status: 400, body: { error: 'invalid_json' } };
  }

  let report;
  try {
    report = validateReportPayload(jsonBody);
  } catch {
    return { status: 400, body: { error: 'schema_validation_failed' } };
  }

  const dailyCap = deps.dailyReportCap ?? DEFAULT_DAILY_CAP;
  const startOfDayIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const expiresIso = new Date(now.getTime() + 90 * 24 * 3600 * 1000).toISOString();
  const nowIso = now.toISOString();

  // Enforce Postgres-backed daily cap only for NEW (report_id, kind) rows so revisions of existing reports still land!
  const existingCheck = await deps.db.query<{ revision: number }>(
    `SELECT revision FROM diagnostic_reports WHERE report_id = $1::uuid AND kind = $2`,
    [report.reportId, report.kind],
  );
  if (existingCheck.rows.length === 0) {
    const countRes = await deps.db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM diagnostic_reports WHERE created_at >= $1::timestamptz`,
      [startOfDayIso],
    );
    const todayCount = Number(countRes.rows[0]?.cnt ?? 0);
    if (todayCount >= dailyCap) {
      return { status: 429, body: { error: 'daily_cap_reached' } };
    }
  }

  if (report.kind === 'conversion_report') {
    const verifiedEditedTotal = sumFieldCounts(report.fieldFeedback.verifiedEditedByUser);
    const autoHealsRevertedTotal = sumFieldCounts(report.fieldFeedback.autoHealsReverted);
    const primaryErrorCode = report.finalErrorCodes[0] ?? report.initialErrorCodes[0] ?? null;

    const upRes = await deps.db.query<{ revision: number }>(
      `INSERT INTO diagnostic_reports (
         report_id, kind, revision, trigger, consent_version, app_version, parser_version,
         release_id, bank_id, layout_fingerprint, outcome, primary_error_code,
         verified_edited_total, auto_heals_reverted_total, all_flagged_confirmed,
         payload, created_at, updated_at, expires_at
       ) VALUES (
         $1::uuid, 'conversion_report', $2, $3, $4, $5, $6,
         $7, $8, NULL, $9, $10,
         $11, $12, $13,
         $14::jsonb, $15::timestamptz, $15::timestamptz, $16::timestamptz
       )
       ON CONFLICT (report_id, kind) DO UPDATE SET
         revision = EXCLUDED.revision,
         trigger = EXCLUDED.trigger,
         consent_version = EXCLUDED.consent_version,
         app_version = EXCLUDED.app_version,
         parser_version = EXCLUDED.parser_version,
         release_id = EXCLUDED.release_id,
         bank_id = EXCLUDED.bank_id,
         outcome = EXCLUDED.outcome,
         primary_error_code = EXCLUDED.primary_error_code,
         verified_edited_total = EXCLUDED.verified_edited_total,
         auto_heals_reverted_total = EXCLUDED.auto_heals_reverted_total,
         all_flagged_confirmed = EXCLUDED.all_flagged_confirmed,
         payload = EXCLUDED.payload,
         updated_at = EXCLUDED.updated_at,
         expires_at = EXCLUDED.expires_at
       WHERE EXCLUDED.revision > diagnostic_reports.revision
       RETURNING revision`,
      [
        report.reportId,
        report.revision,
        report.trigger,
        report.consentVersion,
        report.appVersion,
        report.parserVersion,
        report.releaseId,
        report.bank.detectedBankId,
        report.outcome,
        primaryErrorCode,
        verifiedEditedTotal,
        autoHealsRevertedTotal,
        report.validation.allFlaggedConfirmed,
        JSON.stringify(report),
        nowIso,
        expiresIso,
      ],
    );
    if (upRes.rowCount === 0) {
      return { status: 200, body: { ok: true, stored: false, reason: 'stale_revision' } };
    }
    return { status: 201, body: { ok: true, stored: true, revision: upRes.rows[0]?.revision ?? report.revision } };
  }

  if (report.kind === 'tally_feedback') {
    const upRes = await deps.db.query<{ revision: number }>(
      `INSERT INTO diagnostic_reports (
         report_id, kind, revision, trigger, consent_version, app_version, parser_version,
         release_id, bank_id, layout_fingerprint, outcome, primary_error_code,
         verified_edited_total, auto_heals_reverted_total, all_flagged_confirmed,
         payload, created_at, updated_at, expires_at
       ) VALUES (
         $1::uuid, 'tally_feedback', $2, 'export', $3, $4, NULL,
         NULL, NULL, NULL, NULL, $5,
         0, 0, NULL,
         $6::jsonb, $7::timestamptz, $7::timestamptz, $8::timestamptz
       )
       ON CONFLICT (report_id, kind) DO UPDATE SET
         revision = EXCLUDED.revision,
         consent_version = EXCLUDED.consent_version,
         app_version = EXCLUDED.app_version,
         primary_error_code = EXCLUDED.primary_error_code,
         payload = EXCLUDED.payload,
         updated_at = EXCLUDED.updated_at,
         expires_at = EXCLUDED.expires_at
       WHERE EXCLUDED.revision > diagnostic_reports.revision
       RETURNING revision`,
      [
        report.reportId,
        report.revision,
        report.consentVersion,
        report.appVersion,
        report.imported ? null : report.errorCategory,
        JSON.stringify(report),
        nowIso,
        expiresIso,
      ],
    );
    if (upRes.rowCount === 0) {
      return { status: 200, body: { ok: true, stored: false, reason: 'stale_revision' } };
    }
    return { status: 201, body: { ok: true, stored: true, revision: upRes.rows[0]?.revision ?? report.revision } };
  }

  // layout_skeleton — immutable per (report_id, kind), idempotent retry via DO NOTHING
  const insRes = await deps.db.query(
    `INSERT INTO diagnostic_reports (
       report_id, kind, revision, trigger, consent_version, app_version, parser_version,
       release_id, bank_id, layout_fingerprint, outcome, primary_error_code,
       verified_edited_total, auto_heals_reverted_total, all_flagged_confirmed,
       payload, created_at, updated_at, expires_at
     ) VALUES (
       $1::uuid, 'layout_skeleton', 1, 'edit_update', $2, $3, NULL,
       NULL, $4, $5, NULL, NULL,
       0, 0, NULL,
       $6::jsonb, $7::timestamptz, $7::timestamptz, $8::timestamptz
     )
     ON CONFLICT (report_id, kind) DO NOTHING`,
    [
      report.reportId,
      report.consentVersion,
      report.appVersion,
      report.bankId,
      report.layoutFingerprint,
      JSON.stringify(report),
      nowIso,
      expiresIso,
    ],
  );
  return {
    status: insRes.rowCount > 0 ? 201 : 200,
    body: { ok: true, stored: insRes.rowCount > 0 },
  };
}
