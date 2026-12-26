import type { Paise, StatementDocument } from '../types/statement';

export interface ContraPair {
  id: string;
  outDocId: string;
  outDocName: string;
  outRowId: string;
  inDocId: string;
  inDocName: string;
  inRowId: string;
  amountPaise: Paise;
  outDate: string;
  inDate: string;
  confidence: 'high' | 'medium';
  reason: string;
}

function dayDiff(isoA: string, isoB: string): number {
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  return Math.abs(Math.round((a - b) / 86_400_000));
}

/**
 * Detects both sides of an own-account bank transfer across multiple loaded statements
 * so the pair is marked Contra and NOT double-posted into Tally.
 */
export function detectContraPairs(docs: StatementDocument[]): ContraPair[] {
  const pairs: ContraPair[] = [];
  const usedRowIds = new Set<string>();

  for (let i = 0; i < docs.length; i++) {
    for (let j = i + 1; j < docs.length; j++) {
      const docA = docs[i]!;
      const docB = docs[j]!;
      // Only pair distinct accounts (different file fingerprint).
      if (docA.metadata.contentFingerprint === docB.metadata.contentFingerprint) continue;

      const checkDirection = (outDoc: StatementDocument, inDoc: StatementDocument) => {
        for (const outRow of outDoc.rows) {
          const dr = outRow.debitPaise.value;
          if (!dr || dr <= 0 || !outRow.date.value || usedRowIds.has(outRow.id)) continue;

          const outRef = outRow.reference.rawText.trim().toUpperCase();
          const match = inDoc.rows.find((inRow) => {
            if (usedRowIds.has(inRow.id)) return false;
            const cr = inRow.creditPaise.value;
            if (!cr || cr !== dr || !inRow.date.value) return false;
            if (dayDiff(outRow.date.value!, inRow.date.value) > 2) return false;
            return true;
          });
          if (!match) continue;

          const inRef = match.reference.rawText.trim().toUpperCase();
          const refMatches = outRef.length >= 6 && outRef === inRef;
          const transferKeyword = /\b(?:SELF|OWN|CONTRA|TRF|TRANSFER|NEFT|RTGS|IMPS)\b/i.test(
            `${outRow.narration.rawText} ${match.narration.rawText}`,
          );

          if (!refMatches && !transferKeyword && dayDiff(outRow.date.value, match.date.value!) > 0) {
            continue;
          }

          usedRowIds.add(outRow.id);
          usedRowIds.add(match.id);

          pairs.push({
            id: `${outRow.id}_${match.id}`,
            outDocId: outDoc.id,
            outDocName: outDoc.metadata.fileName,
            outRowId: outRow.id,
            inDocId: inDoc.id,
            inDocName: inDoc.metadata.fileName,
            inRowId: match.id,
            amountPaise: dr,
            outDate: outRow.date.value,
            inDate: match.date.value!,
            confidence: refMatches ? 'high' : 'medium',
            reason: refMatches
              ? `Exact amount + matching ref (${outRef}) across both accounts.`
              : `Exact amount within ${dayDiff(outRow.date.value, match.date.value!)} day(s) — verify before suppressing duplicate posting.`,
          });
        }
      };

      checkDirection(docA, docB);
      checkDirection(docB, docA);
    }
  }

  return pairs;
}
