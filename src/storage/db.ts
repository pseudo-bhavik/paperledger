import Dexie, { type EntityTable } from 'dexie';

export interface AppSetting {
  key: string;
  value: boolean | string | number | null;
}

export interface ClientProfile {
  id: string;
  name: string;
  defaultBankLedger: string;
  defaultExportProfile: string;
  periodStart: string;
  periodEnd: string;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerRuleRecord {
  id: string;
  profileId: string;
  pattern: string;
  isRegex: boolean;
  direction: 'debit' | 'credit' | 'both';
  minPaise: number | null;
  maxPaise: number | null;
  ledgerName: string;
  voucherType: 'Payment' | 'Receipt' | 'Contra' | 'Journal';
  priority: number;
  source: 'manual' | 'learned';
  createdAt: string;
}

export interface MasterLedgerRecord {
  id: string;
  profileId: string;
  name: string;
  parentGroup: string;
  importedAt: string;
}

export interface SavedTemplateRecord {
  id: string;
  name: string;
  json: string;
  createdAt: string;
}

export interface ExportHistoryRecord {
  id: string;
  profileId: string;
  exportProfile: string;
  voucherIds: string[];
  voucherCount: number;
  createdAt: string;
}

export interface LocalDiagnosticReport {
  reportId: string;
  createdAt: string;
  outcome: 'success' | 'failed' | 'cancelled';
  summary: string;
  payloadJson: string;
  sentToServer: boolean;
}

export interface QueuedSanitisedReport {
  reportId: string;
  kind: 'conversion_report' | 'layout_skeleton' | 'tally_feedback';
  revision: number;
  queuedAt: string;
  payloadJson: string;
}

export interface SavedSessionRecord {
  id: string;
  profileId: string;
  updatedAt: string;
  dataJson: string;
}

export class PaperLedgerDb extends Dexie {
  settings!: EntityTable<AppSetting, 'key'>;
  profiles!: EntityTable<ClientProfile, 'id'>;
  ledgerRules!: EntityTable<LedgerRuleRecord, 'id'>;
  masters!: EntityTable<MasterLedgerRecord, 'id'>;
  templates!: EntityTable<SavedTemplateRecord, 'id'>;
  exportHistory!: EntityTable<ExportHistoryRecord, 'id'>;
  localReports!: EntityTable<LocalDiagnosticReport, 'reportId'>;
  reportQueue!: EntityTable<QueuedSanitisedReport, 'reportId'>;
  sessions!: EntityTable<SavedSessionRecord, 'id'>;

  constructor(name = 'paperledger_local_v1') {
    super(name);
    this.version(1).stores({
      settings: 'key',
      profiles: 'id, name, updatedAt',
      ledgerRules: 'id, profileId, priority',
      masters: 'id, profileId, name',
      templates: 'id, name',
      exportHistory: 'id, profileId, createdAt',
      localReports: 'reportId, createdAt, outcome',
      reportQueue: 'reportId, kind, queuedAt',
      sessions: 'id, profileId, updatedAt',
    });
    // Upgrade reportQueue to composite primary key [reportId+kind] matching Postgres (report_id, kind).
    this.version(2)
      .stores({
        reportQueue: '[reportId+kind], kind, queuedAt',
      })
      .upgrade(async (tx) => {
        const items = await tx.table('reportQueue').toArray();
        for (const item of items) {
          if (typeof (item as QueuedSanitisedReport).revision !== 'number') {
            (item as QueuedSanitisedReport).revision = 1;
            await tx.table('reportQueue').put(item);
          }
        }
      });
  }
}

export const db = new PaperLedgerDb();

export const SETTING_KEYS = {
  SESSION_ONLY: 'sessionOnly',
  ACTIVE_PROFILE_ID: 'activeProfileId',
  DIAGNOSTIC_CONSENT: 'diagnosticConsent',
  DIAGNOSTIC_PROMPT_SEEN: 'diagnosticPromptSeen',
  DIAGNOSTIC_CONSENT_UPDATED_AT: 'diagnosticConsentUpdatedAt',
} as const;

export async function getSessionOnlyMode(database: PaperLedgerDb = db): Promise<boolean> {
  const rec = await database.settings.get(SETTING_KEYS.SESSION_ONLY);
  // Session-only mode is ON by default for statement rows and images.
  if (!rec || typeof rec.value !== 'boolean') return true;
  return rec.value;
}

export async function setSessionOnlyMode(
  enabled: boolean,
  database: PaperLedgerDb = db,
): Promise<void> {
  await database.settings.put({ key: SETTING_KEYS.SESSION_ONLY, value: enabled });
  if (enabled) {
    // Switching session-only back ON immediately clears any previously saved sessions.
    await database.sessions.clear();
  }
}

export async function saveSessionIfAllowed(
  record: SavedSessionRecord,
  database: PaperLedgerDb = db,
): Promise<boolean> {
  const sessionOnly = await getSessionOnlyMode(database);
  if (sessionOnly) {
    return false;
  }
  await database.sessions.put(record);
  return true;
}

export async function ensureDefaultProfile(
  database: PaperLedgerDb = db,
): Promise<ClientProfile> {
  const existing = await database.profiles.toArray();
  if (existing.length > 0 && existing[0]) {
    const active = await database.settings.get(SETTING_KEYS.ACTIVE_PROFILE_ID);
    const matched =
      typeof active?.value === 'string'
        ? existing.find((p) => p.id === active.value)
        : undefined;
    if (matched) return matched;
    await database.settings.put({ key: SETTING_KEYS.ACTIVE_PROFILE_ID, value: existing[0].id });
    return existing[0];
  }

  const now = new Date().toISOString();
  const profile: ClientProfile = {
    id: globalThis.crypto.randomUUID(),
    name: 'Default Workspace',
    defaultBankLedger: '',
    defaultExportProfile: 'tallyprime_current',
    periodStart: '',
    periodEnd: '',
    createdAt: now,
    updatedAt: now,
  };
  await database.profiles.put(profile);
  await database.settings.put({ key: SETTING_KEYS.ACTIVE_PROFILE_ID, value: profile.id });
  return profile;
}

export async function exportAllBackupData(database: PaperLedgerDb = db) {
  const [settings, profiles, ledgerRules, masters, templates, exportHistory] = await Promise.all([
    database.settings.toArray(),
    database.profiles.toArray(),
    database.ledgerRules.toArray(),
    database.masters.toArray(),
    database.templates.toArray(),
    database.exportHistory.toArray(),
  ]);
  // Explicitly excludes sessions (statement rows/images) and diagnostic queues.
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    settings,
    profiles,
    ledgerRules,
    masters,
    templates,
    exportHistory,
  };
}

export async function restoreBackupData(
  payload: unknown,
  database: PaperLedgerDb = db,
): Promise<void> {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Backup payload is invalid.');
  }
  const data = payload as Record<string, unknown>;
  if (data.schemaVersion !== 1 || !Array.isArray(data.profiles)) {
    throw new Error('Unsupported backup schema version.');
  }

  await database.transaction(
    'rw',
    [
      database.settings,
      database.profiles,
      database.ledgerRules,
      database.masters,
      database.templates,
      database.exportHistory,
    ],
    async () => {
      if (Array.isArray(data.settings)) {
        await database.settings.bulkPut(data.settings as AppSetting[]);
      }
      await database.profiles.bulkPut(data.profiles as ClientProfile[]);
      if (Array.isArray(data.ledgerRules)) {
        await database.ledgerRules.bulkPut(data.ledgerRules as LedgerRuleRecord[]);
      }
      if (Array.isArray(data.masters)) {
        await database.masters.bulkPut(data.masters as MasterLedgerRecord[]);
      }
      if (Array.isArray(data.templates)) {
        await database.templates.bulkPut(data.templates as SavedTemplateRecord[]);
      }
      if (Array.isArray(data.exportHistory)) {
        await database.exportHistory.bulkPut(data.exportHistory as ExportHistoryRecord[]);
      }
    },
  );
}

export async function deleteAllUserData(database: PaperLedgerDb = db): Promise<void> {
  await database.transaction(
    'rw',
    [
      database.settings,
      database.profiles,
      database.ledgerRules,
      database.masters,
      database.templates,
      database.exportHistory,
      database.localReports,
      database.reportQueue,
      database.sessions,
    ],
    async () => {
      await Promise.all([
        database.settings.clear(),
        database.profiles.clear(),
        database.ledgerRules.clear(),
        database.masters.clear(),
        database.templates.clear(),
        database.exportHistory.clear(),
        database.localReports.clear(),
        database.reportQueue.clear(),
        database.sessions.clear(),
      ]);
    },
  );
  if (typeof localStorage !== 'undefined') {
    localStorage.clear();
  }
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.clear();
  }
}
