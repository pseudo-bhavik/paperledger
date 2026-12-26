import { REPORT_ENDPOINT_LIVE } from '../lib/version';
import { db, SETTING_KEYS, type PaperLedgerDb, type QueuedSanitisedReport } from '../storage/db';
import { validateReportPayload, type AnyReport } from './schema';

export interface DiagnosticConsentState {
  consented: boolean;
  promptSeen: boolean;
  updatedAt: string | null;
  queuedCount: number;
}

export async function getDiagnosticConsentState(
  database: PaperLedgerDb = db,
): Promise<DiagnosticConsentState> {
  const [consentRec, seenRec, updatedRec, queuedCount] = await Promise.all([
    database.settings.get(SETTING_KEYS.DIAGNOSTIC_CONSENT),
    database.settings.get(SETTING_KEYS.DIAGNOSTIC_PROMPT_SEEN),
    database.settings.get(SETTING_KEYS.DIAGNOSTIC_CONSENT_UPDATED_AT),
    database.reportQueue.count(),
  ]);

  return {
    consented: consentRec?.value === true,
    promptSeen: seenRec?.value === true,
    updatedAt: typeof updatedRec?.value === 'string' ? updatedRec.value : null,
    queuedCount,
  };
}

/**
 * Sets opt-in consent for sanitised beta diagnostic reports.
 * Withdrawing consent (consented = false) immediately drops any queued offline reports.
 */
export async function setDiagnosticConsent(
  consented: boolean,
  database: PaperLedgerDb = db,
): Promise<DiagnosticConsentState> {
  const now = new Date().toISOString();
  await database.transaction('rw', [database.settings, database.reportQueue], async () => {
    await database.settings.put({ key: SETTING_KEYS.DIAGNOSTIC_CONSENT, value: consented });
    await database.settings.put({ key: SETTING_KEYS.DIAGNOSTIC_PROMPT_SEEN, value: true });
    await database.settings.put({
      key: SETTING_KEYS.DIAGNOSTIC_CONSENT_UPDATED_AT,
      value: now,
    });
    if (!consented) {
      await database.reportQueue.clear();
    }
  });
  return getDiagnosticConsentState(database);
}

function getPayloadRevision(payload: AnyReport): number {
  return payload.kind === 'layout_skeleton' ? 1 : payload.revision;
}

/**
 * Strictly validates and queues a sanitised report locally ONLY when consent is ON.
 * Never lets an older revision overwrite a newer queued revision for the same (reportId, kind).
 */
export async function enqueueReportIfConsented(
  rawPayload: unknown,
  database: PaperLedgerDb = db,
): Promise<{ queued: boolean; sent?: boolean; reason?: 'consent_off' | 'stale_revision' }> {
  const consent = await database.settings.get(SETTING_KEYS.DIAGNOSTIC_CONSENT);
  if (consent?.value !== true) {
    return { queued: false, reason: 'consent_off' };
  }

  const validated = validateReportPayload(rawPayload);
  const rev = getPayloadRevision(validated);
  const existing = (await database.reportQueue
    .where('[reportId+kind]')
    .equals([validated.reportId, validated.kind])
    .first()) as QueuedSanitisedReport | undefined;

  if (existing && existing.revision >= rev) {
    return { queued: false, reason: 'stale_revision' };
  }

  const record: QueuedSanitisedReport = {
    reportId: validated.reportId,
    kind: validated.kind,
    revision: rev,
    queuedAt: new Date().toISOString(),
    payloadJson: JSON.stringify(validated),
  };
  await database.reportQueue.put(record);
  return { queued: true };
}

/**
 * Sends a single sanitised report to same-origin /api/report using keepalive fetch
 * (works even during pagehide/tab close), keeping it queued when offline or on failure.
 */
export async function sendOrQueueReport(
  rawPayload: unknown,
  opts: { keepalive?: boolean; database?: PaperLedgerDb } = {},
): Promise<{ queued: boolean; sent: boolean; reason?: 'consent_off' | 'stale_revision' | 'offline' | 'http_error' }> {
  const database = opts.database ?? db;
  const q = await enqueueReportIfConsented(rawPayload, database);
  if (!q.queued) {
    return { queued: false, sent: false, ...(q.reason ? { reason: q.reason } : {}) };
  }
  if (!REPORT_ENDPOINT_LIVE || typeof navigator === 'undefined' || !navigator.onLine) {
    return { queued: true, sent: false, reason: 'offline' };
  }

  const validated = validateReportPayload(rawPayload);
  const body = JSON.stringify(validated);
  try {
    const res = await fetch('/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: opts.keepalive === true,
      credentials: 'same-origin',
    });
    if (res.ok || res.status === 409) {
      // Remove from queue only if no newer revision replaced it while in flight.
      const current = (await database.reportQueue
        .where('[reportId+kind]')
        .equals([validated.reportId, validated.kind])
        .first()) as QueuedSanitisedReport | undefined;
      if (current && current.revision <= getPayloadRevision(validated)) {
        await database.reportQueue
          .where('[reportId+kind]')
          .equals([validated.reportId, validated.kind])
          .delete();
      }
      return { queued: false, sent: res.ok };
    }
    return { queued: true, sent: false, reason: 'http_error' };
  } catch {
    return { queued: true, sent: false, reason: 'offline' };
  }
}

/**
 * Flushes all queued offline reports when consent is ON and network is available.
 * If consent was turned OFF, clears the queue immediately and sends zero requests.
 */
export async function flushReportQueue(database: PaperLedgerDb = db): Promise<{ sent: number; remaining: number }> {
  const consent = await database.settings.get(SETTING_KEYS.DIAGNOSTIC_CONSENT);
  if (consent?.value !== true) {
    await database.reportQueue.clear();
    return { sent: 0, remaining: 0 };
  }
  if (!REPORT_ENDPOINT_LIVE || typeof navigator === 'undefined' || !navigator.onLine) {
    return { sent: 0, remaining: await database.reportQueue.count() };
  }

  const items = await database.reportQueue.toArray();
  let sent = 0;
  for (const item of items) {
    try {
      const res = await fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: item.payloadJson,
        credentials: 'same-origin',
      });
      if (res.ok || res.status === 409) {
        const cur = (await database.reportQueue
          .where('[reportId+kind]')
          .equals([item.reportId, item.kind])
          .first()) as QueuedSanitisedReport | undefined;
        if (cur && cur.revision <= item.revision) {
          await database.reportQueue
            .where('[reportId+kind]')
            .equals([item.reportId, item.kind])
            .delete();
        }
        if (res.ok) sent++;
      }
    } catch {
      // Leave in queue for next online retry.
    }
  }
  return { sent, remaining: await database.reportQueue.count() };
}

/**
 * Requests server-side deletion of all rows matching reportId.
 * Passes reportId strictly in the JSON request body (never the URL or query string).
 */
export async function deleteRemoteReportById(reportId: string): Promise<{ ok: boolean; status: number }> {
  const res = await fetch('/api/report', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reportId }),
    credentials: 'same-origin',
  });
  return { ok: res.ok, status: res.status };
}
