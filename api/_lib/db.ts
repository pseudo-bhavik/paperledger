import { neon } from '@neondatabase/serverless';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NormalizedRequest, NormalizedResponse } from './reportCore.js';
import type { DbExecutor, QueryResult } from './security.js';

export function createNeonExecutor(databaseUrl: string): DbExecutor {
  const sql = neon(databaseUrl, { fullResults: true });
  return {
    async query<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const res = await sql.query(text, params);
      return {
        rows: (res.rows ?? []) as T[],
        rowCount: typeof res.rowCount === 'number' ? res.rowCount : (res.rows?.length ?? 0),
      };
    },
  };
}

export function resolveAllowedOrigins(): string[] {
  const set = new Set<string>();
  const explicit = process.env['ALLOWED_ORIGINS'];
  if (explicit) {
    for (const part of explicit.split(',')) {
      const trimmed = part.trim().replace(/\/+$/, '');
      if (trimmed) set.add(trimmed);
    }
  }
  if (process.env['VERCEL_PROJECT_PRODUCTION_URL']) {
    set.add(`https://${process.env['VERCEL_PROJECT_PRODUCTION_URL']}`);
  }
  if (process.env['VERCEL_URL']) {
    set.add(`https://${process.env['VERCEL_URL']}`);
  }
  return Array.from(set);
}

export async function readRawBody(req: IncomingMessage, maxBytes = 24 * 1024): Promise<string> {
  // Support runtimes that already attached parsed req.body
  const maybeParsed = (req as IncomingMessage & { body?: unknown }).body;
  if (typeof maybeParsed === 'string') return maybeParsed;
  if (Buffer.isBuffer(maybeParsed)) return maybeParsed.toString('utf8');
  if (maybeParsed && typeof maybeParsed === 'object') return JSON.stringify(maybeParsed);

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function normalizeIncomingRequest(req: IncomingMessage, rawBody: string): NormalizedRequest {
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v;
  }
  const url = new URL(req.url ?? '/', 'http://localhost');
  const query: Record<string, string | undefined> = {};
  url.searchParams.forEach((v, k) => {
    query[k] = v;
  });
  return {
    method: req.method ?? 'GET',
    headers,
    query,
    rawBody,
  };
}

export function sendNormalizedResponse(res: ServerResponse, out: NormalizedResponse): void {
  res.statusCode = out.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (out.headers) {
    for (const [k, v] of Object.entries(out.headers)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(out.body));
}
