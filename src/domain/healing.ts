import { addPaise, formatPaiseINR, parseIndianMoneyToPaise, subPaise, ZERO_PAISE } from '../domain/money';
import { validateStatement } from '../domain/validation';
import type {
  OcrCandidate,
  OcrEngineName,
  RowOcrCandidates,
  SelfHealResult,
  SelfHealSuggestion,
} from '../extraction/ocr/types';
import type { AuditEntry, Paise, StatementMetadata, StatementRow } from '../types/statement';

interface VerifiedCandidateValue {
  paise: Paise | null;
  text: string;
  engines: OcrEngineName[];
  votes: number;
  maxConfidence: number;
}

/**
 * Extracts distinct numeric candidates from actual OCR engine readings.
 * A candidate is eligible for automatic self-healing ONLY if backed by >= 2 independent readings
 * (either both engines agree, or >= 2 distinct variant passes produced it).
 */
function buildVerifiedMoneyCandidates(
  rawCandidates: OcrCandidate[],
  mode: 'magnitude' | 'signed',
  allowBlank: boolean,
): VerifiedCandidateValue[] {
  const buckets = new Map<
    string,
    { paise: Paise | null; text: string; engines: Set<OcrEngineName>; variants: Set<string>; maxConf: number }
  >();

  for (const c of rawCandidates) {
    const t = c.text.trim();
    if (!t) {
      if (!allowBlank) continue;
      const b = buckets.get('BLANK') ?? {
        paise: null,
        text: '',
        engines: new Set<OcrEngineName>(),
        variants: new Set<string>(),
        maxConf: 0,
      };
      b.engines.add(c.engine);
      b.variants.add(`${c.engine}:${c.variant}`);
      b.maxConf = Math.max(b.maxConf, c.confidence);
      buckets.set('BLANK', b);
      continue;
    }

    const pm = parseIndianMoneyToPaise(t);
    if (!pm || pm.ambiguousSign) continue;
    const paise = mode === 'signed' ? pm.signedPaise : pm.magnitudePaise;
    const key = String(paise);
    const b = buckets.get(key) ?? {
      paise,
      text: formatPaiseINR(paise),
      engines: new Set<OcrEngineName>(),
      variants: new Set<string>(),
      maxConf: 0,
    };
    b.engines.add(c.engine);
    b.variants.add(`${c.engine}:${c.variant}`);
    b.maxConf = Math.max(b.maxConf, c.confidence);
    buckets.set(key, b);
  }

  return Array.from(buckets.values())
    .map((b) => ({
      paise: b.paise,
      text: b.text,
      engines: Array.from(b.engines),
      votes: b.variants.size,
      maxConfidence: b.maxConf,
    }))
    .sort((a, b) => b.engines.length - a.engines.length || b.votes - a.votes || b.maxConfidence - a.maxConfidence);
}

/**
 * Section 6A conservative self-healing solver:
 * - Only activates when BAL_CHAIN fails on a small localized set of broken row(s).
 * - Searches stored OCR candidates for the broken row(s) and their immediate neighbours.
 * - Uses ONLY values an engine actually read (never fabricates digits).
 * - Every changed field MUST have a second independent reading (votes >= 2 AND/OR both engines).
 * - Applies automatically ONLY if EXACTLY ONE combination satisfies ALL validation checks
 *   (BAL_CHAIN, OPEN_CLOSE, ONE_SIDE_AMOUNT, SUMMARY_TOTALS when printed).
 * - Otherwise applies NOTHING and returns ranked candidates for user confirmation.
 */
export function attemptSelfHeal(
  rows: StatementRow[],
  metadata: StatementMetadata,
  candidatesByRow: Map<string, RowOcrCandidates>,
): { rows: StatementRow[]; result: SelfHealResult } {
  const initialValidation = validateStatement(rows, metadata);
  const rankedAlternativesByRow: Record<string, OcrCandidate[]> = {};

  for (const [rowId, rc] of candidatesByRow.entries()) {
    rankedAlternativesByRow[rowId] = [
      ...rc.debitCandidates,
      ...rc.creditCandidates,
      ...rc.balanceCandidates,
    ].sort((a, b) => b.confidence - a.confidence);
  }

  if (initialValidation.balanceBreaks.length === 0) {
    return {
      rows,
      result: {
        applied: false,
        reason: 'No balance breaks require healing.',
        fixes: [],
        auditEvents: [],
        rankedAlternativesByRow,
      },
    };
  }

  // Focus search on broken rows and their immediate neighbours (capped to prevent combinatorial blowup).
  const targetIdxSet = new Set<number>();
  for (const brk of initialValidation.balanceBreaks) {
    targetIdxSet.add(brk.rowIndex);
    if (brk.rowIndex > 0) targetIdxSet.add(brk.rowIndex - 1);
    if (brk.rowIndex + 1 < rows.length) targetIdxSet.add(brk.rowIndex + 1);
  }
  const targetIndices = Array.from(targetIdxSet)
    .sort((a, b) => a - b)
    .slice(0, 4);

  interface SlotOption {
    rowIndex: number;
    field: 'debit' | 'credit' | 'balance';
    currentPaise: Paise | null;
    currentText: string;
    choices: VerifiedCandidateValue[];
  }

  const slots: SlotOption[] = [];
  for (const idx of targetIndices) {
    const row = rows[idx];
    if (!row) continue;
    const rc = candidatesByRow.get(row.id);
    if (!rc) continue;

    const addSlot = (
      field: 'debit' | 'credit' | 'balance',
      currentPaise: Paise | null,
      currentText: string,
      cands: OcrCandidate[],
      mode: 'magnitude' | 'signed',
    ) => {
      if (cands.length === 0) return;
      const verified = buildVerifiedMoneyCandidates(cands, mode, field !== 'balance');
      // Include current value as the "unchanged" baseline option.
      const hasCurrent = verified.some((v) => v.paise === currentPaise);
      const list = hasCurrent
        ? verified
        : [
            { paise: currentPaise, text: currentText, engines: [] as OcrEngineName[], votes: 1, maxConfidence: 0 },
            ...verified,
          ];
      if (list.length > 1) {
        slots.push({ rowIndex: idx, field, currentPaise, currentText, choices: list.slice(0, 4) });
      }
    };

    addSlot('debit', row.debitPaise.value, row.debitPaise.rawText, rc.debitCandidates, 'magnitude');
    addSlot('credit', row.creditPaise.value, row.creditPaise.rawText, rc.creditCandidates, 'magnitude');
    addSlot('balance', row.balancePaise.value, row.balancePaise.rawText, rc.balanceCandidates, 'signed');
  }

  if (slots.length === 0) {
    return {
      rows,
      result: {
        applied: false,
        reason: 'No alternate OCR candidates available to test.',
        fixes: [],
        auditEvents: [],
        rankedAlternativesByRow,
      },
    };
  }

  // Bound search strictly to <= 2048 combinations.
  let combosChecked = 0;
  const maxCombos = 2048;
  const solutions: { fixes: SelfHealSuggestion[] }[] = [];

  const applyComboToRows = (combo: VerifiedCandidateValue[]): StatementRow[] => {
    const cloned = rows.map((r) => ({ ...r }));
    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s]!;
      const pick = combo[s]!;
      if (pick.paise === slot.currentPaise) continue;
      const r = cloned[slot.rowIndex]!;
      if (slot.field === 'debit') {
        r.debitPaise = { ...r.debitPaise, value: pick.paise !== null && pick.paise > 0 ? pick.paise : null, rawText: pick.text };
      } else if (slot.field === 'credit') {
        r.creditPaise = { ...r.creditPaise, value: pick.paise !== null && pick.paise > 0 ? pick.paise : null, rawText: pick.text };
      } else {
        r.balancePaise = { ...r.balancePaise, value: pick.paise, rawText: pick.text };
      }
    }
    return cloned;
  };

  const comboIsAllSupported = (combo: VerifiedCandidateValue[]): boolean => {
    let changedCount = 0;
    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s]!;
      const pick = combo[s]!;
      if (pick.paise === slot.currentPaise) continue;
      changedCount++;
      // Hard Section 6A rule: every changed value MUST have a second reading!
      if (pick.votes < 2) return false;
    }
    return changedCount > 0;
  };

  const currentCombo: VerifiedCandidateValue[] = [];
  const search = (slotIdx: number) => {
    if (combosChecked >= maxCombos || solutions.length > 1) return;
    if (slotIdx === slots.length) {
      combosChecked++;
      if (!comboIsAllSupported(currentCombo)) return;

      const candidateRows = applyComboToRows(currentCombo);
      const val = validateStatement(candidateRows, metadata);
      const chainOk = val.gatesPassed.includes('BAL_CHAIN');
      const openCloseOk = val.gatesPassed.includes('OPEN_CLOSE');
      const oneSideOk = val.gatesPassed.includes('ONE_SIDE_AMOUNT');
      const summaryOk = !val.gatesFailed.includes('SUMMARY_TOTALS');
      if (chainOk && openCloseOk && oneSideOk && summaryOk) {
        const fixes: SelfHealSuggestion[] = [];
        for (let s = 0; s < slots.length; s++) {
          const slot = slots[s]!;
          const pick = currentCombo[s]!;
          if (pick.paise === slot.currentPaise) continue;
          const r = rows[slot.rowIndex]!;
          fixes.push({
            rowId: r.id,
            field: slot.field,
            previousPaise: slot.currentPaise,
            proposedPaise: pick.paise,
            previousText: slot.currentText,
            proposedText: pick.text,
            supportCount: pick.votes,
            enginesSupporting: pick.engines,
            auditNote: `Self-healed uniquely from ${pick.votes} OCR reading(s) (${pick.engines.join('+')}).`,
          });
        }
        solutions.push({ fixes });
      }
      return;
    }

    const slot = slots[slotIdx]!;
    for (const choice of slot.choices) {
      currentCombo.push(choice);
      search(slotIdx + 1);
      currentCombo.pop();
      if (solutions.length > 1 || combosChecked >= maxCombos) return;
    }
  };

  search(0);

  // Strict uniqueness rule: apply ONLY if EXACTLY ONE supported combination passes ALL checks.
  if (solutions.length !== 1 || !solutions[0]) {
    return {
      rows,
      result: {
        applied: false,
        reason:
          solutions.length === 0
            ? 'No dual-read OCR candidate combination satisfies all balance & summary checks.'
            : `Multiple (${solutions.length}+) candidate combinations satisfy balance checks — ambiguous; asking user.`,
        fixes: [],
        auditEvents: [],
        rankedAlternativesByRow,
      },
    };
  }

  const chosenFixes = solutions[0].fixes;
  const now = new Date().toISOString();
  const auditEvents: AuditEntry[] = [];
  const nextRows = rows.map((r) => ({ ...r, auditTrail: [...r.auditTrail] }));

  for (const fix of chosenFixes) {
    const row = nextRows.find((r) => r.id === fix.rowId);
    if (!row) continue;

    const event: AuditEntry = {
      timestamp: now,
      field: fix.field,
      previousValue: fix.previousText || null,
      newValue: fix.proposedText || null,
      source: 'self_heal',
      page: row.page,
      bbox: row.rowBBox,
      note: fix.auditNote,
    };
    auditEvents.push(event);
    row.auditTrail.push(event);
    row.isFlagged = true; // Keep highlighted & visible so user can inspect or revert!
    row.userConfirmed = false;
    row.flagReason = `${fix.auditNote} Review or revert if needed.`;

    if (fix.field === 'debit') {
      row.debitPaise = {
        ...row.debitPaise,
        value: fix.proposedPaise !== null && fix.proposedPaise > 0 ? fix.proposedPaise : null,
        rawText: fix.proposedText,
        confidence: 90,
        status: 'needs_review',
        issues: [fix.auditNote],
      };
    } else if (fix.field === 'credit') {
      row.creditPaise = {
        ...row.creditPaise,
        value: fix.proposedPaise !== null && fix.proposedPaise > 0 ? fix.proposedPaise : null,
        rawText: fix.proposedText,
        confidence: 90,
        status: 'needs_review',
        issues: [fix.auditNote],
      };
    } else {
      row.balancePaise = {
        ...row.balancePaise,
        value: fix.proposedPaise,
        rawText: fix.proposedText,
        confidence: 90,
        status: 'needs_review',
        issues: [fix.auditNote],
      };
    }
  }

  return {
    rows: nextRows,
    result: {
      applied: true,
      reason: `Applied ${chosenFixes.length} unique dual-read fix(es). Logged, highlighted, and reversible.`,
      fixes: chosenFixes,
      auditEvents,
      rankedAlternativesByRow,
    },
  };
}

/**
 * Computes exact gap size between adjacent rows for targeted 450 DPI re-scan prioritization.
 */
export function computeRowBalanceDelta(
  prevBal: Paise,
  debit: Paise | null,
  credit: Paise | null,
  actualBal: Paise,
): Paise {
  const expected = subPaise(addPaise(prevBal, credit ?? ZERO_PAISE), debit ?? ZERO_PAISE);
  return subPaise(actualBal, expected);
}
