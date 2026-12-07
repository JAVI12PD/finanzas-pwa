import { useEffect, useMemo, useState } from 'react';
import {
  X,
  Upload,
  CheckCircle2,
  AlertCircle,
  Search,
  Calendar,
  FileSpreadsheet,
  Repeat,
  AlertTriangle,
  Trash2,
  HelpCircle,
  Scale,
  Sparkles,
  Check,
} from 'lucide-react';
import { fetchUserSplitContext, supabase } from '../lib/supabase';
import type {
  Category,
  CategoryType,
  ImportRule,
  RecurringRule,
  SplitMatchContext,
  Transaction,
  TransactionType,
} from '../lib/types';
import {
  applyCrossCsvTransferMatches,
  applyDatabaseDeduplication,
  applyUserImportRules,
  getSavedOwnIbans,
  getSavedOwnNames,
  parseBankCsvFile,
  resolveCategoryId,
  saveOwnIbans,
  saveOwnNames,
  type BankSource,
  type ParsedBankRow,
} from '../lib/bankImport';
import {
  isGenericBankConcept,
  suggestPatternFromConcept,
} from '../lib/importRules';
import { calculateSyncedGroupsBalance } from '../lib/splitUtils';
import { formatDateES, formatEUR } from '../lib/format';
import { HelpToggle } from './HelpToggle';

interface LoadedFileEntry {
  key: string;
  filename: string;
  source: BankSource;
  rawRows: ParsedBankRow[];
  detectedIbans: string[];
  detectedNames: string[];
}

type PeriodMode = 'month' | 'since' | 'all';
type ReviewTab = 'review' | 'ready' | 'skipped' | 'all';

interface BankImportModalProps {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  workspaceName: string;
  workspaceInitialBalance: number;
  userId: string;
  profileFullName: string;
  categories: Category[];
  existingTransactions: Transaction[];
  recurringRules: RecurringRule[];
  importRules?: ImportRule[];
  onRuleSaved?: () => void;
  onImported: () => void;
}

function pickDefaultCompleteMonth(months: string[]): string {
  if (months.length === 0) return '';
  const now = new Date();
  const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  if (now.getDate() < 28) {
    const latestComplete = months.find((m) => m < currentMonthKey);
    if (latestComplete) return latestComplete;
  }
  return months[0];
}

function formatMonthKeyES(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const label = new Intl.DateTimeFormat('es-ES', {
    month: 'long',
    year: 'numeric',
  }).format(new Date(y, m - 1, 1));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const TYPE_OPTIONS: { value: TransactionType; label: string }[] = [
  { value: 'expense', label: 'Gasto' },
  { value: 'refund', label: 'Reajuste' },
  { value: 'income', label: 'Ingreso' },
  { value: 'investment', label: 'Inversión' },
];

const BANK_META: Record<
  BankSource,
  { label: string; short: string; badgeClass: string }
> = {
  trade_republic: {
    label: 'Trade Republic',
    short: 'TR',
    badgeClass: 'bg-sky-500/20 text-sky-300',
  },
  imaginbank: {
    label: 'imaginBank',
    short: 'IMG',
    badgeClass: 'bg-indigo-500/20 text-indigo-300',
  },
  sabadell: {
    label: 'Banco Sabadell',
    short: 'SBD',
    badgeClass: 'bg-cyan-500/20 text-cyan-300',
  },
};

export function BankImportModal({
  open,
  onClose,
  workspaceId,
  workspaceName,
  workspaceInitialBalance,
  userId,
  profileFullName,
  categories,
  existingTransactions,
  recurringRules,
  importRules = [],
  onRuleSaved,
  onImported,
}: BankImportModalProps) {
  const [loadedFiles, setLoadedFiles] = useState<LoadedFileEntry[]>([]);
  const [rows, setRows] = useState<ParsedBankRow[]>([]);
  const [splitContext, setSplitContext] = useState<SplitMatchContext | null>(null);
  const [loadingContext, setLoadingContext] = useState(false);
  const [localRules, setLocalRules] = useState<ImportRule[]>(importRules);
  const [ruleDraftRowId, setRuleDraftRowId] = useState<string | null>(null);
  const [rulePattern, setRulePattern] = useState('');
  const [ruleMatchAmount, setRuleMatchAmount] = useState(false);
  const [ruleOnlySource, setRuleOnlySource] = useState(false);
  const [savingRule, setSavingRule] = useState(false);
  const [ruleFeedback, setRuleFeedback] = useState<string | null>(null);

  useEffect(() => {
    setLocalRules(importRules);
  }, [importRules]);

  const [periodMode, setPeriodMode] = useState<PeriodMode>('month');
  const [selectedMonth, setSelectedMonth] = useState('');
  const [sinceDate, setSinceDate] = useState('');

  const [trCashManual, setTrCashManual] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  const [reviewTab, setReviewTab] = useState<ReviewTab>('all');
  const [search, setSearch] = useState('');

  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ inserted: number; skipped: number } | null>(
    null
  );

  // Cargar gastos compartidos del usuario para cruzar importes ±3 días
  useEffect(() => {
    if (!open || !userId) return;
    let active = true;

    async function loadSplitContext() {
      setLoadingContext(true);
      try {
        const ctx = await fetchUserSplitContext(userId, workspaceId);
        if (active) setSplitContext(ctx);
      } finally {
        if (active) setLoadingContext(false);
      }
    }

    loadSplitContext();
    return () => {
      active = false;
    };
  }, [open, userId, workspaceId]);

  // Recalcular cruces entre archivos, reglas de usuario y BD cuando cambian archivos o contexto
  function rebuildPipeline(
    files: LoadedFileEntry[],
    ctx: SplitMatchContext | null,
    resetPeriodToDefault = false,
    rulesOverride?: ImportRule[]
  ) {
    if (files.length === 0) {
      setRows([]);
      return;
    }

    const combinedRaw = files.flatMap((f) => f.rawRows);
    const allIbans = [
      ...getSavedOwnIbans(userId),
      ...files.flatMap((f) => f.detectedIbans),
    ];
    if (allIbans.length > 0) saveOwnIbans(allIbans, userId);

    const allNames = [
      ...getSavedOwnNames(userId),
      ...files.flatMap((f) => f.detectedNames),
    ];
    if (allNames.length > 0) saveOwnNames(allNames, userId);

    const afterCrossCsv = applyCrossCsvTransferMatches(
      combinedRaw,
      allIbans,
      profileFullName,
      allNames
    );
    const afterUserRules = applyUserImportRules(
      afterCrossCsv,
      rulesOverride ?? localRules,
      categories
    );
    const deduped = applyDatabaseDeduplication(
      afterUserRules,
      existingTransactions,
      recurringRules,
      ctx,
      allNames,
      profileFullName
    );

    deduped.sort((a, b) => b.dateISO.localeCompare(a.dateISO));
    setRows(deduped);

    const months = Array.from(
      new Set(deduped.map((r) => r.dateISO.slice(0, 7)))
    ).sort((a, b) => b.localeCompare(a));

    if (months.length > 0) {
      const defaultMonth = pickDefaultCompleteMonth(months);
      if (resetPeriodToDefault) {
        setPeriodMode('month');
        setSelectedMonth(defaultMonth);
        setSinceDate(`${defaultMonth}-01`);
      } else {
        setSelectedMonth((prev) =>
          prev && months.includes(prev) ? prev : defaultMonth
        );
        setSinceDate((prev) => prev || `${defaultMonth}-01`);
      }
    }
  }

  useEffect(() => {
    if (!open || loadedFiles.length === 0) return;
    rebuildPipeline(loadedFiles, splitContext);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitContext]);

  const availableMonths = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const mk = r.dateISO.slice(0, 7);
      counts.set(mk, (counts.get(mk) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, count]) => ({ key, count }));
  }, [rows]);

  const scopedRows = useMemo(() => {
    return rows.filter((r) => {
      if (periodMode === 'month' && selectedMonth) {
        return r.dateISO.slice(0, 7) === selectedMonth;
      }
      if (periodMode === 'since' && sinceDate) {
        return r.dateISO >= sinceDate;
      }
      return true;
    });
  }, [rows, periodMode, selectedMonth, sinceDate]);

  const stats = useMemo(() => {
    let selectedCount = 0;
    let reviewCount = 0;
    let skippedCount = 0;
    let expenseSum = 0;
    let refundSum = 0;
    let incomeSum = 0;
    let investmentSum = 0;

    for (const r of scopedRows) {
      if (r.selected) {
        selectedCount++;
        if (r.needsReview) reviewCount++;
        if (r.type === 'expense') expenseSum += r.amount;
        else if (r.type === 'refund') refundSum += r.amount;
        else if (r.type === 'income') incomeSum += r.amount;
        else if (r.type === 'investment') investmentSum += r.amount;
      } else {
        skippedCount++;
      }
    }

    return {
      selectedCount,
      reviewCount,
      skippedCount,
      expenseSum,
      refundSum,
      incomeSum,
      investmentSum,
    };
  }, [scopedRows]);

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopedRows.filter((r) => {
      if (reviewTab === 'review' && !(r.selected && r.needsReview)) return false;
      if (reviewTab === 'ready' && !r.selected) return false;
      if (reviewTab === 'skipped' && r.selected) return false;
      if (q) {
        const catName =
          categories.find((c) => c.id === r.categoryId)?.name ?? '';
        const text = `${r.description} ${r.rawConcept} ${catName} ${r.skipLabel ?? ''} ${r.amount}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    });
  }, [scopedRows, reviewTab, search, categories]);

  const selectedRows = useMemo(
    () => scopedRows.filter((r) => r.selected && r.amount > 0),
    [scopedRows]
  );

  // Datos base para el bloque de Cuadre real al cierre del periodo
  const reconciliationMeta = useMemo(() => {
    if (rows.length === 0) return null;

    let periodEndISO = '';
    let periodLabel = '';
    if (periodMode === 'month' && selectedMonth) {
      periodEndISO = `${selectedMonth}-31`;
      periodLabel = formatMonthKeyES(selectedMonth);
    } else {
      const pool = scopedRows.length > 0 ? scopedRows : rows;
      let maxDate = '';
      for (const r of pool) {
        if (!maxDate || r.dateISO > maxDate) maxDate = r.dateISO;
      }
      if (!maxDate) return null;
      periodEndISO = maxDate;
      periodLabel = `hasta ${formatDateES(maxDate)}`;
    }

    // 1. Saldos de cierre de cuentas bancarias con saldo por apunte (imaginBank, Banco Sabadell)
    // Agrupamos por cuenta (IBAN o entidad) para no sumar varios tramos de la misma cuenta.
    const closingByAccount = new Map<
      string,
      {
        key: string;
        label: string;
        balance: number;
        dateISO: string;
      }
    >();

    for (const file of loadedFiles) {
      if (file.source !== 'imaginbank' && file.source !== 'sabadell') continue;
      const isNewestFirst =
        file.rawRows.length < 2 ||
        file.rawRows[0].dateISO >= file.rawRows[file.rawRows.length - 1].dateISO;
      let bestRow: ParsedBankRow | null = null;
      for (const r of file.rawRows) {
        if (r.dateISO > periodEndISO || r.meta.balanceAfter === undefined) {
          continue;
        }
        if (!bestRow || r.dateISO > bestRow.dateISO) {
          bestRow = r;
        } else if (r.dateISO === bestRow.dateISO) {
          const curIdx = r.meta.rawIndex ?? 0;
          const bestIdx = bestRow.meta.rawIndex ?? 0;
          if (isNewestFirst ? curIdx < bestIdx : curIdx > bestIdx) {
            bestRow = r;
          }
        }
      }
      if (bestRow && bestRow.meta.balanceAfter !== undefined) {
        const accountKey = file.detectedIbans[0] || file.source;
        const prev = closingByAccount.get(accountKey);
        if (!prev || bestRow.dateISO >= prev.dateISO) {
          closingByAccount.set(accountKey, {
            key: accountKey,
            label: BANK_META[file.source].label,
            balance: Number(bestRow.meta.balanceAfter.toFixed(2)),
            dateISO: bestRow.dateISO,
          });
        }
      }
    }

    const bankClosingAccounts = Array.from(closingByAccount.values());

    const bankAccountsTotal =
      bankClosingAccounts.length > 0
        ? Number(
            bankClosingAccounts
              .reduce((acc, item) => acc + item.balance, 0)
              .toFixed(2)
          )
        : null;

    // 2. Efectivo Trade Republic (automático si el CSV incluye histórico completo o empieza con ingreso inicial)
    const trRawRows = loadedFiles
      .filter((f) => f.source === 'trade_republic')
      .flatMap((f) => f.rawRows);
    const hasTrFile = trRawRows.length > 0;
    let oldestTrRow: ParsedBankRow | null = null;
    for (const r of trRawRows) {
      if (!oldestTrRow || r.dateISO < oldestTrRow.dateISO) {
        oldestTrRow = r;
      }
    }
    const trMinDate = oldestTrRow?.dateISO ?? '';
    const trHasFullHistory =
      trRawRows.length > 0 &&
      (trMinDate <= '2026-06-01' || oldestTrRow?.meta.isInternalDirection === 'inbound');
    let autoTrCash: number | null = null;
    let trPendingSum = 0;
    for (const r of trRawRows) {
      if ((r.meta.isPending || r.skipReason === 'pending') && r.dateISO <= periodEndISO) {
        trPendingSum += r.amountSigned;
      }
    }
    trPendingSum = Number(trPendingSum.toFixed(2));
    if (trHasFullHistory) {
      let sum = 0;
      for (const r of trRawRows) {
        if (r.meta.isPending || r.skipReason === 'pending') continue;
        if (r.dateISO <= periodEndISO) {
          sum += r.amountSigned;
        }
      }
      autoTrCash = Number(sum.toFixed(2));
    }

    // 3. Balance neto en grupos sincronizados con este workspace hasta cierre
    const { netBalance: syncedGroupsBalance, groupNames: syncedNames } =
      calculateSyncedGroupsBalance(splitContext, periodEndISO);

    // 4. Proyección de liquidez acumulada en Finanzas (Dashboard.tsx: cashAccumulated)
    const existingExternalRefs = new Set(
      existingTransactions
        .map((t) => t.external_ref)
        .filter((ref): ref is string => Boolean(ref))
    );
    let projectedCash = Number(workspaceInitialBalance || 0);

    const applyTxCash = (type: TransactionType, amount: number) => {
      if (type === 'income' || type === 'refund') projectedCash += amount;
      else if (type === 'expense' || type === 'investment') projectedCash -= amount;
    };

    for (const t of existingTransactions) {
      if (t.transaction_date > periodEndISO) continue;
      applyTxCash(t.type, Number(t.amount));
    }
    for (const r of selectedRows) {
      if (r.dateISO > periodEndISO) continue;
      if (r.externalRef && existingExternalRefs.has(r.externalRef)) continue;
      applyTxCash(r.type, r.amount);
    }
    projectedCash = Number(projectedCash.toFixed(2));

    return {
      periodEndISO,
      periodLabel,
      bankClosingAccounts,
      bankAccountsTotal,
      hasTrFile,
      trHasFullHistory,
      autoTrCash,
      trPendingSum,
      syncedGroupsBalance,
      syncedGroupNames: syncedNames,
      projectedCash,
    };
  }, [
    rows,
    scopedRows,
    periodMode,
    selectedMonth,
    loadedFiles,
    splitContext,
    existingTransactions,
    selectedRows,
    workspaceInitialBalance,
  ]);

  const trCashDisplay =
    trCashManual !== null
      ? trCashManual
      : reconciliationMeta?.autoTrCash !== null &&
        reconciliationMeta?.autoTrCash !== undefined
      ? reconciliationMeta.autoTrCash.toFixed(2)
      : '';

  const parsedTrCash = Number(trCashDisplay.replace(',', '.'));
  const trCashValue =
    trCashDisplay.trim() !== '' && Number.isFinite(parsedTrCash)
      ? Number(parsedTrCash.toFixed(2))
      : reconciliationMeta && !reconciliationMeta.hasTrFile
      ? 0
      : null;

  const realCashTotal =
    reconciliationMeta &&
    reconciliationMeta.bankAccountsTotal !== null &&
    trCashValue !== null
      ? Number(
          (
            reconciliationMeta.bankAccountsTotal +
            trCashValue +
            reconciliationMeta.syncedGroupsBalance
          ).toFixed(2)
        )
      : null;

  const reconciliationDiff =
    reconciliationMeta && realCashTotal !== null
      ? Number((realCashTotal - reconciliationMeta.projectedCash).toFixed(2))
      : null;

  if (!open) return null;

  function resetAll() {
    setLoadedFiles([]);
    setRows([]);
    setPeriodMode('month');
    setSelectedMonth('');
    setSinceDate('');
    setTrCashManual(null);
    setShowGuide(false);
    setReviewTab('all');
    setSearch('');
    setRuleDraftRowId(null);
    setRuleFeedback(null);
    setError(null);
    setResult(null);
  }

  function openRuleDraft(row: ParsedBankRow) {
    setRuleDraftRowId(row.id);
    setRulePattern(suggestPatternFromConcept(row.rawConcept, row.description));
    setRuleMatchAmount(isGenericBankConcept(row.rawConcept));
    setRuleOnlySource(false);
    setRuleFeedback(null);
  }

  async function handleSaveRowRule(row: ParsedBankRow) {
    const trimmedPattern = rulePattern.trim();
    if (trimmedPattern.length < 2) {
      setError('El patrón de la regla debe tener al menos 2 caracteres.');
      return;
    }

    setSavingRule(true);
    setError(null);
    const { data, error: insErr } = await supabase
      .from('import_rules')
      .insert({
        workspace_id: workspaceId,
        pattern: trimmedPattern,
        match_amount: ruleMatchAmount ? row.amount : null,
        source_filter: ruleOnlySource ? row.source : null,
        tx_type: row.type,
        category_id: row.categoryId || null,
        custom_description: row.description.trim() || null,
        is_fixed: row.isFixed,
        is_active: true,
      })
      .select()
      .single();

    setSavingRule(false);
    if (insErr || !data) {
      setError(
        'No se pudo guardar la regla en Supabase: ' +
          (insErr?.message ?? 'error desconocido')
      );
      return;
    }

    const savedRule = data as ImportRule;
    const nextRules = [savedRule, ...localRules];
    setLocalRules(nextRules);
    setRows((prev) => applyUserImportRules(prev, [savedRule], categories));
    setRuleDraftRowId(null);
    setRuleFeedback(
      `Regla guardada en la nube para "${trimmedPattern}" — se aplicará automáticamente en futuras cargas en PC y móvil.`
    );
    onRuleSaved?.();
  }

  async function handleFilesSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (fileList.length === 0) return;

    setError(null);
    setResult(null);

    try {
      const savedIbans = getSavedOwnIbans(userId);
      const savedNames = getSavedOwnNames(userId);
      const parsedEntries: LoadedFileEntry[] = [];

      for (const file of fileList) {
        const parsed = await parseBankCsvFile(file, {
          categories,
          ownIbans: savedIbans,
          ownNames: savedNames,
          profileFullName,
        });
        parsedEntries.push({
          key: `${file.name}-${file.size}-${Date.now()}-${Math.random()}`,
          filename: file.name,
          source: parsed.source,
          rawRows: parsed.rows,
          detectedIbans: parsed.detectedOwnIbans,
          detectedNames: parsed.detectedOwnNames,
        });
      }

      // Reemplaza archivos del mismo banco si el usuario vuelve a subir uno del mismo tipo, o añade si es el otro banco
      const nextFiles = [...loadedFiles];
      for (const entry of parsedEntries) {
        const existingSameIdx = nextFiles.findIndex(
          (f) => f.filename === entry.filename
        );
        if (existingSameIdx >= 0) {
          nextFiles[existingSameIdx] = entry;
        } else {
          nextFiles.push(entry);
        }
      }

      const isFirstUpload = loadedFiles.length === 0;
      setLoadedFiles(nextFiles);
      rebuildPipeline(nextFiles, splitContext, isFirstUpload);

      // Si hay filas para revisar (ej. Bizums), prioriza mostrar la pestaña "Pendientes de revisar" si existe alguna
      setReviewTab('all');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo leer el archivo CSV.'
      );
    }
  }

  function removeFile(key: string) {
    const nextFiles = loadedFiles.filter((f) => f.key !== key);
    setLoadedFiles(nextFiles);
    rebuildPipeline(nextFiles, splitContext);
  }

  function updateRow(
    id: string,
    patch: Partial<
      Pick<
        ParsedBankRow,
        | 'selected'
        | 'description'
        | 'type'
        | 'categoryId'
        | 'isFixed'
        | 'needsReview'
        | 'skipReason'
        | 'skipLabel'
        | 'meta'
      >
    >
  ) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const nextRow = { ...r, ...patch };
        if (patch.type && patch.type !== r.type) {
          const requiredCatType: CategoryType =
            patch.type === 'refund' ? 'expense' : patch.type;
          const currentCat = categories.find((c) => c.id === nextRow.categoryId);
          if (!currentCat || currentCat.type !== requiredCatType) {
            nextRow.categoryId = resolveCategoryId(
              categories,
              patch.type,
              nextRow.suggestedCategoryName
            );
          }
        }
        return nextRow;
      })
    );
  }

  function toggleAllVisible(checked: boolean) {
    const visibleIds = new Set(visibleRows.map((r) => r.id));
    setRows((prev) =>
      prev.map((r) => {
        if (!visibleIds.has(r.id)) return r;
        if (checked && r.skipReason === 'already_imported') return r;
        return { ...r, selected: checked && r.amount > 0 };
      })
    );
  }

  async function handleImport() {
    if (selectedRows.length === 0) {
      setError('No hay movimientos seleccionados en este periodo para importar.');
      return;
    }

    setImporting(true);
    setError(null);

    try {
      const batchId =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `bank-${Date.now()}`;

      const combinedFilename = loadedFiles
        .map((f) => f.filename)
        .join(' + ')
        .slice(0, 180);

      const payloadItems = selectedRows.map((r) => ({
        category_id: r.categoryId || null,
        type: r.type,
        amount: r.amount,
        transaction_date: r.dateISO,
        description: r.description.trim() || r.rawConcept,
        payment_method: r.paymentMethod,
        is_fixed: r.isFixed,
        external_ref: r.externalRef,
      }));

      let totalInserted = 0;
      let totalSkipped = 0;
      const chunkSize = 100;

      for (let i = 0; i < payloadItems.length; i += chunkSize) {
        const chunk = payloadItems.slice(i, i + chunkSize);
        const { data, error: rpcErr } = await supabase.rpc(
          'import_bank_transactions_batch',
          {
            p_workspace_id: workspaceId,
            p_items: chunk,
            p_batch_id: batchId,
            p_filename: combinedFilename || 'Extracto bancario',
          }
        );

        if (rpcErr) throw new Error(rpcErr.message);
        const res = data as { inserted?: number; skipped?: number } | null;
        totalInserted += res?.inserted ?? 0;
        totalSkipped += res?.skipped ?? 0;
      }

      setResult({ inserted: totalInserted, skipped: totalSkipped });
      onImported();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Error al importar movimientos.'
      );
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-4">
      <div className="w-full sm:max-w-4xl bg-slate-900 border border-slate-800 rounded-t-3xl sm:rounded-2xl max-h-[93vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Cabecera */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-900/95 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
              Importar extractos bancarios ({workspaceName})
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Compatible con Trade Republic, imaginBank y Banco Sabadell (.csv, .xls, .xlsx). Detecta grupos compartidos, fijos y duplicados.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                showGuide
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                  : 'bg-slate-800/80 hover:bg-slate-800 border-slate-700 text-slate-200'
              }`}
              title="Cómo cuadrar la contabilidad cada mes"
            >
              <HelpCircle className="w-4 h-4 text-emerald-400" />
              <span className="hidden sm:inline">Cómo cuadrar</span>
              <span className="sm:hidden">Guía</span>
            </button>
            <button
              type="button"
              onClick={() => {
                resetAll();
                onClose();
              }}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Contenido */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {result ? (
            <div className="space-y-4 text-center py-6">
              <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
              <div>
                <p className="text-base font-bold text-white">
                  Importación completada
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  <strong className="text-emerald-400">{result.inserted}</strong>{' '}
                  movimiento(s) importado(s) ·{' '}
                  <strong className="text-slate-200">{result.skipped}</strong>{' '}
                  duplicado(s) omitido(s).
                </p>
                <p className="text-[11px] text-slate-500 mt-2">
                  Si necesitas deshacer esta carga, puedes revertirla en 1 clic desde{' '}
                  <strong className="text-slate-300">Movimientos → Cargas bancarias</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  resetAll();
                  onClose();
                }}
                className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm rounded-xl cursor-pointer"
              >
                Listo
              </button>
            </div>
          ) : (
            <>
              {/* Zona de carga */}
              <div className="bg-slate-950 border border-dashed border-slate-700 rounded-2xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-slate-300">
                    <p className="font-semibold text-white">
                      Sube uno o varios extractos bancarios (.csv, .xls o .xlsx)
                    </p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Al subir varios extractos juntos (Trade Republic, imaginBank o Banco Sabadell), cruzamos automáticamente los traspasos internos entre tus cuentas.
                    </p>
                  </div>
                  <label className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white rounded-xl cursor-pointer transition shrink-0">
                    <Upload className="w-4 h-4 text-emerald-400" />
                    {loadedFiles.length > 0 ? '+ Añadir archivo' : 'Elegir extracto(s)'}
                    <input
                      type="file"
                      multiple
                      accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      onChange={handleFilesSelected}
                      className="hidden"
                    />
                  </label>
                </div>

                {loadedFiles.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {loadedFiles.map((f) => (
                      <div
                        key={f.key}
                        className="inline-flex items-center gap-2 px-3 py-1.5 bg-slate-900 border border-slate-800 rounded-xl text-xs"
                      >
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${BANK_META[f.source].badgeClass}`}
                        >
                          {BANK_META[f.source].label}
                        </span>
                        <span className="text-slate-200 truncate max-w-[200px]">
                          {f.filename}
                        </span>
                        <span className="text-slate-500">
                          ({f.rawRows.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => removeFile(f.key)}
                          className="text-slate-500 hover:text-rose-400 cursor-pointer"
                          title="Quitar archivo"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {loadingContext && (
                  <p className="text-[11px] text-slate-400">
                    Cargando grupos compartidos para detectar coincidencias...
                  </p>
                )}
              </div>

              {rows.length > 0 && (
                <>
                  {ruleFeedback && (
                    <div className="flex items-center justify-between gap-2 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3.5 py-2.5">
                      <span>{ruleFeedback}</span>
                      <button
                        type="button"
                        onClick={() => setRuleFeedback(null)}
                        className="text-emerald-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Selector rápido de periodo (evita cargar histórico antiguo por error) */}
                  <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Calendar className="w-4 h-4 text-emerald-400" />
                      <span>Periodo a importar</span>
                      <span className="text-[11px] font-normal text-slate-400">
                        ({scopedRows.length} de {rows.length} mov. del CSV)
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex bg-slate-900 border border-slate-800 rounded-xl p-0.5 text-xs">
                        {(
                          [
                            { id: 'month', label: 'Mes concreto' },
                            { id: 'since', label: 'Desde fecha' },
                            { id: 'all', label: 'Todo' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setPeriodMode(opt.id);
                              setTrCashManual(null);
                            }}
                            className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer transition ${
                              periodMode === opt.id
                                ? 'bg-emerald-500 text-slate-950'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      {periodMode === 'month' && availableMonths.length > 0 && (
                        <select
                          value={selectedMonth}
                          onChange={(e) => {
                            setSelectedMonth(e.target.value);
                            setTrCashManual(null);
                          }}
                          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs font-semibold text-white focus:outline-none focus:border-emerald-500"
                        >
                          {availableMonths.map((m) => (
                            <option key={m.key} value={m.key}>
                              {formatMonthKeyES(m.key)} ({m.count})
                            </option>
                          ))}
                        </select>
                      )}

                      {periodMode === 'since' && (
                        <input
                          type="date"
                          value={sinceDate}
                          onChange={(e) => {
                            setSinceDate(e.target.value);
                            setTrCashManual(null);
                          }}
                          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs font-semibold text-white focus:outline-none focus:border-emerald-500"
                        />
                      )}
                    </div>
                  </div>

                  {/* Resumen numérico del periodo */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
                      <span className="text-[11px] text-slate-400 block">
                        Seleccionados
                      </span>
                      <span className="text-sm font-bold text-white">
                        {stats.selectedCount} / {scopedRows.length}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
                      <span className="text-[11px] text-slate-400 block">Gastos</span>
                      <span className="text-sm font-bold text-rose-400">
                        -{formatEUR(stats.expenseSum)}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
                      <span className="text-[11px] text-slate-400 block">
                        Reajustes
                      </span>
                      <span className="text-sm font-bold text-teal-400">
                        +{formatEUR(stats.refundSum)}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
                      <span className="text-[11px] text-slate-400 block">Ingresos</span>
                      <span className="text-sm font-bold text-emerald-400">
                        +{formatEUR(stats.incomeSum)}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 col-span-2 sm:col-span-1">
                      <span className="text-[11px] text-slate-400 block">
                        Inversión
                      </span>
                      <span className="text-sm font-bold text-sky-400">
                        {formatEUR(stats.investmentSum)}
                      </span>
                    </div>
                  </div>

                  {/* Cuadre real al cierre del periodo */}
                  {reconciliationMeta && (
                    <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-white">
                          <Scale className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span>
                            Cuadre real ({reconciliationMeta.periodLabel})
                          </span>
                        </div>

                        {reconciliationDiff !== null ? (
                          Math.abs(reconciliationDiff) <= 0.05 ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Cuadra exacto ({reconciliationDiff >= 0 ? '+' : ''}
                              {formatEUR(reconciliationDiff)})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500/15 border border-amber-500/30 text-amber-300">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Diferencia: {reconciliationDiff >= 0 ? '+' : '-'}
                              {formatEUR(Math.abs(reconciliationDiff))}
                            </span>
                          )
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            Sube un extracto bancario con saldo (imaginBank o Sabadell) para comparar
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-xs">
                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          {reconciliationMeta.bankClosingAccounts.length > 0 ? (
                            reconciliationMeta.bankClosingAccounts.map((acc) => (
                              <div key={acc.key} className="mb-1 last:mb-0">
                                <span className="text-[11px] text-slate-400 block">
                                  {acc.label} ({formatDateES(acc.dateISO)})
                                </span>
                                <span className="text-sm font-bold text-white">
                                  {formatEUR(acc.balance)}
                                </span>
                              </div>
                            ))
                          ) : (
                            <>
                              <span className="text-[11px] text-slate-400 block">
                                Cuenta bancaria
                              </span>
                              <span className="text-sm font-bold text-white">
                                Extracto no subido
                              </span>
                            </>
                          )}
                        </div>

                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          <label className="text-[11px] text-slate-400 flex items-center justify-between gap-1">
                            <span>
                              {reconciliationMeta.hasTrFile
                                ? 'Trade Republic (efectivo)'
                                : 'Otra cuenta / TR (opc.)'}
                            </span>
                            {reconciliationMeta.trHasFullHistory &&
                              trCashManual === null && (
                                <span className="text-[10px] text-sky-400">Auto CSV</span>
                              )}
                          </label>
                          <div className="flex items-center gap-1 mt-0.5">
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder={reconciliationMeta.hasTrFile ? 'Ej: 2498.60' : '0.00'}
                              value={trCashDisplay}
                              onChange={(e) => setTrCashManual(e.target.value)}
                              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-0.5 text-sm font-bold text-white focus:outline-none focus:border-emerald-500"
                            />
                            <span className="text-xs text-slate-400 shrink-0">€</span>
                          </div>
                          {Math.abs(reconciliationMeta.trPendingSum) > 0.005 && (
                            <span className="text-[10px] text-amber-300/90 block mt-1">
                              Pendiente liquidar: {reconciliationMeta.trPendingSum >= 0 ? '+' : ''}
                              {formatEUR(reconciliationMeta.trPendingSum)}
                            </span>
                          )}
                        </div>

                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          <span className="text-[11px] text-slate-400 block truncate">
                            {reconciliationMeta.syncedGroupNames.length > 0
                              ? `Grupos (${reconciliationMeta.syncedGroupNames.join(', ')})`
                              : 'Grupos sincronizados'}
                          </span>
                          <span
                            className={`text-sm font-bold ${
                              reconciliationMeta.syncedGroupsBalance >= 0
                                ? 'text-emerald-400'
                                : 'text-rose-400'
                            }`}
                          >
                            {reconciliationMeta.syncedGroupsBalance >= 0 ? '+' : '-'}
                            {formatEUR(Math.abs(reconciliationMeta.syncedGroupsBalance))}
                          </span>
                        </div>

                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          <span className="text-[11px] text-slate-400 block">
                            Liquidez real total
                          </span>
                          <span className="text-sm font-bold text-white">
                            {realCashTotal !== null ? formatEUR(realCashTotal) : '—'}
                          </span>
                        </div>

                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          <span className="text-[11px] text-slate-400 block">
                            Liquidez proyectada {workspaceName}
                          </span>
                          <span className="text-sm font-bold text-emerald-400">
                            {formatEUR(reconciliationMeta.projectedCash)}
                          </span>
                        </div>
                      </div>

                      {reconciliationDiff !== null &&
                        Math.abs(reconciliationDiff) > 0.05 && (
                          <p className="text-[11px] text-amber-300/90">
                            Revisa movimientos marcados como «Pendiente», compras del último día del mes en tránsito (se compensan el mes siguiente) o cobros/pagos mixtos. Pulsa <strong>Cómo cuadrar</strong> arriba si necesitas ayuda.
                          </p>
                        )}
                    </div>
                  )}

                  {/* Tabs de revisión rápida y buscador */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        {(
                          [
                            {
                              id: 'review',
                              label: `Pendientes de revisar (${stats.reviewCount})`,
                              highlight: stats.reviewCount > 0,
                            },
                            {
                              id: 'ready',
                              label: `Listos (${stats.selectedCount})`,
                              highlight: false,
                            },
                            {
                              id: 'skipped',
                              label: `Omitidos / Duplicados (${stats.skippedCount})`,
                              highlight: false,
                            },
                            {
                              id: 'all',
                              label: `Todos (${scopedRows.length})`,
                              highlight: false,
                            },
                          ] as const
                        ).map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setReviewTab(t.id)}
                            className={`px-3 py-1.5 rounded-xl font-semibold border transition cursor-pointer ${
                              reviewTab === t.id
                                ? 'bg-emerald-500/15 border-emerald-500 text-emerald-300'
                                : t.highlight
                                ? 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                            }`}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <HelpToggle
                          guideKeys={[
                            'bank_csv_badges',
                            'bank_upload_vs_revert',
                            'tx_types_refund_transfer',
                          ]}
                          buttonLabel="Etiquetas"
                          modalTitle="Guía del importador bancario"
                          compact
                        />
                        <button
                          type="button"
                          onClick={() => toggleAllVisible(true)}
                          className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 rounded-lg cursor-pointer"
                        >
                          Marcar visibles
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleAllVisible(false)}
                          className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-400 rounded-lg cursor-pointer"
                        >
                          Desmarcar
                        </button>
                      </div>
                    </div>

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Buscar por concepto, categoría, importe o motivo (ej. Bizum, grupo, Amazon)..."
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  {/* Lista editable */}
                  {visibleRows.length === 0 ? (
                    <div className="bg-slate-950 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-400">
                      No hay movimientos en esta vista para el periodo seleccionado.
                    </div>
                  ) : (
                    <div className="max-h-[42vh] overflow-y-auto space-y-2 pr-1">
                      {visibleRows.map((r) => {
                        const catType: CategoryType =
                          r.type === 'refund' ? 'expense' : r.type;
                        const rowCats = categories.filter(
                          (c) =>
                            c.type === catType &&
                            (!c.is_archived || c.id === r.categoryId)
                        );
                        const lockedByDb = r.skipReason === 'already_imported';

                        const amountCls =
                          r.type === 'income'
                            ? 'text-emerald-400'
                            : r.type === 'refund'
                            ? 'text-teal-400'
                            : r.type === 'investment'
                            ? 'text-sky-400'
                            : 'text-rose-400';

                        return (
                          <div
                            key={r.id}
                            className={`p-3 rounded-2xl border transition space-y-2 ${
                              r.selected
                                ? r.needsReview
                                  ? 'bg-slate-950 border-amber-500/40'
                                  : 'bg-slate-950 border-slate-800'
                                : 'bg-slate-950/40 border-slate-900 opacity-55'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                <input
                                  type="checkbox"
                                  disabled={lockedByDb}
                                  checked={r.selected}
                                  title={
                                    lockedByDb
                                      ? 'Ya existe en tu cuenta con la misma referencia'
                                      : 'Incluir en la importación'
                                  }
                                  onChange={(e) =>
                                    updateRow(r.id, { selected: e.target.checked })
                                  }
                                  className="w-4 h-4 accent-emerald-500 cursor-pointer shrink-0 disabled:cursor-not-allowed"
                                />

                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${BANK_META[r.source].badgeClass}`}
                                >
                                  {BANK_META[r.source].short}
                                </span>

                                <span className="text-[11px] text-slate-400 shrink-0">
                                  {formatDateES(r.dateISO)}
                                </span>

                                <input
                                  type="text"
                                  value={r.description}
                                  onChange={(e) =>
                                    updateRow(r.id, {
                                      description: e.target.value,
                                      needsReview: false,
                                    })
                                  }
                                  placeholder={r.rawConcept}
                                  className="flex-1 min-w-[140px] bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-none focus:border-emerald-500"
                                />
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {r.skipLabel && (
                                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                                    {r.skipLabel}
                                  </span>
                                )}
                                {r.selected && r.needsReview && !r.skipLabel && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                    <AlertTriangle className="w-3 h-3" />
                                    Revisar
                                  </span>
                                )}
                                <span className={`text-sm font-bold ${amountCls}`}>
                                  {r.type === 'expense'
                                    ? '-'
                                    : r.type === 'investment'
                                    ? '↗ '
                                    : '+'}
                                  {formatEUR(r.amount)}
                                </span>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pl-6 text-[11px]">
                              <select
                                value={r.type}
                                onChange={(e) =>
                                  updateRow(r.id, {
                                    type: e.target.value as TransactionType,
                                    needsReview: false,
                                  })
                                }
                                className="bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-slate-200 focus:outline-none focus:border-emerald-500 cursor-pointer"
                              >
                                {TYPE_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>

                              <select
                                value={r.categoryId}
                                onChange={(e) =>
                                  updateRow(r.id, {
                                    categoryId: e.target.value,
                                    needsReview: false,
                                  })
                                }
                                className="bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-slate-200 focus:outline-none focus:border-emerald-500 cursor-pointer max-w-[190px]"
                              >
                                {!r.categoryId && (
                                  <option value="">Sin categoría</option>
                                )}
                                {rowCats.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>

                              <button
                                type="button"
                                onClick={() =>
                                  updateRow(r.id, { isFixed: !r.isFixed })
                                }
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border cursor-pointer transition ${
                                  r.isFixed
                                    ? 'bg-indigo-500/20 border-indigo-500/40 text-indigo-300'
                                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                                }`}
                              >
                                <Repeat className="w-3 h-3" />
                                Fijo
                              </button>

                              {!lockedByDb && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    ruleDraftRowId === r.id
                                      ? setRuleDraftRowId(null)
                                      : openRuleDraft(r)
                                  }
                                  title="Guardar clasificación como regla automática en la nube"
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border cursor-pointer transition ${
                                    r.meta.appliedRuleId
                                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                                      : ruleDraftRowId === r.id
                                      ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                                  }`}
                                >
                                  <Sparkles className="w-3 h-3" />
                                  {r.meta.appliedRuleId ? 'Regla aplicada' : 'Regla auto'}
                                </button>
                              )}

                              {(r.skipReason === 'split_expense' ||
                                r.skipReason === 'split_settlement') && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRow(r.id, {
                                      selected: true,
                                      skipReason: null,
                                      skipLabel: null,
                                      needsReview: true,
                                      meta: {
                                        ...r.meta,
                                        matchedSplitExpenseId: undefined,
                                        matchedSplitDetail: undefined,
                                        isApproximateSplitMatch: undefined,
                                      },
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                                  title="Si este movimiento bancario NO corresponde a ese gasto de grupo, pulsa para incluirlo como movimiento normal"
                                >
                                  No es del grupo
                                </button>
                              )}

                              {!lockedByDb &&
                                !r.skipReason &&
                                splitContext &&
                                splitContext.expenses.length > 0 &&
                                (r.paymentMethod === 'Bizum' ||
                                  r.paymentMethod === 'Transferencia' ||
                                  r.needsReview) && (() => {
                                  const usedIds = new Set(
                                    rows
                                      .map((x) => x.meta.matchedSplitExpenseId)
                                      .filter((v): v is string => Boolean(v))
                                  );
                                  const candidates = splitContext.expenses
                                    .filter((e) => !usedIds.has(e.id))
                                    .filter((e) => {
                                      const diffMs = Math.abs(
                                        new Date(r.dateISO).getTime() -
                                          new Date(e.expense_date).getTime()
                                      );
                                      if (diffMs > 30 * 86400000) return false;
                                      if (e.type === 'settlement') {
                                        return (
                                          r.paymentMethod === 'Bizum' ||
                                          r.paymentMethod === 'Transferencia'
                                        );
                                      }
                                      return (
                                        r.type === 'expense' &&
                                        splitContext.myMemberIds.has(e.paid_by_member_id)
                                      );
                                    })
                                    .slice(0, 12);
                                  if (candidates.length === 0) return null;
                                  return (
                                    <select
                                      value=""
                                      onChange={(e) => {
                                        const exp = candidates.find(
                                          (c) => c.id === e.target.value
                                        );
                                        if (!exp) return;
                                        const gName =
                                          splitContext.groupNameById.get(exp.group_id) ??
                                          'Grupo';
                                        const dShort = `${exp.expense_date.slice(8, 10)}/${exp.expense_date.slice(5, 7)}`;
                                        updateRow(r.id, {
                                          selected: false,
                                          needsReview: false,
                                          skipReason:
                                            exp.type === 'settlement'
                                              ? 'split_settlement'
                                              : 'split_expense',
                                          skipLabel:
                                            exp.type === 'settlement'
                                              ? `Salda deuda en grupo (${gName})`
                                              : `Ya en grupo (${gName})`,
                                          meta: {
                                            ...r.meta,
                                            matchedSplitExpenseId: exp.id,
                                            matchedSplitDetail: `${gName} · ${exp.description || exp.category_name} (${dShort})`,
                                          },
                                        });
                                      }}
                                      className="bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-slate-300 focus:outline-none focus:border-emerald-500 max-w-[170px] cursor-pointer"
                                    >
                                      <option value="">¿Vincular a grupo?</option>
                                      {candidates.map((exp) => {
                                        const gName =
                                          splitContext.groupNameById.get(exp.group_id) ??
                                          'Grupo';
                                        return (
                                          <option key={exp.id} value={exp.id}>
                                            [{gName}] {exp.description || exp.category_name} ({formatEUR(Number(exp.total_amount))})
                                          </option>
                                        );
                                      })}
                                    </select>
                                  );
                                })()}

                              <span className="text-slate-500 truncate">
                                {r.meta.matchedSplitDetail
                                  ? `Vinculado: ${r.meta.matchedSplitDetail}`
                                  : r.paymentMethod}
                                {!r.meta.matchedSplitDetail &&
                                r.rawConcept !== r.description
                                  ? ` · Original: ${r.rawConcept}`
                                  : ''}
                              </span>
                            </div>

                            {ruleDraftRowId === r.id && (
                              <div className="ml-6 mt-2 p-2.5 bg-slate-900/90 border border-sky-500/30 rounded-xl space-y-2 text-[11px]">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sky-300 font-semibold shrink-0">
                                    Si contiene:
                                  </span>
                                  <input
                                    type="text"
                                    value={rulePattern}
                                    onChange={(e) => setRulePattern(e.target.value)}
                                    placeholder="Ej: STORED, BIZUM ENVIADO..."
                                    className="flex-1 min-w-[140px] bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-sky-400"
                                  />
                                  <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={ruleMatchAmount}
                                      onChange={(e) =>
                                        setRuleMatchAmount(e.target.checked)
                                      }
                                      className="w-3.5 h-3.5 accent-sky-500 cursor-pointer"
                                    />
                                    Solo {formatEUR(r.amount)}
                                  </label>
                                  <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={ruleOnlySource}
                                      onChange={(e) =>
                                        setRuleOnlySource(e.target.checked)
                                      }
                                      className="w-3.5 h-3.5 accent-sky-500 cursor-pointer"
                                    />
                                    Solo {r.sourceLabel}
                                  </label>
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-slate-400">
                                    Aplicará:{' '}
                                    <strong className="text-white">
                                      {r.description || r.rawConcept}
                                    </strong>{' '}
                                    ·{' '}
                                    {categories.find((c) => c.id === r.categoryId)
                                      ?.name ?? r.suggestedCategoryName}
                                    {r.isFixed ? ' · Fijo' : ''}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setRuleDraftRowId(null)}
                                      className="px-2 py-1 text-slate-400 hover:text-white cursor-pointer"
                                    >
                                      Cancelar
                                    </button>
                                    <button
                                      type="button"
                                      disabled={savingRule}
                                      onClick={() => handleSaveRowRule(r)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold rounded-lg cursor-pointer disabled:opacity-50"
                                    >
                                      <Check className="w-3 h-3" />
                                      {savingRule ? 'Guardando...' : 'Guardar regla'}
                                    </button>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={importing || selectedRows.length === 0}
                    onClick={handleImport}
                    className="w-full py-3 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-sm rounded-xl transition cursor-pointer"
                  >
                    {importing
                      ? 'Importando movimientos...'
                      : `Importar ${selectedRows.length} movimiento(s)`}
                  </button>
                </>
              )}

              {error && (
                <div className="flex items-center gap-2 text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl p-3">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Submodal / Guía de cómo cuadrar cada mes */}
      {showGuide && (
        <div className="fixed inset-0 z-60 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-xs p-0 sm:p-4">
          <div className="w-full sm:max-w-2xl bg-slate-900 border border-slate-700 rounded-t-3xl sm:rounded-2xl max-h-[88vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0">
              <h3 className="text-sm sm:text-base font-semibold text-white flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-emerald-400" />
                Guía mensual: cómo cuadrar {workspaceName} al céntimo
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-xs text-slate-300 leading-relaxed">
              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2">
                <p className="font-semibold text-emerald-400">
                  1. Orden recomendado una vez al mes
                </p>
                <ol className="list-decimal list-inside space-y-1 text-slate-300">
                  <li>
                    Cierra/actualiza primero tus gastos en <strong>Settle Up</strong> y
                    sube ese CSV en <strong>Grupos</strong> (sincroniza tu
                    parte automáticamente si tienes la conexión activada).
                  </li>
                  <li>
                    Descarga el extracto de tu banco (<strong>Trade Republic</strong>,{' '}
                    <strong>imaginBank</strong> o <strong>Banco Sabadell</strong> en{' '}
                    <code>.csv</code>, <code>.xls</code> o <code>.xlsx</code>) y súbelo
                    aquí en <strong>Importar extractos</strong>.{' '}
                    <span className="text-slate-400">
                      (Si usas otro banco, puedes registrar movimientos con «+ Nuevo» o en Planificación → Fijos).
                    </span>
                  </li>
                  <li>
                    Revisa la pestaña <em>Pendientes de revisar</em> (Bizums o comercios
                    nuevos), comprueba el bloque <strong>Cuadre real</strong> y pulsa{' '}
                    <strong>Importar</strong>.
                  </li>
                </ol>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
                <p className="font-semibold text-emerald-400">
                  2. Fórmula exacta del Cuadre real
                </p>
                <p className="font-mono text-[11px] bg-slate-900 border border-slate-800 rounded-lg p-2.5 text-slate-200">
                  Saldo en cuentas bancarias + Balance neto en grupos sincronizados = Liquidez acumulada en {workspaceName}
                </p>
                <p className="text-[11px] text-slate-400">
                  Las compras de ETFs o acciones pasan como <strong>Inversión</strong> y se
                  descuentan de tu liquidez, quedando reflejadas aparte en Capital invertido.
                </p>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
                <p className="font-semibold text-emerald-400">
                  3. Casos especiales frecuentes
                </p>
                <ul className="space-y-2 text-[11px]">
                  <li>
                    <strong className="text-white">Desfase de fin de mes:</strong> si
                    pagas con tarjeta el día 30/31 y el banco lo asienta el día 1 del mes
                    siguiente, aparecerá un pequeño descuadre puntual que se compensa solo
                    al mes siguiente.
                  </li>
                  <li>
                    <strong className="text-white">
                      Compras divididas o cobros fuera de Settle Up (ej. Wallapop):
                    </strong>{' '}
                    cuando un cargo coincide con un gasto de un grupo sincronizado, el
                    importador lo omite por defecto porque tu parte ya entró desde el
                    grupo. Si pagaste algo a medias fuera del grupo y luego te hicieron
                    Bizum, deja el pago original como <em>Gasto</em> y el Bizum recibido
                    como <em>Reajuste</em>.
                  </li>
                  <li>
                    <strong className="text-white">
                      Devoluciones y Reajustes:
                    </strong>{' '}
                    los abonos positivos en tienda o Bizums que te devuelven dinero se
                    importan como <strong>Reajuste</strong> (restando gasto en esa
                    categoría y sumando liquidez real sin inflar tu nómina ni tus ingresos).
                  </li>
                  <li>
                    <strong className="text-white">
                      Efectivo físico y retiradas en cajero:
                    </strong>{' '}
                    las retiradas en cajero entran automáticamente como{' '}
                    <em>Gasto (Otros gastos · Efectivo)</em> al instante, así que no hace
                    falta apuntar cada pago pequeño en metálico ni sumarlo manualmente al
                    saldo.
                  </li>
                </ul>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-800 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs rounded-xl cursor-pointer"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
