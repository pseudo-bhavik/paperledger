export const TXN_DATE_TOKEN_RE =
  /\b\d{1,2}[-/.](?:\d{1,2}|[A-Za-z]{3})[-/.](?:\d{4}|\d{2})(?![.\d])\b/;
export const DECIMAL_MONEY_TOKEN_RE =
  /(?<![.\d])\b(?:\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})(?![.\d])\b/;

/**
 * Checks whether an ignored line looks like it may contain transaction data
 * (a date or decimal monetary amount) so export MUST lock until the user inspects it.
 */
export function lineContainsDateOrAmount(text: string): boolean {
  return TXN_DATE_TOKEN_RE.test(text) || DECIMAL_MONEY_TOKEN_RE.test(text);
}

/**
 * Recognises universal bank statement header/footer/summary/disclaimer phrases
 * (NO bank-specific names). Lines matching this are still recorded visibly in
 * `ignoredLines` for transparency, but do not lock export on their own.
 */
const SUMMARY_LABEL_AMOUNTS_RE =
  /^[A-Za-z][A-Za-z0-9 ()&/+\-]{2,45}:\s*(?:₹|Rs\.?|INR)?\s*[\d,.]+(?:\s+(?:₹|Rs\.?|INR)?\s*[\d,.]+)*$/;

/**
 * Inside an explicit post-table summary/disclaimer section (after "Statement Summary",
 * "Account Summary", "Important Note", "Disclaimer", "End of Statement", etc.),
 * dateless `Label: amount` breakdown rows and dateless prose notice sentences (>= 10 words)
 * are recorded visibly in `ignoredLines` without falsely locking export.
 * Lines with a real transaction date (dd-mm-yyyy / dd Mon yyyy) STILL lock export!
 */
export function isHarmlessSummaryFooterLine(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (isKnownSummaryOrPageLine(t)) return true;
  if (TXN_DATE_TOKEN_RE.test(t)) return false;
  if (SUMMARY_LABEL_AMOUNTS_RE.test(t)) return true;
  const wordCount = t.split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w)).length;
  if (wordCount >= 10) return true;
  return false;
}

export function isKnownSummaryOrPageLine(text: string): boolean {
  return /^[^A-Za-z0-9]*(?:opening\s*bal(?:ance|\.)?|closing\s*bal(?:ance|\.)?|total\s*balance|brought\s*forward|carried\s*forward|(?:bal(?:ance)?\s*)?(?:b\/f|c\/f)\b|statement\s*(?:summary|period|generated|date)|account\s*(?:summary|no|number|#)|a\/c\s*(?:no|#)?|ifsc|period\s*[:\-]|total\s*(?:debits?|credits?|withdrawals?|deposits?|transactions|txns|dr\b|cr\b)|(?:debit|credit|withdrawal|deposit)\s*(?:count|total)|no\.?\s*of\s*(?:transactions|debits?|credits?)|end\s*of\s*statement|page\s+\d+|computer\s*generated|does\s*not\s*require|this\s*is\s*a\s*system|disclaimer|important\s*(?:note|information)|legend|abbreviations|registered\s*office|note\s*[:\-])/i.test(
    text.trim(),
  );
}
