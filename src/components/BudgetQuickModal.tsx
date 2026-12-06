import { useEffect, useMemo, useState } from 'react';
import { X, Save, Sparkles, Settings as SettingsIcon } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { Category, Transaction } from '../lib/types';
import { CategoryIcon } from '../lib/icons';
import { formatEUR, getMonthKey } from '../lib/format';

interface BudgetQuickModalProps {
  open: boolean;
  onClose: () => void;
  workspaceName: string;
  categories: Category[];
  transactions: Transaction[];
  selectedYear: number;
  selectedMonth: number;
  onSaved: () => void;
  onGoToSettings: () => void;
}

export function BudgetQuickModal({
  open,
  onClose,
  workspaceName,
  categories,
  transactions,
  selectedYear,
  selectedMonth,
  onSaved,
  onGoToSettings,
}: BudgetQuickModalProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const expenseCategories = useMemo(
    () =>
      categories
        .filter((c) => c.type === 'expense' && !c.is_archived)
        .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    [categories]
  );

  // Calcula la media de gasto neto en los últimos 3 meses con actividad previa
  const avg3MonthsByCat = useMemo(() => {
    const activeMonths = new Set<string>();
    const prevMonths: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const d = new Date(selectedYear, selectedMonth - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (
        transactions.some((t) => getMonthKey(t.transaction_date) === key)
      ) {
        prevMonths.push(key);
        if (prevMonths.length === 3) break;
      }
    }

    for (const mk of prevMonths) activeMonths.add(mk);
    const divisor = activeMonths.size;
    const sums = new Map<string, number>();

    if (divisor === 0) return sums;

    for (const t of transactions) {
      if (t.type !== 'expense' && t.type !== 'refund') continue;
      if (!activeMonths.has(getMonthKey(t.transaction_date))) continue;
      if (!t.category_id) continue;
      const delta = t.type === 'refund' ? -Number(t.amount) : Number(t.amount);
      sums.set(t.category_id, (sums.get(t.category_id) ?? 0) + delta);
    }

    const avgs = new Map<string, number>();
    for (const [catId, total] of sums.entries()) {
      const avg = Number((total / divisor).toFixed(2));
      if (avg > 0) avgs.set(catId, avg);
    }
    return avgs;
  }, [transactions, selectedYear, selectedMonth]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const initial: Record<string, string> = {};
    for (const c of expenseCategories) {
      initial[c.id] = c.monthly_budget ? String(c.monthly_budget) : '';
    }
    setValues(initial);
  }, [open, expenseCategories]);

  if (!open) return null;

  async function handleSaveAll(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const updates: { id: string; nextBudget: number | null }[] = [];

      for (const c of expenseCategories) {
        const raw = (values[c.id] ?? '').trim().replace(',', '.');
        let nextBudget: number | null = null;
        if (raw !== '') {
          const parsed = Number(raw);
          if (!Number.isFinite(parsed) || parsed <= 0) {
            throw new Error(
              `El límite de "${c.name}" debe ser mayor que 0 o dejarse vacío.`
            );
          }
          nextBudget = Number(parsed.toFixed(2));
        }

        const currentBudget = c.monthly_budget ? Number(c.monthly_budget) : null;
        if (nextBudget !== currentBudget) {
          updates.push({ id: c.id, nextBudget });
        }
      }

      if (updates.length > 0) {
        const results = await Promise.all(
          updates.map((u) =>
            supabase
              .from('categories')
              .update({ monthly_budget: u.nextBudget })
              .eq('id', u.id)
          )
        );
        const firstErr = results.find((r) => r.error)?.error;
        if (firstErr) throw new Error(firstErr.message);
        onSaved();
      }

      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudieron guardar los límites.'
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-4">
      <div className="w-full sm:max-w-xl bg-slate-900 border border-slate-800 rounded-t-3xl sm:rounded-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0">
          <div>
            <h2 className="text-base font-semibold text-white">
              Presupuestos mensuales ({workspaceName})
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Fija límites por categoría comparando con tu media real reciente. Déjalo vacío para quitar el tope.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSaveAll} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 space-y-2.5 overflow-y-auto flex-1">
            {expenseCategories.map((cat) => {
              const avg = avg3MonthsByCat.get(cat.id);
              return (
                <div
                  key={cat.id}
                  className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 p-3 bg-slate-950 border border-slate-800 rounded-xl"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: `${cat.color}22`,
                        color: cat.color,
                      }}
                    >
                      <CategoryIcon name={cat.icon} className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">
                        {cat.name}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {avg !== undefined
                          ? `Media 3m: ${formatEUR(avg)}/mes`
                          : 'Sin histórico reciente'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 ml-auto">
                    {avg !== undefined && (
                      <button
                        type="button"
                        onClick={() =>
                          setValues((prev) => ({
                            ...prev,
                            [cat.id]: String(Math.ceil(avg / 5) * 5),
                          }))
                        }
                        title="Sugerir límite redondeado según tu media"
                        className="inline-flex items-center gap-1 px-2 py-1 bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-lg text-[10px] font-medium text-emerald-300 cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        Sugerir {Math.ceil(avg / 5) * 5} €
                      </button>
                    )}

                    <div className="flex items-center gap-1 bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 w-28">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={values[cat.id] ?? ''}
                        onChange={(e) =>
                          setValues((prev) => ({
                            ...prev,
                            [cat.id]: e.target.value,
                          }))
                        }
                        placeholder="Sin tope"
                        className="w-full bg-transparent text-xs font-semibold text-white text-right focus:outline-none placeholder:text-slate-600"
                      />
                      <span className="text-[11px] text-slate-400">€</span>
                    </div>
                  </div>
                </div>
              );
            })}

            {error && (
              <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-xl px-3 py-2">
                {error}
              </p>
            )}
          </div>

          <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-900/95 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onClose();
                onGoToSettings();
              }}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              <SettingsIcon className="w-3.5 h-3.5" />
              Gestionar categorías
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 rounded-xl cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs rounded-xl cursor-pointer"
              >
                {saving ? (
                  'Guardando...'
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" />
                    Guardar límites
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
