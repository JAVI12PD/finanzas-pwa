import { useMemo, useState } from 'react';
import {
  TrendingUp,
  TrendingDown,
  PiggyBank,
  LineChart,
  Landmark,
  AlertTriangle,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Wallet,
  Users,
  Info,
  Upload,
  Clock,
  ArrowUpRight,
  SlidersHorizontal,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  PieChart,
  Pie,
  Cell,
  AreaChart,
  Area,
  CartesianGrid,
} from 'recharts';
import type {
  Category,
  SplitMatchContext,
  Transaction,
  TransactionType,
  Workspace,
} from '../lib/types';
import { formatDateES, formatEUR, getMonthKey } from '../lib/format';
import { CategoryIcon } from '../lib/icons';
import { calculateSyncedGroupsBalance } from '../lib/splitUtils';
import { isTransactionNeedsReview } from '../lib/importRules';
import { MonthStrip } from '../components/MonthStrip';
import { BudgetQuickModal } from '../components/BudgetQuickModal';
import { HelpToggle } from '../components/HelpToggle';

export interface TransactionNavigationFilters {
  scope?: 'month' | 'all';
  type?: 'all' | TransactionType;
  categoryId?: string;
  fixed?: 'all' | 'fixed' | 'variable';
  quickChip?: 'all' | 'review' | 'split';
}

interface DashboardProps {
  workspace: Workspace;
  transactions: Transaction[];
  categories: Category[];
  splitContext?: SplitMatchContext | null;
  selectedYear: number;
  selectedMonth: number;
  onChangeMonth: (year: number, month: number) => void;
  onGoToSettings: () => void;
  onOpenBankImport?: () => void;
  onNavigateToTransactions?: (filters: TransactionNavigationFilters) => void;
  onCategoriesUpdated?: () => void;
}

export function Dashboard({
  workspace,
  transactions,
  categories,
  splitContext,
  selectedYear,
  selectedMonth,
  onChangeMonth,
  onGoToSettings,
  onOpenBankImport,
  onNavigateToTransactions,
  onCategoriesUpdated,
}: DashboardProps) {
  const [viewMode, setViewMode] = useState<'month' | 'year'>('month');
  const [budgetModalOpen, setBudgetModalOpen] = useState(false);

  const [todaySnapshot] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth(), day: d.getDate() };
  });
  const realYear = todaySnapshot.year;
  const realMonth = todaySnapshot.month;
  const realDay = todaySnapshot.day;
  const [sixMonthEnd, setSixMonthEnd] = useState<{ year: number; month: number }>(() => ({
    year: selectedYear,
    month: selectedMonth,
  }));

  function shiftSixMonthWindow(deltaMonths: number) {
    setSixMonthEnd((prev) => {
      const next = new Date(prev.year, prev.month + deltaMonths, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }

  function handleMonthStripChange(y: number, m: number) {
    onChangeMonth(y, m);
    const clickedKey = `${y}-${String(m + 1).padStart(2, '0')}`;
    const start = new Date(sixMonthEnd.year, sixMonthEnd.month - 5, 1);
    const startKey = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`;
    const endKey = `${sixMonthEnd.year}-${String(sixMonthEnd.month + 1).padStart(2, '0')}`;
    if (clickedKey < startKey || clickedKey > endKey) {
      setSixMonthEnd({ year: y, month: m });
    }
  }
  const currentMonthKey = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}`;
  const currentYearPrefix = `${selectedYear}-`;
  const cutoffMonthKey =
    viewMode === 'year' ? `${selectedYear}-12` : currentMonthKey;

  const periodTitleLabel = useMemo(() => {
    if (viewMode === 'year') return `cierre de ${selectedYear}`;
    const label = new Intl.DateTimeFormat('es-ES', {
      month: 'long',
      year: 'numeric',
    }).format(new Date(selectedYear, selectedMonth, 1));
    return label.charAt(0).toUpperCase() + label.slice(1);
  }, [viewMode, selectedYear, selectedMonth]);

  const activeMonthKeys = useMemo(
    () => new Set(transactions.map((t) => getMonthKey(t.transaction_date))),
    [transactions]
  );

  const catMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories]
  );

  // KPIs del periodo seleccionado (mes o año completo)
  const periodStats = useMemo(() => {
    let income = 0;
    let expense = 0;
    let fixedExpense = 0;
    let variableExpense = 0;
    let investment = 0;

    for (const t of transactions) {
      const inPeriod =
        viewMode === 'year'
          ? t.transaction_date.startsWith(currentYearPrefix)
          : getMonthKey(t.transaction_date) === currentMonthKey;

      if (!inPeriod) continue;
      const amt = Number(t.amount);
      if (t.type === 'income') income += amt;
      else if (t.type === 'expense') {
        expense += amt;
        if (t.is_fixed) fixedExpense += amt;
        else variableExpense += amt;
      } else if (t.type === 'refund') {
        expense -= amt;
        if (t.is_fixed) fixedExpense -= amt;
        else variableExpense -= amt;
      } else if (t.type === 'investment') {
        investment += amt;
      }
    }

    const totalSaved = income - expense;
    const netLiquidity = totalSaved - investment;
    const savingsRate = income > 0 ? (totalSaved / income) * 100 : 0;
    const rawFixedPct = expense > 0 ? (fixedExpense / expense) * 100 : 0;
    const fixedPct = Math.max(0, Math.min(100, rawFixedPct));

    return {
      income,
      expense,
      fixedExpense,
      variableExpense,
      fixedPct,
      investment,
      totalSaved,
      netLiquidity,
      savingsRate,
    };
  }, [transactions, viewMode, currentMonthKey, currentYearPrefix]);

  // Ahorro acumulado histórico, liquidez en bancos vs grupos y desglose de inversión hasta el cierre del periodo
  const accumulatedStats = useMemo(() => {
    let totalIncome = 0;
    let totalExpense = 0;
    let totalInvested = 0;
    let openingCashMonth = Number(workspace.initial_balance || 0);
    const invCatTotals = new Map<string, number>();

    for (const t of transactions) {
      const mk = getMonthKey(t.transaction_date);
      const amt = Number(t.amount);

      if (mk < currentMonthKey) {
        if (t.type === 'income' || t.type === 'refund') openingCashMonth += amt;
        else if (t.type === 'expense' || t.type === 'investment') openingCashMonth -= amt;
      }

      if (mk > cutoffMonthKey) continue;
      if (t.type === 'income') totalIncome += amt;
      else if (t.type === 'expense') totalExpense += amt;
      else if (t.type === 'refund') totalExpense -= amt;
      else if (t.type === 'investment') {
        totalInvested += amt;
        const catName =
          (t.category_id ? catMap.get(t.category_id)?.name : undefined) ?? 'Otros';
        invCatTotals.set(catName, (invCatTotals.get(catName) ?? 0) + amt);
      }
    }

    const base = Number(workspace.initial_balance || 0);
    const totalAccumulated = Number((base + totalIncome - totalExpense).toFixed(2));
    const cashAccumulated = Number((totalAccumulated - totalInvested).toFixed(2));

    const { netBalance: syncedGroupsBalance, groupNames: syncedGroupNames } =
      calculateSyncedGroupsBalance(splitContext, `${cutoffMonthKey}-31`);
    const estimatedBankCash = Number((cashAccumulated - syncedGroupsBalance).toFixed(2));

    const investmentBreakdown = Array.from(invCatTotals.entries())
      .map(([name, amount]) => ({ name, amount: Number(amount.toFixed(2)) }))
      .sort((a, b) => b.amount - a.amount);

    return {
      base,
      openingCashMonth: Number(openingCashMonth.toFixed(2)),
      totalIncome: Number(totalIncome.toFixed(2)),
      totalExpense: Number(totalExpense.toFixed(2)),
      totalAccumulated,
      totalInvested: Number(totalInvested.toFixed(2)),
      cashAccumulated,
      syncedGroupsBalance,
      syncedGroupNames,
      estimatedBankCash,
      investmentBreakdown,
    };
  }, [
    transactions,
    workspace.initial_balance,
    cutoffMonthKey,
    currentMonthKey,
    splitContext,
    catMap,
  ]);

  // Serie temporal: últimos 6 meses (vista mensual) o los 12 meses del año (vista anual)
  const chartSeries = useMemo(() => {
    const months: { key: string; label: string; year: number; month: number }[] = [];

    if (viewMode === 'year') {
      for (let m = 0; m < 12; m++) {
        const d = new Date(selectedYear, m, 1);
        const key = `${selectedYear}-${String(m + 1).padStart(2, '0')}`;
        const shortLabel = new Intl.DateTimeFormat('es-ES', { month: 'short' }).format(d);
        months.push({
          key,
          year: selectedYear,
          month: m,
          label: shortLabel.charAt(0).toUpperCase() + shortLabel.slice(1),
        });
      }
    } else {
      for (let i = 5; i >= 0; i--) {
        const d = new Date(sixMonthEnd.year, sixMonthEnd.month - i, 1);
        const y = d.getFullYear();
        const m = d.getMonth();
        const key = `${y}-${String(m + 1).padStart(2, '0')}`;
        const shortLabel = new Intl.DateTimeFormat('es-ES', { month: 'short' }).format(d);
        months.push({
          key,
          year: y,
          month: m,
          label: shortLabel.charAt(0).toUpperCase() + shortLabel.slice(1),
        });
      }
    }

    const firstKey = months[0].key;
    let runningCash = Number(workspace.initial_balance || 0);
    let runningInvested = 0;

    for (const t of transactions) {
      const k = getMonthKey(t.transaction_date);
      if (k < firstKey) {
        const amt = Number(t.amount);
        if (t.type === 'income' || t.type === 'refund') runningCash += amt;
        else if (t.type === 'expense') runningCash -= amt;
        else if (t.type === 'investment') {
          runningCash -= amt;
          runningInvested += amt;
        }
      }
    }

    return months.map(({ key, label, year, month }) => {
      let ingresos = 0;
      let gastos = 0;
      let inversion = 0;

      for (const t of transactions) {
        if (getMonthKey(t.transaction_date) !== key) continue;
        const amt = Number(t.amount);
        if (t.type === 'income') ingresos += amt;
        else if (t.type === 'expense') gastos += amt;
        else if (t.type === 'refund') gastos -= amt;
        else if (t.type === 'investment') inversion += amt;
      }

      const ahorro = ingresos - gastos;
      const cajaMes = ahorro - inversion;
      runningCash += cajaMes;
      runningInvested += inversion;
      const patrimonio = runningCash + runningInvested;

      return {
        key,
        year,
        month,
        label,
        ingresos: Number(ingresos.toFixed(2)),
        gastos: Number(gastos.toFixed(2)),
        inversion: Number(inversion.toFixed(2)),
        ahorro: Number(ahorro.toFixed(2)),
        cajaMes: Number(cajaMes.toFixed(2)),
        liquidez: Number(runningCash.toFixed(2)),
        invertidoAcum: Number(runningInvested.toFixed(2)),
        acumulado: Number(patrimonio.toFixed(2)),
      };
    });
  }, [transactions, viewMode, selectedYear, sixMonthEnd.year, sixMonthEnd.month, workspace.initial_balance]);

  const sixMonthRangeLabel = useMemo(() => {
    if (chartSeries.length === 0) return '';
    const first = chartSeries[0];
    const last = chartSeries[chartSeries.length - 1];
    return `${first.label} ${first.year} – ${last.label} ${last.year}`;
  }, [chartSeries]);

  const isWindowAtRealCurrent =
    sixMonthEnd.year === realYear && sixMonthEnd.month === realMonth;

  // Resumen histórico año a año para ver evolución anual completa de un vistazo
  const annualSummaryRows = useMemo(() => {
    const yearsSet = new Set<number>([selectedYear]);
    for (const t of transactions) {
      const y = Number(t.transaction_date.slice(0, 4));
      if (Number.isFinite(y) && y > 1900) yearsSet.add(y);
    }
    const years = Array.from(yearsSet).sort((a, b) => a - b);

    let runningCash = Number(workspace.initial_balance || 0);
    let runningInvested = 0;
    const rows: {
      year: number;
      count: number;
      ingresos: number;
      gastos: number;
      ahorro: number;
      inversion: number;
      cajaAnio: number;
      liquidezCierre: number;
      patrimonioCierre: number;
    }[] = [];

    for (const yr of years) {
      const prefix = `${yr}-`;
      let ingresos = 0;
      let gastos = 0;
      let inversion = 0;
      let count = 0;

      for (const t of transactions) {
        if (!t.transaction_date.startsWith(prefix)) continue;
        count++;
        const amt = Number(t.amount);
        if (t.type === 'income') ingresos += amt;
        else if (t.type === 'expense') gastos += amt;
        else if (t.type === 'refund') gastos -= amt;
        else if (t.type === 'investment') inversion += amt;
      }

      const ahorro = ingresos - gastos;
      const cajaAnio = ahorro - inversion;
      runningCash += cajaAnio;
      runningInvested += inversion;

      rows.push({
        year: yr,
        count,
        ingresos: Number(ingresos.toFixed(2)),
        gastos: Number(gastos.toFixed(2)),
        ahorro: Number(ahorro.toFixed(2)),
        inversion: Number(inversion.toFixed(2)),
        cajaAnio: Number(cajaAnio.toFixed(2)),
        liquidezCierre: Number(runningCash.toFixed(2)),
        patrimonioCierre: Number((runningCash + runningInvested).toFixed(2)),
      });
    }

    return rows;
  }, [transactions, selectedYear, workspace.initial_balance]);

  // Distribución de gastos del periodo por categoría (neto tras descontar reajustes/devoluciones)
  const expenseByCategory = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; color: string; icon: string; amount: number }
    >();

    for (const t of transactions) {
      if (t.type !== 'expense' && t.type !== 'refund') continue;
      const inPeriod =
        viewMode === 'year'
          ? t.transaction_date.startsWith(currentYearPrefix)
          : getMonthKey(t.transaction_date) === currentMonthKey;
      if (!inPeriod) continue;

      const delta = t.type === 'refund' ? -Number(t.amount) : Number(t.amount);
      const cat = t.category_id ? catMap.get(t.category_id) : undefined;
      const key = cat?.id ?? 'uncategorized';
      const existing = map.get(key);
      if (existing) {
        existing.amount += delta;
      } else {
        map.set(key, {
          id: key,
          name: cat?.name ?? 'Sin categoría',
          color: cat?.color ?? '#64748B',
          icon: cat?.icon ?? 'Tag',
          amount: delta,
        });
      }
    }

    return Array.from(map.values())
      .map((item) => ({ ...item, amount: Number(item.amount.toFixed(2)) }))
      .filter((item) => Math.abs(item.amount) >= 0.01)
      .sort((a, b) => b.amount - a.amount);
  }, [transactions, catMap, viewMode, currentMonthKey, currentYearPrefix]);

  const pieExpenseByCategory = useMemo(
    () => expenseByCategory.filter((e) => e.amount > 0),
    [expenseByCategory]
  );

  // Presupuestos configurados (mensual o anualizado x12)
  const budgetedCategories = useMemo(() => {
    const spentMap = new Map(expenseByCategory.map((e) => [e.id, e.amount]));
    const multiplier = viewMode === 'year' ? 12 : 1;

    return categories
      .filter((c) => c.type === 'expense' && !c.is_archived && c.monthly_budget)
      .map((c) => {
        const spent = spentMap.get(c.id) ?? 0;
        const budget = Number(c.monthly_budget) * multiplier;
        const pct = Math.max(0, (spent / budget) * 100);
        return { category: c, spent, budget, pct };
      })
      .sort((a, b) => b.pct - a.pct);
  }, [categories, expenseByCategory, viewMode]);

  // Estado de frescura de datos (últimas fechas cargadas) + bandeja por revisar + ritmo mensual
  const controlStatus = useMemo(() => {
    let latestTxDate = '';
    let pendingReviewCount = 0;

    for (const t of transactions) {
      if (!latestTxDate || t.transaction_date > latestTxDate) {
        latestTxDate = t.transaction_date;
      }

      const inPeriod =
        viewMode === 'year'
          ? t.transaction_date.startsWith(currentYearPrefix)
          : getMonthKey(t.transaction_date) === currentMonthKey;

      if (inPeriod) {
        const catName = t.category_id ? catMap.get(t.category_id)?.name : undefined;
        if (isTransactionNeedsReview(t, catName)) {
          pendingReviewCount++;
        }
      }
    }

    let latestSplitDate = '';
    if (splitContext?.expenses) {
      for (const e of splitContext.expenses) {
        if (
          splitContext.syncedGroupIds &&
          splitContext.syncedGroupIds.size > 0 &&
          !splitContext.syncedGroupIds.has(e.group_id)
        ) {
          continue;
        }
        if (!latestSplitDate || e.expense_date > latestSplitDate) {
          latestSplitDate = e.expense_date;
        }
      }
    }

    const isViewingCurrentMonth =
      viewMode === 'month' && selectedYear === realYear && selectedMonth === realMonth;
    const dailyVariablePace = isViewingCurrentMonth
      ? periodStats.variableExpense / Math.max(1, realDay)
      : null;

    return {
      latestTxDate,
      latestSplitDate,
      pendingReviewCount,
      dailyVariablePace,
    };
  }, [
    transactions,
    splitContext,
    viewMode,
    currentYearPrefix,
    currentMonthKey,
    catMap,
    selectedYear,
    selectedMonth,
    realYear,
    realMonth,
    realDay,
    periodStats,
  ]);

  // Comparativa con el mes anterior y media de los últimos 3 meses con actividad
  const monthlyBenchmarks = useMemo(() => {
    if (viewMode !== 'month') return null;

    const prevDate = new Date(selectedYear, selectedMonth - 1, 1);
    const prevKey = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;

    const rollingKeys: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const d = new Date(selectedYear, selectedMonth - i, 1);
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (activeMonthKeys.has(k)) {
        rollingKeys.push(k);
        if (rollingKeys.length === 3) break;
      }
    }

    const rollingSet = new Set(rollingKeys);
    const sumMetrics = (keySet: Set<string>) => {
      let income = 0;
      let expense = 0;
      let investment = 0;
      for (const t of transactions) {
        if (!keySet.has(getMonthKey(t.transaction_date))) continue;
        const amt = Number(t.amount);
        if (t.type === 'income') income += amt;
        else if (t.type === 'expense') expense += amt;
        else if (t.type === 'refund') expense -= amt;
        else if (t.type === 'investment') investment += amt;
      }
      return { income, expense, investment, saved: income - expense };
    };

    const hasPrev = activeMonthKeys.has(prevKey);
    const prev = hasPrev ? sumMetrics(new Set([prevKey])) : null;

    const avgDivisor = rollingSet.size;
    let avg: {
      income: number;
      expense: number;
      investment: number;
      saved: number;
      byCategory: Map<string, number>;
    } | null = null;

    if (avgDivisor > 0) {
      const raw = sumMetrics(rollingSet);
      const catSums = new Map<string, number>();
      for (const t of transactions) {
        if (t.type !== 'expense' && t.type !== 'refund') continue;
        if (!rollingSet.has(getMonthKey(t.transaction_date))) continue;
        const delta = t.type === 'refund' ? -Number(t.amount) : Number(t.amount);
        const key = t.category_id ?? 'uncategorized';
        catSums.set(key, (catSums.get(key) ?? 0) + delta);
      }
      const byCategory = new Map<string, number>();
      for (const [k, v] of catSums.entries()) {
        byCategory.set(k, v / avgDivisor);
      }
      avg = {
        income: raw.income / avgDivisor,
        expense: raw.expense / avgDivisor,
        investment: raw.investment / avgDivisor,
        saved: raw.saved / avgDivisor,
        byCategory,
      };
    }

    return { prev, avg, rollingCount: avgDivisor };
  }, [viewMode, selectedYear, selectedMonth, activeMonthKeys, transactions]);

  const navScope = viewMode === 'year' ? 'all' : 'month';

  function formatDeltaVs(
    current: number,
    baseline: number,
    invertSentiment = false
  ): { text: string; toneClass: string } | null {
    if (!Number.isFinite(baseline) || Math.abs(baseline) < 1) return null;
    const diff = current - baseline;
    const pct = (diff / Math.abs(baseline)) * 100;
    const arrow = diff > 0.5 ? '▲' : diff < -0.5 ? '▼' : '=';
    const sign = pct > 0 ? '+' : '';
    const favorable = invertSentiment ? diff <= 0 : diff >= 0;
    const toneClass =
      Math.abs(pct) < 2
        ? 'text-slate-400'
        : favorable
        ? 'text-emerald-400'
        : 'text-amber-300';
    return {
      text: `${arrow} ${sign}${pct.toFixed(0)}%`,
      toneClass,
    };
  }

  return (
    <div className="space-y-5">
      {/* Selector de modo: Vista mensual / Vista anual */}
      <div className="flex items-center justify-between gap-3">
        <div className="inline-flex bg-slate-900 border border-slate-800 rounded-xl p-1">
          <button
            type="button"
            onClick={() => setViewMode('month')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
              viewMode === 'month'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Vista mensual
          </button>
          <button
            type="button"
            onClick={() => setViewMode('year')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
              viewMode === 'year'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Resumen anual
          </button>
        </div>

        <span className="text-xs text-slate-400 hidden sm:inline">
          {viewMode === 'year'
            ? `Balance completo de ${selectedYear}`
            : 'Balance mensual detallado'}
        </span>
      </div>

      {/* Selector de periodo */}
      {viewMode === 'month' ? (
        <MonthStrip
          selectedYear={selectedYear}
          selectedMonth={selectedMonth}
          onChangeMonth={handleMonthStripChange}
          activeMonthKeys={activeMonthKeys}
        />
      ) : (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Calendar className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base sm:text-lg font-bold text-white">
                  Año {selectedYear}
                </h2>
                {selectedYear === realYear && (
                  <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                    Año actual
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Acumulado de enero a diciembre de {selectedYear}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {selectedYear !== realYear && (
              <button
                type="button"
                onClick={() => onChangeMonth(realYear, selectedMonth)}
                className="px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-xs font-semibold text-emerald-300 cursor-pointer"
              >
                Año actual
              </button>
            )}
            <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-xl px-1.5 py-1">
              <button
                type="button"
                onClick={() => onChangeMonth(selectedYear - 1, selectedMonth)}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Año anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-sm font-bold text-white px-3">
                {selectedYear}
              </span>
              <button
                type="button"
                onClick={() => onChangeMonth(selectedYear + 1, selectedMonth)}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Año siguiente"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Banda de control: frescura de datos + accesos rápidos */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <Clock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              Último apunte:{' '}
              <strong className="text-white">
                {controlStatus.latestTxDate
                  ? formatDateES(controlStatus.latestTxDate)
                  : 'Sin movimientos'}
              </strong>
            </span>
          </span>

          {controlStatus.latestSplitDate && (
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <Users className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>
                Último compartido:{' '}
                <strong className="text-slate-200">
                  {formatDateES(controlStatus.latestSplitDate)}
                </strong>
              </span>
            </span>
          )}

          {controlStatus.dailyVariablePace !== null && (
            <span className="inline-flex items-center gap-1 text-slate-400">
              Ritmo variable:{' '}
              <strong className="text-slate-200">
                {formatEUR(controlStatus.dailyVariablePace)}/día
              </strong>
            </span>
          )}

          {controlStatus.pendingReviewCount > 0 && onNavigateToTransactions && (
            <button
              type="button"
              onClick={() =>
                onNavigateToTransactions({
                  scope: navScope,
                  quickChip: 'review',
                })
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-[11px] font-semibold text-amber-300 transition cursor-pointer"
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              {controlStatus.pendingReviewCount} por revisar (Bizums / Otros)
              <ArrowUpRight className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenBankImport && (
            <button
              type="button"
              onClick={onOpenBankImport}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 rounded-xl text-xs font-semibold text-emerald-300 transition cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Subir extractos CSV
            </button>
          )}
        </div>
      </div>

      {/* Bloque principal: ¿Dónde está tu dinero al cierre del periodo? */}
      <div className="bg-gradient-to-br from-emerald-500/12 via-slate-900 to-slate-900 border border-emerald-500/30 rounded-2xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-emerald-400 text-xs font-semibold uppercase tracking-wider">
              <Landmark className="w-4 h-4" />
              <span>
                Patrimonio registrado ({workspace.name}) · {periodTitleLabel}
              </span>
              <HelpToggle
                guideKeys={['dashboard_liquidity_split']}
                buttonLabel="¿Cómo se calcula?"
                compact
                className="normal-case tracking-normal"
              />
            </div>
            <p className="text-3xl sm:text-4xl font-extrabold text-white mt-1 tabular-nums">
              {formatEUR(accumulatedStats.totalAccumulated)}
            </p>
            <p className="text-[11px] text-slate-400 mt-1.5 flex items-center gap-1.5 flex-wrap">
              <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>
                Liquidez ({formatEUR(accumulatedStats.cashAccumulated)}) + Invertido ({formatEUR(accumulatedStats.totalInvested)})
                {' · '}
                Fórmula: Inicial {formatEUR(accumulatedStats.base)} + Ingresos {formatEUR(accumulatedStats.totalIncome)} − Gastos netos {formatEUR(accumulatedStats.totalExpense)}
              </span>
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs shrink-0">
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl px-3.5 py-2.5">
              <span className="text-slate-400 flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                {accumulatedStats.syncedGroupNames.length > 0
                  ? 'Efectivo en cuentas'
                  : 'Liquidez disponible'}
              </span>
              <span className="text-base font-bold text-emerald-300 mt-1 block tabular-nums">
                {formatEUR(
                  accumulatedStats.syncedGroupNames.length > 0
                    ? accumulatedStats.estimatedBankCash
                    : accumulatedStats.cashAccumulated
                )}
              </span>
              <span className="text-[10px] text-slate-500 block mt-0.5">
                {accumulatedStats.syncedGroupNames.length > 0
                  ? 'Suma en cuentas bancarias'
                  : 'Saldo líquido total'}
              </span>
            </div>

            {accumulatedStats.syncedGroupNames.length > 0 && (
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl px-3.5 py-2.5">
                <span className="text-slate-400 flex items-center gap-1.5 truncate">
                  <Users className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">
                    En {accumulatedStats.syncedGroupNames.join(', ')}
                  </span>
                </span>
                <span
                  className={`text-base font-bold mt-1 block tabular-nums ${
                    accumulatedStats.syncedGroupsBalance >= 0
                      ? 'text-amber-300'
                      : 'text-rose-400'
                  }`}
                >
                  {accumulatedStats.syncedGroupsBalance >= 0 ? '+' : ''}
                  {formatEUR(accumulatedStats.syncedGroupsBalance)}
                </span>
                <span className="text-[10px] text-slate-500 block mt-0.5">
                  {accumulatedStats.syncedGroupsBalance >= 0
                    ? 'A tu favor (liquidez total ' + formatEUR(accumulatedStats.cashAccumulated) + ')'
                    : 'Saldo en contra en el grupo'}
                </span>
              </div>
            )}

            <div className="bg-slate-950/80 border border-slate-800 rounded-xl px-3.5 py-2.5">
              <span className="text-slate-400 flex items-center gap-1.5">
                <LineChart className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                Capital invertido (coste)
              </span>
              <span className="text-base font-bold text-sky-400 mt-1 block tabular-nums">
                {formatEUR(accumulatedStats.totalInvested)}
              </span>
              <span className="text-[10px] text-slate-500 block mt-0.5">
                {accumulatedStats.investmentBreakdown.length > 0
                  ? accumulatedStats.investmentBreakdown
                      .slice(0, 2)
                      .map((b) => `${b.name}: ${formatEUR(b.amount)}`)
                      .join(' · ')
                  : 'Coste de compras (sin variación bolsa)'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 4 KPIs del periodo (clicables para ir a Movimientos filtrado) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <button
          type="button"
          onClick={() =>
            onNavigateToTransactions?.({ scope: navScope, type: 'income' })
          }
          className="text-left bg-slate-900 hover:bg-slate-800/80 border border-slate-800 hover:border-emerald-500/30 rounded-2xl p-4 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>{viewMode === 'year' ? `Ingresos ${selectedYear}` : 'Ingresos del mes'}</span>
            <TrendingUp className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="text-xl sm:text-2xl font-bold text-emerald-400 mt-2 tabular-nums">
            {formatEUR(periodStats.income)}
          </p>
          {(() => {
            const delta = monthlyBenchmarks?.avg
              ? formatDeltaVs(periodStats.income, monthlyBenchmarks.avg.income)
              : null;
            return delta ? (
              <p className="text-[11px] text-slate-500 mt-1 flex items-center justify-between gap-1">
                <span>
                  <span className={`font-semibold ${delta.toneClass}`}>{delta.text}</span>{' '}
                  vs media 3m
                </span>
                <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 text-emerald-400 transition shrink-0" />
              </p>
            ) : (
              <p className="text-[11px] text-slate-500 mt-1 flex items-center justify-between gap-1">
                <span>Nóminas, intereses y recompensas</span>
                <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 text-emerald-400 transition shrink-0" />
              </p>
            );
          })()}
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigateToTransactions?.({ scope: navScope, type: 'expense' })
          }
          className="text-left bg-slate-900 hover:bg-slate-800/80 border border-slate-800 hover:border-rose-500/30 rounded-2xl p-4 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>{viewMode === 'year' ? `Gastos netos ${selectedYear}` : 'Gastos netos'}</span>
            <TrendingDown className="w-4 h-4 text-rose-400" />
          </div>
          <p className="text-xl sm:text-2xl font-bold text-rose-400 mt-2 tabular-nums">
            {formatEUR(periodStats.expense)}
          </p>
          {(() => {
            const delta = monthlyBenchmarks?.avg
              ? formatDeltaVs(periodStats.expense, monthlyBenchmarks.avg.expense, true)
              : null;
            return (
              <p className="text-[11px] text-slate-400 mt-1 flex items-center justify-between gap-1">
                <span className="truncate">
                  {delta ? (
                    <>
                      <span className={`font-semibold ${delta.toneClass}`}>
                        {delta.text}
                      </span>{' '}
                      vs media ·{' '}
                    </>
                  ) : null}
                  Fijos {periodStats.fixedPct.toFixed(0)}%
                </span>
                <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 text-rose-400 transition shrink-0" />
              </p>
            );
          })()}
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigateToTransactions?.({ scope: navScope, type: 'all' })
          }
          className="text-left bg-slate-900 hover:bg-slate-800/80 border border-slate-800 hover:border-amber-500/30 rounded-2xl p-4 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>{viewMode === 'year' ? `Ahorro ${selectedYear}` : 'Ahorro del mes'}</span>
            <PiggyBank className="w-4 h-4 text-amber-400" />
          </div>
          <p
            className={`text-xl sm:text-2xl font-bold mt-2 tabular-nums ${
              periodStats.totalSaved >= 0 ? 'text-white' : 'text-rose-400'
            }`}
          >
            {periodStats.totalSaved >= 0 ? '+' : ''}
            {formatEUR(periodStats.totalSaved)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1 flex items-center justify-between gap-1">
            <span>
              Tasa:{' '}
              <span className="font-semibold text-emerald-400">
                {periodStats.savingsRate.toFixed(1)}%
              </span>
              {monthlyBenchmarks?.prev && (
                <span className="text-slate-500">
                  {' '}
                  · ant {monthlyBenchmarks.prev.saved >= 0 ? '+' : ''}
                  {formatEUR(monthlyBenchmarks.prev.saved)}
                </span>
              )}
            </span>
            <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 text-amber-400 transition shrink-0" />
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigateToTransactions?.({ scope: navScope, type: 'investment' })
          }
          className="text-left bg-slate-900 hover:bg-slate-800/80 border border-slate-800 hover:border-sky-500/30 rounded-2xl p-4 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>{viewMode === 'year' ? `Invertido ${selectedYear}` : 'Invertido en el mes'}</span>
            <LineChart className="w-4 h-4 text-sky-400" />
          </div>
          <p className="text-xl sm:text-2xl font-bold text-sky-400 mt-2 tabular-nums">
            {formatEUR(periodStats.investment)}
          </p>
          <p className="text-[11px] text-slate-400 mt-1 flex items-center justify-between gap-1">
            <span>
              Caja:{' '}
              <span
                className={`font-semibold ${
                  periodStats.netLiquidity >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {periodStats.netLiquidity >= 0 ? '+' : ''}
                {formatEUR(periodStats.netLiquidity)}
              </span>
            </span>
            <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 text-sky-400 transition shrink-0" />
          </p>
        </button>
      </div>

      {/* Escalera de cuadre rápido en Vista Mensual */}
      {viewMode === 'month' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <p className="text-xs font-semibold text-white mb-2.5">
            Cómo queda tu liquidez en {periodTitleLabel}
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
              <span className="text-[10px] text-slate-400 block">Al empezar el mes</span>
              <span className="font-bold text-slate-200 tabular-nums">
                {formatEUR(accumulatedStats.openingCashMonth)}
              </span>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
              <span className="text-[10px] text-slate-400 block">+ Ingresos</span>
              <span className="font-bold text-emerald-400 tabular-nums">
                +{formatEUR(periodStats.income)}
              </span>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
              <span className="text-[10px] text-slate-400 block">− Gastos netos</span>
              <span className="font-bold text-rose-400 tabular-nums">
                −{formatEUR(periodStats.expense)}
              </span>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
              <span className="text-[10px] text-slate-400 block">− Inversión</span>
              <span className="font-bold text-sky-400 tabular-nums">
                −{formatEUR(periodStats.investment)}
              </span>
            </div>
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-2.5 col-span-2 sm:col-span-1">
              <span className="text-[10px] text-emerald-300 block">= Liquidez cierre</span>
              <span className="font-bold text-white tabular-nums">
                {formatEUR(accumulatedStats.cashAccumulated)}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Desglose visual Fijos vs Variables */}
      {periodStats.expense > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-2">
            <span className="font-semibold text-white">
              Distribución de gastos ({viewMode === 'year' ? selectedYear : 'mes'}): Fijos vs Variables
            </span>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() =>
                  onNavigateToTransactions?.({
                    scope: navScope,
                    fixed: 'fixed',
                  })
                }
                className="text-indigo-300 hover:text-indigo-200 underline-offset-2 hover:underline cursor-pointer"
              >
                Fijos: <strong>{formatEUR(periodStats.fixedExpense)}</strong> (
                {periodStats.fixedPct.toFixed(0)}%)
              </button>
              <button
                type="button"
                onClick={() =>
                  onNavigateToTransactions?.({
                    scope: navScope,
                    fixed: 'variable',
                  })
                }
                className="text-rose-300 hover:text-rose-200 underline-offset-2 hover:underline cursor-pointer"
              >
                Variables: <strong>{formatEUR(periodStats.variableExpense)}</strong> (
                {(100 - periodStats.fixedPct).toFixed(0)}%)
              </button>
            </div>
          </div>
          <div className="h-2.5 bg-rose-500/80 rounded-full overflow-hidden flex">
            <div
              className="h-full bg-indigo-500 transition-all"
              style={{ width: `${periodStats.fixedPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Gráficos */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
          <h3 className="text-sm font-semibold text-white mb-4">
            Ingresos vs Gastos vs Inversión (
            {viewMode === 'year' ? `Año ${selectedYear}` : 'últimos 6 meses'})
          </h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="label" stroke="#94a3b8" fontSize={12} />
                <YAxis stroke="#94a3b8" fontSize={12} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '12px',
                    fontSize: '12px',
                  }}
                  formatter={(value) => formatEUR(Number(value ?? 0))}
                />
                <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                <Bar dataKey="ingresos" name="Ingresos" fill="#10b981" radius={[4, 4, 0, 0]} />
                <Bar dataKey="gastos" name="Gastos" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                <Bar dataKey="inversion" name="Inversión" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
          <h3 className="text-sm font-semibold text-white mb-4">
            Evolución: Liquidez vs Patrimonio total (
            {viewMode === 'year' ? `Año ${selectedYear}` : 'últimos 6 meses'})
          </h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartSeries}>
                <defs>
                  <linearGradient id="accGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="cashGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="label" stroke="#94a3b8" fontSize={12} />
                <YAxis stroke="#94a3b8" fontSize={12} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '12px',
                    fontSize: '12px',
                  }}
                  formatter={(value) => formatEUR(Number(value ?? 0))}
                />
                <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                <Area
                  type="monotone"
                  dataKey="acumulado"
                  name="Patrimonio (Liq. + Inv.)"
                  stroke="#10b981"
                  strokeWidth={2}
                  fill="url(#accGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="liquidez"
                  name="Liquidez disponible"
                  stroke="#0ea5e9"
                  strokeWidth={2.5}
                  fill="url(#cashGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Tabla clara de balance mes a mes */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Balance mensual detallado (
              {viewMode === 'year' ? `Año ${selectedYear}` : sixMonthRangeLabel})
            </h3>
            <p className="text-[11px] text-slate-400">
              Pulsa cualquier mes para ver su detalle arriba
            </p>
          </div>

          {viewMode === 'month' && (
            <div className="flex items-center gap-1.5">
              {!isWindowAtRealCurrent && (
                <button
                  type="button"
                  onClick={() => setSixMonthEnd({ year: realYear, month: realMonth })}
                  className="px-2.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[11px] font-semibold text-emerald-300 cursor-pointer"
                >
                  Mes actual
                </button>
              )}
              <button
                type="button"
                onClick={() => shiftSixMonthWindow(-1)}
                title="Retroceder 1 mes"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-950 hover:bg-slate-800 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 transition cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Retroceder
              </button>
              <button
                type="button"
                onClick={() => shiftSixMonthWindow(1)}
                title="Avanzar 1 mes"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-950 hover:bg-slate-800 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 transition cursor-pointer"
              >
                Avanzar
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                <th className="py-2 pr-3 font-medium">Mes</th>
                <th className="py-2 px-2.5 text-right font-medium">Ingresos</th>
                <th className="py-2 px-2.5 text-right font-medium">Gastos netos</th>
                <th className="py-2 px-2.5 text-right font-medium">Ahorro</th>
                <th className="py-2 px-2.5 text-right font-medium">Inversión</th>
                <th className="py-2 px-2.5 text-right font-medium">Caja mes</th>
                <th className="py-2 pl-2.5 text-right font-medium">Liquidez cierre</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {chartSeries.map((m) => {
                const isSelected = viewMode === 'month' && m.key === currentMonthKey;
                const hasActivity =
                  m.ingresos !== 0 || m.gastos !== 0 || m.inversion !== 0;
                return (
                  <tr
                    key={m.key}
                    onClick={() => {
                      onChangeMonth(m.year, m.month);
                      setViewMode('month');
                    }}
                    className={`cursor-pointer transition ${
                      isSelected
                        ? 'bg-emerald-500/10'
                        : hasActivity
                        ? 'hover:bg-slate-800/50'
                        : 'opacity-45 hover:opacity-80'
                    }`}
                  >
                    <td className="py-2.5 pr-3 font-semibold text-slate-200 whitespace-nowrap">
                      {m.label} {m.year}
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums text-emerald-400">
                      {formatEUR(m.ingresos)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums text-rose-400">
                      {formatEUR(m.gastos)}
                    </td>
                    <td
                      className={`py-2.5 px-2.5 text-right tabular-nums font-semibold ${
                        m.ahorro >= 0 ? 'text-white' : 'text-rose-400'
                      }`}
                    >
                      {m.ahorro > 0 ? '+' : ''}
                      {formatEUR(m.ahorro)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums text-sky-400">
                      {formatEUR(m.inversion)}
                    </td>
                    <td
                      className={`py-2.5 px-2.5 text-right tabular-nums font-semibold ${
                        m.cajaMes >= 0 ? 'text-emerald-300' : 'text-amber-300'
                      }`}
                    >
                      {m.cajaMes > 0 ? '+' : ''}
                      {formatEUR(m.cajaMes)}
                    </td>
                    <td className="py-2.5 pl-2.5 text-right tabular-nums font-bold text-slate-100">
                      {formatEUR(m.liquidez)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {viewMode === 'year' && (
              <tfoot>
                <tr className="border-t-2 border-slate-700 bg-slate-950/60 font-bold text-white">
                  <td className="py-2.5 pr-3">TOTAL {selectedYear}</td>
                  <td className="py-2.5 px-2.5 text-right tabular-nums text-emerald-400">
                    {formatEUR(periodStats.income)}
                  </td>
                  <td className="py-2.5 px-2.5 text-right tabular-nums text-rose-400">
                    {formatEUR(periodStats.expense)}
                  </td>
                  <td
                    className={`py-2.5 px-2.5 text-right tabular-nums ${
                      periodStats.totalSaved >= 0 ? 'text-white' : 'text-rose-400'
                    }`}
                  >
                    {periodStats.totalSaved > 0 ? '+' : ''}
                    {formatEUR(periodStats.totalSaved)}
                  </td>
                  <td className="py-2.5 px-2.5 text-right tabular-nums text-sky-400">
                    {formatEUR(periodStats.investment)}
                  </td>
                  <td
                    className={`py-2.5 px-2.5 text-right tabular-nums ${
                      periodStats.netLiquidity >= 0 ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {periodStats.netLiquidity > 0 ? '+' : ''}
                    {formatEUR(periodStats.netLiquidity)}
                  </td>
                  <td className="py-2.5 pl-2.5 text-right tabular-nums text-emerald-300">
                    {formatEUR(accumulatedStats.cashAccumulated)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Comparativa anual histórica en Resumen anual */}
      {viewMode === 'year' && annualSummaryRows.length > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">
              Resumen por años (histórico completo)
            </h3>
            <span className="text-[11px] text-slate-400">
              Pulsa un año para consultarlo arriba
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                  <th className="py-2 pr-3 font-medium">Año</th>
                  <th className="py-2 px-2.5 text-right font-medium">Ingresos</th>
                  <th className="py-2 px-2.5 text-right font-medium">Gastos netos</th>
                  <th className="py-2 px-2.5 text-right font-medium">Ahorro</th>
                  <th className="py-2 px-2.5 text-right font-medium">Inversión</th>
                  <th className="py-2 px-2.5 text-right font-medium">Liquidez cierre</th>
                  <th className="py-2 pl-2.5 text-right font-medium">Patrimonio cierre</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {annualSummaryRows.map((yr) => (
                  <tr
                    key={yr.year}
                    onClick={() => onChangeMonth(yr.year, selectedMonth)}
                    className={`cursor-pointer transition ${
                      yr.year === selectedYear
                        ? 'bg-emerald-500/10'
                        : 'hover:bg-slate-800/50'
                    }`}
                  >
                    <td className="py-2.5 pr-3 font-bold text-white whitespace-nowrap">
                      {yr.year}
                      <span className="text-[10px] font-normal text-slate-500 ml-1.5">
                        ({yr.count} mov.)
                      </span>
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums text-emerald-400">
                      {formatEUR(yr.ingresos)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums text-rose-400">
                      {formatEUR(yr.gastos)}
                    </td>
                    <td
                      className={`py-2.5 px-2.5 text-right tabular-nums font-semibold ${
                        yr.ahorro >= 0 ? 'text-white' : 'text-rose-400'
                      }`}
                    >
                      {yr.ahorro > 0 ? '+' : ''}
                      {formatEUR(yr.ahorro)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums text-sky-400">
                      {formatEUR(yr.inversion)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums font-semibold text-emerald-300">
                      {formatEUR(yr.liquidezCierre)}
                    </td>
                    <td className="py-2.5 pl-2.5 text-right tabular-nums font-bold text-slate-100">
                      {formatEUR(yr.patrimonioCierre)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Distribución por categorías + Presupuestos */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
          <h3 className="text-sm font-semibold text-white mb-4">
            Gastos por categoría ({viewMode === 'year' ? selectedYear : 'mes'})
          </h3>
          {expenseByCategory.length === 0 ? (
            <p className="text-sm text-slate-400 py-12 text-center">
              Sin gastos registrados en este periodo.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
              <div className="h-52">
                {pieExpenseByCategory.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-slate-400 text-center px-4">
                    Sin gasto neto positivo (los reajustes superan los cargos del periodo).
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={pieExpenseByCategory}
                        dataKey="amount"
                        nameKey="name"
                        innerRadius={50}
                        outerRadius={80}
                        paddingAngle={2}
                      >
                        {pieExpenseByCategory.map((entry) => (
                          <Cell key={entry.id} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#334155',
                          borderRadius: '12px',
                          fontSize: '12px',
                        }}
                        formatter={(value) => formatEUR(Number(value ?? 0))}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                )}
              </div>
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {expenseByCategory.map((item) => {
                  const pct =
                    periodStats.expense > 0 && item.amount > 0
                      ? (item.amount / periodStats.expense) * 100
                      : 0;
                  const catAvg = monthlyBenchmarks?.avg?.byCategory.get(item.id);
                  const catDelta =
                    catAvg !== undefined && item.amount > 0
                      ? formatDeltaVs(item.amount, catAvg, true)
                      : null;

                  return (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() =>
                        onNavigateToTransactions?.({
                          scope: navScope,
                          type: 'all',
                          categoryId: item.id,
                        })
                      }
                      title="Ver movimientos de esta categoría"
                      className="w-full flex items-center justify-between text-xs gap-2 px-2 py-1 rounded-lg hover:bg-slate-800/70 transition cursor-pointer group"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="text-slate-200 group-hover:text-white truncate">
                          {item.name}
                        </span>
                      </div>
                      <div className="text-right shrink-0 flex items-center gap-1.5">
                        {catDelta && (
                          <span className={`text-[10px] font-semibold ${catDelta.toneClass}`}>
                            {catDelta.text}
                          </span>
                        )}
                        <span
                          className={`font-semibold ${
                            item.amount < 0 ? 'text-teal-400' : 'text-white'
                          }`}
                        >
                          {formatEUR(item.amount)}
                        </span>
                        <span className="text-slate-500">
                          ({pct.toFixed(0)}%)
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Presupuestos límite editables directamente desde Resumen */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-white">
              Presupuestos por categoría{' '}
              {viewMode === 'year' && (
                <span className="text-xs font-normal text-slate-400">(Anual)</span>
              )}
            </h3>
            <button
              type="button"
              onClick={() => setBudgetModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 rounded-lg text-xs text-emerald-300 font-semibold transition cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Editar límites
            </button>
          </div>
          {budgetedCategories.length === 0 ? (
            <div className="py-8 text-center space-y-3">
              <p className="text-sm text-slate-400">
                Aún no has fijado presupuestos límite para tus categorías de gasto.
              </p>
              <button
                type="button"
                onClick={() => setBudgetModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-slate-950 rounded-xl transition cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Configurar presupuestos aquí
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {budgetedCategories.map(({ category, spent, budget, pct }) => {
                const barColor =
                  pct >= 100
                    ? 'bg-rose-500'
                    : pct >= 80
                    ? 'bg-amber-400'
                    : 'bg-emerald-500';
                return (
                  <button
                    type="button"
                    key={category.id}
                    onClick={() =>
                      onNavigateToTransactions?.({
                        scope: navScope,
                        type: 'all',
                        categoryId: category.id,
                      })
                    }
                    className="w-full text-left space-y-1.5 p-1.5 -mx-1.5 rounded-xl hover:bg-slate-800/50 transition cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span style={{ color: category.color }}>
                          <CategoryIcon name={category.icon} className="w-4 h-4" />
                        </span>
                        <span className="font-medium text-slate-200">
                          {category.name}
                        </span>
                        {pct >= 100 && (
                          <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                        )}
                      </div>
                      <span className="text-slate-300">
                        <strong className="text-white">{formatEUR(spent)}</strong> /{' '}
                        {formatEUR(budget)} ({pct.toFixed(0)}%)
                      </span>
                    </div>
                    <div className="h-2 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${barColor}`}
                        style={{ width: `${Math.max(0, Math.min(pct, 100))}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <BudgetQuickModal
        open={budgetModalOpen}
        onClose={() => setBudgetModalOpen(false)}
        workspaceName={workspace.name}
        categories={categories}
        transactions={transactions}
        selectedYear={selectedYear}
        selectedMonth={selectedMonth}
        onSaved={() => onCategoriesUpdated?.()}
        onGoToSettings={onGoToSettings}
      />
    </div>
  );
}