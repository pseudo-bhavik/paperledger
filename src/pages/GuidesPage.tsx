export function GuidesPage() {
  return (
    <div className="space-y-10">
      <div className="border-b border-rule pb-6">
        <p className="m-0 mb-2 text-xs font-medium tracking-[0.08em] uppercase text-ledger">
          Reference guides
        </p>
        <h1 className="m-0 font-serif text-4xl font-medium text-ink">
          Importing into TallyPrime &amp; Tally.ERP 9
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-muted">
          Always test a 3-voucher sample file in a dummy company first and back up your company data
          before importing full statements. Note that all PaperLedger export profiles are currently{' '}
          <strong className="font-semibold text-ink">Not yet verified with real files</strong>.
        </p>
      </div>

      <section className="grid gap-8 md:grid-cols-2">
        <article className="border border-rule bg-paper-white p-6">
          <h2 className="m-0 mb-3 font-serif text-2xl font-medium text-ink">TallyPrime</h2>
          <ol className="m-0 list-decimal space-y-2 pl-5 text-sm text-ink-muted">
            <li>Open your company (prefer a dummy copy first) and confirm the financial period.</li>
            <li>If importing new ledgers, import the <em>Masters</em> XML before the <em>Vouchers</em> XML.</li>
            <li>Press <strong>Alt + O</strong> (Import) → <strong>Transactions</strong>, choose XML, and select the downloaded file.</li>
            <li>Check Tally&apos;s import summary and <code>tally.imp</code> for exceptions or warnings.</li>
            <li>Export the bank ledger from Tally after import so PaperLedger can reconcile entries (Phase 5).</li>
          </ol>
        </article>

        <article className="border border-rule bg-paper-white p-6">
          <h2 className="m-0 mb-3 font-serif text-2xl font-medium text-ink">Tally.ERP 9</h2>
          <ol className="m-0 list-decimal space-y-2 pl-5 text-sm text-ink-muted">
            <li>Take a company backup before running imports.</li>
            <li>Navigate to <strong>Gateway of Tally</strong> → <strong>Import of Data</strong> → <strong>Masters</strong> (if needed), then <strong>Vouchers</strong>.</li>
            <li>Enter the full path to the downloaded XML file.</li>
            <li>Inspect <code>tally.imp</code> in the Tally folder if any voucher is skipped or altered.</li>
            <li>Avoid re-importing the same voucher file twice unless duplicate/GUID overwrite behavior is verified.</li>
          </ol>
        </article>
      </section>

      <section className="border-t border-rule pt-8">
        <h2 className="m-0 mb-3 font-serif text-2xl font-medium text-ink">
          Common pitfalls to watch for
        </h2>
        <div className="overflow-x-auto border border-rule bg-paper-white">
          <table className="ledger-table text-sm">
            <thead>
              <tr>
                <th>Issue</th>
                <th>Cause &amp; fix</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="font-medium text-ink">Voucher dates rejected</td>
                <td className="text-ink-muted">
                  Tally Educational mode allows voucher dates only on the <strong>1st, 2nd, and 31st</strong> of a month.
                </td>
              </tr>
              <tr>
                <td className="font-medium text-ink">Missing ledger errors</td>
                <td className="text-ink-muted">
                  Every ledger name in a voucher must match Tally masters exactly (case and spaces). Import your masters list before exporting.
                </td>
              </tr>
              <tr>
                <td className="font-medium text-ink">Duplicate vouchers</td>
                <td className="text-ink-muted">
                  Importing the same file twice can create duplicates, especially on older Tally versions without <code>REMOTEID</code>/<code>GUID</code> handling.
                </td>
              </tr>
              <tr>
                <td className="font-medium text-ink">Ambiguous dates (e.g. 03/04/2026)</td>
                <td className="text-ink-muted">
                  PaperLedger uses <code>dd/mm</code> only when the file or statement period confirms it; otherwise it flags the file and asks you once.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
