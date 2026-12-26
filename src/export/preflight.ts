import type { TallyVoucherPlan } from './tallyXml';

export interface PreflightWarning {
  severity: 'error' | 'warn';
  code:
    | 'MISSING_LEDGER'
    | 'OUT_OF_PERIOD'
    | 'SUSPENSE_COUNT'
    | 'REIMPORT_DUPLICATE'
    | 'EDU_MODE_DATE'
    | 'NO_MASTERS_IMPORTED'
    | 'DUPLICATE_WARNING';
  message: string;
}

export interface PreflightReport {
  blocking: boolean;
  warnings: PreflightWarning[];
  suspenseCount: number;
  missingLedgers: string[];
  previouslyExportedCount: number;
}

export function runExportPreflight(opts: {
  vouchers: TallyVoucherPlan[];
  knownMasterNames: string[];
  periodStart?: string | null;
  periodEnd?: string | null;
  previouslyExportedIds: Set<string>;
}): PreflightReport {
  const warnings: PreflightWarning[] = [];
  const masterSet = new Set(opts.knownMasterNames.map((n) => n.trim().toLowerCase()));
  const missingSet = new Set<string>();
  let suspenseCount = 0;
  let previouslyExportedCount = 0;
  let outOfPeriodCount = 0;
  let nonEduDateCount = 0;

  const pStart = opts.periodStart ? opts.periodStart.replaceAll('-', '') : null;
  const pEnd = opts.periodEnd ? opts.periodEnd.replaceAll('-', '') : null;

  for (const v of opts.vouchers) {
    if (opts.previouslyExportedIds.has(v.stableId)) {
      previouslyExportedCount++;
    }
    if ((pStart && v.dateYyyymmdd < pStart) || (pEnd && v.dateYyyymmdd > pEnd)) {
      outOfPeriodCount++;
    }
    const day = v.dateYyyymmdd.slice(6, 8);
    if (day !== '01' && day !== '02' && day !== '31') {
      nonEduDateCount++;
    }
    for (const e of v.entries) {
      if (e.ledgerName.toLowerCase() === 'suspense') {
        suspenseCount++;
      }
      if (masterSet.size > 0 && !masterSet.has(e.ledgerName.trim().toLowerCase())) {
        missingSet.add(e.ledgerName);
      }
    }
  }

  const missingLedgers = Array.from(missingSet);
  if (masterSet.size === 0) {
    warnings.push({
      severity: 'warn',
      code: 'NO_MASTERS_IMPORTED',
      message:
        'No Tally masters list imported yet. Upload Masters XML/XLSX/CSV or import generated Masters XML before Vouchers XML.',
    });
  } else if (missingLedgers.length > 0) {
    warnings.push({
      severity: 'error',
      code: 'MISSING_LEDGER',
      message: `${missingLedgers.length} ledger(s) not found in uploaded Tally masters: ${missingLedgers.slice(0, 8).join(', ')}.`,
    });
  }

  if (suspenseCount > 0) {
    warnings.push({
      severity: 'warn',
      code: 'SUSPENSE_COUNT',
      message: `${suspenseCount} transaction(s) are assigned to "Suspense". Review ledger mapping or create the Suspense ledger before import.`,
    });
  }

  if (outOfPeriodCount > 0) {
    warnings.push({
      severity: 'error',
      code: 'OUT_OF_PERIOD',
      message: `${outOfPeriodCount} voucher(s) fall outside the configured company period.`,
    });
  }

  if (previouslyExportedCount > 0) {
    warnings.push({
      severity: 'warn',
      code: 'REIMPORT_DUPLICATE',
      message: `${previouslyExportedCount} voucher(s) match IDs in your local export history — importing twice can create duplicates.`,
    });
  }

  if (nonEduDateCount > 0) {
    warnings.push({
      severity: 'warn',
      code: 'EDU_MODE_DATE',
      message: `${nonEduDateCount} voucher(s) are not dated 1st, 2nd, or 31st (Tally Educational mode rejects other dates).`,
    });
  }

  warnings.push({
    severity: 'warn',
    code: 'DUPLICATE_WARNING',
    message: 'Importing the same XML file twice into Tally can duplicate vouchers unless overwrite-by-GUID is configured.',
  });

  return {
    blocking: warnings.some((w) => w.severity === 'error'),
    warnings,
    suspenseCount,
    missingLedgers,
    previouslyExportedCount,
  };
}
