import { useCallback, useEffect, useState } from 'react';
import { Layout } from './components/Layout';
import {
  flushReportQueue,
  getDiagnosticConsentState,
  setDiagnosticConsent,
  type DiagnosticConsentState,
} from './diagnostics/consent';
import { pathToRoute, ROUTE_PATHS, type RouteId } from './lib/routes';
import { AdminPage } from './pages/AdminPage';
import { ConverterPage } from './pages/ConverterPage';
import { GuidesPage } from './pages/GuidesPage';
import { HomePage } from './pages/HomePage';
import { LedgerRulesPage } from './pages/LedgerRulesPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { SupportedBanksPage } from './pages/SupportedBanksPage';
import type { ImportedMasterLedger } from './ledger/mastersImport';
import { BankTemplateSchema, type BankTemplate } from './templates/schema';
import {
  db,
  deleteAllUserData,
  ensureDefaultProfile,
  getSessionOnlyMode,
  setSessionOnlyMode,
  SETTING_KEYS,
  type ClientProfile,
  type LedgerRuleRecord,
  type LocalDiagnosticReport,
} from './storage/db';

interface AppProps {
  swReady: boolean;
}

const DEFAULT_CONSENT: DiagnosticConsentState = {
  consented: false,
  promptSeen: false,
  updatedAt: null,
  queuedCount: 0,
};

export function App({ swReady }: AppProps) {
  const [route, setRoute] = useState<RouteId>(() => pathToRoute(window.location.pathname));
  const [online, setOnline] = useState<boolean>(() => navigator.onLine);
  const [sessionOnly, setSessionOnly] = useState<boolean>(true);
  const [profiles, setProfiles] = useState<ClientProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [consent, setConsent] = useState<DiagnosticConsentState>(DEFAULT_CONSENT);
  const [localReports, setLocalReports] = useState<LocalDiagnosticReport[]>([]);
  const [customTemplates, setCustomTemplates] = useState<BankTemplate[]>([]);
  const [knownMasterNames, setKnownMasterNames] = useState<string[]>([]);
  const [ledgerRules, setLedgerRules] = useState<LedgerRuleRecord[]>([]);
  const [previouslyExportedIds, setPreviouslyExportedIds] = useState<Set<string>>(() => new Set());

  const loadState = useCallback(async () => {
    const active = await ensureDefaultProfile();
    const [allProfiles, sessionFlag, consentState, reports, savedTplRows, masterRows, histRows, ruleRows] =
      await Promise.all([
        db.profiles.orderBy('updatedAt').reverse().toArray(),
        getSessionOnlyMode(),
        getDiagnosticConsentState(),
        db.localReports.orderBy('createdAt').reverse().toArray(),
        db.templates.toArray(),
        db.masters.where('profileId').equals(active.id).toArray(),
        db.exportHistory.where('profileId').equals(active.id).toArray(),
        db.ledgerRules.where('profileId').equals(active.id).toArray(),
      ]);
    const parsedTpls: BankTemplate[] = [];
    for (const row of savedTplRows) {
      try {
        parsedTpls.push(BankTemplateSchema.parse(JSON.parse(row.json)));
      } catch {
        // Ignore corrupted saved template entries safely.
      }
    }
    const histSet = new Set<string>();
    for (const h of histRows) {
      for (const id of h.voucherIds) histSet.add(id);
    }
    setProfiles(allProfiles);
    setActiveProfileId(active.id);
    setSessionOnly(sessionFlag);
    setConsent(consentState);
    setLocalReports(reports);
    setCustomTemplates(parsedTpls);
    setKnownMasterNames(masterRows.map((m) => m.name));
    setLedgerRules(ruleRows.sort((a, b) => b.priority - a.priority));
    setPreviouslyExportedIds(histSet);
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  useEffect(() => {
    const onPop = () => setRoute(pathToRoute(window.location.pathname));
    const onOnline = () => {
      setOnline(true);
      void flushReportQueue().then(() => loadState());
    };
    const onOffline = () => setOnline(false);
    window.addEventListener('popstate', onPop);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [loadState]);

  const navigate = useCallback((next: RouteId) => {
    const path = ROUTE_PATHS[next];
    if (window.location.pathname !== path) {
      window.history.pushState(null, '', path);
    }
    setRoute(next);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  const handleToggleSessionOnly = async (enabled: boolean) => {
    setSessionOnly(enabled);
    await setSessionOnlyMode(enabled);
  };

  const handleChangeConsent = async (consented: boolean) => {
    setConsent((prev) => ({
      ...prev,
      consented,
      promptSeen: true,
      queuedCount: consented ? prev.queuedCount : 0,
    }));
    const next = await setDiagnosticConsent(consented);
    setConsent(next);
  };

  const handleCreateProfile = async (name: string, defaultBankLedger: string) => {
    const now = new Date().toISOString();
    const profile: ClientProfile = {
      id: globalThis.crypto.randomUUID(),
      name,
      defaultBankLedger,
      defaultExportProfile: 'tallyprime_current',
      periodStart: '',
      periodEnd: '',
      createdAt: now,
      updatedAt: now,
    };
    await db.profiles.put(profile);
    await db.settings.put({ key: SETTING_KEYS.ACTIVE_PROFILE_ID, value: profile.id });
    await loadState();
  };

  const handleSelectProfile = async (id: string) => {
    await db.settings.put({ key: SETTING_KEYS.ACTIVE_PROFILE_ID, value: id });
    await loadState();
  };

  const handleImportMasters = async (ledgers: ImportedMasterLedger[]) => {
    const pid = activeProfileId ?? (await ensureDefaultProfile()).id;
    const now = new Date().toISOString();
    await db.masters.where('profileId').equals(pid).delete();
    await db.masters.bulkPut(
      ledgers.map((l) => ({
        id: globalThis.crypto.randomUUID(),
        profileId: pid,
        name: l.name,
        parentGroup: l.parentGroup,
        importedAt: now,
      })),
    );
    await loadState();
  };

  const handleRecordExport = async (exportProfile: string, voucherIds: string[]) => {
    const pid = activeProfileId ?? (await ensureDefaultProfile()).id;
    await db.exportHistory.put({
      id: globalThis.crypto.randomUUID(),
      profileId: pid,
      exportProfile,
      voucherIds,
      voucherCount: voucherIds.length,
      createdAt: new Date().toISOString(),
    });
    await loadState();
  };

  const handleDeleteProfile = async (id: string) => {
    await db.profiles.delete(id);
    await loadState();
  };

  const handleSaveRule = async (rule: LedgerRuleRecord) => {
    await db.ledgerRules.put(rule);
    await loadState();
  };

  const handleDeleteRule = async (id: string) => {
    await db.ledgerRules.delete(id);
    await loadState();
  };

  const handleImportRules = async (rules: LedgerRuleRecord[]) => {
    await db.ledgerRules.bulkPut(rules);
    await loadState();
  };

  const handleSaveTemplate = async (template: BankTemplate) => {
    await db.templates.put({
      id: template.templateId,
      name: template.displayName,
      json: JSON.stringify(template),
      createdAt: new Date().toISOString(),
    });
    await loadState();
  };

  const handleDeleteAll = async () => {
    await deleteAllUserData();
    await loadState();
  };

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;

  return (
    <Layout
      route={route}
      onNavigate={navigate}
      online={online}
      swReady={swReady}
      sessionOnly={sessionOnly}
    >
      {route === 'home' && <HomePage onNavigate={navigate} />}
      {route === 'converter' && (
        <ConverterPage
          activeProfile={activeProfile}
          sessionOnly={sessionOnly}
          onToggleSessionOnly={handleToggleSessionOnly}
          consent={consent}
          onChangeConsent={handleChangeConsent}
          localReports={localReports}
          customTemplates={customTemplates}
          knownMasterNames={knownMasterNames}
          ledgerRules={ledgerRules}
          previouslyExportedIds={previouslyExportedIds}
          onSaveTemplate={handleSaveTemplate}
          onImportMasters={handleImportMasters}
          onSaveRule={handleSaveRule}
          onRecordExport={handleRecordExport}
          onRefreshReports={loadState}
          onNavigate={navigate}
        />
      )}
      {route === 'banks' && <SupportedBanksPage />}
      {route === 'rules' && (
        <LedgerRulesPage
          profiles={profiles}
          activeProfileId={activeProfileId}
          ledgerRules={ledgerRules}
          knownMasterNames={knownMasterNames}
          onCreateProfile={handleCreateProfile}
          onSelectProfile={handleSelectProfile}
          onDeleteProfile={handleDeleteProfile}
          onSaveRule={handleSaveRule}
          onDeleteRule={handleDeleteRule}
          onImportRules={handleImportRules}
          onImportMasters={handleImportMasters}
          onRefreshAll={loadState}
        />
      )}
      {route === 'guides' && <GuidesPage />}
      {route === 'admin' && <AdminPage />}
      {route === 'privacy' && (
        <PrivacyPage
          sessionOnly={sessionOnly}
          onToggleSessionOnly={handleToggleSessionOnly}
          consent={consent}
          onChangeConsent={handleChangeConsent}
          localReports={localReports}
          swReady={swReady}
          onDeleteAll={handleDeleteAll}
        />
      )}
    </Layout>
  );
}
