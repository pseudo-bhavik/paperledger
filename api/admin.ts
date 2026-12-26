import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAdminRequest } from './_lib/adminCore.js';
import {
  createNeonExecutor,
  normalizeIncomingRequest,
  readRawBody,
  resolveAllowedOrigins,
  sendNormalizedResponse,
} from './_lib/db.js';

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const dbUrl = process.env['DATABASE_URL'];
  const adminPassword = process.env['ADMIN_PASSWORD'] ?? '';
  const sessionSecret = process.env['ADMIN_SESSION_SECRET'] ?? '';
  const rateLimitSecret = process.env['RATE_LIMIT_SECRET'] ?? '';
  if (!dbUrl || !adminPassword || !sessionSecret || !rateLimitSecret) {
    sendNormalizedResponse(res, { status: 503, body: { error: 'admin_not_configured' } });
    return;
  }

  let rawBody = '';
  try {
    if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
      rawBody = await readRawBody(req, 4096);
    }
  } catch {
    sendNormalizedResponse(res, { status: 413, body: { error: 'payload_size_rejected' } });
    return;
  }

  const parsedCap = Number.parseInt(process.env['DAILY_REPORT_CAP'] ?? '5000', 10);
  const out = await handleAdminRequest(normalizeIncomingRequest(req, rawBody), {
    db: createNeonExecutor(dbUrl),
    allowedOrigins: resolveAllowedOrigins(),
    adminPassword,
    sessionSecret,
    rateLimitSecret,
    dailyReportCap: Number.isFinite(parsedCap) && parsedCap > 0 ? parsedCap : 5000,
    secureCookie: process.env['NODE_ENV'] !== 'development',
  });
  sendNormalizedResponse(res, out);
}
