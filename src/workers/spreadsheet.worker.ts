import Papa from 'papaparse';
import * as XLSX from 'xlsx';

interface ParseRequest {
  id: string;
  fileType: 'xlsx' | 'xls' | 'csv';
  buffer: ArrayBuffer;
}

interface ParseResponse {
  id: string;
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
  rows?: string[][];
}

function isEncryptedOfficeFile(bytes: Uint8Array): boolean {
  // CFBF compound file header D0 CF 11 E0 used by encrypted OOXML (.xlsx) and legacy .xls
  const isCfbf =
    bytes.length > 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0;
  if (!isCfbf) return false;
  // Scan ASCII for "EncryptionInfo" / "EncryptedPackage" UTF-16LE markers.
  const decoder = new TextDecoder('latin1');
  const head = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const stripped = head.replace(/\x00/g, '');
  return stripped.includes('EncryptedPackage') || stripped.includes('EncryptionInfo');
}

self.onmessage = (event: MessageEvent<ParseRequest>) => {
  const { id, fileType, buffer } = event.data;
  try {
    if (fileType === 'csv') {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
      const parsed = Papa.parse<string[]>(text, {
        skipEmptyLines: 'greedy',
        dynamicTyping: false, // Never silently parse Indian numbers as JS floats!
      });
      const rows = parsed.data.map((r) =>
        Array.isArray(r) ? r.map((c) => (typeof c === 'string' ? c.trim() : String(c ?? ''))) : [],
      );
      const resp: ParseResponse = { id, ok: true, rows };
      self.postMessage(resp);
      return;
    }

    const bytes = new Uint8Array(buffer);
    if (isEncryptedOfficeFile(bytes)) {
      const resp: ParseResponse = {
        id,
        ok: false,
        errorCode: 'XLSX_ENCRYPTED',
        errorMessage:
          'This Excel file is password-protected. SheetJS Community Edition cannot decrypt Excel files in the browser. Please save an unlocked copy locally and upload it again.',
      };
      self.postMessage(resp);
      return;
    }

    const wb = XLSX.read(bytes, {
      type: 'array',
      raw: false,
      cellDates: false,
      cellFormula: false,
    });
    const firstSheetName = wb.SheetNames[0];
    if (!firstSheetName) {
      self.postMessage({ id, ok: false, errorCode: 'EMPTY_WORKBOOK', errorMessage: 'Workbook contains no sheets.' } satisfies ParseResponse);
      return;
    }
    const sheet = wb.Sheets[firstSheetName];
    if (!sheet) {
      self.postMessage({ id, ok: false, errorCode: 'EMPTY_WORKBOOK', errorMessage: 'First sheet is empty.' } satisfies ParseResponse);
      return;
    }

    const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: false,
    });
    const rows = aoa.map((r) => r.map((c) => String(c ?? '').trim()));
    self.postMessage({ id, ok: true, rows } satisfies ParseResponse);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Spreadsheet parsing failed.';
    const code = /password|encrypt/i.test(msg) ? 'XLSX_ENCRYPTED' : 'PARSE_ERROR';
    self.postMessage({ id, ok: false, errorCode: code, errorMessage: msg } satisfies ParseResponse);
  }
};
