import { useState } from 'react';
import type { BankTemplate, ColumnRole } from '../templates/schema';
import type { RawTableGrid, RowOrder } from '../types/statement';

const ROLE_OPTIONS: { value: ColumnRole; label: string }[] = [
  { value: 'ignore', label: 'Ignore' },
  { value: 'date', label: 'Date' },
  { value: 'valueDate', label: 'Value Date' },
  { value: 'narration', label: 'Narration' },
  { value: 'reference', label: 'Reference / UTR / Chq' },
  { value: 'debit', label: 'Debit / Withdrawal' },
  { value: 'credit', label: 'Credit / Deposit' },
  { value: 'amount', label: 'Single Amount' },
  { value: 'drcr', label: 'Dr / Cr Flag' },
  { value: 'balance', label: 'Balance' },
];

interface ColumnMapperProps {
  grid: RawTableGrid;
  initialOrder: RowOrder;
  onApply: (mapping: Record<number, ColumnRole>, order: RowOrder, savedTemplate?: BankTemplate) => void;
  onCancel: () => void;
}

export function ColumnMapper({ grid, initialOrder, onApply, onCancel }: ColumnMapperProps) {
  const colCount = Math.max(
    grid.headers.length,
    ...grid.rows.slice(0, 10).map((r) => r.cells.length),
    0,
  );
  const [roles, setRoles] = useState<ColumnRole[]>(() =>
    Array.from({ length: colCount }, () => 'ignore'),
  );
  const [order, setOrder] = useState<RowOrder>(initialOrder);
  const [saveAsName, setSaveAsName] = useState('');
  const [detectPattern, setDetectPattern] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const mapping: Record<number, ColumnRole> = {};
    roles.forEach((r, idx) => {
      if (r !== 'ignore') mapping[idx] = r;
    });
    const hasDate = Object.values(mapping).includes('date');
    const hasAmt =
      Object.values(mapping).includes('debit') ||
      Object.values(mapping).includes('credit') ||
      Object.values(mapping).includes('amount');
    if (!hasDate || !hasAmt) {
      setError('Assign at least a Date column and Debit/Credit (or Single Amount) column.');
      return;
    }
    setError(null);

    let savedTemplate: BankTemplate | undefined;
    const trimmedName = saveAsName.trim();
    if (trimmedName) {
      const slug = trimmedName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom';
      const columnMapping: Record<string, ColumnRole> = {};
      Object.entries(mapping).forEach(([k, v]) => {
        const hdr = grid.headers[Number(k)] || `col_${k}`;
        columnMapping[hdr] = v;
      });
      savedTemplate = {
        templateId: `custom_${slug}_${Date.now().toString().slice(-4)}`,
        bankId: 'generic',
        displayName: trimmedName,
        version: 1,
        verifiedWithRealFiles: false,
        detectPatterns: [detectPattern.trim() || trimmedName.toUpperCase()],
        headerKeywords: {
          date: ['date'],
          valueDate: ['value date'],
          narration: ['narration', 'particulars'],
          reference: ['ref', 'chq'],
          debit: ['debit', 'withdrawal'],
          credit: ['credit', 'deposit'],
          amount: ['amount'],
          drcr: ['dr/cr'],
          balance: ['balance'],
        },
        columnMapping,
        defaultOrder: order,
        singleAmountMode: Object.values(mapping).includes('amount'),
      };
    }
    onApply(mapping, order, savedTemplate);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5 border border-rule-strong bg-paper-white p-5 sm:p-6">
      <div>
        <h2 className="m-0 font-serif text-2xl font-medium text-ink">Manual column mapping</h2>
        <p className="mt-1 mb-0 text-sm text-ink-muted">
          No unique layout satisfied the balance equation automatically. Assign each column below
          and apply (optionally save as a reusable local JSON template).
        </p>
      </div>

      {error && (
        <div role="alert" className="border-l-2 border-error bg-error-soft px-3 py-2 text-sm text-error">
          {error}
        </div>
      )}

      <div className="overflow-x-auto border border-rule">
        <table className="ledger-table text-xs">
          <thead>
            <tr>
              {Array.from({ length: colCount }, (_, idx) => (
                <th key={idx} className="min-w-36 align-top">
                  <div className="mb-1.5 font-mono text-[0.7rem] text-ink">
                    {grid.headers[idx] || `Column ${idx + 1}`}
                  </div>
                  <select
                    aria-label={`Role for column ${idx + 1}`}
                    value={roles[idx] ?? 'ignore'}
                    onChange={(e) => {
                      const next = [...roles];
                      next[idx] = e.target.value as ColumnRole;
                      setRoles(next);
                    }}
                    className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1 text-xs font-normal text-ink"
                  >
                    {ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.rows.slice(0, 6).map((row, rIdx) => (
              <tr key={rIdx}>
                {Array.from({ length: colCount }, (_, cIdx) => (
                  <td key={cIdx} className="font-mono text-ink-muted">
                    {row.cells[cIdx] || ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="mapper-order" className="mb-1 block text-xs font-medium text-ink">
            Statement row order
          </label>
          <select
            id="mapper-order"
            value={order}
            onChange={(e) => setOrder(e.target.value as RowOrder)}
            className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 text-sm text-ink"
          >
            <option value="oldest_first">Oldest first (chronological)</option>
            <option value="newest_first">Newest first (reverse)</option>
          </select>
        </div>
        <div>
          <label htmlFor="mapper-tpl-name" className="mb-1 block text-xs font-medium text-ink">
            Save as template name (optional)
          </label>
          <input
            id="mapper-tpl-name"
            type="text"
            value={saveAsName}
            onChange={(e) => setSaveAsName(e.target.value)}
            placeholder="e.g. Local Co-op Bank"
            className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 text-sm text-ink"
          />
        </div>
        <div>
          <label htmlFor="mapper-pattern" className="mb-1 block text-xs font-medium text-ink">
            Header detect phrase (optional)
          </label>
          <input
            id="mapper-pattern"
            type="text"
            value={detectPattern}
            onChange={(e) => setDetectPattern(e.target.value)}
            placeholder="e.g. SARASWAT CO-OP"
            className="w-full rounded-sm border border-rule-strong bg-paper px-2.5 py-1.5 text-sm text-ink"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          className="rounded-sm bg-ledger px-4 py-2 text-sm font-medium text-paper hover:bg-ledger-dark"
        >
          Apply mapping &amp; validate
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-sm border border-rule-strong px-4 py-2 text-sm font-medium text-ink hover:bg-paper-deep"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
