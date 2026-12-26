import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleAdminRequest } from '../../api/_lib/adminCore';
import { handleReportRequest } from '../../api/_lib/reportCore';
import type { DbExecutor } from '../../api/_lib/security';
import {
  buildConversionReportPayload,
  createTelemetrySession,
} from '../../src/diagnostics/reportBuilder';
import {
  CONSENT_VERSION,
  validateReportPayload,
  type ConversionReport,
} from '../../src/diagnostics/schema';
import { asPaise, ZERO_PAISE } from '../../src/domain/money';
import { validateStatement } from '../../src/domain/validation';
import type { StatementDocument, StatementMetadata, StatementRow } from '../../src/types/statement';

const ORIGIN = 'https://paperledger.vercel.app';
const CRON_SECRET = 'test-cron-secret-999';
const ADMIN_PASSWORD = 'test-admin-password-strong!';
const SESSION_SECRET = 'test-session-secret-xyz';
const RL_SECRET = 'test-rl-secret-abc';

const MIGRATION_SQL = fs.readFileSync(
  path.resolve('db/migrations/001_diagnostic_reports.sql'),
  'utf8',
);

const ZERO_FIELDS = { date: 0, debit: 0, credit: 0, balance: 0, reference: 0, narration: 0 };

function makeReport(overrides: Partial<ConversionReport> = {}): ConversionReport {
  return {
    schemaVersion: 2,
    consentVersion: CONSENT_VERSION,
    kind: 'conversion_report',
    reportId: '5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08',
    revision: 1,
    trigger: 'conversion_complete',
    appVersion: '0.1.0-beta.1',
    parserVersion: '0.1.0',
    releaseId: 'build-test-001',
    outcome: 'success',
    environment: { browser: 'chromium', browserMajor: 141, os: 'windows', memoryClass: '8GB' },
    input: {
      type: 'pdf',
      pageCount: 1,
      sizeBand: '100KB-1MB',
      mode: 'digital',
      passwordProtected: false,
      scanQuality: null,
    },
    bank: { detectedBankId: 'hdfc', templateId: 'hdfc_v1' },
    extraction: { rowCount: 10, rowsFlagged: 0, rowsAutoHealed: 0, rowsEdited: 0 },
    validation: {
      initialGatesFailed: [],
      initialGatesNotRun: ['SUMMARY_TOTALS'],
      finalGatesPassed: [
        'BAL_CHAIN',
        'OPEN_CLOSE',
        'ONE_SIDE_AMOUNT',
        'DATE_PERIOD',
        'DATE_ORDER',
        'PAGE_CONT',
        'NO_DUPES',
        'CONFIDENCE_OK',
        'REF_CROSSCHECK',
      ],
      finalGatesFailed: [],
      finalGatesNotRun: ['SUMMARY_TOTALS'],
      flaggedRowsTotal: 0,
      flaggedRowsConfirmed: 0,
      allFlaggedConfirmed: true,
      failedRowCountsByGate: {
        BAL_CHAIN: 0,
        OPEN_CLOSE: 0,
        SUMMARY_TOTALS: 0,
        ONE_SIDE_AMOUNT: 0,
        DATE_PERIOD: 0,
        DATE_ORDER: 0,
        PAGE_CONT: 0,
        NO_DUPES: 0,
        CONFIDENCE_OK: 0,
        REF_CROSSCHECK: 0,
      },
    },
    initialErrorCodes: [],
    finalErrorCodes: [],
    fieldFeedback: {
      verifiedEditedByUser: { ...ZERO_FIELDS },
      autoHealsReverted: { ...ZERO_FIELDS },
      flaggedConfirmedUnchanged: { ...ZERO_FIELDS },
    },
    ocr: null,
    timingsMs: {
      load: 10,
      parse: 20,
      qualityGate: 0,
      preprocess: 0,
      ocrPaddle: 0,
      ocrTesseract: 0,
      validate: 5,
      heal: 0,
      export: 0,
      roundTrip: 0,
    },
    memory: { failures: 0, oomRecovered: false, canvasDownscaled: false },
    export: { profile: 'none', xmlRoundTrip: 'not_run' },
    stackFrames: [],
    ...overrides,
  };
}

let pg: PGlite;
let db: DbExecutor;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(MIGRATION_SQL);
  db = {
    async query<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
      const res = await pg.query<T>(text, params);
      return {
        rows: res.rows,
        rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0),
      };
    },
  };
});

beforeEach(async () => {
  await pg.exec('TRUNCATE diagnostic_reports, rate_limits');
});

afterAll(async () => {
  await pg.close();
});

const baseDeps = (now?: () => Date, dailyReportCap?: number) => ({
  db,
  allowedOrigins: [ORIGIN],
  cronSecret: CRON_SECRET,
  rateLimitSecret: RL_SECRET,
  ...(dailyReportCap !== undefined ? { dailyReportCap } : {}),
  ...(now ? { now } : {}),
});

describe('/api/report + Postgres (PGlite) integration', () => {
  it('stores post-conversion edits & reverted auto-heals via higher revision and blocks stale retries', async () => {
    const rev1 = makeReport({ revision: 1, trigger: 'conversion_complete' });
    const r1 = await handleReportRequest(
      {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        query: {},
        rawBody: JSON.stringify(rev1),
      },
      baseDeps(),
    );
    expect(r1.status).toBe(201);
    expect(r1.body['stored']).toBe(true);

    // User edits a verified debit + reverts an auto-healed balance + confirms flagged cell -> revision 2 on session_end
    const rev2 = makeReport({
      revision: 2,
      trigger: 'session_end',
      extraction: { rowCount: 10, rowsFlagged: 1, rowsAutoHealed: 1, rowsEdited: 2 },
      fieldFeedback: {
        verifiedEditedByUser: { ...ZERO_FIELDS, debit: 1 },
        autoHealsReverted: { ...ZERO_FIELDS, balance: 1 },
        flaggedConfirmedUnchanged: { ...ZERO_FIELDS, date: 1 },
      },
      validation: {
        ...rev1.validation,
        flaggedRowsTotal: 1,
        flaggedRowsConfirmed: 1,
        allFlaggedConfirmed: true,
      },
    });
    const r2 = await handleReportRequest(
      {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        query: {},
        rawBody: JSON.stringify(rev2),
      },
      baseDeps(),
    );
    expect(r2.status).toBe(201);
    expect(r2.body['revision']).toBe(2);

    // Late retry of revision 1 MUST NOT overwrite revision 2!
    const stale = await handleReportRequest(
      {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        query: {},
        rawBody: JSON.stringify(rev1),
      },
      baseDeps(),
    );
    expect(stale.status).toBe(200);
    expect(stale.body['stored']).toBe(false);
    expect(stale.body['reason']).toBe('stale_revision');

    const dbCheck = await db.query<{
      revision: number;
      trigger: string;
      verified_edited_total: number;
      auto_heals_reverted_total: number;
      all_flagged_confirmed: boolean;
    }>(
      `SELECT revision, trigger, verified_edited_total, auto_heals_reverted_total, all_flagged_confirmed
       FROM diagnostic_reports WHERE report_id = $1::uuid AND kind = 'conversion_report'`,
      [rev1.reportId],
    );
    expect(dbCheck.rows[0]).toEqual({
      revision: 2,
      trigger: 'session_end',
      verified_edited_total: 1,
      auto_heals_reverted_total: 1,
      all_flagged_confirmed: true,
    });

    // Assert raw IP address is NEVER stored in either table!
    const rlDump = await db.query<{ bucket_key: string }>('SELECT bucket_key FROM rate_limits');
    expect(JSON.stringify(rlDump.rows)).not.toContain('203.0.113.10');
  });

  it('keeps tally_feedback revision monotonic, layout_skeleton idempotent, and supports all 3 kinds under PK (report_id, kind)', async () => {
    const id = 'a1b2c3d4-1111-4222-8333-444455556666';
    const post = (body: unknown) =>
      handleReportRequest(
        {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.4' },
          query: {},
          rawBody: JSON.stringify(body),
        },
        baseDeps(),
      );

    expect((await post(makeReport({ reportId: id }))).status).toBe(201);
    const skel = {
      schemaVersion: 2,
      consentVersion: CONSENT_VERSION,
      kind: 'layout_skeleton',
      reportId: id,
      appVersion: '0.1.0-beta.1',
      bankId: 'unknown',
      templateId: 'any_bank_solver',
      layoutFingerprint: '0123456789abcdef',
      pageWidthHeightRatio: 707,
      columns: [{ index: 0, x0: 40, x1: 120, headerWord: 'date' }],
      sampleRows: [{ y: 200, lineCount: 1, cells: [{ col: 0, shape: '99/99/9999' }] }],
    };
    expect((await post(skel)).status).toBe(201);
    expect((await post(skel)).status).toBe(200); // idempotent DO NOTHING

    // tally_feedback rev 2 arrives first, then late retry rev 1
    expect(
      (
        await post({
          schemaVersion: 2,
          consentVersion: CONSENT_VERSION,
          kind: 'tally_feedback',
          reportId: id,
          revision: 2,
          appVersion: '0.1.0-beta.1',
          exportProfile: 'tallyprime_current',
          tallyVersion: 'tallyprime_6_plus',
          imported: true,
          errorCategory: 'none',
        })
      ).status,
    ).toBe(201);
    const staleFb = await post({
      schemaVersion: 2,
      consentVersion: CONSENT_VERSION,
      kind: 'tally_feedback',
      reportId: id,
      revision: 1,
      appVersion: '0.1.0-beta.1',
      exportProfile: 'tallyprime_current',
      tallyVersion: 'tallyprime_4_5',
      imported: false,
      errorCategory: 'invalid_xml',
    });
    expect(staleFb.body['stored']).toBe(false);

    // DELETE rejects query string ID, accepts body ID and removes all 3 kinds
    const badDel = await handleReportRequest(
      {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        query: { reportId: id },
        rawBody: JSON.stringify({ reportId: id }),
      },
      baseDeps(),
    );
    expect(badDel.status).toBe(400);

    const goodDel = await handleReportRequest(
      {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        query: {},
        rawBody: JSON.stringify({ reportId: id }),
      },
      baseDeps(),
    );
    expect(goodDel.status).toBe(200);
    expect(goodDel.body).toEqual({ deleted: true, deletedKinds: 3 });

    const missingDel = await handleReportRequest(
      {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        query: {},
        rawBody: JSON.stringify({ reportId: id }),
      },
      baseDeps(),
    );
    expect(missingDel.status).toBe(404);
  });

  it('rejects bad Origin, enforces daily cap on new reports (while allowing revisions), and runs cron purge securely', async () => {
    const evilOrigin = await handleReportRequest(
      {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        query: {},
        rawBody: JSON.stringify(makeReport()),
      },
      baseDeps(),
    );
    expect(evilOrigin.status).toBe(403);

    const missingOrigin = await handleReportRequest(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        query: {},
        rawBody: JSON.stringify(makeReport()),
      },
      baseDeps(),
    );
    expect(missingOrigin.status).toBe(403);

    // Daily cap = 1 allows 1 new report + revision 2 of same report, blocks 2nd new report
    const id1 = '11111111-1111-4111-8111-111111111111';
    const id2 = '22222222-2222-4222-8222-222222222222';
    expect(
      (
        await handleReportRequest(
          { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, query: {}, rawBody: JSON.stringify(makeReport({ reportId: id1, revision: 1 })) },
          baseDeps(undefined, 1),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await handleReportRequest(
          { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, query: {}, rawBody: JSON.stringify(makeReport({ reportId: id1, revision: 2 })) },
          baseDeps(undefined, 1),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await handleReportRequest(
          { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, query: {}, rawBody: JSON.stringify(makeReport({ reportId: id2, revision: 1 })) },
          baseDeps(undefined, 1),
        )
      ).status,
    ).toBe(429);

    // Force id1 expired and test daily cron purge
    await pg.query(
      `UPDATE diagnostic_reports SET expires_at = NOW() - INTERVAL '1 day' WHERE report_id = $1::uuid`,
      [id1],
    );
    const badCron = await handleReportRequest(
      { method: 'GET', headers: { authorization: 'Bearer wrong' }, query: {}, rawBody: '' },
      baseDeps(),
    );
    expect(badCron.status).toBe(401);

    const okCron = await handleReportRequest(
      { method: 'GET', headers: { authorization: `Bearer ${CRON_SECRET}` }, query: {}, rawBody: '' },
      baseDeps(),
    );
    expect(okCron.status).toBe(200);
    expect(okCron.body['purgedReports']).toBe(1);
  });

  it('pins both verifiedEditedByUser and autoHealsReverted as Priority-0 on /api/admin and locks out brute-force logins', async () => {
    const adminDeps = {
      db,
      allowedOrigins: [ORIGIN],
      adminPassword: ADMIN_PASSWORD,
      sessionSecret: SESSION_SECRET,
      rateLimitSecret: RL_SECRET,
      secureCookie: false,
    };

    const unauth = await handleAdminRequest(
      { method: 'GET', headers: {}, query: {}, rawBody: '' },
      adminDeps,
    );
    expect(unauth.status).toBe(401);

    // 5 failed login attempts lock out admin login
    for (let i = 0; i < 5; i++) {
      const fail = await handleAdminRequest(
        {
          method: 'POST',
          headers: { origin: ORIGIN, 'x-forwarded-for': '203.0.113.55' },
          query: {},
          rawBody: JSON.stringify({ action: 'login', password: 'wrong' }),
        },
        adminDeps,
      );
      expect(fail.status).toBe(401);
    }
    const locked = await handleAdminRequest(
      {
        method: 'POST',
        headers: { origin: ORIGIN, 'x-forwarded-for': '203.0.113.55' },
        query: {},
        rawBody: JSON.stringify({ action: 'login', password: ADMIN_PASSWORD }),
      },
      adminDeps,
    );
    expect(locked.status).toBe(429);

    // Insert 3 reports: (A) normal failure, (B) autoHealsReverted ONLY, (C) verifiedEditedByUser
    const idA = 'aaaa1111-1111-4111-8111-111111111111';
    const idB = 'bbbb2222-2222-4222-8222-222222222222';
    const idC = 'cccc3333-3333-4333-8333-333333333333';
    for (const rep of [
      makeReport({ reportId: idA, finalErrorCodes: ['BAL_MISMATCH'] }),
      makeReport({
        reportId: idB,
        fieldFeedback: {
          verifiedEditedByUser: { ...ZERO_FIELDS },
          autoHealsReverted: { ...ZERO_FIELDS, credit: 2 },
          flaggedConfirmedUnchanged: { ...ZERO_FIELDS },
        },
      }),
      makeReport({
        reportId: idC,
        fieldFeedback: {
          verifiedEditedByUser: { ...ZERO_FIELDS, debit: 1 },
          autoHealsReverted: { ...ZERO_FIELDS },
          flaggedConfirmedUnchanged: { ...ZERO_FIELDS },
        },
      }),
    ]) {
      await handleReportRequest(
        { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.1' }, query: {}, rawBody: JSON.stringify(rep) },
        baseDeps(),
      );
    }

    // Legit caller from different IP logs in after clearing global lock in test
    await pg.exec('TRUNCATE rate_limits');
    const login = await handleAdminRequest(
      {
        method: 'POST',
        headers: { origin: ORIGIN, 'x-forwarded-for': '192.0.2.99' },
        query: {},
        rawBody: JSON.stringify({ action: 'login', password: ADMIN_PASSWORD }),
      },
      adminDeps,
    );
    expect(login.status).toBe(200);
    const cookie = (login.headers?.['Set-Cookie'] ?? '').split(';')[0]!;

    const summary = await handleAdminRequest(
      { method: 'GET', headers: { cookie }, query: {}, rawBody: '' },
      adminDeps,
    );
    expect(summary.status).toBe(200);
    const p0 = summary.body['priorityFailures'] as { reportId: string; verifiedEditedTotal: number; autoHealsRevertedTotal: number }[];
    // Both idC (verified edited) and idB (auto-heal reverted) are pinned; normal idA is excluded!
    expect(p0.map((r) => r.reportId)).toEqual([idC, idB]);
    expect(p0[1]?.autoHealsRevertedTotal).toBe(2);
    expect((summary.body['totals'] as { autoHealsRevertedReports: number }).autoHealsRevertedReports).toBe(1);
    expect((summary.body['totals'] as { verifiedEditedReports: number }).verifiedEditedReports).toBe(1);
  });

  it('rejects incomplete or overlapping gate partitions and enforces CONFIDENCE_OK lock until every flagged cell is confirmed', () => {
    const missingGate = makeReport();
    missingGate.validation.finalGatesNotRun = []; // SUMMARY_TOTALS missing!
    expect(() => validateReportPayload(missingGate)).toThrow();

    const meta: StatementMetadata = {
      fileName: 's.csv',
      fileSizeBytes: 200,
      inputType: 'csv',
      extractionMode: 'spreadsheet',
      passwordProtected: false,
      pageCount: 1,
      pageNumbersSeen: [1],
      declaredPageTotal: 1,
      pagesNeedingOcr: [],
      detectedBankId: 'hdfc',
      templateId: 'hdfc_v1',
      maskedAccountNo: null,
      ifsc: null,
      periodStart: '2026-04-01',
      periodEnd: '2026-04-30',
      openingBalancePaise: asPaise(100000),
      closingBalancePaise: asPaise(90000),
      printedTotalDebitPaise: null,
      printedTotalCreditPaise: null,
      printedTxnCount: null,
      detectedOrder: 'oldest_first',
      hasBalanceColumn: true,
      dateFormatUsed: 'dd/mm',
      dateAmbiguityPending: false,
      manualMappingRequired: false,
      rawGridForMapping: null,
      errorCodes: [],
      contentFingerprint: 'fp',
      timingsMs: { load: 0, parse: 0, validate: 0 },
    };

    const row: StatementRow = {
      id: 'r1',
      rowIndex: 0,
      page: 1,
      rowBBox: null,
      date: { value: '2026-04-01', rawText: '01/04/2026', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
      valueDate: { value: null, rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
      narration: { value: 'Rent', rawText: 'Rent', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
      reference: { value: '', rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
      debitPaise: { value: asPaise(10000), rawText: '100.00', confidence: 72, page: 1, bbox: null, status: 'needs_review', issues: [] },
      creditPaise: { value: null, rawText: '', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
      balancePaise: { value: asPaise(90000), rawText: '900.00', confidence: 100, page: 1, bbox: null, status: 'verified', issues: [] },
      voucherType: 'Payment',
      ledger: 'Suspense',
      status: 'needs_review',
      userConfirmed: false,
      isFlagged: true,
      flagReason: 'Low confidence',
      auditTrail: [],
    };

    // Flagged row unconfirmed -> SUMMARY_TOTALS is in gatesNotRun, CONFIDENCE_OK fails, export LOCKED
    const lockedVal = validateStatement([row], meta);
    expect(lockedVal.gatesNotRun).toEqual(['SUMMARY_TOTALS']);
    expect(lockedVal.gatesPassed).not.toContain('SUMMARY_TOTALS');
    expect(lockedVal.gatesFailed).toContain('CONFIDENCE_OK');
    expect(lockedVal.exportLocked).toBe(true);
    expect(lockedVal.allFlaggedConfirmed).toBe(false);

    // Build initial telemetry session, then confirm the flagged row unchanged -> CONFIDENCE_OK passes & recorded!
    const docBefore: StatementDocument = {
      id: 'd1',
      reportId: '5b6f3f2c-8b4d-4d21-9b3a-7f4e2a1c9d08',
      metadata: meta,
      rows: [row],
      validation: lockedVal,
      sourcePdfBytes: null,
      sourcePageDimensions: [],
      createdAt: '',
    };
    const session = createTelemetrySession(docBefore);
    const confirmedRow = { ...row, userConfirmed: true, isFlagged: false };
    const unlockedVal = validateStatement([confirmedRow], meta);
    expect(unlockedVal.gatesFailed).not.toContain('CONFIDENCE_OK');
    expect(unlockedVal.exportLocked).toBe(false);
    expect(unlockedVal.allFlaggedConfirmed).toBe(true);
    expect(unlockedVal.flaggedRowsConfirmed).toBe(1);

    const payload = buildConversionReportPayload(
      session,
      { ...docBefore, rows: [confirmedRow], validation: unlockedVal },
      'export',
      'success',
    );
    expect(payload.validation.finalGatesNotRun).toEqual(['SUMMARY_TOTALS']);
    expect(payload.validation.allFlaggedConfirmed).toBe(true);
    expect(payload.validation.flaggedRowsConfirmed).toBe(1);
    expect(payload.fieldFeedback.flaggedConfirmedUnchanged.debit).toBe(1);

    // Verify self-heal revert + verified edit tracking
    const rowVer: StatementRow = {
      ...row,
      id: 'r2',
      debitPaise: { ...row.debitPaise, confidence: 100, status: 'verified', value: asPaise(10000) },
      status: 'verified',
      isFlagged: false,
      userConfirmed: false,
      auditTrail: [],
    };
    const rowHealed: StatementRow = {
      ...row,
      id: 'r3',
      balancePaise: { ...row.balancePaise, value: ZERO_PAISE },
      auditTrail: [{ timestamp: '', field: 'balance', previousValue: '1.00', newValue: '0.00', source: 'self_heal', page: 1, bbox: null, note: 'heal' }],
    };
    const s2 = createTelemetrySession({ ...docBefore, rows: [rowVer, rowHealed] });
    const afterEdits = buildConversionReportPayload(
      s2,
      {
        ...docBefore,
        rows: [
          { ...rowVer, debitPaise: { ...rowVer.debitPaise, value: asPaise(12000) } },
          { ...rowHealed, balancePaise: { ...rowHealed.balancePaise, value: asPaise(100) } },
        ],
      },
      'session_end',
      'success',
    );
    expect(afterEdits.fieldFeedback.verifiedEditedByUser.debit).toBe(1);
    expect(afterEdits.fieldFeedback.autoHealsReverted.balance).toBe(1);
  });
});
