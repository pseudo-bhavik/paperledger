import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Strict Origin check for state-changing endpoints (POST/DELETE).
 * Rejects missing Origin or any origin not matching the configured allowlist.
 */
export function isAllowedOrigin(
  originHeader: string | undefined,
  allowedOrigins: string[],
): boolean {
  if (!originHeader || allowedOrigins.length === 0) return false;
  const trimmed = originHeader.trim().replace(/\/+$/, '');
  return allowedOrigins.some((o) => o.trim().replace(/\/+$/, '') === trimmed);
}

/**
 * Derives an ephemeral, daily-rotated HMAC bucket key so raw IPs are NEVER stored in Postgres.
 */
export function makeDailyBucketKey(
  prefix: string,
  discriminator: string,
  secret: string,
  now: Date = new Date(),
): string {
  const day = now.toISOString().slice(0, 10);
  const digest = createHmac('sha256', `${secret}:${day}`)
    .update(`${prefix}:${discriminator}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `${prefix}:${day}:${digest}`;
}

export function extractEphemeralIpHint(headers: Record<string, string | undefined>): string {
  const xff = headers['x-forwarded-for'] ?? '';
  const first = xff.split(',')[0]?.trim();
  return first || 'unknown-client';
}

export interface RateLimitDecision {
  allowed: boolean;
  hitCount: number;
  retryAfterSec: number;
  lockedUntil: string | null;
}

/**
 * Postgres-backed fixed-window rate limiter (immune to serverless cold starts).
 */
export async function checkAndIncrementRateLimit(
  db: DbExecutor,
  bucketKey: string,
  maxHits: number,
  windowSeconds: number,
  now: Date = new Date(),
): Promise<RateLimitDecision> {
  const nowIso = now.toISOString();
  const resetIso = new Date(now.getTime() + windowSeconds * 1000).toISOString();

  const res = await db.query<{
    hit_count: number;
    window_reset_at: string | Date;
    locked_until: string | Date | null;
  }>(
    `INSERT INTO rate_limits (bucket_key, hit_count, window_reset_at, locked_until)
     VALUES ($1, 1, $2::timestamptz, NULL)
     ON CONFLICT (bucket_key) DO UPDATE SET
       hit_count = CASE
         WHEN rate_limits.window_reset_at <= $3::timestamptz THEN 1
         ELSE rate_limits.hit_count + 1
       END,
       window_reset_at = CASE
         WHEN rate_limits.window_reset_at <= $3::timestamptz THEN $2::timestamptz
         ELSE rate_limits.window_reset_at
       END,
       locked_until = CASE
         WHEN rate_limits.locked_until IS NOT NULL AND rate_limits.locked_until <= $3::timestamptz THEN NULL
         ELSE rate_limits.locked_until
       END
     RETURNING hit_count, window_reset_at, locked_until`,
    [bucketKey, resetIso, nowIso],
  );

  const row = res.rows[0];
  if (!row) {
    return { allowed: false, hitCount: maxHits + 1, retryAfterSec: windowSeconds, lockedUntil: null };
  }

  const lockedMs = row.locked_until ? new Date(row.locked_until).getTime() : 0;
  if (lockedMs > now.getTime()) {
    return {
      allowed: false,
      hitCount: Number(row.hit_count),
      retryAfterSec: Math.max(1, Math.ceil((lockedMs - now.getTime()) / 1000)),
      lockedUntil: new Date(lockedMs).toISOString(),
    };
  }

  const resetMs = new Date(row.window_reset_at).getTime();
  const hits = Number(row.hit_count);
  if (hits > maxHits) {
    return {
      allowed: false,
      hitCount: hits,
      retryAfterSec: Math.max(1, Math.ceil((resetMs - now.getTime()) / 1000)),
      lockedUntil: null,
    };
  }

  return { allowed: true, hitCount: hits, retryAfterSec: 0, lockedUntil: null };
}

export async function isBucketLocked(
  db: DbExecutor,
  bucketKey: string,
  now: Date = new Date(),
): Promise<{ locked: boolean; retryAfterSec: number }> {
  const res = await db.query<{ locked_until: string | Date | null }>(
    `SELECT locked_until FROM rate_limits WHERE bucket_key = $1`,
    [bucketKey],
  );
  const raw = res.rows[0]?.locked_until;
  if (!raw) return { locked: false, retryAfterSec: 0 };
  const lockedMs = new Date(raw).getTime();
  if (lockedMs > now.getTime()) {
    return { locked: true, retryAfterSec: Math.max(1, Math.ceil((lockedMs - now.getTime()) / 1000)) };
  }
  return { locked: false, retryAfterSec: 0 };
}

/**
 * Records a failed admin login attempt with exponential lockout after maxFails (15m, 30m, 60m... capped at 24h).
 */
export async function recordAdminLoginFailure(
  db: DbExecutor,
  bucketKey: string,
  maxFails = 5,
  windowSeconds = 900,
  now: Date = new Date(),
): Promise<{ lockedUntil: string | null; hitCount: number }> {
  const nowIso = now.toISOString();
  const resetIso = new Date(now.getTime() + windowSeconds * 1000).toISOString();

  const res = await db.query<{ hit_count: number }>(
    `INSERT INTO rate_limits (bucket_key, hit_count, window_reset_at, locked_until)
     VALUES ($1, 1, $2::timestamptz, NULL)
     ON CONFLICT (bucket_key) DO UPDATE SET
       hit_count = CASE
         WHEN rate_limits.window_reset_at <= $3::timestamptz AND (rate_limits.locked_until IS NULL OR rate_limits.locked_until <= $3::timestamptz)
           THEN 1
         ELSE rate_limits.hit_count + 1
       END,
       window_reset_at = CASE
         WHEN rate_limits.window_reset_at <= $3::timestamptz AND (rate_limits.locked_until IS NULL OR rate_limits.locked_until <= $3::timestamptz)
           THEN $2::timestamptz
         ELSE rate_limits.window_reset_at
       END
     RETURNING hit_count`,
    [bucketKey, resetIso, nowIso],
  );

  const hits = Number(res.rows[0]?.hit_count ?? 1);
  if (hits >= maxFails) {
    const exponent = Math.min(hits - maxFails, 6);
    const lockSec = Math.min(windowSeconds * 2 ** exponent, 86_400);
    const lockedUntilIso = new Date(now.getTime() + lockSec * 1000).toISOString();
    await db.query(
      `UPDATE rate_limits SET locked_until = $2::timestamptz, window_reset_at = $2::timestamptz WHERE bucket_key = $1`,
      [bucketKey, lockedUntilIso],
    );
    return { lockedUntil: lockedUntilIso, hitCount: hits };
  }
  return { lockedUntil: null, hitCount: hits };
}

export async function clearRateLimitBucket(db: DbExecutor, bucketKey: string): Promise<void> {
  await db.query(`DELETE FROM rate_limits WHERE bucket_key = $1`, [bucketKey]);
}

export const ADMIN_COOKIE_NAME = 'pl_admin_session';

export function signAdminSessionCookie(
  secret: string,
  ttlSeconds = 43_200,
  nowMs: number = Date.now(),
): string {
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const nonce = randomBytes(16).toString('hex');
  const payload = `${exp}.${nonce}`;
  const sig = createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  return `${payload}.${sig}`;
}

export function verifyAdminSessionCookie(
  token: string | undefined,
  secret: string,
  nowMs: number = Date.now(),
): boolean {
  if (!token || !secret) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  if (!expStr || !nonce || !sig || !/^\d+$/.test(expStr)) return false;
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp <= Math.floor(nowMs / 1000)) return false;
  const expected = createHmac('sha256', secret).update(`${expStr}.${nonce}`, 'utf8').digest('hex');
  return timingSafeEqualStr(sig, expected);
}

export function parseCookieHeader(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const segments = header.split(';');
  for (const seg of segments) {
    const eq = seg.indexOf('=');
    if (eq < 0) continue;
    const k = seg.slice(0, eq).trim();
    if (k === name) return seg.slice(eq + 1).trim();
  }
  return undefined;
}
