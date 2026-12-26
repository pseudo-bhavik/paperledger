import { addPaise, asPaise, formatPaiseINR, subPaise, ZERO_PAISE } from './money';
import { crossesFinancialYear } from './dates';
import { crossCheckReferences } from './references';
import { OCR_AGREED_CONFIDENCE_FLOOR } from '../extraction/ocr/agreement';
import type {
  BalanceBreak,
  GateCode,
  GateResult,
  OverlapWarning,
  Paise,
  StatementDocument,
  StatementMetadata,
  StatementRow,
  ValidationReport,
} from '../types/statement';

/**
 * Computes Section 6 + Section 6A validation gates for a statement.
 * Mutates nothing in-place; returns a fresh ValidationReport.
 *
 * All money comparisons use exact integer paise.
 */
export function validateStatement(
  rows: StatementRow[],
  metadata: StatementMetadata,
  overlapWarnings: OverlapWarning[] = [],
): ValidationReport {
  const gates: GateResult[] = [];
  const balanceBreaks: BalanceBreak[] = [];

  // Normalize working sequence to chronological (oldest -> newest) for balance chain evaluation.
  const ordered = metadata.detectedOrder === 'newest_first' ? [...rows].reverse() : rows;

  let totalDebit: Paise = ZERO_PAISE;
  let totalCredit: Paise = ZERO_PAISE;
  let flaggedCount = 0;
  let failedCount = 0;
  let needsReviewCount = 0;
  let unconfirmedCount = 0;

  for (const r of rows) {
    if (r.debitPaise.value !== null && r.debitPaise.value > 0) {
      totalDebit = addPaise(totalDebit, r.debitPaise.value);
    }
    if (r.creditPaise.value !== null && r.creditPaise.value > 0) {
      totalCredit = addPaise(totalCredit, r.creditPaise.value);
    }
    if (r.isFlagged) flaggedCount++;
    if (r.status === 'failed') failedCount++;
    else if (r.status === 'needs_review') needsReviewCount++;
    if (!r.userConfirmed) unconfirmedCount++;
  }

  const canAutoVerifyBalance =
    metadata.hasBalanceColumn &&
    metadata.openingBalancePaise !== null &&
    metadata.closingBalancePaise !== null;

  let cannotAutoVerifyReason: string | null = null;
  if (!metadata.hasBalanceColumn) {
    cannotAutoVerifyReason =
      'Statement has no balance column; it cannot be auto-verified and requires row-by-row confirmation.';
  } else if (metadata.openingBalancePaise === null || metadata.closingBalancePaise === null) {
    cannotAutoVerifyReason =
      'Opening or closing balance is missing; statement cannot be auto-verified and requires row-by-row confirmation.';
  }

  // 1. BAL_CHAIN — Forward (opening -> down) and Backward (closing -> up) solver.
  const balAffected = new Set<string>();
  const forwardMismatchRows = new Map<string, { expected: Paise; actual: Paise; diff: Paise }>();
  const backwardMismatchRows = new Map<string, { expected: Paise; actual: Paise; diff: Paise }>();

  if (metadata.hasBalanceColumn && ordered.length > 0) {
    // Forward pass
    let running: Paise | null = metadata.openingBalancePaise;
    for (const r of ordered) {
      const dr = r.debitPaise.value ?? ZERO_PAISE;
      const cr = r.creditPaise.value ?? ZERO_PAISE;
      const rowBal = r.balancePaise.value;
      if (running !== null && rowBal !== null) {
        const expected = subPaise(addPaise(running, cr), dr);
        if (expected !== rowBal) {
          forwardMismatchRows.set(r.id, {
            expected,
            actual: rowBal,
            diff: subPaise(rowBal, expected),
          });
          balAffected.add(r.id);
        }
        running = rowBal;
      } else if (running === null && rowBal !== null) {
        running = rowBal;
      } else if (rowBal === null) {
        balAffected.add(r.id);
        running = running !== null ? subPaise(addPaise(running, cr), dr) : null;
      }
    }

    // Backward pass (from closing balance up) to isolate exact broken row(s).
    let expectedAfter: Paise | null = metadata.closingBalancePaise;
    for (let i = ordered.length - 1; i >= 0; i--) {
      const r = ordered[i];
      if (!r) continue;
      const dr = r.debitPaise.value ?? ZERO_PAISE;
      const cr = r.creditPaise.value ?? ZERO_PAISE;
      const rowBal = r.balancePaise.value;
      if (expectedAfter !== null && rowBal !== null) {
        if (i === ordered.length - 1) {
          if (rowBal !== expectedAfter) {
            backwardMismatchRows.set(r.id, {
              expected: expectedAfter,
              actual: rowBal,
              diff: subPaise(rowBal, expectedAfter),
            });
            balAffected.add(r.id);
          }
        }
        // Compute what the previous row's closing balance must be.
        expectedAfter = addPaise(subPaise(rowBal, cr), dr);
      }
    }
    // Check backward chain against opening balance on row 0.
    const firstRow = ordered[0];
    if (
      firstRow &&
      expectedAfter !== null &&
      metadata.openingBalancePaise !== null &&
      expectedAfter !== metadata.openingBalancePaise &&
      forwardMismatchRows.size === 0
    ) {
      backwardMismatchRows.set(firstRow.id, {
        expected: metadata.openingBalancePaise,
        actual: expectedAfter,
        diff: subPaise(expectedAfter, metadata.openingBalancePaise),
      });
      balAffected.add(firstRow.id);
    }

    for (const rowId of balAffected) {
      const idx = rows.findIndex((x) => x.id === rowId);
      const fwd = forwardMismatchRows.get(rowId);
      const bwd = backwardMismatchRows.get(rowId);
      const chosen = fwd ?? bwd;
      if (chosen) {
        balanceBreaks.push({
          rowId,
          rowIndex: idx >= 0 ? idx : 0,
          expectedPaise: chosen.expected,
          actualPaise: chosen.actual,
          diffPaise: chosen.diff,
          detectedBy: fwd && bwd ? 'both' : fwd ? 'forward' : 'backward',
        });
      }
    }
  }

  gates.push({
    code: 'BAL_CHAIN',
    label: 'Row-by-row running balance',
    passed: canAutoVerifyBalance ? balAffected.size === 0 : false,
    message: !canAutoVerifyBalance
      ? cannotAutoVerifyReason ?? 'Missing balance data.'
      : balAffected.size === 0
        ? `All ${rows.length} rows balance to the paisa.`
        : `${balAffected.size} row(s) break the balance chain.`,
    affectedRowIds: Array.from(balAffected),
  });

  // 2. OPEN_CLOSE — Opening + Credits - Debits === Closing.
  let openClosePassed = false;
  let openCloseMsg = 'Opening or closing balance is missing.';
  if (metadata.openingBalancePaise !== null && metadata.closingBalancePaise !== null) {
    const computedClosing = subPaise(
      addPaise(metadata.openingBalancePaise, totalCredit),
      totalDebit,
    );
    openClosePassed = computedClosing === metadata.closingBalancePaise;
    openCloseMsg = openClosePassed
      ? `Opening (${formatPaiseINR(metadata.openingBalancePaise)}) + Cr (${formatPaiseINR(totalCredit)}) - Dr (${formatPaiseINR(totalDebit)}) = Closing (${formatPaiseINR(metadata.closingBalancePaise)}).`
      : `Computed closing ${formatPaiseINR(computedClosing)} differs from printed closing ${formatPaiseINR(metadata.closingBalancePaise)} by ${formatPaiseINR(subPaise(computedClosing, metadata.closingBalancePaise))}.`;
  }
  gates.push({
    code: 'OPEN_CLOSE',
    label: 'Opening to closing reconciliation',
    passed: openClosePassed,
    message: openCloseMsg,
    affectedRowIds: openClosePassed ? [] : Array.from(balAffected),
  });

  // 3. SUMMARY_TOTALS — Printed totals & transaction count (catches compensating errors!).
  const summaryIssues: string[] = [];
  if (metadata.printedTotalDebitPaise !== null && metadata.printedTotalDebitPaise !== totalDebit) {
    summaryIssues.push(
      `Printed debit total ${formatPaiseINR(metadata.printedTotalDebitPaise)} ≠ parsed ${formatPaiseINR(totalDebit)}`,
    );
  }
  if (
    metadata.printedTotalCreditPaise !== null &&
    metadata.printedTotalCreditPaise !== totalCredit
  ) {
    summaryIssues.push(
      `Printed credit total ${formatPaiseINR(metadata.printedTotalCreditPaise)} ≠ parsed ${formatPaiseINR(totalCredit)}`,
    );
  }
  if (metadata.printedTxnCount !== null && metadata.printedTxnCount !== rows.length) {
    summaryIssues.push(
      `Printed txn count ${metadata.printedTxnCount} ≠ parsed ${rows.length}`,
    );
  }
  const summaryPresent =
    metadata.printedTotalDebitPaise !== null ||
    metadata.printedTotalCreditPaise !== null ||
    metadata.printedTxnCount !== null;
  const compensatingErrorSuspected =
    openClosePassed && balAffected.size === 0 && summaryIssues.length > 0;
  gates.push({
    code: 'SUMMARY_TOTALS',
    label: 'Printed summary totals & count',
    passed: summaryPresent && summaryIssues.length === 0,
    ...(summaryPresent ? {} : { notRun: true }),
    message: !summaryPresent
      ? 'No printed summary totals found in statement header/footer.'
      : summaryIssues.length === 0
        ? 'Parsed debit/credit totals and count match printed summary.'
        : `${summaryIssues.join('; ')}${compensatingErrorSuspected ? ' — compensating error suspected!' : ''}`,
    affectedRowIds: [],
  });

  // 4. ONE_SIDE_AMOUNT — Exactly one of debit > 0 or credit > 0 per row.
  const oneSideBad: string[] = [];
  for (const r of rows) {
    const hasDr = r.debitPaise.value !== null && r.debitPaise.value > 0;
    const hasCr = r.creditPaise.value !== null && r.creditPaise.value > 0;
    if (hasDr === hasCr) {
      oneSideBad.push(r.id);
    }
  }
  gates.push({
    code: 'ONE_SIDE_AMOUNT',
    label: 'Exactly one debit or credit per row',
    passed: oneSideBad.length === 0,
    message:
      oneSideBad.length === 0
        ? 'Every row has exactly one positive debit or credit.'
        : `${oneSideBad.length} row(s) have both or neither of debit/credit.`,
    affectedRowIds: oneSideBad,
  });

  // 5. DATE_PERIOD — Dates valid and within statement period.
  const periodBad: string[] = [];
  let fyCrossings = 0;
  let prevValidDate: string | null = null;
  for (const r of ordered) {
    const d = r.date.value;
    if (!d) {
      periodBad.push(r.id);
      continue;
    }
    if (metadata.periodStart && d < metadata.periodStart) periodBad.push(r.id);
    else if (metadata.periodEnd && d > metadata.periodEnd) periodBad.push(r.id);
    if (prevValidDate && crossesFinancialYear(prevValidDate, d)) fyCrossings++;
    prevValidDate = d;
  }
  gates.push({
    code: 'DATE_PERIOD',
    label: 'Dates valid & inside period',
    passed: !metadata.dateAmbiguityPending && periodBad.length === 0,
    message: metadata.dateAmbiguityPending
      ? 'Date format (dd/mm vs mm/dd) is ambiguous — confirm once for this file.'
      : periodBad.length === 0
        ? `All dates valid${fyCrossings > 0 ? ` (crosses ${fyCrossings} FY boundary)` : ''}.`
        : `${periodBad.length} row(s) have missing or out-of-period dates.`,
    affectedRowIds: periodBad,
  });

  // 6. DATE_ORDER — Monotonic in declared order.
  const orderBad: string[] = [];
  let lastIso: string | null = null;
  for (const r of ordered) {
    const d = r.date.value;
    if (!d) continue;
    if (lastIso !== null && d < lastIso) {
      orderBad.push(r.id);
    }
    lastIso = d;
  }
  gates.push({
    code: 'DATE_ORDER',
    label: 'Statement date order',
    passed: orderBad.length === 0,
    message:
      orderBad.length === 0
        ? `Dates follow ${metadata.detectedOrder === 'newest_first' ? 'newest-first' : 'chronological'} order.`
        : `${orderBad.length} row(s) appear out of chronological order.`,
    affectedRowIds: orderBad,
  });

  // 7. PAGE_CONT — Continuous page numbering (catches missing pages).
  const missingPages: number[] = [];
  const expectedTotal =
    metadata.declaredPageTotal ??
    (metadata.pageNumbersSeen.length > 0 ? Math.max(...metadata.pageNumbersSeen) : 0);
  if (expectedTotal > 0 && metadata.pageNumbersSeen.length > 0) {
    const seenSet = new Set(metadata.pageNumbersSeen);
    for (let p = 1; p <= expectedTotal; p++) {
      if (!seenSet.has(p)) missingPages.push(p);
    }
  }
  const pageCountGap =
    metadata.declaredPageTotal !== null && metadata.pageCount < metadata.declaredPageTotal;
  gates.push({
    code: 'PAGE_CONT',
    label: 'Page continuity',
    passed: missingPages.length === 0 && !pageCountGap,
    message:
      missingPages.length === 0 && !pageCountGap
        ? `All ${metadata.pageCount} page(s) continuous.`
        : `Missing page number(s): ${missingPages.join(', ') || 'page count below printed total'}.`,
    affectedRowIds: [],
  });

  // 8. NO_DUPES — Intra-file duplicates + cross-file overlaps.
  const seenSig = new Map<string, string>();
  const dupeRows: string[] = [];
  for (const r of rows) {
    const sig = [
      r.date.value ?? '',
      r.debitPaise.value ?? 0,
      r.creditPaise.value ?? 0,
      r.balancePaise.value ?? 'X',
      r.reference.value?.trim() || r.narration.rawText.trim().slice(0, 32),
    ].join('|');
    if (seenSig.has(sig)) {
      dupeRows.push(r.id);
    } else {
      seenSig.set(sig, r.id);
    }
  }
  const hasOverlap = overlapWarnings.length > 0;
  gates.push({
    code: 'NO_DUPES',
    label: 'No duplicates or overlapping statements',
    passed: dupeRows.length === 0 && !hasOverlap,
    message:
      dupeRows.length === 0 && !hasOverlap
        ? 'No duplicate rows or overlapping statements detected.'
        : [
            dupeRows.length > 0 ? `${dupeRows.length} possible duplicate row(s).` : '',
            hasOverlap ? `${overlapWarnings.length} overlapping file warning(s).` : '',
          ]
            .filter(Boolean)
            .join(' '),
    affectedRowIds: dupeRows,
  });

  // 9. REF_CROSSCHECK — Narration UTR/RRN matches Reference column.
  // Strict on OCR rows; on digital exports, only likely typos/same-bank mismatches block,
  // while distinct bank-internal IDs are surfaced as a non-blocking informational warning.
  const refBad: string[] = [];
  let refWarnings = 0;
  const isOcrDoc =
    metadata.extractionMode === 'scanned' || metadata.extractionMode === 'hybrid';
  for (const r of rows) {
    const check = crossCheckReferences(r.narration.rawText, r.reference.rawText, {
      isOcr: isOcrDoc,
    });
    if (!check.consistent) {
      refBad.push(r.id);
    } else if (check.severity === 'warning') {
      refWarnings++;
    }
  }
  gates.push({
    code: 'REF_CROSSCHECK',
    label: 'Reference / UTR cross-check',
    passed: refBad.length === 0,
    message:
      refBad.length === 0
        ? refWarnings > 0
          ? `No likely UTR/RRN typos (${refWarnings} digital row(s) carry distinct bank vs narration IDs).`
          : 'Reference columns agree with narration UTR/RRN tokens.'
        : `${refBad.length} row(s) have conflicting narration vs reference UTR/RRN.`,
    affectedRowIds: refBad,
  });

  // 10. CONFIDENCE_OK — Unresolved flags, reader disagreement (incl. dates!), confidence floor, OCR-pending pages.
  const confBad: string[] = [];
  let flaggedRowsTotal = 0;
  let flaggedRowsConfirmed = 0;
  for (const r of rows) {
    const cells = [r.date, r.debitPaise, r.creditPaise, r.balancePaise, r.narration, r.reference];
    const hasDisagreement = cells.some((c) => c.dualReadAgreed === false);
    const hasLowCell = cells.some((c) => c.confidence < OCR_AGREED_CONFIDENCE_FLOOR);
    if (r.isFlagged || hasDisagreement || hasLowCell) {
      flaggedRowsTotal++;
      if (r.userConfirmed) flaggedRowsConfirmed++;
      else confBad.push(r.id);
    }
  }
  const ocrPending = metadata.pagesNeedingOcr.length > 0;
  const allFlaggedConfirmed = confBad.length === 0 && !ocrPending;
  gates.push({
    code: 'CONFIDENCE_OK',
    label: 'All cells verified or confirmed',
    passed: allFlaggedConfirmed,
    message: ocrPending
      ? `${metadata.pagesNeedingOcr.length} page(s) lack a clean text layer and need Phase 4 OCR (${metadata.pagesNeedingOcr.join(', ')}).`
      : confBad.length === 0
        ? flaggedRowsTotal > 0
          ? `All ${flaggedRowsTotal} flagged/low-confidence row(s) explicitly confirmed by user.`
          : 'No unconfirmed flagged or low-confidence cells.'
        : `${confBad.length} row(s) flagged or low-confidence awaiting confirmation.`,
    affectedRowIds: confBad,
  });

  const gatesPassed: GateCode[] = [];
  const gatesFailed: GateCode[] = [];
  const gatesNotRun: GateCode[] = [];
  for (const g of gates) {
    if (g.notRun) gatesNotRun.push(g.code);
    else if (g.passed) gatesPassed.push(g.code);
    else gatesFailed.push(g.code);
  }

  const lockReasons: string[] = [];
  if (metadata.manualMappingRequired) {
    lockReasons.push('Column layout could not be uniquely verified — complete manual mapping.');
  }
  if (metadata.dateAmbiguityPending) {
    lockReasons.push('Confirm date order (dd/mm vs mm/dd) for this file.');
  }
  if (cannotAutoVerifyReason && unconfirmedCount > 0) {
    lockReasons.push(
      `Statement cannot be auto-verified — ${unconfirmedCount} row(s) require explicit confirmation.`,
    );
  }
  for (const g of gates) {
    if (!g.notRun && !g.passed) {
      // Allow user confirmation to satisfy NO_DUPES / DATE_ORDER / REF_CROSSCHECK once every affected row is explicitly confirmed.
      // CONFIDENCE_OK only passes once every flagged/low-confidence row has userConfirmed=true and zero pages need OCR.
      const allAffectedConfirmed =
        g.affectedRowIds.length > 0 &&
        g.affectedRowIds.every((id) => rows.find((r) => r.id === id)?.userConfirmed);
      const bypassableByConfirm =
        (g.code === 'NO_DUPES' || g.code === 'DATE_ORDER' || g.code === 'REF_CROSSCHECK') &&
        allAffectedConfirmed;
      if (!bypassableByConfirm && !(g.code === 'BAL_CHAIN' && cannotAutoVerifyReason && unconfirmedCount === 0)) {
        lockReasons.push(`${g.label}: ${g.message}`);
      }
    }
  }
  if (compensatingErrorSuspected) {
    lockReasons.push('Compensating error suspected: printed summary disagrees despite balanced chain.');
  }
  const riskyIgnored = (metadata.ignoredLines ?? []).filter(
    (l) => l.hasDateOrAmount && !l.resolution,
  );
  if (riskyIgnored.length > 0) {
    lockReasons.push(
      `${riskyIgnored.length} ignored line(s) contain a date or amount — inspect and add as transaction or confirm not a transaction before exporting.`,
    );
  }

  return {
    gates,
    gatesPassed,
    gatesFailed,
    gatesNotRun,
    flaggedRowsTotal,
    flaggedRowsConfirmed,
    allFlaggedConfirmed,
    balanceBreaks,
    computedTotalDebitPaise: totalDebit,
    computedTotalCreditPaise: totalCredit,
    rowCount: rows.length,
    flaggedCount,
    failedCount,
    needsReviewCount,
    unconfirmedCount,
    cannotAutoVerifyReason,
    compensatingErrorSuspected,
    exportLocked: lockReasons.length > 0 || rows.length === 0,
    lockReasons: rows.length === 0 ? ['No transactions extracted.'] : lockReasons,
  };
}

/**
 * Updates each row's derived status (`verified`, `needs_review`, `failed`) from the ValidationReport.
 */
export function applyValidationToRows(
  rows: StatementRow[],
  report: ValidationReport,
): StatementRow[] {
  const breakIds = new Set(report.balanceBreaks.map((b) => b.rowId));
  const gateMap = new Map<GateCode, Set<string>>();
  for (const g of report.gates) {
    if (!g.passed) gateMap.set(g.code, new Set(g.affectedRowIds));
  }

  const oneSide = gateMap.get('ONE_SIDE_AMOUNT') ?? new Set<string>();
  const periodBad = gateMap.get('DATE_PERIOD') ?? new Set<string>();
  const orderBad = gateMap.get('DATE_ORDER') ?? new Set<string>();
  const dupes = gateMap.get('NO_DUPES') ?? new Set<string>();
  const refBad = gateMap.get('REF_CROSSCHECK') ?? new Set<string>();

  return rows.map((row, idx) => {
    const rowIssues: string[] = [];
    const hardFail = breakIds.has(row.id) || oneSide.has(row.id) || periodBad.has(row.id);
    if (breakIds.has(row.id)) {
      const b = report.balanceBreaks.find((x) => x.rowId === row.id);
      if (b) {
        rowIssues.push(
          `Balance break: expected ${formatPaiseINR(b.expectedPaise)}, got ${formatPaiseINR(b.actualPaise)} (diff ${formatPaiseINR(b.diffPaise)}).`,
        );
      }
    }
    if (oneSide.has(row.id)) rowIssues.push('Row must have exactly one positive debit or credit.');
    if (periodBad.has(row.id)) rowIssues.push('Date is missing or outside statement period.');
    if (orderBad.has(row.id)) rowIssues.push('Date is out of statement order.');
    if (dupes.has(row.id)) rowIssues.push('Possible duplicate transaction.');
    if (refBad.has(row.id)) rowIssues.push('Reference column disagrees with narration UTR/RRN.');
    if (row.isFlagged && row.flagReason) rowIssues.push(row.flagReason);

    const cells = [row.date, row.debitPaise, row.creditPaise, row.balancePaise, row.reference];
    const needsReview =
      !row.userConfirmed &&
      (row.isFlagged ||
        orderBad.has(row.id) ||
        dupes.has(row.id) ||
        refBad.has(row.id) ||
        report.cannotAutoVerifyReason !== null ||
        cells.some((c) => c.dualReadAgreed === false || c.confidence < OCR_AGREED_CONFIDENCE_FLOOR));

    const status = hardFail && !row.userConfirmed
      ? 'failed'
      : hardFail
        ? 'failed'
        : needsReview
          ? 'needs_review'
          : 'verified';

    return {
      ...row,
      rowIndex: idx,
      status,
      flagReason: row.isFlagged ? row.flagReason : rowIssues[0] ?? '',
    };
  });
}

/**
 * Detects duplicate/overlapping statements across a batch of loaded files.
 */
export function detectCrossFileOverlaps(docs: StatementDocument[]): OverlapWarning[] {
  const warnings: OverlapWarning[] = [];
  for (let i = 0; i < docs.length; i++) {
    for (let j = i + 1; j < docs.length; j++) {
      const a = docs[i];
      const b = docs[j];
      if (!a || !b) continue;

      if (a.metadata.contentFingerprint === b.metadata.contentFingerprint) {
        warnings.push({
          fileAId: a.id,
          fileBId: b.id,
          fileAName: a.metadata.fileName,
          fileBName: b.metadata.fileName,
          reason: 'Identical file content detected (exact duplicate upload).',
          duplicateRowCount: Math.min(a.rows.length, b.rows.length),
        });
        continue;
      }

      const periodOverlap =
        a.metadata.periodStart &&
        a.metadata.periodEnd &&
        b.metadata.periodStart &&
        b.metadata.periodEnd &&
        a.metadata.periodStart <= b.metadata.periodEnd &&
        b.metadata.periodStart <= a.metadata.periodEnd;

      const sigSetA = new Set(
        a.rows.map(
          (r) =>
            `${r.date.value ?? ''}|${r.debitPaise.value ?? 0}|${r.creditPaise.value ?? 0}|${r.balancePaise.value ?? 'X'}`,
        ),
      );
      let sharedRows = 0;
      for (const r of b.rows) {
        const sig = `${r.date.value ?? ''}|${r.debitPaise.value ?? 0}|${r.creditPaise.value ?? 0}|${r.balancePaise.value ?? 'X'}`;
        if (sigSetA.has(sig)) sharedRows++;
      }

      if (sharedRows > 0 || (periodOverlap && a.metadata.maskedAccountNo && a.metadata.maskedAccountNo === b.metadata.maskedAccountNo)) {
        warnings.push({
          fileAId: a.id,
          fileBId: b.id,
          fileAName: a.metadata.fileName,
          fileBName: b.metadata.fileName,
          reason:
            sharedRows > 0
              ? `Found ${sharedRows} matching transaction(s) across both files.`
              : `Overlapping statement periods for account ${a.metadata.maskedAccountNo}.`,
          duplicateRowCount: sharedRows,
        });
      }
    }
  }
  return warnings;
}

/**
 * Simple deterministic non-cryptographic SHA-256 hex fingerprint (via Web Crypto).
 */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function computeRunningDelta(dr: Paise | null, cr: Paise | null): Paise {
  return asPaise((cr ?? 0) - (dr ?? 0));
}
