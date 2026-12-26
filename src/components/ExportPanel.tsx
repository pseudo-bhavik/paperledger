import { useMemo, useRef, useState } from 'react';
import {
  ALLOWLISTED_TALLY_ERROR_CATEGORIES,
  ALLOWLISTED_TALLY_VERSIONS,
  CONSENT_VERSION,
  TallyFeedbackSchema,
} from '../diagnostics/schema';
import { sendOrQueueReport } from '../diagnostics/consent';
import {
  exportReconciliationReportJson,
  exportStatementToCsv,
  exportStatementToJson,
  exportStatementToXlsxBytes,
  triggerBytesDownload,
} from '../export/otherFormats';
import { runExportPreflight } from '../export/preflight';
import {
  TALLY_EXPORT_PROFILE_LIST,
  TALLY_EXPORT_PROFILES,
  type ExportProfileId,
  type TallyEncoding,
  type TallyGroupName,
} from '../export/tallyProfiles';
import {
  buildSampleThreeVouchers,
  buildVoucherPlans,
  encodeXmlBytes,
  generateMastersXml,
  generateVouchersXml,
  splitVouchers,
  type TallyExportOptions,
} from '../export/tallyXml';
import { verifyXmlRoundTrip } from '../export/xmlRoundTrip';
import { importMastersFromFile, type ImportedMasterLedger } from '../ledger/mastersImport';
import { APP_VERSION, REPORT_ENDPOINT_LIVE, REPORT_SCHEMA_VERSION } from '../lib/version';
import type { ClientProfile } from '../storage/db';
import type { StatementDocument, VoucherType } from '../types/statement';

interface ExportPanelProps {
  doc: StatementDocument;
  activeProfile: ClientProfile | null;
  knownMasterNames: string[];
  previouslyExportedIds: Set<string>;
  onImportMasters: (ledgers: ImportedMasterLedger[]) => Promise<void>;
  onRecordExport: (exportProfile: string, voucherIds: string[]) => Promise<void>;
  onExported?: (
    exportProfile: ExportProfileId,
    xmlRoundTrip: 'not_run' | 'passed' | 'failed_mismatch' | 'failed_parse',
  ) => void;
  onClose: () => void;
}

const GROUPS: TallyGroupName[] = [
  'Bank Accounts',
  'Sundry Debtors',
  'Sundry Creditors',
  'Indirect Expenses',
  'Direct Expenses',
  'Indirect Incomes',
  'Cash-in-Hand',
  'Suspense A/c',
];

export function ExportPanel({
  doc,
  activeProfile,
  knownMasterNames,
  previouslyExportedIds,
  onImportMasters,
  onRecordExport,
  onExported,
  onClose,
}: ExportPanelProps) {
  const [profileId, setProfileId] = useState<ExportProfileId>('tallyprime_current');
  const profileSpec = TALLY_EXPORT_PROFILES[profileId];

  const [companyName, setCompanyName] = useState(activeProfile?.name === 'Default Workspace' ? '' : (activeProfile?.name ?? ''));
  const [bankLedgerName, setBankLedgerName] = useState(activeProfile?.defaultBankLedger || 'Bank Account');
  const [encoding, setEncoding] = useState<TallyEncoding>(profileSpec.defaultEncoding);
  const [voucherTypeOverride, setVoucherTypeOverride] = useState<VoucherType | 'auto'>('auto');
  const [numberingMode, setNumberingMode] = useState<'auto' | 'manual'>('auto');
  const [voucherNumberPrefix, setVoucherNumberPrefix] = useState('BNK/');
  const [narrationTemplate, setNarrationTemplate] = useState('{narration}');
  const [includeRefInNarration, setIncludeRefInNarration] = useState(true);
  const [includeBankAllocations, setIncludeBankAllocations] = useState(false);
  const [defaultLedgerGroup, setDefaultLedgerGroup] = useState<TallyGroupName>('Indirect Expenses');
  const [bankLedgerGroup, setBankLedgerGroup] = useState<TallyGroupName>('Bank Accounts');
  const [outputMode, setOutputMode] = useState<'vouchers' | 'masters' | 'both_separate'>('vouchers');
  const [splitMode, setSplitMode] = useState<'single' | 'by_month' | 'by_size'>('single');
  const [maxPerFile, setMaxPerFile] = useState(250);
  const [dateFrom, setDateFrom] = useState(doc.metadata.periodStart ?? '');
  const [dateTo, setDateTo] = useState(doc.metadata.periodEnd ?? '');

  const [status, setStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [roundTripStatus, setRoundTripStatus] = useState<string>('not_run');
  const [showFeedback, setShowFeedback] = useState(false);
  const [fbVersion, setFbVersion] = useState<(typeof ALLOWLISTED_TALLY_VERSIONS)[number]>('tallyprime_6_plus');
  const [fbImported, setFbImported] = useState<boolean>(true);
  const [fbCategory, setFbCategory] = useState<(typeof ALLOWLISTED_TALLY_ERROR_CATEGORIES)[number]>('none');
  const [fbStatus, setFbStatus] = useState<string | null>(null);
  const fbRevisionRef = useRef(0);

  const mastersInputRef = useRef<HTMLInputElement | null>(null);

  const exportOpts: TallyExportOptions = useMemo(
    () => ({
      profileId,
      companyName,
      bankLedgerName,
      encoding: profileSpec.allowedEncodings.includes(encoding)
        ? encoding
        : profileSpec.defaultEncoding,
      voucherTypeOverride,
      numberingMode,
      voucherNumberPrefix,
      narrationTemplate,
      includeRefInNarration,
      includeBankAllocations: profileSpec.supportsBankAllocations && includeBankAllocations,
      defaultLedgerGroup,
      bankLedgerGroup,
      ...(dateFrom ? { dateFrom } : {}),
      ...(dateTo ? { dateTo } : {}),
    }),
    [
      bankLedgerGroup,
      bankLedgerName,
      companyName,
      dateFrom,
      dateTo,
      defaultLedgerGroup,
      encoding,
      includeBankAllocations,
      includeRefInNarration,
      narrationTemplate,
      numberingMode,
      profileId,
      profileSpec.allowedEncodings,
      profileSpec.defaultEncoding,
      profileSpec.supportsBankAllocations,
      voucherNumberPrefix,
      voucherTypeOverride,
    ],
  );

  const planResult = useMemo(() => {
    try {
      return {
        ok: true as const,
        plan: buildVoucherPlans(doc.rows, exportOpts),
      };
    } catch (err: unknown) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : 'Cannot build voucher plans.',
      };
    }
  }, [doc.rows, exportOpts]);

  const preflight = useMemo(() => {
    if (!planResult.ok) return null;
    return runExportPreflight({
      vouchers: planResult.plan.vouchers,
      knownMasterNames,
      periodStart: activeProfile?.periodStart || null,
      periodEnd: activeProfile?.periodEnd || null,
      previouslyExportedIds,
    });
  }, [activeProfile?.periodEnd, activeProfile?.periodStart, knownMasterNames, planResult, previouslyExportedIds]);

  const handleProfileChange = (nextId: ExportProfileId) => {
    setProfileId(nextId);
    const spec = TALLY_EXPORT_PROFILES[nextId];
    if (!spec.allowedEncodings.includes(encoding)) {
      setEncoding(spec.defaultEncoding);
    }
    if (!spec.supportsBankAllocations) {
      setIncludeBankAllocations(false);
    }
  };

  const handleUploadMasters = async (file: File | undefined) => {
    if (!file) return;
    try {
      const ledgers = await importMastersFromFile(file);
      await onImportMasters(ledgers);
      setStatus({ kind: 'ok', text: `Imported ${ledgers.length} Tally ledger master(s) locally.` });
    } catch (err: unknown) {
      setStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Masters import failed.',
      });
    } finally {
      if (mastersInputRef.current) mastersInputRef.current.value = '';
    }
  };

  const downloadVerifiedXml = async (sampleOnly: boolean) => {
    if (doc.validation.exportLocked) {
      setStatus({ kind: 'err', text: 'Export is locked until all validation checks pass.' });
      return;
    }
    if (!planResult.ok) {
      setStatus({ kind: 'err', text: planResult.error });
      return;
    }
    const baseName = doc.metadata.fileName.replace(/\.[^.]+$/, '');
    const mime =
      exportOpts.encoding === 'utf-16le'
        ? 'application/xml;charset=utf-16le'
        : 'application/xml;charset=utf-8';

    const targetVouchers = sampleOnly
      ? buildSampleThreeVouchers(planResult.plan.vouchers, exportOpts).vouchers
      : planResult.plan.vouchers;
    const targetMasters = sampleOnly
      ? buildSampleThreeVouchers(planResult.plan.vouchers, exportOpts).masters
      : planResult.plan.masters;

    // 1. Masters XML (always safe to export before vouchers when requested).
    if (!sampleOnly && (outputMode === 'masters' || outputMode === 'both_separate')) {
      const mXml = generateMastersXml(targetMasters, exportOpts);
      triggerBytesDownload(
        `${baseName}-${profileId}-masters.xml`,
        encodeXmlBytes(mXml, exportOpts.encoding),
        mime,
      );
      if (outputMode === 'masters') {
        setStatus({
          kind: 'ok',
          text: `Downloaded Masters XML (${targetMasters.length} ledger(s)). Import Masters before Vouchers.`,
        });
        return;
      }
    }

    // 2. Vouchers XML — MANDATORY round-trip verification before download!
    const chunks = sampleOnly
      ? [{ label: 'sample-3', vouchers: targetVouchers }]
      : splitVouchers(targetVouchers, splitMode, maxPerFile);

    const exportedIds: string[] = [];
    for (const chunk of chunks) {
      const chunkDr = chunk.vouchers.reduce(
        (acc, v) => acc + v.entries.filter((e) => e.isBankLine && e.amountPaise > 0).reduce((s, e) => s + e.amountPaise, 0),
        0,
      ) as import('../types/statement').Paise;
      const chunkCr = chunk.vouchers.reduce(
        (acc, v) => acc + v.entries.filter((e) => e.isBankLine && e.amountPaise < 0).reduce((s, e) => s + -e.amountPaise, 0),
        0,
      ) as import('../types/statement').Paise;

      const xml = generateVouchersXml(chunk.vouchers, exportOpts);
      const rt = verifyXmlRoundTrip(xml, chunk.vouchers, chunkDr, chunkCr);
      setRoundTripStatus(rt.status);
      if (!rt.passed) {
        setStatus({
          kind: 'err',
          text: `XML round-trip check FAILED — download blocked: ${rt.mismatches[0] ?? 'Mismatch detected.'}`,
        });
        return;
      }

      const suffix = chunks.length === 1 && !sampleOnly ? '' : `-${chunk.label}`;
      triggerBytesDownload(
        `${baseName}-${profileId}-vouchers${suffix}.xml`,
        encodeXmlBytes(xml, exportOpts.encoding),
        mime,
      );
      exportedIds.push(...chunk.vouchers.map((v) => v.stableId));
    }

    if (!sampleOnly) {
      await onRecordExport(profileId, exportedIds);
      onExported?.(profileId, 'passed');
    }
    setStatus({
      kind: 'ok',
      text: sampleOnly
        ? `Downloaded 3-voucher sample for ${profileSpec.label} (XML round-trip passed).`
        : `Downloaded ${chunks.length} verified XML file(s) (${exportedIds.length} vouchers). Round-trip check PASSED.`,
    });
    setShowFeedback(true);
  };

  const handleSaveFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    fbRevisionRef.current += 1;
    const payload = TallyFeedbackSchema.parse({
      schemaVersion: REPORT_SCHEMA_VERSION,
      consentVersion: CONSENT_VERSION,
      kind: 'tally_feedback',
      reportId: doc.reportId,
      revision: fbRevisionRef.current,
      appVersion: APP_VERSION,
      exportProfile: profileId,
      tallyVersion: fbVersion,
      imported: fbImported,
      errorCategory: fbImported ? 'none' : fbCategory,
    });
    const res = await sendOrQueueReport(payload);
    setFbStatus(
      res.sent
        ? `Feedback sent (revision ${fbRevisionRef.current}).`
        : res.queued
          ? `Feedback queued offline (revision ${fbRevisionRef.current}; ${REPORT_ENDPOINT_LIVE ? 'will send when online' : 'endpoint paused'}).`
          : 'Diagnostic consent is OFF — feedback was not queued or sent.',
    );
  };

  const baseName = doc.metadata.fileName.replace(/\.[^.]+$/, '');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4"
    >
      <div className="max-h-[92vh] w-full max-w-4xl space-y-5 overflow-y-auto border border-rule-strong bg-paper-white p-6">
        <div className="flex items-start justify-between gap-4 border-b border-rule pb-3">
          <div>
            <h2 id="export-title" className="m-0 font-serif text-2xl font-medium text-ink">
              Export verified statement
            </h2>
            <p className="mt-1 mb-0 text-xs text-ink-muted">
              {doc.rows.length} rows · Every Tally XML file runs a strict round-trip parse before
              download.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-sm border border-rule-strong px-3 py-1 text-xs font-medium text-ink hover:bg-paper-deep"
          >
            Close
          </button>
        </div>

        {doc.validation.exportLocked && (
          <div role="alert" className="border-l-4 border-error bg-error-soft px-4 py-3 text-sm text-error">
            <strong>Tally XML export is locked</strong> until all validation gates pass or flagged
            rows are explicitly confirmed ({doc.validation.lockReasons[0]}).
          </div>
        )}

        {status && (
          <div
            role={status.kind === 'err' ? 'alert' : 'status'}
            className={
              status.kind === 'err'
                ? 'border-l-2 border-error bg-error-soft px-4 py-2.5 text-sm text-error'
                : 'border-l-2 border-ledger bg-ledger-soft px-4 py-2.5 text-sm text-ledger-dark'
            }
          >
            {status.text}
          </div>
        )}

        {/* Profile & core options */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="ex-profile" className="mb-1 block text-xs font-medium text-ink">
              Tally export profile
            </label>
            <select
              id="ex-profile"
              value={profileId}
              onChange={(e) => handleProfileChange(e.target.value as ExportProfileId)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            >
              {TALLY_EXPORT_PROFILE_LIST.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <p className="mt-1 mb-0 text-[0.7rem] text-warn">
              Not yet verified with real files. {profileSpec.description}
            </p>
          </div>

          <div>
            <label htmlFor="ex-company" className="mb-1 block text-xs font-medium text-ink">
              Company name (optional)
            </label>
            <input
              id="ex-company"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="Blank = currently open company"
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            />
          </div>

          <div>
            <label htmlFor="ex-bank" className="mb-1 block text-xs font-medium text-ink">
              Bank ledger name
            </label>
            <input
              id="ex-bank"
              value={bankLedgerName}
              onChange={(e) => setBankLedgerName(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            />
          </div>

          <div>
            <label htmlFor="ex-output" className="mb-1 block text-xs font-medium text-ink">
              XML content
            </label>
            <select
              id="ex-output"
              value={outputMode}
              onChange={(e) => setOutputMode(e.target.value as typeof outputMode)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            >
              <option value="vouchers">Vouchers only</option>
              <option value="masters">Ledger masters only</option>
              <option value="both_separate">Masters + Vouchers (2 files; import Masters first)</option>
            </select>
          </div>

          <div>
            <label htmlFor="ex-encoding" className="mb-1 block text-xs font-medium text-ink">
              Encoding
            </label>
            <select
              id="ex-encoding"
              value={exportOpts.encoding}
              onChange={(e) => setEncoding(e.target.value as TallyEncoding)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            >
              {profileSpec.allowedEncodings.includes('utf-8') && (
                <option value="utf-8">UTF-8 (no BOM)</option>
              )}
              {profileSpec.allowedEncodings.includes('utf-16le') && (
                <option value="utf-16le">UTF-16 LE (with BOM)</option>
              )}
            </select>
          </div>

          <div>
            <label htmlFor="ex-split" className="mb-1 block text-xs font-medium text-ink">
              Split output
            </label>
            <select
              id="ex-split"
              value={splitMode}
              onChange={(e) => setSplitMode(e.target.value as typeof splitMode)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            >
              <option value="single">One file</option>
              <option value="by_month">Split by month</option>
              <option value="by_size">Split by voucher count</option>
            </select>
            {splitMode === 'by_size' && (
              <input
                type="number"
                min={1}
                max={5000}
                aria-label="Max vouchers per file"
                value={maxPerFile}
                onChange={(e) => setMaxPerFile(Math.max(1, Number(e.target.value) || 250))}
                className="mt-1 w-full rounded-sm border border-rule-strong bg-paper px-2 py-1 text-xs"
              />
            )}
          </div>

          <div>
            <label htmlFor="ex-vch-override" className="mb-1 block text-xs font-medium text-ink">
              Voucher type override
            </label>
            <select
              id="ex-vch-override"
              value={voucherTypeOverride}
              onChange={(e) => setVoucherTypeOverride(e.target.value as VoucherType | 'auto')}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            >
              <option value="auto">Use row voucher types</option>
              <option value="Payment">Force Payment</option>
              <option value="Receipt">Force Receipt</option>
              <option value="Contra">Force Contra</option>
              <option value="Journal">Force Journal</option>
            </select>
          </div>

          <div>
            <label htmlFor="ex-num" className="mb-1 block text-xs font-medium text-ink">
              Voucher numbering
            </label>
            <select
              id="ex-num"
              value={numberingMode}
              onChange={(e) => setNumberingMode(e.target.value as 'auto' | 'manual')}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            >
              <option value="auto">Automatic (Tally assigns)</option>
              <option value="manual">Manual sequential</option>
            </select>
            {numberingMode === 'manual' && (
              <input
                type="text"
                aria-label="Voucher number prefix"
                value={voucherNumberPrefix}
                onChange={(e) => setVoucherNumberPrefix(e.target.value)}
                className="mt-1 w-full rounded-sm border border-rule-strong bg-paper px-2 py-1 text-xs font-mono"
              />
            )}
          </div>

          <div>
            <label htmlFor="ex-grp" className="mb-1 block text-xs font-medium text-ink">
              Default group for new ledgers
            </label>
            <select
              id="ex-grp"
              value={defaultLedgerGroup}
              onChange={(e) => setDefaultLedgerGroup(e.target.value as TallyGroupName)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            >
              {GROUPS.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ex-bank-grp" className="mb-1 block text-xs font-medium text-ink">
              Bank ledger group
            </label>
            <select
              id="ex-bank-grp"
              value={bankLedgerGroup}
              onChange={(e) => setBankLedgerGroup(e.target.value as TallyGroupName)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm text-ink"
            >
              {GROUPS.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ex-from" className="mb-1 block text-xs font-medium text-ink">Date from</label>
            <input id="ex-from" type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 font-mono text-xs" />
          </div>
          <div>
            <label htmlFor="ex-to" className="mb-1 block text-xs font-medium text-ink">Date to</label>
            <input id="ex-to" type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 font-mono text-xs" />
          </div>

          <div className="sm:col-span-2 lg:col-span-3">
            <label htmlFor="ex-narr" className="mb-1 block text-xs font-medium text-ink">
              Narration template (tokens: <code>{'{narration}'}</code>, <code>{'{ref}'}</code>, <code>{'{date}'}</code>)
            </label>
            <input
              id="ex-narr"
              value={narrationTemplate}
              onChange={(e) => setNarrationTemplate(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm"
            />
            <div className="mt-2 flex flex-wrap gap-4 text-xs text-ink">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={includeRefInNarration} onChange={(e) => setIncludeRefInNarration(e.target.checked)} className="accent-ledger" />
                <span>Append UTR/cheque number if missing</span>
              </label>
              {profileSpec.supportsBankAllocations && (
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={includeBankAllocations} onChange={(e) => setIncludeBankAllocations(e.target.checked)} className="accent-ledger" />
                  <span>Include BANKALLOCATIONS.LIST</span>
                </label>
              )}
            </div>
          </div>
        </div>

        {/* Masters upload & pre-flight */}
        <section className="space-y-2 border border-rule bg-paper-deep/40 p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 font-serif text-base font-medium text-ink">
              Pre-flight checks ({knownMasterNames.length} Tally master(s) loaded)
            </h3>
            <div>
              <label htmlFor="masters-file-input" className="cursor-pointer rounded-sm border border-rule-strong bg-paper-white px-2.5 py-1 font-medium text-ink hover:bg-paper-deep">
                Import Tally masters (XML/XLSX/CSV)
              </label>
              <input
                id="masters-file-input"
                ref={mastersInputRef}
                type="file"
                accept=".xml,.xlsx,.xls,.csv"
                onChange={(e) => void handleUploadMasters(e.target.files?.[0])}
                className="sr-only"
              />
            </div>
          </div>
          {preflight && (
            <ul className="m-0 list-disc space-y-1 pl-4 text-ink-muted">
              {preflight.warnings.map((w) => (
                <li key={w.code} className={w.severity === 'error' ? 'font-medium text-error' : ''}>
                  {w.message}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 border-t border-rule pt-4">
          <button
            type="button"
            disabled={doc.validation.exportLocked || !planResult.ok}
            onClick={() => void downloadVerifiedXml(false)}
            className="rounded-sm bg-ledger px-4 py-2 text-sm font-medium text-paper hover:bg-ledger-dark disabled:cursor-not-allowed disabled:opacity-45"
          >
            Download Tally XML
          </button>
          <button
            type="button"
            disabled={doc.validation.exportLocked || !planResult.ok}
            onClick={() => void downloadVerifiedXml(true)}
            className="rounded-sm border border-ledger px-3 py-2 text-xs font-medium text-ledger hover:bg-ledger-soft disabled:opacity-45"
          >
            3-voucher sample XML
          </button>
          <button
            type="button"
            disabled={doc.validation.exportLocked}
            onClick={() =>
              triggerBytesDownload(
                `${baseName}.xlsx`,
                exportStatementToXlsxBytes(doc),
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              )
            }
            className="rounded-sm border border-rule-strong px-3 py-2 text-xs font-medium text-ink hover:bg-paper-deep disabled:opacity-45"
          >
            Excel (.xlsx)
          </button>
          <button
            type="button"
            disabled={doc.validation.exportLocked}
            onClick={() =>
              triggerBytesDownload(
                `${baseName}.csv`,
                new TextEncoder().encode(exportStatementToCsv(doc)),
                'text/csv;charset=utf-8',
              )
            }
            className="rounded-sm border border-rule-strong px-3 py-2 text-xs font-medium text-ink hover:bg-paper-deep disabled:opacity-45"
          >
            CSV
          </button>
          <button
            type="button"
            disabled={doc.validation.exportLocked}
            onClick={() =>
              triggerBytesDownload(
                `${baseName}.json`,
                new TextEncoder().encode(exportStatementToJson(doc)),
                'application/json;charset=utf-8',
              )
            }
            className="rounded-sm border border-rule-strong px-3 py-2 text-xs font-medium text-ink hover:bg-paper-deep disabled:opacity-45"
          >
            JSON
          </button>
          <button
            type="button"
            onClick={() =>
              triggerBytesDownload(
                `${baseName}-reconciliation.json`,
                new TextEncoder().encode(exportReconciliationReportJson(doc, roundTripStatus, profileId)),
                'application/json;charset=utf-8',
              )
            }
            className="rounded-sm border border-rule-strong px-3 py-2 text-xs font-medium text-ink hover:bg-paper-deep"
          >
            Reconciliation report
          </button>
          <span className="ml-auto text-[0.7rem] text-ink-muted">
            MCS: Pending specification &amp; sample file
          </span>
        </div>

        {/* Post-export Tally import feedback (no free text) */}
        {showFeedback && (
          <form onSubmit={(e) => void handleSaveFeedback(e)} className="space-y-3 border border-rule bg-paper-deep/35 p-4 text-xs">
            <h3 className="m-0 font-serif text-base font-medium text-ink">
              Did it import into Tally?
            </h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="fb-ver" className="mb-1 block font-medium text-ink">Tally version</label>
                <select id="fb-ver" value={fbVersion} onChange={(e) => setFbVersion(e.target.value as typeof fbVersion)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1">
                  {ALLOWLISTED_TALLY_VERSIONS.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="fb-ok" className="mb-1 block font-medium text-ink">Imported?</label>
                <select id="fb-ok" value={fbImported ? 'yes' : 'no'} onChange={(e) => setFbImported(e.target.value === 'yes')} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1">
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              </div>
              <div>
                <label htmlFor="fb-cat" className="mb-1 block font-medium text-ink">Error category (no free text)</label>
                <select id="fb-cat" disabled={fbImported} value={fbImported ? 'none' : fbCategory} onChange={(e) => setFbCategory(e.target.value as typeof fbCategory)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1 disabled:opacity-50">
                  {ALLOWLISTED_TALLY_ERROR_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button type="submit" className="rounded-sm bg-ledger px-3 py-1 font-medium text-paper">Save feedback</button>
              {fbStatus && <span className="text-ink-muted">{fbStatus}</span>}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
