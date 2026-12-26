import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteAllUserData,
  ensureDefaultProfile,
  exportAllBackupData,
  getSessionOnlyMode,
  PaperLedgerDb,
  restoreBackupData,
  saveSessionIfAllowed,
  setSessionOnlyMode,
} from '../../src/storage/db';
import { createBackupEnvelope, openBackupEnvelope } from '../../src/lib/cryptoBackup';

describe('Storage & Session-only defaults', () => {
  let testDb: PaperLedgerDb;

  beforeEach(() => {
    testDb = new PaperLedgerDb(`test_storage_${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('defaults session-only mode to ON and blocks persisting sessions', async () => {
    expect(await getSessionOnlyMode(testDb)).toBe(true);
    const saved = await saveSessionIfAllowed(
      {
        id: 's1',
        profileId: 'p1',
        updatedAt: new Date().toISOString(),
        dataJson: '{"rows":[{"narration":"SECRET_ROW"}]}',
      },
      testDb,
    );
    expect(saved).toBe(false);
    expect(await testDb.sessions.count()).toBe(0);
  });

  it('allows saving sessions when OFF and wipes them when switched back ON', async () => {
    await setSessionOnlyMode(false, testDb);
    const saved = await saveSessionIfAllowed(
      {
        id: 's1',
        profileId: 'p1',
        updatedAt: new Date().toISOString(),
        dataJson: '{"rows":[]}',
      },
      testDb,
    );
    expect(saved).toBe(true);
    expect(await testDb.sessions.count()).toBe(1);

    await setSessionOnlyMode(true, testDb);
    expect(await testDb.sessions.count()).toBe(0);
  });

  it('deleteAllUserData clears all tables completely', async () => {
    const profile = await ensureDefaultProfile(testDb);
    await testDb.localReports.put({
      reportId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      outcome: 'success',
      summary: 'test',
      payloadJson: '{}',
      sentToServer: false,
    });
    await testDb.reportQueue.put({
      reportId: crypto.randomUUID(),
      kind: 'conversion_report',
      revision: 1,
      queuedAt: new Date().toISOString(),
      payloadJson: '{}',
    });
    expect(profile.name).toBe('Default Workspace');

    await deleteAllUserData(testDb);
    expect(await testDb.profiles.count()).toBe(0);
    expect(await testDb.settings.count()).toBe(0);
    expect(await testDb.localReports.count()).toBe(0);
    expect(await testDb.reportQueue.count()).toBe(0);
    expect(await testDb.sessions.count()).toBe(0);
  });
});

describe('Web Crypto Backup & Restore', () => {
  let testDb: PaperLedgerDb;

  beforeEach(() => {
    testDb = new PaperLedgerDb(`test_backup_${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('round-trips plain JSON backup excluding sessions', async () => {
    await ensureDefaultProfile(testDb);
    await setSessionOnlyMode(false, testDb);
    await saveSessionIfAllowed(
      {
        id: 's1',
        profileId: 'p1',
        updatedAt: new Date().toISOString(),
        dataJson: '{"secret":"DO_NOT_EXPORT"}',
      },
      testDb,
    );

    const backup = await exportAllBackupData(testDb);
    expect(JSON.stringify(backup)).not.toContain('DO_NOT_EXPORT');

    const env = await createBackupEnvelope(backup);
    expect(env.encrypted).toBe(false);
    const reopened = await openBackupEnvelope(JSON.stringify(env));

    await deleteAllUserData(testDb);
    await restoreBackupData(reopened, testDb);
    expect(await testDb.profiles.count()).toBe(1);
    expect(await testDb.sessions.count()).toBe(0);
  });

  it('encrypts with AES-256-GCM + PBKDF2 and rejects missing/wrong passphrase', async () => {
    const secret = { schemaVersion: 1, profiles: [{ id: '1', name: 'CONFIDENTIAL_CLIENT_NAME' }] };
    const env = await createBackupEnvelope(secret, 'ledger-pass-2026');
    const serialized = JSON.stringify(env);

    expect(env.encrypted).toBe(true);
    expect(serialized).not.toContain('CONFIDENTIAL_CLIENT_NAME');
    expect(serialized).not.toContain('ledger-pass-2026');

    await expect(openBackupEnvelope(serialized)).rejects.toThrow('PASSPHRASE_REQUIRED');
    await expect(openBackupEnvelope(serialized, 'wrong-passphrase')).rejects.toThrow(
      'Incorrect passphrase',
    );
    const decrypted = await openBackupEnvelope(serialized, 'ledger-pass-2026');
    expect(decrypted).toEqual(secret);
  });
});
