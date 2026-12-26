const STARTER_BANKS = [
  { name: 'State Bank of India (SBI)', id: 'sbi_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'HDFC Bank', id: 'hdfc_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'ICICI Bank', id: 'icici_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'Axis Bank', id: 'axis_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'Kotak Mahindra Bank', id: 'kotak_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'Bank of Baroda', id: 'bob_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'Punjab National Bank (PNB)', id: 'pnb_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'Canara Bank', id: 'canara_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'Union Bank of India', id: 'union_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'IDFC First Bank', id: 'idfc_first_v1', formats: 'Digital PDF, Scan, XLSX/CSV' },
  { name: 'Any-bank solver & manual mapper', id: 'any_bank_solver', formats: 'Balance-equation layout solver' },
];

const TALLY_PROFILES = [
  { profile: 'TallyPrime (current releases)', encoding: 'UTF-8 / UTF-16 LE', status: 'Not yet verified with real files' },
  { profile: 'TallyPrime (earlier releases)', encoding: 'UTF-8 / UTF-16 LE', status: 'Not yet verified with real files' },
  { profile: 'Tally.ERP 9', encoding: 'UTF-8 / UTF-16 LE', status: 'Not yet verified with real files' },
  { profile: 'Tally 9', encoding: 'UTF-16 LE / ASCII-safe', status: 'Not yet verified with real files' },
  { profile: 'Legacy Tally (7.2 / 8.1)', encoding: 'Restricted ASCII-safe XML', status: 'Not yet verified with real files' },
  { profile: 'MCS format', encoding: 'Not built', status: 'Pending specification & sample file' },
];

export function SupportedBanksPage() {
  return (
    <div className="space-y-12">
      <div className="border-b border-rule pb-6">
        <p className="m-0 mb-2 text-xs font-medium tracking-[0.08em] uppercase text-ledger">
          Compatibility status · Beta
        </p>
        <h1 className="m-0 font-serif text-4xl font-medium text-ink">
          Supported banks &amp; Tally versions
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-muted">
          We list a bank layout or Tally profile as verified only after it passes real files.
          During Beta, development and regression tests run against synthetic statements and
          degraded scans.
        </p>
      </div>

      <section aria-labelledby="banks-table-heading">
        <h2 id="banks-table-heading" className="m-0 mb-3 font-serif text-2xl font-medium text-ink">
          Bank templates (JSON data files, Phase 2)
        </h2>
        <div className="overflow-x-auto border border-rule bg-paper-white">
          <table className="ledger-table text-sm">
            <thead>
              <tr>
                <th>Bank / engine</th>
                <th>Template ID</th>
                <th>Planned inputs</th>
                <th>Real-file status</th>
              </tr>
            </thead>
            <tbody>
              {STARTER_BANKS.map((bank) => (
                <tr key={bank.id}>
                  <td className="font-medium text-ink">{bank.name}</td>
                  <td className="font-mono text-xs text-ink-muted">{bank.id}</td>
                  <td className="text-ink-muted">{bank.formats}</td>
                  <td>
                    <span className="inline-block rounded-sm bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn">
                      Not yet verified with real files
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="tally-table-heading">
        <h2 id="tally-table-heading" className="m-0 mb-3 font-serif text-2xl font-medium text-ink">
          Tally export compatibility (Phase 3)
        </h2>
        <div className="overflow-x-auto border border-rule bg-paper-white">
          <table className="ledger-table text-sm">
            <thead>
              <tr>
                <th>Export profile</th>
                <th>Encoding</th>
                <th>Real-import status</th>
              </tr>
            </thead>
            <tbody>
              {TALLY_PROFILES.map((row) => (
                <tr key={row.profile}>
                  <td className="font-medium text-ink">{row.profile}</td>
                  <td className="font-mono text-xs text-ink-muted">{row.encoding}</td>
                  <td>
                    <span
                      className={
                        row.profile === 'MCS format'
                          ? 'inline-block rounded-sm bg-paper-deep px-2 py-0.5 text-xs font-medium text-ink-muted'
                          : 'inline-block rounded-sm bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn'
                      }
                    >
                      {row.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
