import { useState } from 'react';
import {
  Repeat,
  PiggyBank,
  Sparkles,
  Plus,
  Trash2,
  Power,
  Check,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import type {
  Category,
  CategoryType,
  ImportRule,
  ImportRuleSourceFilter,
  RecurringRule,
  SavingsGoal,
  TransactionType,
} from '../lib/types';
import { Recurring } from './Recurring';
import { Goals } from './Goals';
import { formatEUR } from '../lib/format';
import { HelpToggle } from '../components/HelpToggle';

export type PlanningSubTab = 'recurring' | 'goals' | 'rules';

interface PlanningProps {
  workspaceId: string;
  workspaceName: string;
  recurringRules: RecurringRule[];
  goals: SavingsGoal[];
  categories: Category[];
  importRules: ImportRule[];
  totalAccumulatedSavings: number;
  onUpdated: () => void;
}

const TX_TYPE_LABEL: Record<TransactionType, string> = {
  expense: 'Gasto',
  refund: 'Reajuste',
  income: 'Ingreso',
  investment: 'Inversión',
};

export function Planning({
  workspaceId,
  workspaceName,
  recurringRules,
  goals,
  categories,
  importRules,
  totalAccumulatedSavings,
  onUpdated,
}: PlanningProps) {
  const [subTab, setSubTab] = useState<PlanningSubTab>('recurring');

  // Formulario de nueva regla CSV en la nube
  const [showNewRule, setShowNewRule] = useState(false);
  const [pattern, setPattern] = useState('');
  const [matchAmount, setMatchAmount] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'' | ImportRuleSourceFilter>('');
  const [txType, setTxType] = useState<TransactionType>('expense');
  const [categoryId, setCategoryId] = useState('');
  const [customDescription, setCustomDescription] = useState('');
  const [isFixed, setIsFixed] = useState(false);
  const [savingRule, setSavingRule] = useState(false);
  const [ruleError, setRuleError] = useState<string | null>(null);

  const activeRecurringCount = recurringRules.filter((r) => r.is_active).length;
  const activeImportRulesCount = importRules.filter((r) => r.is_active).length;

  const targetCatType: CategoryType = txType === 'refund' ? 'expense' : txType;
  const availableCats = categories.filter(
    (c) => c.type === targetCatType && !c.is_archived
  );

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    const cleanPattern = pattern.trim();
    if (cleanPattern.length < 2) {
      setRuleError('El texto a detectar debe tener al menos 2 caracteres.');
      return;
    }

    let parsedAmount: number | null = null;
    if (matchAmount.trim()) {
      const n = Number(matchAmount.trim().replace(',', '.'));
      if (!Number.isFinite(n) || n <= 0) {
        setRuleError('Si indicas un importe exacto debe ser mayor que 0.');
        return;
      }
      parsedAmount = Number(n.toFixed(2));
    }

    setSavingRule(true);
    setRuleError(null);

    const { error } = await supabase.from('import_rules').insert({
      workspace_id: workspaceId,
      pattern: cleanPattern,
      match_amount: parsedAmount,
      source_filter: sourceFilter || null,
      tx_type: txType,
      category_id: categoryId || availableCats[0]?.id || null,
      custom_description: customDescription.trim() || null,
      is_fixed: isFixed,
      is_active: true,
    });

    setSavingRule(false);
    if (error) {
      setRuleError('No se pudo crear la regla: ' + error.message);
      return;
    }

    setPattern('');
    setMatchAmount('');
    setSourceFilter('');
    setCustomDescription('');
    setIsFixed(false);
    setShowNewRule(false);
    onUpdated();
  }

  async function handleToggleRule(rule: ImportRule) {
    await supabase
      .from('import_rules')
      .update({ is_active: !rule.is_active })
      .eq('id', rule.id);
    onUpdated();
  }

  async function handleDeleteRule(id: string) {
    if (!window.confirm('¿Eliminar esta regla automática?')) return;
    await supabase.from('import_rules').delete().eq('id', id);
    onUpdated();
  }

  return (
    <div className="space-y-5">
      {/* Selector unificado */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap bg-slate-900 border border-slate-800 rounded-xl p-1 gap-1">
          <button
            type="button"
            onClick={() => setSubTab('recurring')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
              subTab === 'recurring'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
            Fijos ({activeRecurringCount})
          </button>

          <button
            type="button"
            onClick={() => setSubTab('goals')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
              subTab === 'goals'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <PiggyBank className="w-3.5 h-3.5" />
            Huchas ({goals.length})
          </button>

          <button
            type="button"
            onClick={() => setSubTab('rules')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
              subTab === 'rules'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Reglas CSV ({activeImportRulesCount})
          </button>
        </div>

        <span className="text-[11px] text-slate-400 hidden sm:inline">
          Espacio: <strong className="text-slate-200">{workspaceName}</strong>
        </span>
      </div>

      {subTab === 'recurring' && (
        <div className="space-y-4">
          <div className="bg-slate-900/70 border border-slate-800 rounded-2xl px-4 py-3 text-xs text-slate-300">
            <strong className="text-emerald-400">Anti-duplicados activo:</strong>{' '}
            si añades un movimiento fijo manualmente o mediante regla fija y después subes el extracto bancario del mes (o al revés), el sistema los cruza por importe y mes para no contarlos dos veces.
          </div>
          <Recurring
            workspaceId={workspaceId}
            rules={recurringRules}
            categories={categories}
            onUpdated={onUpdated}
          />
        </div>
      )}

      {subTab === 'goals' && (
        <Goals
          workspaceId={workspaceId}
          goals={goals}
          totalAccumulatedSavings={totalAccumulatedSavings}
          onUpdated={onUpdated}
        />
      )}

      {subTab === 'rules' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-emerald-400" />
                Reglas automáticas de extractos (PC y móvil)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Se guardan en Supabase para clasificar automáticamente comercios, transferencias o Bizums repetidos en tus cargas mensuales.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
              <HelpToggle
                guideKeys={['planning_rules_and_initial', 'tx_types_refund_transfer']}
                buttonLabel="Guía de reglas"
                modalTitle="Guía de reglas automáticas"
                compact
              />
              <button
                type="button"
                onClick={() => {
                  setRuleError(null);
                  setShowNewRule((v) => !v);
                }}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-500 hover:bg-emerald-400 rounded-xl text-xs font-semibold text-slate-950 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Nueva regla
              </button>
            </div>
          </div>

          {showNewRule && (
            <form
              onSubmit={handleCreateRule}
              className="bg-slate-900 border border-emerald-500/40 rounded-2xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  Nueva regla automática
                </h3>
                <button
                  type="button"
                  onClick={() => setShowNewRule(false)}
                  className="p-1 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder="Si concepto contiene (ej. BIZUM ENVIADO)"
                  className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
                <input
                  type="text"
                  inputMode="decimal"
                  value={matchAmount}
                  onChange={(e) => setMatchAmount(e.target.value)}
                  placeholder="Importe exacto opcional (€)"
                  className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
                <select
                  value={sourceFilter}
                  onChange={(e) =>
                    setSourceFilter(e.target.value as '' | ImportRuleSourceFilter)
                  }
                  className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                >
                  <option value="">Cualquier banco</option>
                  <option value="imaginbank">Solo imaginBank</option>
                  <option value="trade_republic">Solo Trade Republic</option>
                  <option value="sabadell">Solo Banco Sabadell</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  value={txType}
                  onChange={(e) => {
                    setTxType(e.target.value as TransactionType);
                    setCategoryId('');
                  }}
                  className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                >
                  <option value="expense">Tipo: Gasto</option>
                  <option value="refund">Tipo: Reajuste</option>
                  <option value="income">Tipo: Ingreso</option>
                  <option value="investment">Tipo: Inversión</option>
                </select>

                <select
                  value={categoryId || availableCats[0]?.id || ''}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                >
                  {availableCats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>

                <input
                  type="text"
                  value={customDescription}
                  onChange={(e) => setCustomDescription(e.target.value)}
                  placeholder="Nombre limpio (ej. Clases pádel)"
                  className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isFixed}
                    onChange={(e) => setIsFixed(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500 cursor-pointer"
                  />
                  Marcar siempre como movimiento fijo
                </label>

                <button
                  type="submit"
                  disabled={savingRule}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs rounded-xl cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" />
                  {savingRule ? 'Guardando...' : 'Guardar regla'}
                </button>
              </div>

              {ruleError && (
                <p className="text-xs text-rose-400">{ruleError}</p>
              )}
            </form>
          )}

          {importRules.length === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-400">
              Aún no hay reglas automáticas guardadas. Puedes crearlas aquí o pulsando <strong>Regla auto</strong> al importar un extracto o editar un Bizum en <strong>Movimientos</strong>.
            </div>
          ) : (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl divide-y divide-slate-800 overflow-hidden">
              {importRules.map((rule) => {
                const cat = categories.find((c) => c.id === rule.category_id);
                return (
                  <div
                    key={rule.id}
                    className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-xs ${
                      !rule.is_active ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-emerald-300">
                          "{rule.pattern}"
                        </span>
                        {rule.match_amount !== null && (
                          <span className="text-[11px] px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-semibold">
                            = {formatEUR(Number(rule.match_amount))}
                          </span>
                        )}
                        {rule.source_filter && (
                          <span className="text-[11px] px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300">
                            {rule.source_filter === 'trade_republic'
                              ? 'Trade Republic'
                              : rule.source_filter === 'sabadell'
                              ? 'Banco Sabadell'
                              : 'imaginBank'}
                          </span>
                        )}
                        {rule.is_fixed && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-semibold">
                            Fijo
                          </span>
                        )}
                      </div>
                      <p className="text-slate-400">
                        → <strong className="text-white">{TX_TYPE_LABEL[rule.tx_type]}</strong>
                        {' · '}
                        <span className="text-slate-200">
                          {cat?.name ?? 'Categoría por defecto'}
                        </span>
                        {rule.custom_description && (
                          <>
                            {' · '}
                            <span className="text-emerald-300">
                              "{rule.custom_description}"
                            </span>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleToggleRule(rule)}
                        title={rule.is_active ? 'Pausar regla' : 'Activar regla'}
                        className={`p-1.5 rounded-lg cursor-pointer ${
                          rule.is_active
                            ? 'text-emerald-400 hover:bg-slate-800'
                            : 'text-slate-500 hover:bg-slate-800'
                        }`}
                      >
                        <Power className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteRule(rule.id)}
                        title="Eliminar regla"
                        className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-slate-800 rounded-lg cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
