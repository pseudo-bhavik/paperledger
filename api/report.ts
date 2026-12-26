import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createNeonExecutor,
  normalizeIncomingRequest,
  readRawBody,
  resolveAllowedOrigins,
  sendNormalizedResponse,
} from './_lib/db.js';
import { handleReportRequest } from './_lib/reportCore.js';

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const dbUrl = process.env['DATABASE_URL'];
  const rateLimitSecret = process.env['RATE_LIMIT_SECRET'];
  if (!dbUrl || !rateLimitSecret) {
    sendNormalizedResponse(res, { status: 503, body: { error: 'service_not_configured' } });
    return;
  }

  let rawBody = '';
  try {
    if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
      rawBody = await readRawBody(req, 20 * 1024);
    }
  } catch {
    sendNormalizedResponse(res, { status: 413, body: { error: 'payload_size_rejected' } });
    return;
  }

  const parsedCap = Number.parseInt(process.env['DAILY_REPORT_CAP'] ?? '5000', 10);
  const out = await handleReportRequest(normalizeIncomingRequest(req, rawBody), {
    db: createNeonExecutor(dbUrl),
    allowedOrigins: resolveAllowedOrigins(),
    cronSecret: process.env['CRON_SECRET'] ?? '',
    rateLimitSecret,
    dailyReportCap: Number.isFinite(parsedCap) && parsedCap > 0 ? parsedCap : 5000,
  });
  sendNormalizedResponse(res, out);
}
