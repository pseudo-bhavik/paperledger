export const IFSC_RE = /\b[A-Z]{4}0[A-Z0-9]{6}\b/g;
export const UPI_ID_RE = /\b[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}\b/g;
export const NEFT_RTGS_UTR_RE = /\b[A-Z]{4}[A-Z0-9]{12,18}\b/g;
export const RRN_12_RE = /\b\d{12}\b/g;
export const CHEQUE_6_RE = /\b\d{6}\b/g;

export interface ExtractedReferences {
  utrs: string[];
  ifscs: string[];
  upiIds: string[];
  cheques: string[];
}

export function extractReferences(text: string): ExtractedReferences {
  const upper = text.toUpperCase();
  const ifscs = Array.from(new Set(upper.match(IFSC_RE) ?? []));
  const upiIds = Array.from(new Set(text.match(UPI_ID_RE) ?? []));

  const utrs = new Set<string>();
  for (const m of upper.match(NEFT_RTGS_UTR_RE) ?? []) {
    // Exclude IFSC codes (11 chars, handled separately) and pure-letter words.
    if (/\d/.test(m) && m.length >= 16 && m.length <= 22 && !ifscs.includes(m)) {
      utrs.add(m);
    }
  }
  for (const m of text.match(RRN_12_RE) ?? []) {
    if (!/^0+$/.test(m)) utrs.add(m);
  }

  const cheques = Array.from(
    new Set(
      (text.match(CHEQUE_6_RE) ?? []).filter((c) => c !== '000000'),
    ),
  );

  return {
    utrs: Array.from(utrs),
    ifscs,
    upiIds,
    cheques,
  };
}

export interface RefCrossCheckResult {
  consistent: boolean;
  mismatchNote: string | null;
}

const INTERNAL_MODE_REF_RE =
  /^(?:NEFT|RTGS|NACH|CMS|ACH|ECS|CLG|MBNK|IBNK|CRDR|CHQ|TRF|ATM|POS|INT|CHG|TAX|BILL|AUTO)-\d+$/i;
const RRN_MODE_REF_RE = /^(?:UPI|IMPS|MMT)-(\d{12})$/i;

/**
 * Cross-checks the explicit reference column against any UTR/RRN found inside the narration.
 */
export function crossCheckReferences(
  narration: string,
  refColumn: string,
): RefCrossCheckResult {
  const rawRef = refColumn.trim().toUpperCase();
  if (!rawRef) {
    return { consistent: true, mismatchNote: null };
  }

  // Hyphenated mode-prefixed internal bank references (e.g. "NEFT-001234567890", "RTGS-123456789012")
  // are bank sequence numbers, NOT RBI UTRs — never false-flag them against the narration's RBI UTR.
  if (INTERNAL_MODE_REF_RE.test(rawRef)) {
    return { consistent: true, mismatchNote: null };
  }

  // For UPI/IMPS/MMT with a 12-digit RRN after a hyphen, cross-check the 12-digit RRN itself.
  const rrnModeMatch = RRN_MODE_REF_RE.exec(rawRef);
  const cleanRef = rrnModeMatch && rrnModeMatch[1]
    ? rrnModeMatch[1]
    : rawRef.replace(/[^A-Z0-9]/g, '');
  if (!cleanRef || /^0+$/.test(cleanRef)) {
    return { consistent: true, mismatchNote: null };
  }

  // Only cross-check when reference column itself looks like a UTR (16-22 alnum) or 12-digit RRN.
  const refIsUtr =
    (/^[A-Z]{4}[A-Z0-9]{12,18}$/.test(cleanRef) && /\d/.test(cleanRef)) ||
    /^\d{12}$/.test(cleanRef);
  if (!refIsUtr) {
    return { consistent: true, mismatchNote: null };
  }

  const narrRefs = extractReferences(narration);
  if (narrRefs.utrs.length === 0) {
    return { consistent: true, mismatchNote: null };
  }

  const matched = narrRefs.utrs.some(
    (u) => u === cleanRef || u.includes(cleanRef) || cleanRef.includes(u),
  );
  if (!matched) {
    return {
      consistent: false,
      mismatchNote: `Reference column (${cleanRef}) disagrees with narration reference (${narrRefs.utrs.join(', ')}).`,
    };
  }
  return { consistent: true, mismatchNote: null };
}

export function maskAccountNumber(raw: string): string {
  const digits = raw.replace(/[^A-Za-z0-9]/g, '');
  if (digits.length <= 4) return 'XXXX';
  return `${'X'.repeat(Math.min(digits.length - 4, 12))}${digits.slice(-4)}`;
}
