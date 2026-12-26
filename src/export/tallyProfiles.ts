export type ExportProfileId =
  | 'tallyprime_current'
  | 'tallyprime_earlier'
  | 'tally_erp9'
  | 'tally_9'
  | 'tally_legacy_72_81';

export type TallyEncoding = 'utf-8' | 'utf-16le';

export type TallyGroupName =
  | 'Bank Accounts'
  | 'Sundry Debtors'
  | 'Sundry Creditors'
  | 'Indirect Expenses'
  | 'Direct Expenses'
  | 'Indirect Incomes'
  | 'Cash-in-Hand'
  | 'Suspense A/c';

export interface TallyExportProfileSpec {
  id: ExportProfileId;
  label: string;
  description: string;
  defaultEncoding: TallyEncoding;
  allowedEncodings: TallyEncoding[];
  supportsGuid: boolean;
  supportsRemoteId: boolean;
  supportsPersistedView: boolean;
  supportsEffectiveDate: boolean;
  supportsBankAllocations: boolean;
  asciiOnly: boolean;
  realImportVerified: boolean;
}

export const TALLY_EXPORT_PROFILES: Record<ExportProfileId, TallyExportProfileSpec> = {
  tallyprime_current: {
    id: 'tallyprime_current',
    label: 'TallyPrime (current releases)',
    description:
      'Core accounting voucher tags with GUID/REMOTEID, EFFECTIVEDATE, PERSISTEDVIEW, and optional BANKALLOCATIONS.LIST.',
    defaultEncoding: 'utf-8',
    allowedEncodings: ['utf-8', 'utf-16le'],
    supportsGuid: true,
    supportsRemoteId: true,
    supportsPersistedView: true,
    supportsEffectiveDate: true,
    supportsBankAllocations: true,
    asciiOnly: false,
    realImportVerified: false,
  },
  tallyprime_earlier: {
    id: 'tallyprime_earlier',
    label: 'TallyPrime (earlier releases)',
    description:
      'Core accounting voucher tags with GUID/REMOTEID and optional BANKALLOCATIONS.LIST.',
    defaultEncoding: 'utf-8',
    allowedEncodings: ['utf-8', 'utf-16le'],
    supportsGuid: true,
    supportsRemoteId: true,
    supportsPersistedView: false,
    supportsEffectiveDate: true,
    supportsBankAllocations: true,
    asciiOnly: false,
    realImportVerified: false,
  },
  tally_erp9: {
    id: 'tally_erp9',
    label: 'Tally.ERP 9',
    description:
      'Compatible core voucher schema with GUID/REMOTEID. Bank allocations off by default unless enabled.',
    defaultEncoding: 'utf-8',
    allowedEncodings: ['utf-8', 'utf-16le'],
    supportsGuid: true,
    supportsRemoteId: true,
    supportsPersistedView: false,
    supportsEffectiveDate: false,
    supportsBankAllocations: false,
    asciiOnly: false,
    realImportVerified: false,
  },
  tally_9: {
    id: 'tally_9',
    label: 'Tally 9',
    description:
      'Minimal core tags (DATE, VOUCHERTYPENAME, NARRATION, ALLLEDGERENTRIES.LIST) with optional GUID.',
    defaultEncoding: 'utf-16le',
    allowedEncodings: ['utf-16le', 'utf-8'],
    supportsGuid: true,
    supportsRemoteId: false,
    supportsPersistedView: false,
    supportsEffectiveDate: false,
    supportsBankAllocations: false,
    asciiOnly: false,
    realImportVerified: false,
  },
  tally_legacy_72_81: {
    id: 'tally_legacy_72_81',
    label: 'Legacy Tally (7.2 / 8.1)',
    description:
      'Strict ASCII-safe UTF-8 (no BOM) minimal schema without GUID, REMOTEID, PERSISTEDVIEW, or BANKALLOCATIONS.',
    defaultEncoding: 'utf-8',
    allowedEncodings: ['utf-8'],
    supportsGuid: false,
    supportsRemoteId: false,
    supportsPersistedView: false,
    supportsEffectiveDate: false,
    supportsBankAllocations: false,
    asciiOnly: true,
    realImportVerified: false,
  },
};

export const TALLY_EXPORT_PROFILE_LIST: TallyExportProfileSpec[] = Object.values(
  TALLY_EXPORT_PROFILES,
);
