import { useEffect, useMemo, useState } from 'react';
import {
  X,
  Download,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  AlertTriangle,
  Users,
} from 'lucide-react';
import type { SplitExpense, SplitGroupMember } from '../lib/types';
import {
  buildSettleUpExportRows,
  clearExportHistory,
  downloadSettleUpCsv,
  getExportHistory,
  getExportNameOverrides,
  markRowsAsExported,
  saveExportNameOverrides,
  type ExportHistory,
} from '../lib/settleUpExport';
import { formatEUR } from '../lib/format';

interface SettleUpExportModalProps {
  open: boolean;
  onClose: () => void;
  groupId: string;
  groupName: string;
  members: SplitGroupMember[];
  expenses: SplitExpense[];
  defaultMonthKey?: string;
}

type ExportScope = 'new' | 'month' | 'all';

function formatMonthKeyES(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const label = new Intl.DateTimeFormat('es-ES', {
    month: 'long',
    year: 'numeric',
  }).format(new Date(y, m - 1, 1));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function SettleUpExportModal({
  open,
  onClose,
  groupId,
  groupName,
  members,
  expenses,
  defaultMonthKey,
}: SettleUpExportModalProps) {
  const [scope, setScope] = useState<ExportScope>('new');
  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [includeCategories, setIncludeCategories] = useState(false);
  const [showAliasEditor, setShowAliasEditor] = useState(false);
  const [nameOverrides, setNameOverrides] = useState<Record<string, string>>({});
  const [showPreview, setShowPreview] = useState(false);
  const [uncheckedIds, setUncheckedIds] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<ExportHistory>({
    exportedIds: [],
    exportedFingerprints: [],
    lastExportAt: null,
  });
  const [downloadedCount, setDownloadedCount] = useState<number | null>(null);

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const e of expenses) {
      const m = e.expense_date.match(/^(\d{4}-\d{2})/);
      if (m) set.add(m[1]);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [expenses]);

  const allRows = useMemo(
    () =>
      buildSettleUpExportRows(
        expenses,
        members,
        includeCategories,
        nameOverrides
      ),
    [expenses, members, includeCategories, nameOverrides]
  );

  useEffect(() => {
    if (!open) return;
    const h = getExportHistory(groupId);
    setHistory(h);
    setNameOverrides(getExportNameOverrides(groupId));
    setDownloadedCount(null);
    setUncheckedIds(new Set());
    setShowPreview(false);
    setShowAliasEditor(false);
    setScope(h.exportedIds.length > 0 ? 'new' : 'all');

    if (defaultMonthKey && availableMonths.includes(defaultMonthKey)) {
      setSelectedMonth(defaultMonthKey);
    } else if (availableMonths.length > 0) {
      setSelectedMonth(availableMonths[0]);
    } else {
      setSelectedMonth('');
    }
  }, [open, groupId, defaultMonthKey, availableMonths]);

  const exportedIdSet = useMemo(
    () => new Set(history.exportedIds),
    [history.exportedIds]
  );
  const exportedFpSet = useMemo(
    () => new Set(history.exportedFingerprints),
    [history.exportedFingerprints]
  );

  const { candidateRows, skippedAlreadyExported, skippedInternalDupes } =
    useMemo(() => {
      let alreadyExported = 0;
      let internalDupes = 0;

      const list = allRows.filter((row) => {
        if (scope === 'month' && selectedMonth && row.monthKey !== selectedMonth) {
          return false;
        }
        if (row.isInternalDuplicate) {
          internalDupes++;
          return false;
        }
        if (
          scope === 'new' &&
          (exportedIdSet.has(row.expenseId) || exportedFpSet.has(row.fingerprint))
        ) {
          alreadyExported++;
          return false;
        }
        return true;
      });

      return {
        candidateRows: list,
        skippedAlreadyExported: alreadyExported,
        skippedInternalDupes: internalDupes,
      };
    }, [allRows, scope, selectedMonth, exportedIdSet, exportedFpSet]);

  const finalRows = useMemo(
    () => candidateRows.filter((r) => !uncheckedIds.has(r.expenseId)),
    [candidateRows, uncheckedIds]
  );

  const totalVolume = useMemo(
    () =>
      finalRows
        .filter((r) => r.type === 'expense')
        .reduce((acc, r) => acc + r.amount, 0),
    [finalRows]
  );

  const resolvedNamesSummary = useMemo(
    () =>
      members
        .map((m) => nameOverrides[m.id]?.trim() || m.display_name.trim())
        .join(', '),
    [members, nameOverrides]
  );

  if (!open) return null;

  function handleAliasChange(memberId: string, value: string) {
    setNameOverrides((prev) => {
      const next = { ...prev, [memberId]: value };
      saveExportNameOverrides(groupId, next);
      return next;
    });
  }

  function handleResetAliases() {
    setNameOverrides({});
    saveExportNameOverrides(groupId, {});
  }

  function toggleRow(expenseId: string) {
    setUncheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(expenseId)) next.delete(expenseId);
      else next.add(expenseId);
      return next;
    });
  }

  function handleExport() {
    if (finalRows.length === 0) return;

    const suffix =
      scope === 'month' && selectedMonth
        ? `_${selectedMonth}`
        : scope === 'new'
        ? `_nuevos_${new Date().toISOString().slice(0, 10)}`
        : '';

    downloadSettleUpCsv(finalRows, `${groupName}${suffix}`);
    const updated = markRowsAsExported(groupId, finalRows);
    setHistory(updated);
    setDownloadedCount(finalRows.length);
  }

  function handleResetHistory() {
    const ok = window.confirm(
      '¿Reiniciar el registro de movimientos ya exportados de este grupo? La próxima vez que elijas "Solo nuevos" volverán a aparecer todos.'
    );
    if (!ok) return;
    setHistory(clearExportHistory(groupId));
    setDownloadedCount(null);
  }

  const hasCustomAliases = Object.values(nameOverrides).some((v) => v.trim());

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-4">
      <div className="w-full sm:max-w-xl bg-slate-900 border border-slate-800 rounded-t-3xl sm:rounded-2xl max-h-[92vh] overflow-y-auto shadow-2xl">
        <div className="sticky top-0 bg-slate-900/95 backdrop-blur-xs flex items-center justify-between px-5 py-4 border-b border-slate-800 z-10">
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Download className="w-4 h-4 text-emerald-400" />
            Exportar CSV (formato Settle Up)
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {downloadedCount !== null ? (
            <div className="space-y-4 text-center py-4">
              <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
              <div>
                <p className="text-base font-bold text-white">
                  CSV descargado correctamente
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  Se han exportado{' '}
                  <strong className="text-emerald-400">{downloadedCount}</strong>{' '}
                  movimiento(s) en formato <strong>Settle Up (UTF-16 LE)</strong>.
                </p>
                <p className="text-[11px] text-slate-500 mt-2">
                  Quedan marcados como exportados para evitar duplicados la próxima vez.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm rounded-xl cursor-pointer"
              >
                Listo
              </button>
            </div>
          ) : (
            <>
              {/* Selector de modo */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-300">
                  Qué movimientos quieres incluir
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'new', label: 'Solo nuevos' },
                      { id: 'month', label: 'Un mes' },
                      { id: 'all', label: 'Todo' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setScope(opt.id);
                        setUncheckedIds(new Set());
                      }}
                      className={`py-2 px-3 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                        scope === opt.id
                          ? 'bg-emerald-500/15 border-emerald-500 text-emerald-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {scope === 'month' && availableMonths.length > 0 && (
                  <select
                    value={selectedMonth}
                    onChange={(e) => {
                      setSelectedMonth(e.target.value);
                      setUncheckedIds(new Set());
                    }}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs font-semibold text-white focus:outline-none focus:border-emerald-500"
                  >
                    {availableMonths.map((mk) => (
                      <option key={mk} value={mk}>
                        {formatMonthKeyES(mk)}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Resumen */}
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-slate-400 block">A exportar</span>
                  <span className="text-base font-bold text-white">
                    {finalRows.length} mov.
                  </span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-slate-400 block">Importe gastos</span>
                  <span className="text-base font-bold text-emerald-400">
                    {formatEUR(totalVolume)}
                  </span>
                </div>
              </div>

              {/* Avisos de control de duplicados */}
              {(skippedAlreadyExported > 0 || skippedInternalDupes > 0) && (
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-[11px] text-slate-300 space-y-1">
                  {skippedAlreadyExported > 0 && (
                    <p>
                      <strong className="text-emerald-400">
                        {skippedAlreadyExported}
                      </strong>{' '}
                      movimiento(s) ya exportado(s) anteriormente han sido omitidos.
                    </p>
                  )}
                  {skippedInternalDupes > 0 && (
                    <p className="flex items-center gap-1.5 text-amber-300">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      {skippedInternalDupes} duplicado(s) exacto(s) (misma fecha, hora, importe y concepto) filtrado(s).
                    </p>
                  )}
                </div>
              )}

              {/* Alias de nombres en el CSV */}
              {members.length > 0 && (
                <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowAliasEditor((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-slate-200 hover:bg-slate-900/70 transition cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Users className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      <span className="truncate">
                        Nombres en el CSV:{' '}
                        <strong className="text-sky-300">
                          {resolvedNamesSummary}
                        </strong>
                      </span>
                    </span>
                    {showAliasEditor ? (
                      <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                  </button>

                  {showAliasEditor && (
                    <div className="border-t border-slate-800 p-3.5 space-y-2.5">
                      <p className="text-[11px] text-slate-400">
                        Se guarda automáticamente para este grupo. Déjalo vacío para usar el nombre del grupo tal cual.
                      </p>
                      {members.map((m) => (
                        <div
                          key={m.id}
                          className="flex items-center justify-between gap-3"
                        >
                          <span className="text-xs text-slate-300 truncate">
                            Grupo: <strong>{m.display_name}</strong>
                          </span>
                          <input
                            type="text"
                            value={nameOverrides[m.id] ?? ''}
                            onChange={(e) =>
                              handleAliasChange(m.id, e.target.value)
                            }
                            placeholder={m.display_name}
                            className="w-40 bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-500"
                          />
                        </div>
                      ))}
                      {hasCustomAliases && (
                        <button
                          type="button"
                          onClick={handleResetAliases}
                          className="text-[11px] text-slate-400 hover:text-amber-300 inline-flex items-center gap-1 cursor-pointer pt-1"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Usar los nombres originales del grupo
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Opción de categorías */}
              <label className="flex items-start justify-between gap-3 p-3.5 bg-slate-950 border border-slate-800 rounded-xl cursor-pointer">
                <div>
                  <p className="text-xs font-semibold text-white">
                    Incluir categorías de Finanzas en la columna Category
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Déjalo desmarcado para imitar exactamente a Settle Up (columna vacía) si su app clasifica sola por concepto.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={includeCategories}
                  onChange={(e) => setIncludeCategories(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500 mt-0.5 cursor-pointer shrink-0"
                />
              </label>

              {/* Vista previa desplegable */}
              {candidateRows.length > 0 && (
                <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowPreview((v) => !v)}
                    className="w-full flex items-center justify-between px-4 py-3 text-xs font-semibold text-slate-200 hover:bg-slate-900/70 transition cursor-pointer"
                  >
                    <span>
                      Revisar filas antes de descargar ({finalRows.length} seleccionadas)
                    </span>
                    {showPreview ? (
                      <ChevronUp className="w-4 h-4 text-slate-400" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    )}
                  </button>

                  {showPreview && (
                    <div className="border-t border-slate-800 p-3 max-h-60 overflow-y-auto space-y-1.5">
                      {candidateRows.map((r) => {
                        const checked = !uncheckedIds.has(r.expenseId);
                        return (
                          <label
                            key={r.expenseId}
                            className={`flex items-center justify-between gap-2 p-2 rounded-xl border text-xs cursor-pointer ${
                              checked
                                ? 'bg-slate-900 border-slate-800'
                                : 'bg-slate-950 border-slate-900 opacity-45'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleRow(r.expenseId)}
                                className="w-4 h-4 accent-emerald-500 shrink-0"
                              />
                              <div className="min-w-0">
                                <p className="text-white font-medium truncate">
                                  {r.purpose || '(Sin concepto)'}
                                </p>
                                <p className="text-[10px] text-slate-400 truncate">
                                  {r.dateTime} · {r.paidByName} → {r.forWhom}
                                </p>
                              </div>
                            </div>
                            <span
                              className={`font-semibold shrink-0 ${
                                r.type === 'transfer'
                                  ? 'text-sky-400'
                                  : 'text-orange-300'
                              }`}
                            >
                              {formatEUR(r.amount)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Botón descargar */}
              <button
                type="button"
                disabled={finalRows.length === 0}
                onClick={handleExport}
                className="w-full py-3 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-sm rounded-xl transition cursor-pointer flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                {finalRows.length === 0
                  ? 'No hay movimientos nuevos para exportar'
                  : `Descargar CSV (${finalRows.length} movimientos)`}
              </button>

              {/* Reset historial */}
              {history.exportedIds.length > 0 && (
                <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
                  <span>
                    Última exportación:{' '}
                    {history.lastExportAt
                      ? new Date(history.lastExportAt).toLocaleString('es-ES')
                      : '—'}
                  </span>
                  <button
                    type="button"
                    onClick={handleResetHistory}
                    className="inline-flex items-center gap-1 text-slate-400 hover:text-amber-300 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reiniciar historial
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}