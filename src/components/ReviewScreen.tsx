import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sendOrQueueReport } from '../diagnostics/consent';
import { buildLayoutSkeletonPayload } from '../diagnostics/reportBuilder';
import type { ConversionReport } from '../diagnostics/schema';
import { parseStatementDate } from '../domain/dates';
import { formatPaiseINR, parseUserAmountInput } from '../domain/money';
import {
  parseTallyBankLedgerExport,
  reconcileStatementWithTally,
  type ReconciliationResult,
} from '../domain/reconciliation';
import { buildRowsFromGrid, revalidateDocument } from '../extraction/rowBuilder';
import {
  applyLedgerRulesToRows,
  countSuspenseRows,
  createLearnedRule,
} from '../ledger/rulesEngine';
import type { BankTemplate, ColumnRole } from '../templates/schema';
import type {
  DateOrderPreference,
  OverlapWarning,
  RowOrder,
  StatementDocument,
  StatementRow,
  VoucherType,
} from '../types/statement';
import { ColumnMapper } from './ColumnMapper';
import { ExportPanel } from './ExportPanel';
import { FocusedQueue } from './FocusedQueue';
import { IconAlert, IconCheck } from './Icons';
import { IgnoredLineCrop } from './IgnoredLineCrop';
import { PdfPageViewer } from './PdfPageViewer';
import type { OcrCandidate, PageQualityScore } from '../extraction/ocr/types';
import type { ImportedMasterLedger } from '../ledger/mastersImport';
import type { ClientProfile, LedgerRuleRecord } from '../storage/db';

interface ReviewScreenProps {
  doc: StatementDocument;
  activeProfile: ClientProfile | null;
  knownMasterNames: string[];
  ledgerRules: LedgerRuleRecord[];
  previouslyExportedIds: Set<string>;
  pdfPassword?: string;
  qualityScores?: PageQualityScore[];
  candidatesByRow?: Record<string, OcrCandidate[]>;
  overlaps: OverlapWarning[];
  onChangeDoc: (next: StatementDocument) => void;
  onSaveTemplate: (template: BankTemplate) => Promise<void>;
  onImportMasters: (ledgers: ImportedMasterLedger[]) => Promise<void>;
  onSaveRule: (rule: LedgerRuleRecord) => Promise<void>;
  onRecordExport: (exportProfile: string, voucherIds: string[]) => Promise<void>;
  onExportTelemetry?: (
    exportProfile: ConversionReport['export']['profile'],
    xmlRoundTrip: ConversionReport['export']['xmlRoundTrip'],
  ) => void;
  onClose: () => void;
}

type StatusFilter = 'all' | 'verified' | 'needs_review' | 'failed' | 'flagged';

const columnHelper = createColumnHelper<StatementRow>();

function StatusBadge({ status }: { status: StatementRow['status'] }) {
  if (status === 'verified') {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm bg-ledger-soft px-1.5 py-0.5 text-[0.7rem] font-medium text-ledger">
        <IconCheck className="h-3 w-3" />
        Verified
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm bg-error-soft px-1.5 py-0.5 text-[0.7rem] font-medium text-error">
        <IconAlert className="h-3 w-3" />
        Failed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-sm bg-warn-soft px-1.5 py-0.5 text-[0.7rem] font-medium text-warn">
      <IconAlert className="h-3 w-3" />
      Review
    </span>
  );
}

export function ReviewScreen({
  doc,
  activeProfile,
  knownMasterNames,
  ledgerRules,
  previouslyExportedIds,
  pdfPassword,
  qualityScores,
  candidatesByRow,
  overlaps,
  onChangeDoc,
  onSaveTemplate,
  onImportMasters,
  onSaveRule,
  onRecordExport,
  onExportTelemetry,
  onClose,
}: ReviewScreenProps) {
  const [undoStack, setUndoStack] = useState<StatementRow[][]>([]);
  const [redoStack, setRedoStack] = useState<StatementRow[][]>([]);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(doc.rows[0]?.id ?? null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [activePage, setActivePage] = useState<number>(doc.rows[0]?.page ?? 1);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [showFindReplace, setShowFindReplace] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<ReconciliationResult | null>(null);
  const [reconcileError, setReconcileError] = useState<string | null>(null);
  const [rulesNotice, setRulesNotice] = useState<string | null>(null);
  const reconcileInputRef = useRef<HTMLInputElement | null>(null);
  const suspenseCount = countSuspenseRows(doc.rows);
  const [showMapper, setShowMapper] = useState(doc.metadata.manualMappingRequired);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [showGates, setShowGates] = useState(true);
  const [splitMode, setSplitMode] = useState<'balanced' | 'wide_pdf' | 'wide_table'>('balanced');
  const [skeletonPreviewJson, setSkeletonPreviewJson] = useState<string | null>(null);
  const [skeletonStatus, setSkeletonStatus] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const commitRows = useCallback(
    (nextRows: StatementRow[], metadataPatch?: Partial<StatementDocument['metadata']>) => {
      setUndoStack((prev) => [...prev.slice(-29), doc.rows]);
      setRedoStack([]);
      const nextMeta = metadataPatch ? { ...doc.metadata, ...metadataPatch } : doc.metadata;
      const reval = revalidateDocument(nextRows, nextMeta, overlaps);
      onChangeDoc({
        ...doc,
        metadata: nextMeta,
        rows: reval.rows,
        validation: reval.validation,
      });
    },
    [doc, onChangeDoc, overlaps],
  );

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1]!;
      setRedoStack((r) => [...r.slice(-29), doc.rows]);
      const reval = revalidateDocument(previous, doc.metadata, overlaps);
      onChangeDoc({ ...doc, rows: reval.rows, validation: reval.validation });
      return prev.slice(0, -1);
    });
  }, [doc, onChangeDoc, overlaps]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const restored = prev[prev.length - 1]!;
      setUndoStack((u) => [...u.slice(-29), doc.rows]);
      const reval = revalidateDocument(restored, doc.metadata, overlaps);
      onChangeDoc({ ...doc, rows: reval.rows, validation: reval.validation });
      return prev.slice(0, -1);
    });
  }, [doc, onChangeDoc, overlaps]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return doc.rows.filter((r) => {
      if (filter === 'verified' && r.status !== 'verified') return false;
      if (filter === 'needs_review' && r.status !== 'needs_review') return false;
      if (filter === 'failed' && r.status !== 'failed') return false;
      if (filter === 'flagged' && !r.isFlagged) return false;
      if (!q) return true;
      return (
        r.narration.rawText.toLowerCase().includes(q) ||
        r.reference.rawText.toLowerCase().includes(q) ||
        r.ledger.toLowerCase().includes(q) ||
        (r.date.value ?? r.date.rawText).toLowerCase().includes(q)
      );
    });
  }, [doc.rows, search, filter]);

  const selectedRow = useMemo(
    () => doc.rows.find((r) => r.id === selectedRowId) ?? null,
    [doc.rows, selectedRowId],
  );

  useEffect(() => {
    if (selectedRow) {
      setActivePage(selectedRow.page);
    }
  }, [selectedRow?.id]);

  const updateRowFields = useCallback(
    (
      rowId: string,
      patch: Partial<{
        dateText: string;
        valueDateText: string;
        narration: string;
        reference: string;
        debitText: string;
        creditText: string;
        balanceText: string;
        voucherType: VoucherType;
        ledger: string;
        userConfirmed: boolean;
        isFlagged: boolean;
      }>,
    ) => {
      const now = new Date().toISOString();
      const pref =
        doc.metadata.dateFormatUsed === 'dd/mm' || doc.metadata.dateFormatUsed === 'mm/dd'
          ? doc.metadata.dateFormatUsed
          : 'dd/mm';
      const next = doc.rows.map((r) => {
        if (r.id !== rowId) return r;
        const copy: StatementRow = { ...r, auditTrail: [...r.auditTrail] };

        const log = (field: string, prev: string | null, val: string | null) => {
          if (prev !== val) {
            copy.auditTrail.push({
              timestamp: now,
              field,
              previousValue: prev,
              newValue: val,
              source: field === 'userConfirmed' ? 'user_confirm' : 'user_edit',
              page: r.page,
              bbox: r.rowBBox,
              note: 'Edited in review table',
            });
          }
        };

        if (patch.dateText !== undefined) {
          const parsed = parseStatementDate(patch.dateText, pref);
          log('date', r.date.value, parsed.isoDate);
          copy.date = {
            ...r.date,
            rawText: patch.dateText,
            value: parsed.isoDate,
            confidence: parsed.isoDate ? 100 : 40,
            issues: parsed.isoDate ? [] : ['Invalid date'],
            status: parsed.isoDate ? 'verified' : 'failed',
          };
        }
        if (patch.valueDateText !== undefined) {
          const parsed = patch.valueDateText.trim() ? parseStatementDate(patch.valueDateText, pref) : null;
          log('valueDate', r.valueDate.value, parsed?.isoDate ?? null);
          copy.valueDate = {
            ...r.valueDate,
            rawText: patch.valueDateText,
            value: parsed?.isoDate ?? null,
            confidence: 100,
            issues: [],
            status: 'verified',
          };
        }
        if (patch.narration !== undefined) {
          log('narration', r.narration.rawText, patch.narration);
          copy.narration = { ...r.narration, value: patch.narration, rawText: patch.narration, confidence: 100 };
        }
        if (patch.reference !== undefined) {
          log('reference', r.reference.rawText, patch.reference);
          copy.reference = { ...r.reference, value: patch.reference, rawText: patch.reference, confidence: 100 };
        }
        if (patch.debitText !== undefined) {
          const val = parseUserAmountInput(patch.debitText);
          log('debit', r.debitPaise.value !== null ? String(r.debitPaise.value) : null, val !== null ? String(val) : null);
          copy.debitPaise = {
            ...r.debitPaise,
            rawText: patch.debitText,
            value: val !== null && val > 0 ? val : null,
            confidence: 100,
            issues: patch.debitText.trim() && val === null ? ['Invalid amount'] : [],
            status: patch.debitText.trim() && val === null ? 'failed' : 'verified',
          };
        }
        if (patch.creditText !== undefined) {
          const val = parseUserAmountInput(patch.creditText);
          log('credit', r.creditPaise.value !== null ? String(r.creditPaise.value) : null, val !== null ? String(val) : null);
          copy.creditPaise = {
            ...r.creditPaise,
            rawText: patch.creditText,
            value: val !== null && val > 0 ? val : null,
            confidence: 100,
            issues: patch.creditText.trim() && val === null ? ['Invalid amount'] : [],
            status: patch.creditText.trim() && val === null ? 'failed' : 'verified',
          };
        }
        if (patch.balanceText !== undefined) {
          const val = parseUserAmountInput(patch.balanceText);
          log('balance', r.balancePaise.value !== null ? String(r.balancePaise.value) : null, val !== null ? String(val) : null);
          copy.balancePaise = {
            ...r.balancePaise,
            rawText: patch.balanceText,
            value: val,
            confidence: 100,
            issues: patch.balanceText.trim() && val === null ? ['Invalid balance'] : [],
            status: patch.balanceText.trim() && val === null ? 'failed' : 'verified',
          };
        }
        if (patch.voucherType !== undefined) {
          log('voucherType', r.voucherType, patch.voucherType);
          copy.voucherType = patch.voucherType;
        }
        if (patch.ledger !== undefined) {
          log('ledger', r.ledger, patch.ledger);
          copy.ledger = patch.ledger;
        }
        if (patch.isFlagged !== undefined) {
          log('isFlagged', String(r.isFlagged), String(patch.isFlagged));
          copy.isFlagged = patch.isFlagged;
          if (!patch.isFlagged) copy.flagReason = '';
        }
        if (patch.userConfirmed !== undefined) {
          log('userConfirmed', String(r.userConfirmed), String(patch.userConfirmed));
          copy.userConfirmed = patch.userConfirmed;
        }
        return copy;
      });
      commitRows(next);
    },
    [commitRows, doc.metadata.dateFormatUsed, doc.rows],
  );

  const handleJumpNextIssue = useCallback(() => {
    const issueRows = doc.rows.filter((r) => r.status !== 'verified' || (r.isFlagged && !r.userConfirmed));
    if (issueRows.length === 0) return;
    const curIdx = issueRows.findIndex((r) => r.id === selectedRowId);
    const next = issueRows[(curIdx + 1) % issueRows.length]!;
    setSelectedRowId(next.id);
    setActivePage(next.page);
    setFilter('all');
  }, [doc.rows, selectedRowId]);

  const handleAddRow = () => {
    const now = new Date().toISOString();
    const blank: StatementRow = {
      id: globalThis.crypto.randomUUID(),
      rowIndex: doc.rows.length,
      page: activePage,
      rowBBox: null,
      date: { value: doc.metadata.periodStart, rawText: doc.metadata.periodStart ?? '', confidence: 100, page: activePage, bbox: null, status: 'needs_review', issues: [] },
      valueDate: { value: null, rawText: '', confidence: 100, page: activePage, bbox: null, status: 'verified', issues: [] },
      narration: { value: '', rawText: '', confidence: 100, page: activePage, bbox: null, status: 'verified', issues: [] },
      reference: { value: '', rawText: '', confidence: 100, page: activePage, bbox: null, status: 'verified', issues: [] },
      debitPaise: { value: null, rawText: '', confidence: 100, page: activePage, bbox: null, status: 'needs_review', issues: [] },
      creditPaise: { value: null, rawText: '', confidence: 100, page: activePage, bbox: null, status: 'needs_review', issues: [] },
      balancePaise: { value: null, rawText: '', confidence: 100, page: activePage, bbox: null, status: 'needs_review', issues: [] },
      voucherType: 'Payment',
      ledger: 'Suspense',
      status: 'needs_review',
      userConfirmed: false,
      isFlagged: true,
      flagReason: 'Manually added row — verify against statement.',
      auditTrail: [{ timestamp: now, field: 'row', previousValue: null, newValue: 'added', source: 'manual_add', page: activePage, bbox: null, note: 'Added row manually' }],
    };
    commitRows([...doc.rows, blank]);
    setSelectedRowId(blank.id);
    setEditingRowId(blank.id);
  };

  const handleDuplicateSelected = () => {
    if (!selectedRow) return;
    const idx = doc.rows.findIndex((r) => r.id === selectedRow.id);
    if (idx < 0) return;
    const copy: StatementRow = {
      ...selectedRow,
      id: globalThis.crypto.randomUUID(),
      userConfirmed: false,
      auditTrail: [...selectedRow.auditTrail, { timestamp: new Date().toISOString(), field: 'row', previousValue: selectedRow.id, newValue: 'duplicate', source: 'row_operation', page: selectedRow.page, bbox: selectedRow.rowBBox, note: 'Duplicated row' }],
    };
    const next = [...doc.rows];
    next.splice(idx + 1, 0, copy);
    commitRows(next);
    setSelectedRowId(copy.id);
  };

  const handleSplitSelected = () => {
    if (!selectedRow) return;
    const idx = doc.rows.findIndex((r) => r.id === selectedRow.id);
    if (idx < 0) return;
    const halfA: StatementRow = {
      ...selectedRow,
      id: selectedRow.id,
      narration: { ...selectedRow.narration, value: `${selectedRow.narration.rawText} (part 1)`, rawText: `${selectedRow.narration.rawText} (part 1)` },
      isFlagged: true,
      flagReason: 'Split row — verify amounts.',
      userConfirmed: false,
    };
    const halfB: StatementRow = {
      ...selectedRow,
      id: globalThis.crypto.randomUUID(),
      debitPaise: { ...selectedRow.debitPaise, value: null, rawText: '' },
      creditPaise: { ...selectedRow.creditPaise, value: null, rawText: '' },
      narration: { ...selectedRow.narration, value: `${selectedRow.narration.rawText} (part 2)`, rawText: `${selectedRow.narration.rawText} (part 2)` },
      isFlagged: true,
      flagReason: 'Split row — enter second portion.',
      userConfirmed: false,
      auditTrail: [{ timestamp: new Date().toISOString(), field: 'row', previousValue: selectedRow.id, newValue: 'split', source: 'row_operation', page: selectedRow.page, bbox: selectedRow.rowBBox, note: 'Split from row' }],
    };
    const next = [...doc.rows];
    next.splice(idx, 1, halfA, halfB);
    commitRows(next);
  };

  const handleMergeChecked = () => {
    const selected = doc.rows.filter((r) => checkedIds.has(r.id));
    if (selected.length < 2) return;
    const first = selected[0]!;
    const mergedNarr = selected.map((r) => r.narration.rawText).filter(Boolean).join(' ');
    const last = selected[selected.length - 1]!;
    const merged: StatementRow = {
      ...first,
      narration: { ...first.narration, value: mergedNarr, rawText: mergedNarr },
      balancePaise: last.balancePaise,
      isFlagged: true,
      flagReason: `Merged ${selected.length} rows — verify amount & balance.`,
      userConfirmed: false,
      auditTrail: [...first.auditTrail, { timestamp: new Date().toISOString(), field: 'row', previousValue: String(selected.length), newValue: 'merged', source: 'row_operation', page: first.page, bbox: first.rowBBox, note: 'Merged selected rows' }],
    };
    const dropSet = new Set(selected.slice(1).map((r) => r.id));
    const next = doc.rows
      .filter((r) => !dropSet.has(r.id))
      .map((r) => (r.id === first.id ? merged : r));
    setCheckedIds(new Set());
    commitRows(next);
    setSelectedRowId(merged.id);
  };

  const handleSwapDrCr = () => {
    if (!selectedRow) return;
    const next = doc.rows.map((r) => {
      if (r.id !== selectedRow.id) return r;
      return {
        ...r,
        debitPaise: { ...r.creditPaise },
        creditPaise: { ...r.debitPaise },
        voucherType: (r.creditPaise.value && r.creditPaise.value > 0 ? 'Payment' : 'Receipt') as VoucherType,
        auditTrail: [
          ...r.auditTrail,
          {
            timestamp: new Date().toISOString(),
            field: 'debit_credit',
            previousValue: `${r.debitPaise.value ?? 0}/${r.creditPaise.value ?? 0}`,
            newValue: `${r.creditPaise.value ?? 0}/${r.debitPaise.value ?? 0}`,
            source: 'user_edit' as const,
            page: r.page,
            bbox: r.rowBBox,
            note: 'Swapped debit and credit',
          },
        ],
      };
    });
    commitRows(next);
  };

  const handleMove = (dir: -1 | 1) => {
    if (!selectedRow) return;
    const idx = doc.rows.findIndex((r) => r.id === selectedRow.id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= doc.rows.length) return;
    const next = [...doc.rows];
    const tmp = next[idx]!;
    next[idx] = next[target]!;
    next[target] = tmp;
    commitRows(next);
  };

  const handleDeleteTarget = () => {
    const ids = checkedIds.size > 0 ? checkedIds : selectedRowId ? new Set([selectedRowId]) : new Set<string>();
    if (ids.size === 0) return;
    const next = doc.rows.filter((r) => !ids.has(r.id));
    setCheckedIds(new Set());
    commitRows(next);
    setSelectedRowId(next[0]?.id ?? null);
  };

  const handleBulkConfirm = () => {
    const ids = checkedIds.size > 0 ? checkedIds : selectedRowId ? new Set([selectedRowId]) : new Set<string>();
    if (ids.size === 0) return;
    const next = doc.rows.map((r) =>
      ids.has(r.id) ? { ...r, userConfirmed: true, isFlagged: false, flagReason: '' } : r,
    );
    setCheckedIds(new Set());
    commitRows(next);
  };

  const handleBulkFlag = () => {
    const ids = checkedIds.size > 0 ? checkedIds : selectedRowId ? new Set([selectedRowId]) : new Set<string>();
    if (ids.size === 0) return;
    const next = doc.rows.map((r) =>
      ids.has(r.id) ? { ...r, isFlagged: !r.isFlagged, userConfirmed: false } : r,
    );
    setCheckedIds(new Set());
    commitRows(next);
  };

  const handleFindReplaceAll = (e: React.FormEvent) => {
    e.preventDefault();
    if (!findText) return;
    const next = doc.rows.map((r) => {
      const hasNarr = r.narration.rawText.includes(findText);
      const hasLedg = r.ledger.includes(findText);
      if (!hasNarr && !hasLedg) return r;
      return {
        ...r,
        narration: hasNarr
          ? {
              ...r.narration,
              rawText: r.narration.rawText.split(findText).join(replaceText),
              value: r.narration.rawText.split(findText).join(replaceText),
            }
          : r.narration,
        ledger: hasLedg ? r.ledger.split(findText).join(replaceText) : r.ledger,
      };
    });
    commitRows(next);
    setShowFindReplace(false);
  };

  const handleResolveDateAmbiguity = (choice: DateOrderPreference) => {
    const grid = doc.metadata.rawGridForMapping;
    if (!grid) return;
    const now = new Date().toISOString();
    const nextRows = doc.rows.map((r) => {
      const parsed = parseStatementDate(r.date.rawText, choice);
      return {
        ...r,
        date: {
          ...r.date,
          value: parsed.isoDate,
          confidence: parsed.isoDate ? 100 : 40,
          issues: parsed.isoDate ? [] : [`Unparseable date "${r.date.rawText}"`],
          status: parsed.isoDate ? ('verified' as const) : ('failed' as const),
        },
        isFlagged: parsed.isoDate ? false : r.isFlagged,
        auditTrail: [
          ...r.auditTrail,
          {
            timestamp: now,
            field: 'date_format',
            previousValue: r.date.value,
            newValue: parsed.isoDate,
            source: 'date_format_choice' as const,
            page: r.page,
            bbox: r.rowBBox,
            note: `User confirmed ${choice} for file`,
          },
        ],
      };
    });
    commitRows(nextRows, {
      dateFormatUsed: choice,
      dateAmbiguityPending: false,
      errorCodes: doc.metadata.errorCodes.filter((c) => c !== 'DATE_AMBIGUOUS'),
    });
  };

  const handleApplyManualMapping = async (
    mapping: Record<number, ColumnRole>,
    order: RowOrder,
    savedTemplate?: BankTemplate,
  ) => {
    if (!doc.metadata.rawGridForMapping) return;
    if (savedTemplate) {
      await onSaveTemplate(savedTemplate);
    }
    const built = buildRowsFromGrid({
      grid: doc.metadata.rawGridForMapping,
      mapping,
      source: doc.metadata.extractionMode === 'spreadsheet' ? 'spreadsheet' : 'digital_text',
      periodStart: doc.metadata.periodStart,
      periodEnd: doc.metadata.periodEnd,
      orderOverride: order,
      openingBalanceOverride: doc.metadata.openingBalancePaise,
      closingBalanceOverride: doc.metadata.closingBalancePaise,
    });
    const nextMeta = {
      ...doc.metadata,
      manualMappingRequired: false,
      templateId: savedTemplate?.templateId ?? 'manual',
      detectedOrder: built.detectedOrder,
      hasBalanceColumn: built.hasBalanceColumn,
      openingBalancePaise: built.openingBalancePaise,
      closingBalancePaise: built.closingBalancePaise,
      dateFormatUsed: built.dateFormatUsed,
      dateAmbiguityPending: built.dateAmbiguityPending,
    };
    const reval = revalidateDocument(built.rows, nextMeta, overlaps);
    onChangeDoc({ ...doc, metadata: nextMeta, rows: reval.rows, validation: reval.validation });
    setShowMapper(false);
    setSelectedRowId(reval.rows[0]?.id ?? null);
  };

  // Keyboard shortcuts (ignored while typing inside input/textarea/select)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (!inInput) {
          e.preventDefault();
          handleUndo();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
        if (!inInput) {
          e.preventDefault();
          handleRedo();
        }
        return;
      }
      if (inInput) return;
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        handleJumpNextIssue();
      } else if (e.key.toLowerCase() === 'j') {
        const idx = filteredRows.findIndex((r) => r.id === selectedRowId);
        const next = filteredRows[Math.min(idx + 1, filteredRows.length - 1)];
        if (next) setSelectedRowId(next.id);
      } else if (e.key.toLowerCase() === 'k') {
        const idx = filteredRows.findIndex((r) => r.id === selectedRowId);
        const prev = filteredRows[Math.max(idx - 1, 0)];
        if (prev) setSelectedRowId(prev.id);
      } else if (e.key.toLowerCase() === 'e' && selectedRowId) {
        e.preventDefault();
        setEditingRowId(selectedRowId);
      } else if (e.key.toLowerCase() === 'f' && selectedRowId) {
        e.preventDefault();
        handleBulkFlag();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filteredRows, handleJumpNextIssue, handleRedo, handleUndo, selectedRowId]);

  const columns = useMemo(
    () => [
      columnHelper.display({
        id: 'select',
        header: () => (
          <input
            type="checkbox"
            aria-label="Select all visible rows"
            checked={filteredRows.length > 0 && filteredRows.every((r) => checkedIds.has(r.id))}
            onChange={(e) => {
              if (e.target.checked) setCheckedIds(new Set(filteredRows.map((r) => r.id)));
              else setCheckedIds(new Set());
            }}
            className="h-3.5 w-3.5 accent-ledger"
          />
        ),
        cell: ({ row }) => (
          <input
            type="checkbox"
            aria-label={`Select row ${row.original.rowIndex + 1}`}
            checked={checkedIds.has(row.original.id)}
            onChange={(e) => {
              const next = new Set(checkedIds);
              if (e.target.checked) next.add(row.original.id);
              else next.delete(row.original.id);
              setCheckedIds(next);
            }}
            className="h-3.5 w-3.5 accent-ledger"
          />
        ),
      }),
      columnHelper.accessor((r) => r.date.value ?? r.date.rawText, {
        id: 'date',
        header: 'Date',
        cell: ({ row }) => <span className="font-mono text-xs whitespace-nowrap">{row.original.date.value ?? row.original.date.rawText}</span>,
      }),
      columnHelper.accessor((r) => r.valueDate.value ?? r.valueDate.rawText, {
        id: 'valueDate',
        header: 'Val Date',
        cell: ({ row }) => <span className="font-mono text-xs text-ink-muted whitespace-nowrap">{row.original.valueDate.value ?? row.original.valueDate.rawText}</span>,
      }),
      columnHelper.accessor((r) => r.narration.rawText, {
        id: 'narration',
        header: 'Narration',
        cell: ({ row }) => (
          <div className="max-w-xs truncate text-xs text-ink" title={row.original.narration.rawText}>
            {row.original.narration.rawText}
          </div>
        ),
      }),
      columnHelper.accessor((r) => r.reference.rawText, {
        id: 'reference',
        header: 'Ref / UTR',
        cell: ({ row }) => <span className="font-mono text-[0.7rem] text-ink-muted whitespace-nowrap">{row.original.reference.rawText}</span>,
      }),
      columnHelper.accessor((r) => r.debitPaise.value, {
        id: 'debit',
        header: 'Debit',
        cell: ({ row }) => (
          <span className="block text-right font-mono text-xs tabular-nums text-ink">
            {row.original.debitPaise.value !== null ? formatPaiseINR(row.original.debitPaise.value) : ''}
          </span>
        ),
      }),
      columnHelper.accessor((r) => r.creditPaise.value, {
        id: 'credit',
        header: 'Credit',
        cell: ({ row }) => (
          <span className="block text-right font-mono text-xs tabular-nums text-ink">
            {row.original.creditPaise.value !== null ? formatPaiseINR(row.original.creditPaise.value) : ''}
          </span>
        ),
      }),
      columnHelper.accessor((r) => r.balancePaise.value, {
        id: 'balance',
        header: 'Balance',
        cell: ({ row }) => (
          <span className="block text-right font-mono text-xs tabular-nums text-ink">
            {row.original.balancePaise.value !== null ? formatPaiseINR(row.original.balancePaise.value) : ''}
          </span>
        ),
      }),
      columnHelper.accessor('voucherType', {
        id: 'voucherType',
        header: 'Type',
        cell: ({ row }) => <span className="text-xs text-ink-muted">{row.original.voucherType}</span>,
      }),
      columnHelper.accessor('ledger', {
        id: 'ledger',
        header: 'Ledger',
        cell: ({ row }) => <span className="text-xs text-ink">{row.original.ledger}</span>,
      }),
      columnHelper.accessor('status', {
        id: 'status',
        header: 'Status',
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      }),
    ],
    [checkedIds, filteredRows],
  );

  const table = useReactTable({
    data: filteredRows,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const { rows: tableRows } = table.getRowModel();

  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 40,
    overscan: 12,
  });

  const editingRow = editingRowId ? doc.rows.find((r) => r.id === editingRowId) ?? null : null;

  return (
    <div className="space-y-5">
      {/* Header bar */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-rule pb-4">
        <div>
          <p className="m-0 text-xs font-medium tracking-[0.06em] uppercase text-ledger">
            {doc.metadata.inputType.toUpperCase()} · {doc.metadata.extractionMode} ·{' '}
            {doc.metadata.detectedBankId === 'unknown' ? 'Unmatched bank' : doc.metadata.detectedBankId.toUpperCase()}{' '}
            ({doc.metadata.templateId})
          </p>
          <h1 className="m-0 mt-1 font-serif text-3xl font-medium text-ink">
            {doc.metadata.fileName}
          </h1>
          <p className="mt-1 mb-0 font-mono text-xs text-ink-muted">
            {doc.metadata.maskedAccountNo ? `A/c ${doc.metadata.maskedAccountNo} · ` : ''}
            {doc.metadata.ifsc ? `IFSC ${doc.metadata.ifsc} · ` : ''}
            {doc.metadata.periodStart && doc.metadata.periodEnd
              ? `${doc.metadata.periodStart} to ${doc.metadata.periodEnd} · `
              : ''}
            {doc.rows.length} rows · {doc.metadata.pageCount} page(s) · Dr{' '}
            {formatPaiseINR(doc.validation.computedTotalDebitPaise)} · Cr{' '}
            {formatPaiseINR(doc.validation.computedTotalCreditPaise)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {doc.metadata.rawGridForMapping && (
            <button
              type="button"
              onClick={() => setShowMapper((v) => !v)}
              className="rounded-sm border border-rule-strong px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-deep"
            >
              {showMapper ? 'Hide column mapper' : 'Remap columns'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-sm border border-rule-strong px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-deep"
          >
            Back to queue
          </button>
        </div>
      </div>

      {/* Date ambiguity once-per-file prompt */}
      {doc.metadata.dateAmbiguityPending && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-l-4 border-warn bg-warn-soft px-4 py-3 text-sm text-ink"
        >
          <div>
            <strong>Date order confirmation required (once for this file):</strong> No row or
            statement period disambiguates <code>dd/mm</code> vs <code>mm/dd</code>.
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => handleResolveDateAmbiguity('dd/mm')}
              className="rounded-sm bg-ledger px-3 py-1.5 text-xs font-medium text-paper"
            >
              Use dd/mm (Indian)
            </button>
            <button
              type="button"
              onClick={() => handleResolveDateAmbiguity('mm/dd')}
              className="rounded-sm border border-rule-strong bg-paper-white px-3 py-1.5 text-xs font-medium text-ink"
            >
              Use mm/dd
            </button>
          </div>
        </div>
      )}

      {/* Scan quality gate warnings */}
      {qualityScores && qualityScores.some((q) => q.warnings.length > 0) && (
        <div role="alert" className="border-l-4 border-warn bg-warn-soft px-4 py-3 text-sm text-warn">
          <strong className="block">Scan quality warnings</strong>
          <ul className="m-0 mt-1 list-disc space-y-0.5 pl-5 text-xs">
            {qualityScores.flatMap((q) =>
              q.warnings.map((w, i) => (
                <li key={`${q.page}-${w.code}-${i}`}>
                  {w.message} (score {q.score}/100)
                </li>
              )),
            )}
          </ul>
        </div>
      )}

      {/* OCR pending notice */}
      {doc.metadata.pagesNeedingOcr.length > 0 && (
        <div className="border-l-4 border-warn bg-warn-soft px-4 py-3 text-sm text-warn">
          Page(s) <strong>{doc.metadata.pagesNeedingOcr.join(', ')}</strong> have a missing or
          garbled text layer. Export stays locked until OCR processes them.
        </div>
      )}

      {/* Cannot auto-verify notice */}
      {doc.validation.cannotAutoVerifyReason && (
        <div className="border-l-4 border-error bg-error-soft px-4 py-3 text-sm text-error">
          {doc.validation.cannotAutoVerifyReason}
        </div>
      )}

      {/* Cross-file overlaps */}
      {overlaps.length > 0 && (
        <div className="border-l-4 border-error bg-error-soft px-4 py-3 text-sm text-error">
          {overlaps.map((o, i) => (
            <div key={i}>
              <strong>Overlap warning:</strong> {o.fileAName} &amp; {o.fileBName} — {o.reason}
            </div>
          ))}
        </div>
      )}

      {/* Ignored lines disclosure (never discard lines silently) */}
      {doc.metadata.ignoredLines && doc.metadata.ignoredLines.length > 0 && (() => {
        const unresolvedRisky = doc.metadata.ignoredLines.filter(
          (l) => l.hasDateOrAmount && !l.resolution,
        );
        const resolvedOrHarmless = doc.metadata.ignoredLines.filter(
          (l) => !l.hasDateOrAmount || Boolean(l.resolution),
        );
        // Always show EVERY unresolved risky line first (never truncate behind harmless banners!).
        const displayedIgnored = [
          ...unresolvedRisky,
          ...resolvedOrHarmless.slice(0, 60),
        ];
        return (
          <details
            open={unresolvedRisky.length > 0}
            data-testid="ignored-lines-panel"
            className={
              unresolvedRisky.length > 0
                ? 'border-l-4 border-error bg-error-soft px-4 py-2.5 text-xs text-error'
                : 'border border-rule bg-paper-white px-4 py-2.5 text-xs text-ink-muted'
            }
          >
            <summary className="cursor-pointer font-semibold">
              Ignored lines ({doc.metadata.ignoredLines.length})
              {unresolvedRisky.length > 0
                ? ` — ${unresolvedRisky.length} unresolved with date/amount (export locked)`
                : ' — all resolved or harmless banners/summaries'}
            </summary>
            <ul className="m-0 mt-2 max-h-96 list-none space-y-2.5 overflow-y-auto p-0 font-mono text-[0.7rem]">
              {displayedIgnored.map((l) => {
                const isRisky = l.hasDateOrAmount;
                return (
                  <li
                    key={l.id}
                    data-testid={`ignored-line-item-${l.id}`}
                    className={
                      isRisky && !l.resolution
                        ? 'border border-error/60 bg-paper-white p-2.5 text-ink'
                        : 'border border-rule bg-paper-white/60 px-2.5 py-1.5 text-ink-muted'
                    }
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <strong>p{l.page}</strong> [{l.reason}
                        {isRisky ? ' · DATE/AMT' : ''}]: {l.text}
                      </span>
                      {l.resolution && (
                        <span className="rounded-sm bg-ledger-soft px-1.5 py-0.5 font-sans text-[0.65rem] font-medium text-ledger">
                          {l.resolution === 'added_as_txn'
                            ? `Added as transaction (${l.resolvedAt?.slice(11, 19) ?? ''})`
                            : `Confirmed not a transaction (${l.resolvedAt?.slice(11, 19) ?? ''})`}
                        </span>
                      )}
                    </div>
                    {isRisky && !l.resolution && (
                      <div className="mt-2 space-y-2">
                        <IgnoredLineCrop
                          pdfBytes={doc.sourcePdfBytes}
                          imageUrl={doc.sourceImageUrl}
                          pageNumber={l.page}
                          bbox={l.bbox}
                          password={pdfPassword}
                          label={l.text}
                        />
                        <div className="flex flex-wrap gap-2 font-sans">
                          <button
                            type="button"
                            onClick={() => {
                              const now = new Date().toISOString();
                              const dateMatch = /\b\d{1,2}[-/.](?:\d{1,2}|[A-Za-z]{3})[-/.]\d{2,4}\b/.exec(l.text);
                              const pref =
                                doc.metadata.dateFormatUsed === 'mm/dd' ? 'mm/dd' : 'dd/mm';
                              const parsedDate = dateMatch ? parseStatementDate(dateMatch[0], pref) : null;
                              const amtMatch = /\b\d{1,3}(?:,\d{2,3})*\.\d{2}\b|\b\d+\.\d{2}\b/.exec(l.text);
                              const amtPaise = amtMatch ? parseUserAmountInput(amtMatch[0]) : null;
                              const newRow: StatementRow = {
                                id: globalThis.crypto.randomUUID(),
                                rowIndex: doc.rows.length,
                                page: l.page,
                                rowBBox: l.bbox,
                                date: {
                                  value: parsedDate?.isoDate ?? null,
                                  rawText: dateMatch?.[0] ?? '',
                                  confidence: 50,
                                  page: l.page,
                                  bbox: l.bbox,
                                  status: 'needs_review',
                                  issues: ['Added from ignored line — verify date'],
                                },
                                valueDate: { value: null, rawText: '', confidence: 100, page: l.page, bbox: null, status: 'verified', issues: [] },
                                narration: { value: l.text, rawText: l.text, confidence: 70, page: l.page, bbox: l.bbox, status: 'needs_review', issues: [] },
                                reference: { value: '', rawText: '', confidence: 100, page: l.page, bbox: null, status: 'verified', issues: [] },
                                debitPaise: {
                                  value: amtPaise !== null && amtPaise > 0 ? amtPaise : null,
                                  rawText: amtMatch?.[0] ?? '',
                                  confidence: 50,
                                  page: l.page,
                                  bbox: l.bbox,
                                  status: 'needs_review',
                                  issues: ['Verify debit vs credit against crop'],
                                },
                                creditPaise: { value: null, rawText: '', confidence: 100, page: l.page, bbox: null, status: 'verified', issues: [] },
                                balancePaise: { value: null, rawText: '', confidence: 50, page: l.page, bbox: null, status: 'needs_review', issues: ['Enter balance if printed'] },
                                voucherType: 'Payment',
                                ledger: 'Suspense',
                                status: 'needs_review',
                                userConfirmed: false,
                                isFlagged: true,
                                flagReason: 'Added from ignored line — verify all fields against source crop.',
                                auditTrail: [
                                  {
                                    timestamp: now,
                                    field: 'ignored_line',
                                    previousValue: l.text,
                                    newValue: 'added_as_txn',
                                    source: 'manual_add',
                                    page: l.page,
                                    bbox: l.bbox,
                                    note: 'User added ignored line as transaction; re-running all checks.',
                                  },
                                ],
                              };
                              const nextIgnored = (doc.metadata.ignoredLines ?? []).map((item) =>
                                item.id === l.id
                                  ? {
                                      ...item,
                                      resolution: 'added_as_txn' as const,
                                      resolvedAt: now,
                                      resolvedNote: `Added as row #${doc.rows.length + 1}`,
                                    }
                                  : item,
                              );
                              commitRows([...doc.rows, newRow], { ignoredLines: nextIgnored });
                              setSelectedRowId(newRow.id);
                              setEditingRowId(newRow.id);
                            }}
                            className="rounded-sm bg-ledger px-2.5 py-1 text-xs font-medium text-paper hover:bg-ledger-dark"
                          >
                            Add as transaction
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const now = new Date().toISOString();
                              const nextIgnored = (doc.metadata.ignoredLines ?? []).map((item) =>
                                item.id === l.id
                                  ? {
                                      ...item,
                                      resolution: 'confirmed_not_txn' as const,
                                      resolvedAt: now,
                                      resolvedNote: 'User confirmed not a transaction',
                                    }
                                  : item,
                              );
                              commitRows(doc.rows, { ignoredLines: nextIgnored });
                            }}
                            className="rounded-sm border border-rule-strong bg-paper-white px-2.5 py-1 text-xs font-medium text-ink hover:bg-paper-deep"
                          >
                            Confirm not a transaction
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </details>
        );
      })()}

      {/* Export lock status bar */}
      <div
        data-testid="export-lock-banner"
        className={
          doc.validation.exportLocked
            ? 'flex flex-wrap items-center justify-between gap-3 border border-error bg-error-soft px-4 py-3 text-sm text-error'
            : 'flex flex-wrap items-center justify-between gap-3 border border-ledger bg-ledger-soft px-4 py-3 text-sm text-ledger-dark'
        }
      >
        <div>
          {doc.validation.exportLocked ? (
            <>
              <strong>Export locked:</strong> {doc.validation.lockReasons.length} check(s) require
              resolution
              {doc.validation.lockReasons.length === 1 ? (
                <> ({doc.validation.lockReasons[0]})</>
              ) : (
                <ul className="m-0 mt-1 list-disc space-y-0.5 pl-5 text-xs">
                  {doc.validation.lockReasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <>
              <strong>All validation gates passed.</strong> Verified to the paisa — ready to
              export.
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowExport(true)}
            className="rounded-sm bg-ledger px-3 py-1 text-xs font-medium text-paper hover:bg-ledger-dark"
          >
            {doc.validation.exportLocked ? 'Export options (locked)' : 'Export Tally XML'}
          </button>
          <button
            type="button"
            onClick={() => setShowGates((g) => !g)}
            className="rounded-sm border border-current px-2.5 py-1 text-xs font-medium"
          >
            {showGates ? 'Hide checks' : 'Show checks'} ({doc.validation.gatesPassed.length}/
            {doc.validation.gates.length - doc.validation.gatesNotRun.length}
            {doc.validation.gatesNotRun.length > 0 ? ` · ${doc.validation.gatesNotRun.length} not run` : ''})
          </button>
          <button
            type="button"
            onClick={() => {
              setSkeletonStatus(null);
              void buildLayoutSkeletonPayload(doc).then((p) =>
                setSkeletonPreviewJson(JSON.stringify(p, null, 2)),
              );
            }}
            className="rounded-sm border border-rule-strong bg-paper-white px-2.5 py-1 text-xs font-medium text-ink"
          >
            Preview layout skeleton
          </button>
          <button
            type="button"
            onClick={handleJumpNextIssue}
            disabled={doc.validation.failedCount === 0 && doc.validation.needsReviewCount === 0}
            className="rounded-sm bg-ink px-2.5 py-1 text-xs font-medium text-paper disabled:cursor-not-allowed disabled:border disabled:border-rule-strong disabled:bg-paper-white disabled:text-ink-muted"
          >
            Jump to next issue
          </button>
          <button
            type="button"
            onClick={() => setShowQueue(true)}
            className="rounded-sm border border-ink bg-paper-white px-2.5 py-1 text-xs font-medium text-ink"
          >
            Focused queue
          </button>
        </div>
      </div>

      {/* Validation gates grid */}
      {showGates && (
        <div className="grid gap-2 border border-rule bg-paper-white p-3 sm:grid-cols-2 lg:grid-cols-5">
          {doc.validation.gates.map((g) => {
            const allAffectedConfirmed =
              g.affectedRowIds.length > 0 &&
              g.affectedRowIds.every((id) => doc.rows.find((r) => r.id === id)?.userConfirmed);
            const bypassedByConfirm =
              !g.notRun &&
              !g.passed &&
              (((g.code === 'NO_DUPES' || g.code === 'DATE_ORDER' || g.code === 'REF_CROSSCHECK') &&
                allAffectedConfirmed) ||
                (g.code === 'BAL_CHAIN' &&
                  doc.validation.cannotAutoVerifyReason !== null &&
                  doc.validation.unconfirmedCount === 0));
            return (
              <div
                key={g.code}
                className={
                  g.notRun
                    ? 'border border-rule bg-paper-deep/40 p-2 text-xs'
                    : g.passed
                      ? 'border border-rule bg-ledger-soft/40 p-2 text-xs'
                      : bypassedByConfirm
                        ? 'border border-warn/60 bg-warn-soft/50 p-2 text-xs'
                        : 'border border-error/60 bg-error-soft/60 p-2 text-xs'
                }
              >
                <div
                  className={
                    g.notRun
                      ? 'font-semibold text-ink-muted'
                      : g.passed
                        ? 'font-semibold text-ledger'
                        : bypassedByConfirm
                          ? 'font-semibold text-warn'
                          : 'font-semibold text-error'
                  }
                >
                  {g.notRun ? '– ' : g.passed ? '✓ ' : bypassedByConfirm ? '⚠ ' : '✗ '}
                  {g.label}
                </div>
                <div className="mt-0.5 text-[0.7rem] text-ink-muted">
                  {g.notRun
                    ? `Not run — ${g.message}`
                    : bypassedByConfirm
                      ? `${g.message} (Acknowledged by user confirmation.)`
                      : g.message}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Manual column mapper */}
      {showMapper && doc.metadata.rawGridForMapping && (
        <ColumnMapper
          grid={doc.metadata.rawGridForMapping}
          initialOrder={doc.metadata.detectedOrder}
          onApply={(m, o, tpl) => void handleApplyManualMapping(m, o, tpl)}
          onCancel={() => setShowMapper(false)}
        />
      )}

      {/* Review Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border border-rule bg-paper-deep/50 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const applied = applyLedgerRulesToRows(doc.rows, ledgerRules);
              commitRows(applied.rows);
              setRulesNotice(
                `Applied ${ledgerRules.length} rule(s): matched ${applied.matchedCount}, ${applied.suspenseCount} still Suspense.`,
              );
            }}
            className="rounded-sm border border-ledger bg-paper-white px-2 py-1 font-medium text-ledger hover:bg-ledger-soft"
          >
            Apply rules ({ledgerRules.length})
          </button>
          <span
            data-testid="suspense-counter"
            className={
              suspenseCount > 0
                ? 'rounded-sm bg-warn-soft px-2 py-1 font-medium text-warn'
                : 'rounded-sm bg-ledger-soft px-2 py-1 font-medium text-ledger'
            }
          >
            Suspense: {suspenseCount}
          </span>
          <label
            htmlFor="reconcile-file-input"
            className="cursor-pointer rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink hover:bg-paper-deep"
          >
            Post-import check
          </label>
          <input
            id="reconcile-file-input"
            ref={reconcileInputRef}
            type="file"
            accept=".xml,.xlsx,.xls,.csv"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setReconcileError(null);
              void parseTallyBankLedgerExport(file)
                .then((entries) => {
                  setReconcileResult(reconcileStatementWithTally(doc.rows, entries));
                })
                .catch((err: unknown) => {
                  setReconcileError(err instanceof Error ? err.message : 'Failed reading Tally export.');
                })
                .finally(() => {
                  if (reconcileInputRef.current) reconcileInputRef.current.value = '';
                });
            }}
            className="sr-only"
          />
          <button type="button" onClick={handleAddRow} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink">Add row</button>
          <button type="button" onClick={() => selectedRowId && setEditingRowId(selectedRowId)} disabled={!selectedRowId} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">Edit</button>
          <button type="button" onClick={handleDuplicateSelected} disabled={!selectedRowId} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">Duplicate</button>
          <button type="button" onClick={handleSplitSelected} disabled={!selectedRowId} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">Split</button>
          <button type="button" onClick={handleMergeChecked} disabled={checkedIds.size < 2} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">Merge ({checkedIds.size})</button>
          <button type="button" onClick={handleSwapDrCr} disabled={!selectedRowId} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">Swap Dr/Cr</button>
          <button type="button" onClick={() => handleMove(-1)} disabled={!selectedRowId} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">↑</button>
          <button type="button" onClick={() => handleMove(1)} disabled={!selectedRowId} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">↓</button>
          <button type="button" onClick={handleBulkFlag} disabled={!selectedRowId && checkedIds.size === 0} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">Flag</button>
          <button type="button" onClick={handleBulkConfirm} disabled={!selectedRowId && checkedIds.size === 0} className="rounded-sm border border-ledger bg-ledger-soft px-2 py-1 font-medium text-ledger disabled:opacity-40">Confirm</button>
          <button type="button" onClick={handleDeleteTarget} disabled={!selectedRowId && checkedIds.size === 0} className="rounded-sm border border-error bg-paper-white px-2 py-1 font-medium text-error disabled:opacity-40">Delete</button>
          <button type="button" onClick={handleUndo} disabled={undoStack.length === 0} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">Undo</button>
          <button type="button" onClick={handleRedo} disabled={redoStack.length === 0} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink disabled:opacity-40">Redo</button>
          <button type="button" onClick={() => setShowFindReplace((v) => !v)} className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 font-medium text-ink">Find &amp; replace</button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            aria-label="Search transactions"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search narration, ref, ledger…"
            className="w-48 rounded-sm border border-rule-strong bg-paper-white px-2 py-1 text-xs text-ink"
          />
          <select
            aria-label="Filter rows by status"
            value={filter}
            onChange={(e) => setFilter(e.target.value as StatusFilter)}
            className="rounded-sm border border-rule-strong bg-paper-white px-2 py-1 text-xs text-ink"
          >
            <option value="all">All ({doc.rows.length})</option>
            <option value="verified">Verified</option>
            <option value="needs_review">Needs review ({doc.validation.needsReviewCount})</option>
            <option value="failed">Failed ({doc.validation.failedCount})</option>
            <option value="flagged">Flagged ({doc.validation.flaggedCount})</option>
          </select>
        </div>
      </div>

      {rulesNotice && (
        <div role="status" className="border-l-2 border-ledger bg-ledger-soft px-3 py-2 text-xs text-ledger-dark">
          {rulesNotice}
        </div>
      )}

      {reconcileError && (
        <div role="alert" className="border-l-2 border-error bg-error-soft px-3 py-2 text-xs text-error">
          {reconcileError}
        </div>
      )}

      {reconcileResult && (
        <section data-testid="reconcile-summary" className="space-y-2 border border-rule-strong bg-paper-white p-4 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="m-0 font-serif text-lg font-medium text-ink">Post-import Tally reconciliation</h3>
            <button type="button" onClick={() => setReconcileResult(null)} className="rounded-sm border border-rule-strong px-2 py-0.5">Dismiss</button>
          </div>
          <div className="grid gap-2 sm:grid-cols-5">
            <div className="border border-rule bg-ledger-soft/40 p-2"><strong>Matched:</strong> {reconcileResult.matched.length}</div>
            <div className="border border-rule bg-error-soft/60 p-2"><strong>Missing in Tally:</strong> {reconcileResult.missingInTally.length}</div>
            <div className="border border-rule bg-warn-soft p-2"><strong>Duplicates:</strong> {reconcileResult.duplicatesInTally.length}</div>
            <div className="border border-rule bg-error-soft/60 p-2"><strong>Altered:</strong> {reconcileResult.altered.length}</div>
            <div className="border border-rule bg-paper-deep p-2"><strong>Extra in Tally:</strong> {reconcileResult.extraInTally.length}</div>
          </div>
          {reconcileResult.altered.length > 0 && (
            <ul className="m-0 list-disc pl-5 text-error">
              {reconcileResult.altered.slice(0, 5).map((a, i) => (
                <li key={i}>{a.statementRow.date.value}: {a.differences.join('; ')}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      {showFindReplace && (
        <form onSubmit={handleFindReplaceAll} className="flex flex-wrap items-end gap-2 border border-rule bg-paper-white p-3 text-xs">
          <div>
            <label htmlFor="fr-find" className="mb-1 block font-medium text-ink">Find in narration/ledger</label>
            <input id="fr-find" type="text" value={findText} onChange={(e) => setFindText(e.target.value)} className="rounded-sm border border-rule-strong bg-paper px-2 py-1 text-ink" />
          </div>
          <div>
            <label htmlFor="fr-repl" className="mb-1 block font-medium text-ink">Replace with</label>
            <input id="fr-repl" type="text" value={replaceText} onChange={(e) => setReplaceText(e.target.value)} className="rounded-sm border border-rule-strong bg-paper px-2 py-1 text-ink" />
          </div>
          <button type="submit" className="rounded-sm bg-ledger px-3 py-1.5 font-medium text-paper">Replace all</button>
          <button type="button" onClick={() => setShowFindReplace(false)} className="rounded-sm border border-rule-strong px-3 py-1.5 font-medium text-ink">Cancel</button>
        </form>
      )}

      {/* Split view: PDF page on left, Virtualized TanStack Table on right */}
      <div className="mb-1 flex flex-wrap items-center justify-end gap-1.5 text-[0.7rem]">
        <span className="text-ink-muted">Layout:</span>
        {(
          [
            ['balanced', '50 / 50'],
            ['wide_pdf', 'Wide PDF'],
            ['wide_table', 'Wide table'],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            onClick={() => setSplitMode(mode)}
            className={
              splitMode === mode
                ? 'rounded-sm bg-ink px-2 py-0.5 font-medium text-paper'
                : 'rounded-sm border border-rule-strong bg-paper-white px-2 py-0.5 text-ink hover:bg-paper-deep'
            }
          >
            {label}
          </button>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-12">
        <div
          className={
            splitMode === 'wide_pdf'
              ? 'xl:col-span-8'
              : splitMode === 'wide_table'
                ? 'xl:col-span-4'
                : 'xl:col-span-6'
          }
        >
          <PdfPageViewer
            pdfBytes={doc.sourcePdfBytes}
            imageUrl={doc.sourceImageUrl}
            pageNumber={activePage}
            pageCount={doc.metadata.pageCount}
            pageDimension={doc.sourcePageDimensions[activePage - 1]}
            highlightBox={selectedRow && selectedRow.page === activePage ? selectedRow.rowBBox : null}
            onChangePage={setActivePage}
            {...(pdfPassword ? { password: pdfPassword } : {})}
          />
        </div>

        <div
          className={
            splitMode === 'wide_pdf'
              ? 'xl:col-span-4'
              : splitMode === 'wide_table'
                ? 'xl:col-span-8'
                : 'xl:col-span-6'
          }
        >
          <div
            ref={scrollContainerRef}
            data-testid="review-table-scroll"
            className="max-h-[76vh] overflow-auto border border-rule bg-paper-white"
          >
            <div role="table" aria-label="Extracted bank statement rows" className="min-w-[1136px] text-xs">
              <div
                role="rowgroup"
                className="sticky top-0 z-10 border-b-2 border-ink bg-paper-white"
              >
                {table.getHeaderGroups().map((hg) => (
                  <div
                    key={hg.id}
                    role="row"
                    className="grid items-center"
                    style={{
                      gridTemplateColumns:
                        '32px 96px 92px 210px 120px 108px 108px 116px 72px 96px 86px',
                    }}
                  >
                    {hg.headers.map((header) => (
                      <div
                        key={header.id}
                        role="columnheader"
                        className={
                          header.id === 'debit' || header.id === 'credit' || header.id === 'balance'
                            ? 'px-2 py-2.5 text-right text-[0.7rem] font-semibold tracking-[0.04em] uppercase text-ink-muted'
                            : 'px-2 py-2.5 text-left text-[0.7rem] font-semibold tracking-[0.04em] uppercase text-ink-muted'
                        }
                      >
                        {header.isPlaceholder
                          ? null
                          : flexRender(header.column.columnDef.header, header.getContext())}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
              <div
                role="rowgroup"
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  position: 'relative',
                }}
              >
                {rowVirtualizer.getVirtualItems().map((vRow) => {
                  const row = tableRows[vRow.index]!;
                  const isSelected = row.original.id === selectedRowId;
                  return (
                    <div
                      key={row.id}
                      role="row"
                      data-index={vRow.index}
                      onClick={() => setSelectedRowId(row.original.id)}
                      onDoubleClick={() => setEditingRowId(row.original.id)}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                        gridTemplateColumns:
                          '32px 96px 92px 210px 120px 108px 108px 116px 72px 96px 86px',
                      }}
                      className={
                        isSelected
                          ? 'grid cursor-pointer items-center border-b border-rule bg-ledger-soft/75'
                          : row.original.status === 'failed'
                            ? 'grid cursor-pointer items-center border-b border-rule bg-error-soft/45 hover:bg-error-soft/70'
                            : 'grid cursor-pointer items-center border-b border-rule hover:bg-paper-deep/50'
                      }
                    >
                      {row.getVisibleCells().map((cell) => (
                        <div key={cell.id} role="cell" className="min-w-0 truncate px-2 py-2">
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <p className="mt-1.5 mb-0 text-[0.7rem] text-ink-muted">
            Shortcuts: <code>J</code>/<code>K</code> move · <code>N</code> next issue ·{' '}
            <code>E</code> edit · <code>F</code> flag · <code>Ctrl+Z</code> undo ·{' '}
            <code>Ctrl+Y</code> redo · Double-click any row to edit inline. Showing{' '}
            {filteredRows.length} of {doc.rows.length} rows.
          </p>
        </div>
      </div>

      {/* Inline row editor modal */}
      {editingRow && (
        <RowEditModal
          row={editingRow}
          onSave={(patch, rememberRule) => {
            updateRowFields(editingRow.id, patch);
            if (rememberRule && activeProfile && patch.ledger.trim() && patch.ledger.trim().toLowerCase() !== 'suspense') {
              const dir =
                editingRow.debitPaise.value && editingRow.debitPaise.value > 0
                  ? 'debit'
                  : editingRow.creditPaise.value && editingRow.creditPaise.value > 0
                    ? 'credit'
                    : 'both';
              void onSaveRule(
                createLearnedRule({
                  profileId: activeProfile.id,
                  narration: patch.narration,
                  ledgerName: patch.ledger,
                  voucherType: patch.voucherType,
                  direction: dir,
                }),
              );
              setRulesNotice(`Learned rule saved for "${patch.ledger}" in ${activeProfile.name}.`);
            }
            setEditingRowId(null);
          }}
          onClose={() => setEditingRowId(null)}
        />
      )}

      {/* Focused review queue */}
      {showQueue && (
        <FocusedQueue
          rows={doc.rows}
          pdfBytes={doc.sourcePdfBytes}
          onUpdateRow={(id, patch) => updateRowFields(id, patch)}
          onClose={() => setShowQueue(false)}
          {...(candidatesByRow ? { candidatesByRow } : {})}
          {...(pdfPassword ? { pdfPassword } : {})}
        />
      )}

      {/* Separate per-report opt-in: masked layout skeleton preview */}
      {skeletonPreviewJson && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="skel-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-2xl space-y-3 overflow-y-auto border border-rule-strong bg-paper-white p-6">
            <h2 id="skel-title" className="m-0 font-serif text-2xl font-medium text-ink">
              Masked layout skeleton (separate opt-in)
            </h2>
            <p className="m-0 text-xs text-ink-muted">
              Below is the <strong>exact JSON payload</strong> that will be sent. Every digit is{' '}
              <code>9</code>, every letter run collapses to a single <code>A</code>, and disallowed
              symbols become <code>.</code>. Sending requires your general diagnostic opt-in to be
              ON.
            </p>
            <pre className="max-h-72 overflow-auto border border-rule bg-paper p-3 font-mono text-[0.7rem] text-ink">
              {skeletonPreviewJson}
            </pre>
            {skeletonStatus && (
              <p role="status" className="m-0 text-xs text-ledger-dark">
                {skeletonStatus}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSkeletonPreviewJson(null)}
                className="rounded-sm border border-rule-strong px-4 py-1.5 text-xs font-medium text-ink"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const parsed = JSON.parse(skeletonPreviewJson) as unknown;
                  void sendOrQueueReport(parsed).then((r) => {
                    setSkeletonStatus(
                      r.sent
                        ? 'Masked layout skeleton sent.'
                        : r.queued
                          ? 'Queued offline — will send when online.'
                          : r.reason === 'consent_off'
                            ? 'Diagnostic consent is OFF — nothing was queued or sent.'
                            : 'Already submitted for this report.',
                    );
                  });
                }}
                className="rounded-sm bg-ledger px-4 py-1.5 text-xs font-medium text-paper"
              >
                Send this exact skeleton
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Export panel */}
      {showExport && (
        <ExportPanel
          doc={doc}
          activeProfile={activeProfile}
          knownMasterNames={knownMasterNames}
          previouslyExportedIds={previouslyExportedIds}
          onImportMasters={onImportMasters}
          onRecordExport={onRecordExport}
          onClose={() => setShowExport(false)}
          {...(onExportTelemetry ? { onExported: onExportTelemetry } : {})}
        />
      )}
    </div>
  );
}

interface RowEditModalProps {
  row: StatementRow;
  onSave: (
    patch: {
      dateText: string;
      valueDateText: string;
      narration: string;
      reference: string;
      debitText: string;
      creditText: string;
      balanceText: string;
      voucherType: VoucherType;
      ledger: string;
      userConfirmed: boolean;
    },
    rememberRule: boolean,
  ) => void;
  onClose: () => void;
}

function RowEditModal({ row, onSave, onClose }: RowEditModalProps) {
  const [dateText, setDateText] = useState(row.date.value ?? row.date.rawText);
  const [valueDateText, setValueDateText] = useState(row.valueDate.value ?? row.valueDate.rawText);
  const [narration, setNarration] = useState(row.narration.rawText);
  const [reference, setReference] = useState(row.reference.rawText);
  const [debitText, setDebitText] = useState(
    row.debitPaise.value !== null ? formatPaiseINR(row.debitPaise.value) : '',
  );
  const [creditText, setCreditText] = useState(
    row.creditPaise.value !== null ? formatPaiseINR(row.creditPaise.value) : '',
  );
  const [balanceText, setBalanceText] = useState(
    row.balancePaise.value !== null ? formatPaiseINR(row.balancePaise.value) : '',
  );
  const [voucherType, setVoucherType] = useState<VoucherType>(row.voucherType);
  const [ledger, setLedger] = useState(row.ledger);
  const [userConfirmed, setUserConfirmed] = useState(row.userConfirmed);
  const [rememberRule, setRememberRule] = useState(false);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-row-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave(
            {
              dateText,
              valueDateText,
              narration,
              reference,
              debitText,
              creditText,
              balanceText,
              voucherType,
              ledger,
              userConfirmed,
            },
            rememberRule,
          );
        }}
        className="w-full max-w-xl space-y-3 border border-rule-strong bg-paper-white p-6"
      >
        <div className="flex items-center justify-between border-b border-rule pb-2">
          <h2 id="edit-row-title" className="m-0 font-serif text-2xl font-medium text-ink">
            Edit row #{row.rowIndex + 1}
          </h2>
          <button type="button" onClick={onClose} className="rounded-sm border border-rule-strong px-2.5 py-1 text-xs">
            Cancel
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="ed-date" className="mb-1 block text-xs font-medium">Date</label>
            <input id="ed-date" value={dateText} onChange={(e) => setDateText(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 font-mono text-sm" />
          </div>
          <div>
            <label htmlFor="ed-vdate" className="mb-1 block text-xs font-medium">Value date</label>
            <input id="ed-vdate" value={valueDateText} onChange={(e) => setValueDateText(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 font-mono text-sm" />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="ed-narr" className="mb-1 block text-xs font-medium">Narration</label>
            <input id="ed-narr" value={narration} onChange={(e) => setNarration(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm" />
          </div>
          <div>
            <label htmlFor="ed-ref" className="mb-1 block text-xs font-medium">Reference / UTR / Chq</label>
            <input id="ed-ref" value={reference} onChange={(e) => setReference(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 font-mono text-sm" />
          </div>
          <div>
            <label htmlFor="ed-vch" className="mb-1 block text-xs font-medium">Voucher type</label>
            <select id="ed-vch" value={voucherType} onChange={(e) => setVoucherType(e.target.value as VoucherType)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm">
              <option value="Payment">Payment</option>
              <option value="Receipt">Receipt</option>
              <option value="Contra">Contra</option>
              <option value="Journal">Journal</option>
            </select>
          </div>
          <div>
            <label htmlFor="ed-dr" className="mb-1 block text-xs font-medium">Debit (₹)</label>
            <input id="ed-dr" value={debitText} onChange={(e) => setDebitText(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 font-mono text-sm tabular-nums" />
          </div>
          <div>
            <label htmlFor="ed-cr" className="mb-1 block text-xs font-medium">Credit (₹)</label>
            <input id="ed-cr" value={creditText} onChange={(e) => setCreditText(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 font-mono text-sm tabular-nums" />
          </div>
          <div>
            <label htmlFor="ed-bal" className="mb-1 block text-xs font-medium">Balance (₹)</label>
            <input id="ed-bal" value={balanceText} onChange={(e) => setBalanceText(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 font-mono text-sm tabular-nums" />
          </div>
          <div>
            <label htmlFor="ed-ledger" className="mb-1 block text-xs font-medium">Ledger</label>
            <input id="ed-ledger" value={ledger} onChange={(e) => setLedger(e.target.value)} className="w-full rounded-sm border border-rule-strong bg-paper px-2 py-1.5 text-sm" />
          </div>
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-xs text-ink">
            <input type="checkbox" checked={userConfirmed} onChange={(e) => setUserConfirmed(e.target.checked)} className="h-4 w-4 accent-ledger" />
            <span>I verified this row against the source statement</span>
          </label>
          <label className="flex items-center gap-2 text-xs text-ink">
            <input type="checkbox" checked={rememberRule} onChange={(e) => setRememberRule(e.target.checked)} className="h-4 w-4 accent-ledger" />
            <span>Remember this counterparty as a learned ledger rule for this company</span>
          </label>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-sm border border-rule-strong px-4 py-1.5 text-sm font-medium text-ink">
            Cancel
          </button>
          <button type="submit" className="rounded-sm bg-ledger px-4 py-1.5 text-sm font-medium text-paper">
            Save &amp; revalidate
          </button>
        </div>

        {row.auditTrail.length > 0 && (
          <details className="border-t border-rule pt-2 text-[0.7rem] text-ink-muted">
            <summary className="cursor-pointer font-medium">Audit trail ({row.auditTrail.length})</summary>
            <ul className="m-0 mt-1 list-disc space-y-0.5 pl-4">
              {row.auditTrail.slice(-6).map((a, i) => (
                <li key={i}>
                  <code>{a.field}</code> ({a.source}): {a.previousValue ?? '∅'} → {a.newValue ?? '∅'} — {a.note}
                </li>
              ))}
            </ul>
          </details>
        )}
      </form>
    </div>
  );
}
