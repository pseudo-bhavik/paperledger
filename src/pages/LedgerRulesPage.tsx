import { useRef, useState } from 'react';
import { triggerJsonDownload } from '../diagnostics/localReport';
import { parseUserAmountInput } from '../domain/money';
import { importMastersFromFile, type ImportedMasterLedger } from '../ledger/mastersImport';
import { exportRulesJson, importRulesJson, validateSafeRegex } from '../ledger/rulesEngine';
import { createBackupEnvelope, openBackupEnvelope } from '../lib/cryptoBackup';
import {
  exportAllBackupData,
  restoreBackupData,
  type ClientProfile,
  type LedgerRuleRecord,
} from '../storage/db';
import type { VoucherType } from '../types/statement';

interface LedgerRulesPageProps {
  profiles: ClientProfile[];
  activeProfileId: string | null;
  ledgerRules: LedgerRuleRecord[];
  knownMasterNames: string[];
  onCreateProfile: (name: string, bankLedger: string) => Promise<void>;
  onSelectProfile: (id: string) => Promise<void>;
  onDeleteProfile: (id: string) => Promise<void>;
  onSaveRule: (rule: LedgerRuleRecord) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onImportRules: (rules: LedgerRuleRecord[]) => Promise<void>;
  onImportMasters: (ledgers: ImportedMasterLedger[]) => Promise<void>;
  onRefreshAll: () => Promise<void>;
}

export function LedgerRulesPage({
  profiles,
  activeProfileId,
  ledgerRules,
  knownMasterNames,
  onCreateProfile,
  onSelectProfile,
  onDeleteProfile,
  onSaveRule,
  onDeleteRule,
  onImportRules,
  onImportMasters,
  onRefreshAll,
}: LedgerRulesPageProps) {
  const [name, setName] = useState('');
  const [bankLedger, setBankLedger] = useState('');
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [statusMessage, setStatusMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [pendingRestoreJson, setPendingRestoreJson] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rulesImportRef = useRef<HTMLInputElement | null>(null);
  const mastersRef = useRef<HTMLInputElement | null>(null);

  // Rule form state
  const [rulePattern, setRulePattern] = useState('');
  const [ruleIsRegex, setRuleIsRegex] = useState(false);
  const [ruleDir, setRuleDir] = useState<'debit' | 'credit' | 'both'>('both');
  const [ruleMinInr, setRuleMinInr] = useState('');
  const [ruleMaxInr, setRuleMaxInr] = useState('');
  const [ruleLedger, setRuleLedger] = useState('');
  const [ruleVoucherType, setRuleVoucherType] = useState<VoucherType>('Payment');
  const [rulePriority, setRulePriority] = useState(50);

  const handleAddProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    await onCreateProfile(trimmed, bankLedger.trim());
    setName('');
    setBankLedger('');
    setStatusMessage({ kind: 'ok', text: `Created local client profile "${trimmed}".` });
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProfileId || !rulePattern.trim() || !ruleLedger.trim()) return;
    if (ruleIsRegex) {
      const check = validateSafeRegex(rulePattern.trim());
      if (!check.safe) {
        setStatusMessage({ kind: 'err', text: check.error ?? 'Unsafe regex.' });
        return;
      }
    }
    const minPaise = ruleMinInr.trim() ? parseUserAmountInput(ruleMinInr) : null;
    const maxPaise = ruleMaxInr.trim() ? parseUserAmountInput(ruleMaxInr) : null;
    if ((ruleMinInr.trim() && minPaise === null) || (ruleMaxInr.trim() && maxPaise === null)) {
      setStatusMessage({ kind: 'err', text: 'Invalid amount range value.' });
      return;
    }

    await onSaveRule({
      id: globalThis.crypto.randomUUID(),
      profileId: activeProfileId,
      pattern: rulePattern.trim(),
      isRegex: ruleIsRegex,
      direction: ruleDir,
      minPaise,
      maxPaise,
      ledgerName: ruleLedger.trim(),
      voucherType: ruleVoucherType,
      priority: rulePriority,
      source: 'manual',
      createdAt: new Date().toISOString(),
    });
    setRulePattern('');
    setRuleLedger('');
    setRuleMinInr('');
    setRuleMaxInr('');
    setStatusMessage({ kind: 'ok', text: 'Ledger rule saved to active company profile.' });
  };

  const handleImportRulesFile = async (file: File | undefined) => {
    if (!file || !activeProfileId) return;
    try {
      const parsed = importRulesJson(await file.text(), activeProfileId);
      await onImportRules(parsed);
      setStatusMessage({ kind: 'ok', text: `Imported ${parsed.length} rule(s) into active profile.` });
    } catch (err: unknown) {
      setStatusMessage({ kind: 'err', text: err instanceof Error ? err.message : 'Invalid rules JSON.' });
    } finally {
      if (rulesImportRef.current) rulesImportRef.current.value = '';
    }
  };

  const handleImportMastersFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const ledgers = await importMastersFromFile(file);
      await onImportMasters(ledgers);
      setStatusMessage({ kind: 'ok', text: `Imported ${ledgers.length} Tally ledger master(s).` });
    } catch (err: unknown) {
      setStatusMessage({ kind: 'err', text: err instanceof Error ? err.message : 'Masters import failed.' });
    } finally {
      if (mastersRef.current) mastersRef.current.value = '';
    }
  };

  const handleExportBackup = async () => {
    try {
      const data = await exportAllBackupData();
      const envelope = await createBackupEnvelope(data, backupPassphrase || undefined);
      triggerJsonDownload(
        envelope.encrypted ? 'paperledger-backup-encrypted.json' : 'paperledger-backup.json',
        JSON.stringify(envelope, null, 2),
      );
      setBackupPassphrase('');
      setStatusMessage({
        kind: 'ok',
        text: envelope.encrypted
          ? 'Encrypted backup downloaded (AES-256-GCM + PBKDF2). Passphrase was not stored.'
          : 'Plain JSON backup downloaded. Passphrase encryption was left blank.',
      });
    } catch (err) {
      setStatusMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Backup export failed.',
      });
    }
  };

  const handlePickRestoreFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setPendingRestoreJson(text);
    setStatusMessage(null);
    try {
      const data = await openBackupEnvelope(text);
      await restoreBackupData(data);
      await onRefreshAll();
      setPendingRestoreJson(null);
      setStatusMessage({ kind: 'ok', text: 'Backup restored into local IndexedDB.' });
    } catch (err) {
      if (err instanceof Error && err.message === 'PASSPHRASE_REQUIRED') {
        setStatusMessage({
          kind: 'ok',
          text: 'This backup is encrypted. Enter its passphrase below and click Decrypt & restore.',
        });
      } else {
        setPendingRestoreJson(null);
        setStatusMessage({
          kind: 'err',
          text: err instanceof Error ? err.message : 'Could not restore backup.',
        });
      }
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDecryptRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingRestoreJson) return;
    try {
      const data = await openBackupEnvelope(pendingRestoreJson, restorePassphrase);
      await restoreBackupData(data);
      await onRefreshAll();
      setPendingRestoreJson(null);
      setRestorePassphrase('');
      setStatusMessage({ kind: 'ok', text: 'Encrypted backup decrypted and restored.' });
    } catch (err) {
      setStatusMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Incorrect passphrase or invalid backup.',
      });
    }
  };

  const activeName = profiles.find((p) => p.id === activeProfileId)?.name ?? 'Default Workspace';

  return (
    <div className="space-y-12">
      <div className="border-b border-rule pb-6">
        <p className="m-0 mb-2 text-xs font-medium tracking-[0.08em] uppercase text-ledger">
          Per-company profiles, rules &amp; encrypted backups
        </p>
        <h1 className="m-0 font-serif text-4xl font-medium text-ink">
          Client profiles &amp; ledger rules
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-muted">
          Rules and Tally masters stay isolated per company profile in local IndexedDB. Payment
          method (UPI/NEFT/RTGS/IMPS/NACH/ECS/ATM) is treated as a hint only; the counterparty and
          your rules decide the ledger.
        </p>
      </div>

      {statusMessage && (
        <div
          role={statusMessage.kind === 'err' ? 'alert' : 'status'}
          className={
            statusMessage.kind === 'err'
              ? 'border-l-2 border-error bg-error-soft px-4 py-3 text-sm text-error'
              : 'border-l-2 border-ledger bg-ledger-soft px-4 py-3 text-sm text-ledger-dark'
          }
        >
          {statusMessage.text}
        </div>
      )}

      {/* Client Profiles */}
      <section aria-labelledby="profiles-heading" className="grid gap-8 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <h2 id="profiles-heading" className="m-0 mb-3 font-serif text-2xl font-medium text-ink">
            Local client profiles
          </h2>
          <div className="overflow-x-auto border border-rule bg-paper-white">
            <table className="ledger-table text-sm">
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>Bank ledger</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {profiles.map((p) => {
                  const active = p.id === activeProfileId;
                  return (
                    <tr key={p.id}>
                      <td className="font-medium text-ink">
                        {p.name}
                        {active && (
                          <span className="ml-2 inline-block rounded-sm bg-ledger-soft px-1.5 py-0.5 text-[0.7rem] font-medium text-ledger">
                            Active
                          </span>
                        )}
                      </td>
                      <td className="font-mono text-xs text-ink-muted">
                        {p.defaultBankLedger || '—'}
                      </td>
                      <td className="text-right">
                        <div className="inline-flex items-center gap-2">
                          {!active && (
                            <button
                              type="button"
                              onClick={() => void onSelectProfile(p.id)}
                              className="rounded-sm border border-rule-strong px-2.5 py-1 text-xs font-medium text-ink hover:bg-paper-deep"
                            >
                              Switch
                            </button>
                          )}
                          {profiles.length > 1 && (
                            <button
                              type="button"
                              onClick={() => void onDeleteProfile(p.id)}
                              className="rounded-sm border border-error px-2.5 py-1 text-xs font-medium text-error hover:bg-error-soft"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleAddProfile(e)}
          className="border border-rule bg-paper-white p-5 lg:col-span-5"
        >
          <h3 className="m-0 mb-3 font-serif text-xl font-medium text-ink">Add client profile</h3>
          <div className="space-y-3">
            <div>
              <label htmlFor="profile-name" className="mb-1 block text-xs font-medium text-ink">
                Company / client label
              </label>
              <input
                id="profile-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Acme Traders FY 26-27"
                className="w-full rounded-sm border border-rule-strong bg-paper px-3 py-2 text-sm text-ink"
              />
            </div>
            <div>
              <label htmlFor="profile-bank" className="mb-1 block text-xs font-medium text-ink">
                Default Tally bank ledger (optional)
              </label>
              <input
                id="profile-bank"
                type="text"
                value={bankLedger}
                onChange={(e) => setBankLedger(e.target.value)}
                placeholder="e.g. HDFC Bank Current A/c"
                className="w-full rounded-sm border border-rule-strong bg-paper px-3 py-2 text-sm text-ink"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-sm bg-ledger px-4 py-2 text-sm font-medium text-paper hover:bg-ledger-dark"
            >
              Create local profile
            </button>
          </div>
        </form>
      </section>

      {/* Ledger Rules for active profile */}
      <section aria-labelledby="rules-heading" className="space-y-5 border-t border-rule pt-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="rules-heading" className="m-0 font-serif text-2xl font-medium text-ink">
              Ledger rules for {activeName} ({ledgerRules.length})
            </h2>
            <p className="m-0 mt-1 text-xs text-ink-muted">
              {knownMasterNames.length} Tally master ledger(s) imported for this profile.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="masters-page-input" className="cursor-pointer rounded-sm border border-rule-strong bg-paper-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-deep">
              Import Tally masters
            </label>
            <input
              id="masters-page-input"
              ref={mastersRef}
              type="file"
              accept=".xml,.xlsx,.xls,.csv"
              onChange={(e) => void handleImportMastersFile(e.target.files?.[0])}
              className="sr-only"
            />
            <button
              type="button"
              disabled={ledgerRules.length === 0}
              onClick={() => triggerJsonDownload('paperledger-rules.json', exportRulesJson(ledgerRules))}
              className="rounded-sm border border-rule-strong bg-paper-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-deep disabled:opacity-45"
            >
              Export rules JSON
            </button>
            <label htmlFor="rules-import-input" className="cursor-pointer rounded-sm border border-rule-strong bg-paper-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-deep">
              Import rules JSON
            </label>
            <input
              id="rules-import-input"
              ref={rulesImportRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleImportRulesFile(e.target.files?.[0])}
              className="sr-only"
            />
          </div>
        </div>

        <form onSubmit={(e) => void handleAddRule(e)} className="grid gap-3 border border-rule bg-paper-white p-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="lg:col-span-2">
            <label htmlFor="rule-pattern" className="mb-1 block text-xs font-medium text-ink">
              Counterparty keyword or regex
            </label>
            <input
              id="rule-pattern"
              required
              value={rulePattern}
              onChange={(e) => setRulePattern(e.target.value)}
              placeholder="e.g. OFFICE RENT or ACME SUPPLIERS"
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 text-sm text-ink"
            />
          </div>
          <div>
            <label htmlFor="rule-ledger" className="mb-1 block text-xs font-medium text-ink">
              Target Tally ledger
            </label>
            <input
              id="rule-ledger"
              required
              value={ruleLedger}
              onChange={(e) => setRuleLedger(e.target.value)}
              placeholder="e.g. Rent Expense"
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 text-sm text-ink"
            />
          </div>
          <div>
            <label htmlFor="rule-vch" className="mb-1 block text-xs font-medium text-ink">
              Voucher type
            </label>
            <select
              id="rule-vch"
              value={ruleVoucherType}
              onChange={(e) => setRuleVoucherType(e.target.value as VoucherType)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 text-sm text-ink"
            >
              <option value="Payment">Payment</option>
              <option value="Receipt">Receipt</option>
              <option value="Contra">Contra</option>
              <option value="Journal">Journal</option>
            </select>
          </div>
          <div>
            <label htmlFor="rule-dir" className="mb-1 block text-xs font-medium text-ink">
              Direction
            </label>
            <select
              id="rule-dir"
              value={ruleDir}
              onChange={(e) => setRuleDir(e.target.value as typeof ruleDir)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 text-sm text-ink"
            >
              <option value="both">Debit or Credit</option>
              <option value="debit">Debit only</option>
              <option value="credit">Credit only</option>
            </select>
          </div>
          <div>
            <label htmlFor="rule-min" className="mb-1 block text-xs font-medium text-ink">
              Min amount ₹ (optional)
            </label>
            <input id="rule-min" value={ruleMinInr} onChange={(e) => setRuleMinInr(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 font-mono text-sm" />
          </div>
          <div>
            <label htmlFor="rule-max" className="mb-1 block text-xs font-medium text-ink">
              Max amount ₹ (optional)
            </label>
            <input id="rule-max" value={ruleMaxInr} onChange={(e) => setRuleMaxInr(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 font-mono text-sm" />
          </div>
          <div>
            <label htmlFor="rule-prio" className="mb-1 block text-xs font-medium text-ink">
              Priority (higher wins)
            </label>
            <input id="rule-prio" type="number" min={0} max={1000} value={rulePriority} onChange={(e) => setRulePriority(Number(e.target.value) || 0)} className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 font-mono text-sm" />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-4">
            <label className="flex items-center gap-2 text-xs text-ink">
              <input type="checkbox" checked={ruleIsRegex} onChange={(e) => setRuleIsRegex(e.target.checked)} className="accent-ledger" />
              <span>Interpret pattern as regex (ReDoS-checked)</span>
            </label>
            <button type="submit" className="rounded-sm bg-ledger px-4 py-1.5 text-sm font-medium text-paper hover:bg-ledger-dark">
              Save rule
            </button>
          </div>
        </form>

        {ledgerRules.length > 0 && (
          <div className="overflow-x-auto border border-rule bg-paper-white">
            <table className="ledger-table text-xs">
              <thead>
                <tr>
                  <th>Pattern</th>
                  <th>Dir</th>
                  <th>Voucher</th>
                  <th>Ledger</th>
                  <th>Source</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {ledgerRules.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono text-ink">{r.pattern}{r.isRegex ? ' (regex)' : ''}</td>
                    <td className="text-ink-muted">{r.direction}</td>
                    <td>{r.voucherType}</td>
                    <td className="font-medium text-ink">{r.ledgerName}</td>
                    <td>
                      <span className="inline-block rounded-sm bg-paper-deep px-1.5 py-0.5 text-[0.7rem] text-ink-muted">
                        {r.source} · p{r.priority}
                      </span>
                    </td>
                    <td className="text-right">
                      <button type="button" onClick={() => void onDeleteRule(r.id)} className="rounded-sm border border-error px-2 py-0.5 text-error hover:bg-error-soft">
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Backup & Restore */}
      <section aria-labelledby="backup-heading" className="grid gap-6 border-t border-rule pt-10 md:grid-cols-2">
        <div className="border border-rule bg-paper-white p-5 sm:p-6">
          <h2 id="backup-heading" className="m-0 font-serif text-xl font-medium text-ink">
            Export local backup
          </h2>
          <p className="mt-2 mb-4 text-sm text-ink-muted">
            Exports profiles, settings, rules, masters, templates, and export history. Statement
            rows and diagnostic queues are excluded. Add a passphrase to encrypt with Web Crypto
            (AES-256-GCM + PBKDF2-SHA256).
          </p>
          <label htmlFor="backup-passphrase" className="mb-1 block text-xs font-medium text-ink">
            Optional encryption passphrase
          </label>
          <input
            id="backup-passphrase"
            type="password"
            autoComplete="new-password"
            value={backupPassphrase}
            onChange={(e) => setBackupPassphrase(e.target.value)}
            placeholder="Leave empty for plain JSON"
            className="mb-4 w-full rounded-sm border border-rule-strong bg-paper px-3 py-2 text-sm text-ink"
          />
          <button
            type="button"
            onClick={() => void handleExportBackup()}
            className="rounded-sm bg-ledger px-4 py-2 text-sm font-medium text-paper hover:bg-ledger-dark"
          >
            Download backup
          </button>
        </div>

        <div className="border border-rule bg-paper-white p-5 sm:p-6">
          <h2 className="m-0 font-serif text-xl font-medium text-ink">Restore local backup</h2>
          <p className="mt-2 mb-4 text-sm text-ink-muted">
            Select a PaperLedger backup JSON file. Encrypted files prompt for your passphrase and
            are decrypted strictly in browser memory.
          </p>
          <label htmlFor="restore-backup-file" className="mb-1 block text-xs font-medium text-ink">
            Backup JSON file
          </label>
          <input
            id="restore-backup-file"
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handlePickRestoreFile(e.target.files?.[0])}
            className="block w-full text-sm text-ink file:mr-3 file:rounded-sm file:border file:border-rule-strong file:bg-paper file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-ink hover:file:bg-paper-deep"
          />
          {pendingRestoreJson && (
            <form onSubmit={(e) => void handleDecryptRestore(e)} className="mt-4 space-y-2 border-t border-rule pt-4">
              <label htmlFor="restore-passphrase" className="block text-xs font-medium text-ink">
                Backup passphrase
              </label>
              <input
                id="restore-passphrase"
                type="password"
                required
                value={restorePassphrase}
                onChange={(e) => setRestorePassphrase(e.target.value)}
                className="w-full rounded-sm border border-rule-strong bg-paper px-3 py-2 text-sm text-ink"
              />
              <button
                type="submit"
                className="rounded-sm border border-ledger px-4 py-1.5 text-sm font-medium text-ledger hover:bg-ledger-soft"
              >
                Decrypt &amp; restore
              </button>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
