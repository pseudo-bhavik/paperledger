import { useCallback, useEffect, useState } from 'react';

interface FieldCounts {
  date: number;
  debit: number;
  credit: number;
  balance: number;
  reference: number;
  narration: number;
}

interface AdminSummary {
  totals: {
    totalReports: number;
    todayReports: number;
    dailyCap: number;
    verifiedEditedReports: number;
    autoHealsRevertedReports: number;
  };
  priorityFailures: {
    reportId: string;
    revision: number;
    trigger: string | null;
    bankId: string;
    appVersion: string;
    releaseId: string | null;
    verifiedEditedTotal: number;
    autoHealsRevertedTotal: number;
    allFlaggedConfirmed: boolean | null;
    verifiedEditedByUser: FieldCounts;
    autoHealsReverted: FieldCounts;
    updatedAt: string;
  }[];
  failureGroups: {
    bankId: string;
    appVersion: string;
    errorCode: string;
    count: number;
    verifiedEditedSum: number;
    autoHealsRevertedSum: number;
  }[];
  unknownBankFingerprints: {
    fingerprint: string;
    bankId: string;
    count: number;
  }[];
  tallyFeedbackMatrix: {
    exportProfile: string;
    tallyVersion: string;
    imported: boolean;
    errorCategory: string;
    count: number;
  }[];
}

function formatNonZeroFields(counts: FieldCounts): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(counts)) {
    if (v > 0) parts.push(`${k}: ${v}`);
  }
  return parts.length > 0 ? parts.join(', ') : '0';
}

export function AdminPage() {
  const [summary, setSummary] = useState<AdminSummary | null>(null);
  const [password, setPassword] = useState('');
  const [authNeeded, setAuthNeeded] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setStatusError(null);
    try {
      const res = await fetch('/api/admin', { credentials: 'same-origin' });
      if (res.status === 401) {
        setAuthNeeded(true);
        setSummary(null);
        return;
      }
      if (!res.ok) {
        setStatusError(`Failed to load diagnostics (${res.status}).`);
        return;
      }
      const data = (await res.json()) as AdminSummary;
      setSummary(data);
      setAuthNeeded(false);
    } catch {
      setStatusError('Admin endpoint unreachable.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusError(null);
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'login', password }),
      });
      setPassword('');
      if (res.status === 429) {
        setStatusError('Too many failed attempts — login temporarily locked.');
        return;
      }
      if (!res.ok) {
        setStatusError('Invalid admin password.');
        return;
      }
      await loadSummary();
    } catch {
      setStatusError('Login request failed.');
    }
  };

  const handleLogout = async () => {
    await fetch('/api/admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ action: 'logout' }),
    });
    setSummary(null);
    setAuthNeeded(true);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-rule pb-5">
        <div>
          <p className="m-0 mb-1 text-xs font-medium tracking-[0.08em] uppercase text-ledger">
            Beta Diagnostics Admin · Sanitised Aggregates Only
          </p>
          <h1 className="m-0 font-serif text-3xl font-medium text-ink">
            Diagnostics dashboard
          </h1>
        </div>
        {summary && (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void loadSummary()}
              className="rounded-sm border border-rule-strong bg-paper-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-deep"
            >
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="rounded-sm border border-error bg-paper-white px-3 py-1.5 text-xs font-medium text-error hover:bg-error-soft"
            >
              Sign out
            </button>
          </div>
        )}
      </div>

      {statusError && (
        <div role="alert" className="border-l-2 border-error bg-error-soft px-4 py-3 text-sm text-error">
          {statusError}
        </div>
      )}

      {loading && !summary && !authNeeded && (
        <p className="text-sm text-ink-muted">Checking admin session…</p>
      )}

      {authNeeded && (
        <form
          onSubmit={(e) => void handleLogin(e)}
          className="max-w-sm space-y-3 border border-rule bg-paper-white p-6"
        >
          <h2 className="m-0 font-serif text-xl font-medium text-ink">Admin sign in</h2>
          <p className="m-0 text-xs text-ink-muted">
            Protected by Postgres-backed rate limiting &amp; exponential lockout (5 failures / 15
            min). Zero IP addresses are stored.
          </p>
          <div>
            <label htmlFor="admin-password" className="mb-1 block text-xs font-medium text-ink">
              Admin password
            </label>
            <input
              id="admin-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-sm border border-rule-strong bg-paper px-3 py-2 text-sm text-ink"
            />
          </div>
          <button
            type="submit"
            className="w-full rounded-sm bg-ledger px-4 py-2 text-sm font-medium text-paper hover:bg-ledger-dark"
          >
            Sign in
          </button>
        </form>
      )}

      {summary && (
        <>
          {/* Summary counts */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="border border-error bg-error-soft/60 p-4">
              <div className="text-xs font-medium uppercase text-error">
                Priority-0: Verified edited
              </div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-error">
                {summary.totals.verifiedEditedReports}
              </div>
            </div>
            <div className="border border-error bg-error-soft/60 p-4">
              <div className="text-xs font-medium uppercase text-error">
                Priority-0: Auto-heals reverted
              </div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-error">
                {summary.totals.autoHealsRevertedReports}
              </div>
            </div>
            <div className="border border-rule bg-paper-white p-4">
              <div className="text-xs font-medium uppercase text-ink-muted">Total stored rows</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-ink">
                {summary.totals.totalReports}
              </div>
            </div>
            <div className="border border-rule bg-paper-white p-4">
              <div className="text-xs font-medium uppercase text-ink-muted">Today / daily cap</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-ink">
                {summary.totals.todayReports} / {summary.totals.dailyCap}
              </div>
            </div>
          </div>

          {/* Section 1 (PINNED FIRST): Verified edited OR Auto-heals reverted */}
          <section aria-labelledby="p0-heading" className="space-y-3">
            <h2 id="p0-heading" className="m-0 font-serif text-2xl font-medium text-error">
              1. Priority-0 release blockers (verified edited or auto-heal reverted)
            </h2>
            {summary.priorityFailures.length === 0 ? (
              <p className="m-0 border border-ledger bg-ledger-soft/40 p-4 text-sm text-ledger-dark">
                No verified-value edits or reverted auto-heals recorded.
              </p>
            ) : (
              <div className="overflow-x-auto border border-error bg-paper-white">
                <table className="ledger-table text-xs">
                  <thead>
                    <tr>
                      <th>Bank</th>
                      <th>Version / Release</th>
                      <th>Verified edited</th>
                      <th>Auto-heals reverted</th>
                      <th>Rev / Trigger</th>
                      <th>Flagged confirmed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.priorityFailures.map((f) => (
                      <tr key={f.reportId}>
                        <td className="font-mono font-medium text-ink">{f.bankId}</td>
                        <td className="font-mono text-ink-muted">
                          {f.appVersion}
                          {f.releaseId ? ` (${f.releaseId})` : ''}
                        </td>
                        <td className="font-mono text-error">
                          <strong>{f.verifiedEditedTotal}</strong>{' '}
                          <span className="text-ink-muted">
                            ({formatNonZeroFields(f.verifiedEditedByUser)})
                          </span>
                        </td>
                        <td className="font-mono text-error">
                          <strong>{f.autoHealsRevertedTotal}</strong>{' '}
                          <span className="text-ink-muted">
                            ({formatNonZeroFields(f.autoHealsReverted)})
                          </span>
                        </td>
                        <td className="font-mono text-ink-muted">
                          r{f.revision} · {f.trigger ?? '—'}
                        </td>
                        <td className="text-ink-muted">
                          {f.allFlaggedConfirmed ? 'yes' : 'no'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Section 2: Failure groups */}
          <section aria-labelledby="groups-heading" className="space-y-3">
            <h2 id="groups-heading" className="m-0 font-serif text-2xl font-medium text-ink">
              2. Grouped by bank, version &amp; error code
            </h2>
            <div className="overflow-x-auto border border-rule bg-paper-white">
              <table className="ledger-table text-xs">
                <thead>
                  <tr>
                    <th>Bank</th>
                    <th>Version</th>
                    <th>Error code</th>
                    <th className="text-right">Reports</th>
                    <th className="text-right">Verified edited</th>
                    <th className="text-right">Auto-heals reverted</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.failureGroups.map((g, i) => (
                    <tr key={`${g.bankId}-${g.appVersion}-${g.errorCode}-${i}`}>
                      <td className="font-mono text-ink">{g.bankId}</td>
                      <td className="font-mono text-ink-muted">{g.appVersion}</td>
                      <td className="font-mono text-ink">{g.errorCode}</td>
                      <td className="text-right font-mono tabular-nums">{g.count}</td>
                      <td className="text-right font-mono tabular-nums text-error">
                        {g.verifiedEditedSum}
                      </td>
                      <td className="text-right font-mono tabular-nums text-error">
                        {g.autoHealsRevertedSum}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 3: Layout fingerprints */}
          <section aria-labelledby="fp-heading" className="space-y-3">
            <h2 id="fp-heading" className="m-0 font-serif text-2xl font-medium text-ink">
              3. Layout fingerprints (prioritise new bank templates)
            </h2>
            <div className="overflow-x-auto border border-rule bg-paper-white">
              <table className="ledger-table text-xs">
                <thead>
                  <tr>
                    <th>Fingerprint</th>
                    <th>Bank</th>
                    <th className="text-right">Skeletons</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.unknownBankFingerprints.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="text-ink-muted">
                        No layout skeletons opted in yet.
                      </td>
                    </tr>
                  ) : (
                    summary.unknownBankFingerprints.map((fp) => (
                      <tr key={`${fp.fingerprint}-${fp.bankId}`}>
                        <td className="font-mono text-ink">{fp.fingerprint}</td>
                        <td className="font-mono text-ink-muted">{fp.bankId}</td>
                        <td className="text-right font-mono tabular-nums">{fp.count}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 4: Tally feedback */}
          <section aria-labelledby="fb-heading" className="space-y-3">
            <h2 id="fb-heading" className="m-0 font-serif text-2xl font-medium text-ink">
              4. Post-export Tally import feedback
            </h2>
            <div className="overflow-x-auto border border-rule bg-paper-white">
              <table className="ledger-table text-xs">
                <thead>
                  <tr>
                    <th>Export profile</th>
                    <th>Tally version</th>
                    <th>Imported?</th>
                    <th>Error category</th>
                    <th className="text-right">Count</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.tallyFeedbackMatrix.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-ink-muted">
                        No Tally feedback received yet.
                      </td>
                    </tr>
                  ) : (
                    summary.tallyFeedbackMatrix.map((row, i) => (
                      <tr key={i}>
                        <td className="font-mono text-ink">{row.exportProfile}</td>
                        <td className="font-mono text-ink-muted">{row.tallyVersion}</td>
                        <td>{row.imported ? 'Yes' : 'No'}</td>
                        <td className="font-mono text-ink-muted">{row.errorCategory}</td>
                        <td className="text-right font-mono tabular-nums">{row.count}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
