# Adding a Bank Statement Template

All bank templates live in `src/templates/banks/*.json` and are validated at build/runtime against `src/templates/schema.ts`.

## Steps
1. Create a new JSON file under `src/templates/banks/<bank>.json` following an existing template such as `hdfc.json`.
2. Set `verifiedWithRealFiles: false` until verified against at least one real redacted statement (never mark `true` from synthetic data alone).
3. Add header synonym arrays (lowercased, punctuation-stripped) for `date`, `valueDate`, `narration`, `reference`, `debit`, `credit`, `amount`, `drcr`, and `balance`.
4. Add identifying keywords (`bankNameKeywords`, `ifscPrefixes`) so `autoDetect.ts` identifies the bank reliably without guessing.
5. Register the template in `src/templates/registry.ts` and ensure the bank's ID is in `ALLOWLISTED_BANKS` inside `src/diagnostics/schema.ts` if diagnostics should group it by name.
6. Test with:
   - Digital PDF, CSV, and XLSX samples (including multi-page statements and Indian lakh/crore comma formatting).
   - Degraded scans via the real-browser benchmark.
   - `npm run typecheck && npm run test && npm run build`.
7. Never commit real customer statements, names, account numbers, IFSCs, or UTRs into `tests/`.
