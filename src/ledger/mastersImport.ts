import Papa from 'papaparse';
import * as XLSX from 'xlsx';

export interface ImportedMasterLedger {
  name: string;
  parentGroup: string;
}

/**
 * Parses Tally Masters XML (<LEDGER NAME="..."><PARENT>...</PARENT></LEDGER>).
 */
export function parseTallyMastersXml(xml: string): ImportedMasterLedger[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Masters XML is not well-formed.');
  }
  const nodes = Array.from(doc.getElementsByTagName('LEDGER'));
  const out: ImportedMasterLedger[] = [];
  const seen = new Set<string>();
  for (const n of nodes) {
    const attrName = n.getAttribute('NAME')?.trim();
    const childName = n.getElementsByTagName('NAME')[0]?.textContent?.trim();
    const name = attrName || childName || '';
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const parentGroup = n.getElementsByTagName('PARENT')[0]?.textContent?.trim() || 'Unknown';
    out.push({ name, parentGroup });
  }
  return out;
}

/**
 * Imports Tally ledgers from XML, XLSX, XLS, or CSV.
 */
export async function importMastersFromFile(file: File): Promise<ImportedMasterLedger[]> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'xml') {
    const text = await file.text();
    return parseTallyMastersXml(text);
  }
  if (ext === 'csv') {
    const text = await file.text();
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy', dynamicTyping: false });
    return extractMastersFromAoa(parsed.data);
  }
  if (ext === 'xlsx' || ext === 'xls') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const wb = XLSX.read(bytes, { type: 'array', raw: false });
    const first = wb.SheetNames[0];
    if (!first || !wb.Sheets[first]) return [];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[first]!, { header: 1, defval: '' });
    return extractMastersFromAoa(aoa.map((r) => r.map((c) => String(c ?? '').trim())));
  }
  throw new Error('Unsupported masters file format. Use Tally XML, XLSX, XLS, or CSV.');
}

function extractMastersFromAoa(rows: string[][]): ImportedMasterLedger[] {
  if (rows.length === 0) return [];
  const header = (rows[0] ?? []).map((h) => h.toLowerCase());
  const nameIdx = Math.max(
    0,
    header.findIndex((h) => h.includes('ledger') || h.includes('name')),
  );
  const groupIdx = header.findIndex((h) => h.includes('group') || h.includes('parent'));
  const startRow = header.some((h) => h.includes('name') || h.includes('ledger')) ? 1 : 0;

  const out: ImportedMasterLedger[] = [];
  const seen = new Set<string>();
  for (let i = startRow; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const name = (row[nameIdx] ?? '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const parentGroup = groupIdx >= 0 ? (row[groupIdx] ?? '').trim() || 'Unknown' : 'Unknown';
    out.push({ name, parentGroup });
  }
  return out;
}
