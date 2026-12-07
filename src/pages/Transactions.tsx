import { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Download,
  Upload,
  Pencil,
  Trash2,
  Repeat,
  ArrowUpRight,
  RotateCcw,
  FileSpreadsheet,
  Sparkles,
  CheckSquare,
  AlertTriangle,
  Users,
  X,
  Check,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import type {
  Category,
  CategoryType,
  ImportRule,
  RecurringRule,
  Transaction,
  TransactionType,
  Workspace,
} from '../lib/types';
import {
  exportTransactionsToCSV,
  formatDateES,
  formatEUR,
  getMonthKey,
} from '../lib/format';
import { CategoryIcon } from '../lib/icons';
import {
  isGenericBankConcept,
  isTransactionNeedsReview,
  suggestPatternFromConcept,
} from '../lib/importRules';
import { MonthStrip } from '../components/MonthStrip';
import { HelpToggle } from '../components/HelpToggle';
import type { TransactionNavigationFilters } from './Dashboard';

export type QuickTxChip = 'all' | 'review' | 'split' | 'bank';

interface TransactionsProps {
  workspace: Workspace;
  transactions: Transaction[];
  categories: Category[];
  recurringRules?: RecurringRule[];
  importRules?: ImportRule[];
  selectedYear: number;
  selectedMonth: number;
  initialFilters?: TransactionNavigationFilters | null;
  onConsumeInitialFilters?: () => void;
  onOpenBankImport: () => void;
  onChangeMonth: (year: number, month: number) => void;
  onEdit: (tx: Transaction) => void;
  onDeleted: () => void;
}

export function Transactions({
  workspace,
  transactions,
  categories,
  importRules = [],
  selectedYear,
  selectedMonth,
  initialFilters,
  onConsumeInitialFilters,
  onOpenBankImport,
  onChangeMonth,
  onEdit,
  onDeleted,
}: TransactionsProps) {
  const [scope, setScope] = useState<'month' | 'all'>('month');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | TransactionType>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [fixedFilter, setFixedFilter] = useState<'all' | 'fixed' | 'variable'>('all');
  const [quickChip, setQuickChip] = useState<QuickTxChip>('all');
  const [updatingCatId, setUpdatingCatId] = useState<string | null>(null);
  const [showBatches, setShowBatches] = useState(false);
  const [revertingBatchId, setRevertingBatchId] = useState<string | null>(null);
  const [batchMsg, setBatchMsg] = useState<string | null>(null);

  // Selección múltiple en lote
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchCategoryId, setBatchCategoryId] = useState('');
  const [applyingBulk, setApplyingBulk] = useState(false);

  // Creador rápido de regla automática desde fila
  const [ruleTxId, setRuleTxId] = useState<string | null>(null);
  const [rulePattern, setRulePattern] = useState('');
  const [ruleMatchAmount, setRuleMatchAmount] = useState(false);
  const [savingRule, setSavingRule] = useState(false);

  useEffect(() => {
    if (!initialFilters) return;
    if (initialFilters.scope) setScope(initialFilters.scope);
    setTypeFilter(initialFilters.type ?? 'all');
    setCategoryFilter(initialFilters.categoryId ?? 'all');
    setFixedFilter(initialFilters.fixed ?? 'all');
    setQuickChip(
      initialFilters.quickChip === 'review' || initialFilters.quickChip === 'split'
        ? initialFilters.quickChip
        : 'all'
    );
    setSearch('');
    onConsumeInitialFilters?.();
  }, [initialFilters, onConsumeInitialFilters]);

  const currentMonthKey = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}`;

  const activeMonthKeys = useMemo(
    () => new Set(transactions.map((t) => getMonthKey(t.transaction_date))),
    [transactions]
  );

  const catMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories]
  );

  const importBatches = useMemo(() => {
    const map = new Map<
      string,
      { batchId: string; filename: string; count: number; latestDate: string }
    >();

    for (const t of transactions) {
      if (!t.import_batch_id) continue;
      const existing = map.get(t.import_batch_id);
      if (existing) {
        existing.count += 1;
        if (t.transaction_date > existing.latestDate) {
          existing.latestDate = t.transaction_date;
        }
      } else {
        map.set(t.import_batch_id, {
          batchId: t.import_batch_id,
          filename: t.import_filename || 'Extracto bancario',
          count: 1,
          latestDate: t.transaction_date,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      b.latestDate.localeCompare(a.latestDate)
    );
  }, [transactions]);

  const scopedTransactions = useMemo(
    () =>
      transactions.filter((t) =>
        scope === 'month'
          ? getMonthKey(t.transaction_date) === currentMonthKey
          : true
      ),
    [transactions, scope, currentMonthKey]
  );

  const reviewCountInScope = useMemo(
    () =>
      scopedTransactions.filter((t) =>
        isTransactionNeedsReview(
          t,
          t.category_id ? catMap.get(t.category_id)?.name : undefined
        )
      ).length,
    [scopedTransactions, catMap]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopedTransactions.filter((t) => {
      if (typeFilter !== 'all' && t.type !== typeFilter) return false;
      if (categoryFilter === 'uncategorized') {
        if (t.category_id !== null) return false;
      } else if (categoryFilter !== 'all' && t.category_id !== categoryFilter) {
        return false;
      }
      if (fixedFilter === 'fixed' && !t.is_fixed) return false;
      if (fixedFilter === 'variable' && t.is_fixed) return false;

      if (quickChip === 'review') {
        const catName = t.category_id ? catMap.get(t.category_id)?.name : undefined;
        if (!isTransactionNeedsReview(t, catName)) return false;
      } else if (quickChip === 'split' && !t.split_expense_id) {
        return false;
      } else if (quickChip === 'bank' && !t.import_batch_id) {
        return false;
      }

      if (q) {
        const catName = t.category_id ? (catMap.get(t.category_id)?.name ?? '') : '';
        const text = `${t.description} ${catName} ${t.payment_method}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    });
  }, [
    scopedTransactions,
    typeFilter,
    categoryFilter,
    fixedFilter,
    quickChip,
    search,
    catMap,
  ]);

  const isUnfilteredAllScope =
    scope === 'all' &&
    typeFilter === 'all' &&
    categoryFilter === 'all' &&
    fixedFilter === 'all' &&
    quickChip === 'all' &&
    search.trim() === '';

  const filteredSummary = useMemo(() => {
    let income = 0;
    let expense = 0;
    let investment = 0;
    for (const t of filtered) {
      const amt = Number(t.amount);
      if (t.type === 'income') income += amt;
      else if (t.type === 'expense') expense += amt;
      else if (t.type === 'refund') expense -= amt;
      else if (t.type === 'investment') investment += amt;
    }
    const txNet = Number((income - expense - investment).toFixed(2));
    const initialBalance = isUnfilteredAllScope
      ? Number(workspace.initial_balance || 0)
      : 0;
    return {
      income: Number(income.toFixed(2)),
      expense: Number(expense.toFixed(2)),
      investment: Number(investment.toFixed(2)),
      initialBalance: Number(initialBalance.toFixed(2)),
      net: Number((txNet + initialBalance).toFixed(2)),
    };
  }, [filtered, isUnfilteredAllScope, workspace.initial_balance]);

  function toggleRowSelection(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllFiltered() {
    setSelectedIds(new Set(filtered.map((t) => t.id)));
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  async function applyBulkCategory() {
    if (selectedIds.size === 0 || !batchCategoryId) return;
    setApplyingBulk(true);
    const ids = Array.from(selectedIds);
    const { error } = await supabase
      .from('transactions')
      .update({ category_id: batchCategoryId })
      .in('id', ids);
    setApplyingBulk(false);
    if (!error) {
      setBatchMsg(`Categoría actualizada en ${ids.length} movimiento(s).`);
      setSelectedIds(new Set());
      onDeleted();
    }
  }

  async function applyBulkFixed(isFixedValue: boolean) {
    if (selectedIds.size === 0) return;
    setApplyingBulk(true);
    const ids = Array.from(selectedIds);
    const { error } = await supabase
      .from('transactions')
      .update({ is_fixed: isFixedValue })
      .in('id', ids);
    setApplyingBulk(false);
    if (!error) {
      setBatchMsg(
        `${ids.length} movimiento(s) marcado(s) como ${isFixedValue ? 'Fijo' : 'Variable'}.`
      );
      setSelectedIds(new Set());
      onDeleted();
    }
  }

  function openRuleCreatorForTx(tx: Transaction) {
    setRuleTxId(tx.id);
    const suggested = suggestPatternFromConcept(tx.description);
    setRulePattern(suggested);
    setRuleMatchAmount(isGenericBankConcept(tx.description));
  }

  async function handleSaveTxRule(tx: Transaction) {
    const cleanPattern = rulePattern.trim();
    if (cleanPattern.length < 2) return;

    setSavingRule(true);
    const { error } = await supabase.from('import_rules').insert({
      workspace_id: workspace.id,
      pattern: cleanPattern,
      match_amount: ruleMatchAmount ? Number(tx.amount) : null,
      source_filter: null,
      tx_type: tx.type,
      category_id: tx.category_id,
      custom_description: tx.description?.trim() || null,
      is_fixed: tx.is_fixed,
      is_active: true,
    });
    setSavingRule(false);

    if (error) {
      setBatchMsg('Error al guardar regla: ' + error.message);
      return;
    }

    setRuleTxId(null);
    setBatchMsg(
      `Regla guardada en Supabase para "${cleanPattern}" (${importRules.length + 1} activas).`
    );
    onDeleted();
  }

  async function handleQuickCategoryChange(tx: Transaction, newCategoryId: string) {
    setUpdatingCatId(tx.id);
    const { error } = await supabase
      .from('transactions')
      .update({ category_id: newCategoryId || null })
      .eq('id', tx.id);
    setUpdatingCatId(null);
    if (!error) onDeleted();
  }

  async function handleDelete(id: string) {
    if (!window.confirm('¿Seguro que quieres eliminar este movimiento?')) return;
    const { error } = await supabase.from('transactions').delete().eq('id', id);
    if (!error) onDeleted();
  }

  async function handleRevertBatch(
    batchId: string,
    filename: string,
    count: number
  ) {
    const ok = window.confirm(
      `¿Revertir la carga "${filename}"? Se eliminarán los ${count} movimiento(s) importado(s) en ese lote.`
    );
    if (!ok) return;

    setRevertingBatchId(batchId);
    setBatchMsg(null);
    const { data, error } = await supabase.rpc('revert_bank_import_batch', {
      p_workspace_id: workspace.id,
      p_batch_id: batchId,
    });
    setRevertingBatchId(null);

    if (error) {
      setBatchMsg('Error al revertir la carga: ' + error.message);
      return;
    }

    setBatchMsg(
      `Carga revertida: se han eliminado ${Number(data ?? 0)} movimiento(s).`
    );
    onDeleted();
  }

  return (
    <div className="space-y-4">
      {/* Cabecera: selector Por mes / Histórico + Importar / Cargas / Exportar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex bg-slate-900 border border-slate-800 rounded-xl p-1">
          <button
            type="button"
            onClick={() => setScope('month')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
              scope === 'month'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Por mes
          </button>
          <button
            type="button"
            onClick={() => setScope('all')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
              scope === 'all'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Todo el histórico
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setBatchMsg(null);
              onOpenBankImport();
            }}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 rounded-xl text-xs font-semibold text-emerald-300 transition cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            Importar extracto
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectionMode((v) => !v);
              setSelectedIds(new Set());
            }}
            className={`flex items-center gap-1.5 px-3 py-2 border rounded-xl text-xs font-semibold transition cursor-pointer ${
              selectionMode
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            <CheckSquare className="w-4 h-4" />
            <span className="hidden sm:inline">Selección</span>
          </button>

          {importBatches.length > 0 && (
            <button
              type="button"
              onClick={() => setShowBatches((v) => !v)}
              className={`flex items-center gap-1.5 px-3 py-2 border rounded-xl text-xs font-semibold transition cursor-pointer ${
                showBatches
                  ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-300'
                  : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              Cargas ({importBatches.length})
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              exportTransactionsToCSV(filtered, categories, workspace.name)
            }
            className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-xl text-xs font-semibold text-slate-200 transition cursor-pointer"
          >
            <Download className="w-4 h-4 text-emerald-400" />
            Exportar CSV ({filtered.length})
          </button>

          <HelpToggle
            guideKeys={['bank_upload_vs_revert', 'tx_types_refund_transfer']}
            buttonLabel="Guía rápida"
            modalTitle="Guía de extractos y tipos"
          />
        </div>
      </div>

      {/* Panel de cargas bancarias para revertir en 1 clic */}
      {showBatches && importBatches.length > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-white">
              Cargas bancarias importadas en "{workspace.name}"
            </p>
            <span className="text-[11px] text-slate-400">
              Puedes deshacer una carga completa en 1 clic
            </span>
          </div>
          <div className="space-y-2">
            {importBatches.map((b) => (
              <div
                key={b.batchId}
                className="flex flex-wrap items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-white truncate">{b.filename}</p>
                  <p className="text-[11px] text-slate-400">
                    {b.count} movimiento(s) · Última fecha: {formatDateES(b.latestDate)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={revertingBatchId === b.batchId}
                  onClick={() =>
                    handleRevertBatch(b.batchId, b.filename, b.count)
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 font-semibold rounded-lg cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {revertingBatchId === b.batchId
                    ? 'Revirtiendo...'
                    : 'Revertir carga'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {batchMsg && (
        <div className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-4 py-3">
          {batchMsg}
        </div>
      )}

      {/* Selector visual de meses cuando está en modo "Por mes" */}
      {scope === 'month' && (
        <MonthStrip
          selectedYear={selectedYear}
          selectedMonth={selectedMonth}
          onChangeMonth={onChangeMonth}
          activeMonthKeys={activeMonthKeys}
        />
      )}

      {/* Chips rápidos + Filtros */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {(
            [
              { id: 'all', label: 'Todos', count: scopedTransactions.length },
              {
                id: 'review',
                label: 'Por revisar',
                count: reviewCountInScope,
                highlight: reviewCountInScope > 0,
              },
              { id: 'bank', label: 'Banco CSV' },
              { id: 'split', label: 'Desde Grupos' },
            ] as {
              id: QuickTxChip;
              label: string;
              count?: number;
              highlight?: boolean;
            }[]
          ).map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setQuickChip(chip.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-semibold border transition cursor-pointer ${
                quickChip === chip.id
                  ? 'bg-emerald-500/15 border-emerald-500 text-emerald-300'
                  : chip.highlight
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              {chip.highlight && <AlertTriangle className="w-3 h-3" />}
              {chip.label}
              {chip.count !== undefined && (
                <span className="opacity-80">({chip.count})</span>
              )}
            </button>
          ))}

          {(typeFilter !== 'all' ||
            categoryFilter !== 'all' ||
            fixedFilter !== 'all' ||
            quickChip !== 'all' ||
            search.trim() !== '') && (
            <button
              type="button"
              onClick={() => {
                setTypeFilter('all');
                setCategoryFilter('all');
                setFixedFilter('all');
                setQuickChip('all');
                setSearch('');
              }}
              className="px-2.5 py-1.5 text-[11px] text-slate-400 hover:text-white cursor-pointer"
            >
              Limpiar filtros
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 bg-slate-900 border border-slate-800 rounded-2xl p-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar nota, categoría..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | TransactionType)}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
          >
            <option value="all">Todos los tipos</option>
            <option value="expense">Solo Gastos</option>
            <option value="refund">Solo Reajustes</option>
            <option value="income">Solo Ingresos</option>
            <option value="investment">Solo Inversión</option>
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
          >
            <option value="all">Todas las categorías</option>
            <option value="uncategorized">Sin categoría</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={fixedFilter}
            onChange={(e) =>
              setFixedFilter(e.target.value as 'all' | 'fixed' | 'variable')
            }
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
          >
            <option value="all">Fijos y variables</option>
            <option value="fixed">Solo fijos</option>
            <option value="variable">Solo variables</option>
          </select>
        </div>

        {/* Barra de resumen de los resultados filtrados */}
        {filtered.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/70 border border-slate-800/80 rounded-xl px-3.5 py-2 text-[11px]">
            <span className="text-slate-400">
              Mostrando <strong className="text-white">{filtered.length}</strong> mov.
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {filteredSummary.income > 0 && (
                <span className="text-emerald-400 font-semibold">
                  Ingresos: +{formatEUR(filteredSummary.income)}
                </span>
              )}
              <span className="text-rose-400 font-semibold">
                Gastos netos: {filteredSummary.expense >= 0 ? '-' : '+'}
                {formatEUR(Math.abs(filteredSummary.expense))}
              </span>
              {filteredSummary.investment > 0 && (
                <span className="text-sky-400 font-semibold">
                  Inversión: {formatEUR(filteredSummary.investment)}
                </span>
              )}
              {isUnfilteredAllScope && Math.abs(filteredSummary.initialBalance) > 0.005 && (
                <span className="text-slate-400">
                  Saldo inicial:{' '}
                  {filteredSummary.initialBalance >= 0 ? '+' : ''}
                  {formatEUR(filteredSummary.initialBalance)}
                </span>
              )}
              <span className="text-slate-300">
                {isUnfilteredAllScope ? 'Caja neta (con inicial):' : 'Caja neta:'}{' '}
                <strong
                  className={
                    filteredSummary.net >= 0 ? 'text-emerald-300' : 'text-amber-300'
                  }
                >
                  {filteredSummary.net >= 0 ? '+' : ''}
                  {formatEUR(filteredSummary.net)}
                </strong>
              </span>
            </div>
          </div>
        )}

        {/* Barra de edición en lote */}
        {selectionMode && (
          <div className="bg-sky-500/10 border border-sky-500/30 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-sky-300">
                {selectedIds.size} seleccionado(s)
              </span>
              <button
                type="button"
                onClick={selectAllFiltered}
                className="px-2 py-1 bg-slate-900 hover:bg-slate-800 rounded-lg text-[11px] text-slate-200 cursor-pointer"
              >
                Marcar {filtered.length}
              </button>
              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={clearSelection}
                  className="px-2 py-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                >
                  Limpiar
                </button>
              )}
            </div>

            {selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={batchCategoryId}
                  onChange={(e) => setBatchCategoryId(e.target.value)}
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white"
                >
                  <option value="">Categoría para lote...</option>
                  {categories
                    .filter((c) => !c.is_archived)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  disabled={!batchCategoryId || applyingBulk}
                  onClick={applyBulkCategory}
                  className="px-2.5 py-1 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold rounded-lg cursor-pointer"
                >
                  Aplicar categoría
                </button>
                <button
                  type="button"
                  disabled={applyingBulk}
                  onClick={() => applyBulkFixed(true)}
                  className="px-2.5 py-1 bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-indigo-200 font-semibold rounded-lg cursor-pointer"
                >
                  Marcar Fijo
                </button>
                <button
                  type="button"
                  disabled={applyingBulk}
                  onClick={() => applyBulkFixed(false)}
                  className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold rounded-lg cursor-pointer"
                >
                  Quitar Fijo
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Lista */}
      {filtered.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-400">
          No hay movimientos que coincidan con estos filtros.
        </div>
      ) : (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl divide-y divide-slate-800/80 overflow-hidden">
          {filtered.map((tx) => {
            const cat = tx.category_id ? catMap.get(tx.category_id) : undefined;
            const amountColor =
              tx.type === 'income'
                ? 'text-emerald-400'
                : tx.type === 'refund'
                ? 'text-teal-400'
                : tx.type === 'investment'
                ? 'text-sky-400'
                : 'text-rose-400';

            const targetCatType: CategoryType =
              tx.type === 'refund' ? 'expense' : tx.type;
            const rowCategories = categories.filter(
              (c) =>
                c.type === targetCatType &&
                (!c.is_archived || c.id === tx.category_id)
            );

            return (
              <div key={tx.id} className="hover:bg-slate-800/40 transition">
                <div className="flex items-center justify-between gap-3 p-3.5 sm:px-5">
                  <div className="flex items-center gap-3 min-w-0">
                    {selectionMode && (
                      <input
                        type="checkbox"
                        checked={selectedIds.has(tx.id)}
                        onChange={() => toggleRowSelection(tx.id)}
                        className="w-4 h-4 accent-sky-500 cursor-pointer shrink-0"
                      />
                    )}
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: `${cat?.color ?? '#64748B'}22`,
                        color: cat?.color ?? '#94A3B8',
                      }}
                    >
                      <CategoryIcon name={cat?.icon ?? 'Tag'} className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-sm font-semibold text-white truncate">
                          {tx.description || cat?.name || 'Movimiento'}
                        </p>
                        {tx.is_fixed && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 shrink-0">
                            <Repeat className="w-2.5 h-2.5" /> Fijo
                          </span>
                        )}
                        {tx.type === 'refund' && (
                          <span className="inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-teal-500/15 text-teal-300 shrink-0">
                            Reajuste
                          </span>
                        )}
                        {tx.split_expense_id && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-sky-500/15 text-sky-300 shrink-0">
                            <Users className="w-2.5 h-2.5" /> Grupo
                          </span>
                        )}
                        {tx.import_batch_id && !tx.split_expense_id && (
                          <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-slate-800 text-slate-400 shrink-0">
                            CSV
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 mt-1">
                        <span>{formatDateES(tx.transaction_date)}</span>
                        <span>·</span>
                        {/* Selector rápido de categoría en 1 toque */}
                        <select
                          aria-label="Cambiar categoría rápidamente"
                          disabled={updatingCatId === tx.id}
                          value={tx.category_id ?? ''}
                          onChange={(e) =>
                            handleQuickCategoryChange(tx, e.target.value)
                          }
                          className="bg-slate-950/90 hover:bg-slate-800 border border-slate-800 rounded-lg px-2 py-0.5 text-[11px] font-medium text-slate-200 focus:outline-none focus:border-emerald-500 cursor-pointer disabled:opacity-50"
                        >
                          {!tx.category_id && (
                            <option value="">Sin categoría</option>
                          )}
                          {rowCategories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <span>·</span>
                        <span>{tx.payment_method}</span>
                        {workspace.type === 'shared' && tx.profiles?.full_name && (
                          <>
                            <span>·</span>
                            <span className="text-emerald-400/90">
                              {tx.profiles.full_name}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                    <span
                      className={`inline-flex items-center gap-0.5 text-sm sm:text-base font-bold ${amountColor}`}
                    >
                      {(tx.type === 'income' || tx.type === 'refund') && '+'}
                      {tx.type === 'expense' && '-'}
                      {tx.type === 'investment' && (
                        <ArrowUpRight className="w-4 h-4 shrink-0" />
                      )}
                      {formatEUR(Number(tx.amount))}
                    </span>
                    {!tx.split_expense_id && (
                      <button
                        type="button"
                        onClick={() =>
                          ruleTxId === tx.id
                            ? setRuleTxId(null)
                            : openRuleCreatorForTx(tx)
                        }
                        className={`p-1.5 rounded-lg cursor-pointer ${
                          ruleTxId === tx.id
                            ? 'text-sky-300 bg-sky-500/15'
                            : 'text-slate-500 hover:text-sky-300 hover:bg-slate-800'
                        }`}
                        title="Crear regla automática en Supabase para futuros CSVs"
                      >
                        <Sparkles className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onEdit(tx)}
                      className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg cursor-pointer"
                      title="Editar"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(tx.id)}
                      className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-slate-800 rounded-lg cursor-pointer"
                      title="Eliminar"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {ruleTxId === tx.id && (
                  <div className="mx-4 mb-3 p-3 bg-slate-950 border border-sky-500/30 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[200px]">
                      <span className="text-sky-300 font-semibold">
                        Regla CSV:
                      </span>
                      <input
                        type="text"
                        value={rulePattern}
                        onChange={(e) => setRulePattern(e.target.value)}
                        placeholder="Texto a detectar..."
                        className="flex-1 min-w-[140px] bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-none focus:border-sky-400"
                      />
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ruleMatchAmount}
                          onChange={(e) => setRuleMatchAmount(e.target.checked)}
                          className="w-3.5 h-3.5 accent-sky-500 cursor-pointer"
                        />
                        Solo {formatEUR(Number(tx.amount))}
                      </label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setRuleTxId(null)}
                        className="p-1.5 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={savingRule}
                        onClick={() => handleSaveTxRule(tx)}
                        className="inline-flex items-center gap-1 px-3 py-1 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold rounded-lg cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {savingRule ? 'Guardando...' : 'Guardar regla'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}