import { useEffect, useMemo, useState } from 'react';
import {
  X,
  Upload,
  CheckCircle2,
  AlertCircle,
  Users,
  Search,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  DEFAULT_EXPENSE_CATEGORY_NAMES,
  type SplitGroupMember,
  type Transaction,
} from '../lib/types';
import {
  findBankCandidatesForSplit,
  parseSettleUpFile,
  type ParsedSettleUpRow,
} from '../lib/splitUtils';
import { formatEUR } from '../lib/format';
import { HelpToggle } from './HelpToggle';

interface EditableImportRow extends ParsedSettleUpRow {
  rowKey: number;
  selected: boolean;
  alreadyImported: boolean;
}

interface SettleUpImportModalProps {
  open: boolean;
  onClose: () => void;
  groupId: string;
  members: SplitGroupMember[];
  myMemberId?: string | null;
  targetWorkspaceId?: string | null;
  mySyncEnabled: boolean;
  defaultSyncSinceDate?: string;
  existingExternalRefs?: Set<string>;
  onImported: () => void;
}

function rescaleShares(
  shares: { name: string; amount: number }[],
  newTotal: number
): { name: string; amount: number }[] {
  const newTotalCents = Math.round(newTotal * 100);
  const oldSum = shares.reduce((acc, s) => acc + s.amount, 0);
  if (shares.length === 0 || newTotalCents <= 0) return shares;

  const rawCents = shares.map((s) =>
    oldSum > 0
      ? Math.floor((s.amount / oldSum) * newTotalCents)
      : Math.floor(newTotalCents / shares.length)
  );
  let remainder = newTotalCents - rawCents.reduce((a, b) => a + b, 0);

  return shares.map((s, idx) => {
    const cents = rawCents[idx] + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    return { name: s.name, amount: Number((cents / 100).toFixed(2)) };
  });
}

export function SettleUpImportModal({
  open,
  onClose,
  groupId,
  members,
  myMemberId = null,
  targetWorkspaceId = null,
  mySyncEnabled,
  defaultSyncSinceDate = '',
  existingExternalRefs,
  onImported,
}: SettleUpImportModalProps) {
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<EditableImportRow[]>([]);
  const [detectedNames, setDetectedNames] = useState<string[]>([]);
  const [nameMapping, setNameMapping] = useState<Record<string, string>>({});
  const [syncToFinances, setSyncToFinances] = useState(true);
  const [syncSinceDate, setSyncSinceDate] = useState(defaultSyncSinceDate);
  const [wsBankTxs, setWsBankTxs] = useState<Transaction[]>([]);
  const [removeMatchedBankDuplicates, setRemoveMatchedBankDuplicates] =
    useState(true);

  const [showEditor, setShowEditor] = useState(false);
  const [editorFilter, setEditorFilter] = useState<'new' | 'review' | 'all'>('new');
  const [rowSearch, setRowSearch] = useState('');

  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    inserted: number;
    skipped: number;
    bankRemoved: number;
  } | null>(null);

  useEffect(() => {
    if (!open || !mySyncEnabled || !targetWorkspaceId) return;
    let active = true;
    supabase
      .from('transactions')
      .select('*')
      .eq('workspace_id', targetWorkspaceId)
      .is('split_expense_id', null)
      .order('transaction_date', { ascending: false })
      .limit(300)
      .then(({ data }) => {
        if (active && Array.isArray(data)) {
          setWsBankTxs(data as Transaction[]);
        }
      });

    return () => {
      active = false;
    };
  }, [open, mySyncEnabled, targetWorkspaceId]);

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);

  const alreadyImportedCount = useMemo(
    () => rows.filter((r) => r.alreadyImported).length,
    [rows]
  );

  const newRowsCount = useMemo(
    () => rows.filter((r) => !r.alreadyImported).length,
    [rows]
  );

  const reviewCount = useMemo(
    () => rows.filter((r) => r.selected && r.needsReview).length,
    [rows]
  );

  const autoClassifiedCount = useMemo(
    () =>
      rows.filter(
        (r) =>
          !r.alreadyImported &&
          r.type === 'expense' &&
          !r.needsReview &&
          r.categoryName !== 'Otros gastos'
      ).length,
    [rows]
  );

  const syncEligibleCount = useMemo(() => {
    if (!mySyncEnabled || !syncToFinances) return 0;
    return selectedRows.filter(
      (r) => !syncSinceDate || r.dateISO >= syncSinceDate
    ).length;
  }, [mySyncEnabled, syncToFinances, selectedRows, syncSinceDate]);

  const bankDuplicateMatches = useMemo(() => {
    if (!mySyncEnabled || !targetWorkspaceId || !syncToFinances || !myMemberId) {
      return [] as { rowKey: number; desc: string; amount: number; tx: Transaction }[];
    }
    if (wsBankTxs.length === 0) {
      return [] as { rowKey: number; desc: string; amount: number; tx: Transaction }[];
    }

    const usedTxIds = new Set<string>();
    const matches: { rowKey: number; desc: string; amount: number; tx: Transaction }[] =
      [];

    for (const r of selectedRows) {
      if (r.alreadyImported || r.type !== 'expense') continue;
      if (syncSinceDate && r.dateISO < syncSinceDate) continue;
      if (nameMapping[r.whoPaid] !== myMemberId) continue;

      const available = wsBankTxs.filter((tx) => !usedTxIds.has(tx.id));
      const cands = findBankCandidatesForSplit({
        modeType: 'expense',
        amount: r.totalAmount,
        referenceDateISO: r.dateISO,
        direction: 'outbound',
        conceptHint: r.description,
        transactions: available,
      }).filter((c) => c.isExactAmount);

      if (cands.length > 0) {
        usedTxIds.add(cands[0].tx.id);
        matches.push({
          rowKey: r.rowKey,
          desc: r.description || r.categoryName,
          amount: r.totalAmount,
          tx: cands[0].tx,
        });
      }
    }

    return matches;
  }, [
    mySyncEnabled,
    targetWorkspaceId,
    syncToFinances,
    myMemberId,
    wsBankTxs,
    selectedRows,
    syncSinceDate,
    nameMapping,
  ]);

  const bankMatchByRowKey = useMemo(
    () => new Map(bankDuplicateMatches.map((m) => [m.rowKey, m.tx])),
    [bankDuplicateMatches]
  );

  const filteredEditorRows = useMemo(() => {
    const q = rowSearch.trim().toLowerCase();
    return rows.filter((r) => {
      if (editorFilter === 'new' && r.alreadyImported) return false;
      if (editorFilter === 'review' && (!r.selected || !r.needsReview)) return false;
      if (!q) return true;
      return `${r.description} ${r.categoryName} ${r.whoPaid} ${r.dateISO}`
        .toLowerCase()
        .includes(q);
    });
  }, [rows, rowSearch, editorFilter]);

  if (!open) return null;

  function resetAll() {
    setFileName('');
    setRows([]);
    setDetectedNames([]);
    setNameMapping({});
    setSyncToFinances(true);
    setSyncSinceDate(defaultSyncSinceDate);
    setRemoveMatchedBankDuplicates(true);
    setShowEditor(false);
    setEditorFilter('new');
    setRowSearch('');
    setError(null);
    setResult(null);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setResult(null);

    try {
      const parsed = await parseSettleUpFile(file);
      setFileName(file.name);
      const alreadySet = existingExternalRefs ?? new Set<string>();
      const mappedRows = parsed.rows.map((r, idx) => {
        const alreadyImported = Boolean(
          r.externalRef && alreadySet.has(r.externalRef)
        );
        return {
          ...r,
          rowKey: idx,
          alreadyImported,
          selected: !alreadyImported,
        };
      });
      setRows(mappedRows);
      const pendingReviews = mappedRows.some(
        (r) => !r.alreadyImported && r.needsReview
      );
      setShowEditor(pendingReviews);
      setEditorFilter(
        pendingReviews
          ? 'review'
          : mappedRows.some((r) => !r.alreadyImported)
            ? 'new'
            : 'all'
      );
      setDetectedNames(parsed.detectedNames);
      setSyncSinceDate(defaultSyncSinceDate);
      setRemoveMatchedBankDuplicates(true);

      const initialMap: Record<string, string> = {};
      for (const csvName of parsed.detectedNames) {
        const lower = csvName.toLowerCase();
        const match = members.find(
          (m) =>
            m.display_name.toLowerCase() === lower ||
            m.display_name.toLowerCase().startsWith(lower) ||
            lower.startsWith(m.display_name.toLowerCase())
        );
        initialMap[csvName] = match ? match.id : '__create_guest__';
      }
      setNameMapping(initialMap);
      setSyncToFinances(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error leyendo el CSV.');
    }
  }

  function updateRow(
    rowKey: number,
    patch: Partial<
      Pick<
        EditableImportRow,
        'selected' | 'description' | 'categoryName' | 'dateISO' | 'needsReview'
      >
    >
  ) {
    setRows((prev) =>
      prev.map((r) => (r.rowKey === rowKey ? { ...r, ...patch } : r))
    );
  }

  function updateRowAmount(rowKey: number, raw: string) {
    const parsed = parseFloat(raw.replace(',', '.'));
    if (isNaN(parsed) || parsed <= 0) return;
    const rounded = Number(parsed.toFixed(2));
    setRows((prev) =>
      prev.map((r) =>
        r.rowKey === rowKey
          ? {
              ...r,
              totalAmount: rounded,
              shares: rescaleShares(r.shares, rounded),
            }
          : r
      )
    );
  }

  function toggleAllVisible(checked: boolean) {
    const visibleKeys = new Set(filteredEditorRows.map((r) => r.rowKey));
    setRows((prev) =>
      prev.map((r) => (visibleKeys.has(r.rowKey) ? { ...r, selected: checked } : r))
    );
  }

  async function handleImport() {
    if (selectedRows.length === 0) {
      setError('Selecciona al menos un movimiento para importar.');
      return;
    }
    setImporting(true);
    setError(null);

    try {
      const resolvedIds: Record<string, string> = { ...nameMapping };

      // 1. Crea como invitados los nombres que no existan aún en el grupo
      for (const csvName of detectedNames) {
        if (resolvedIds[csvName] === '__create_guest__' || !resolvedIds[csvName]) {
          const { data: newId, error: memErr } = await supabase.rpc(
            'add_split_group_member',
            {
              p_group_id: groupId,
              p_display_name: csvName,
              p_email: null,
            }
          );
          if (memErr || !newId) {
            throw new Error(
              `No se pudo crear el miembro "${csvName}": ${memErr?.message ?? ''}`
            );
          }
          resolvedIds[csvName] = newId as string;
        }
      }

      // 2. Identificador único de esta carga (para poder revertirla en 1 clic)
      const batchId =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `batch-${Date.now()}`;

      const payloadItems = selectedRows.map((r) => ({
        paid_by_member_id: resolvedIds[r.whoPaid],
        type: r.type,
        total_amount: r.totalAmount,
        expense_date: r.dateISO,
        description: r.description,
        category_name: r.categoryName,
        payment_method: r.type === 'settlement' ? 'Bizum' : 'Tarjeta',
        external_ref: r.externalRef,
        shares: r.shares.map((s) => ({
          member_id: resolvedIds[s.name],
          share_amount: s.amount,
        })),
      }));

      const shouldSyncAny = mySyncEnabled && syncToFinances;
      const itemsToSync = shouldSyncAny
        ? payloadItems.filter(
            (item) => !syncSinceDate || item.expense_date >= syncSinceDate
          )
        : [];
      const itemsNoSync = shouldSyncAny
        ? payloadItems.filter(
            (item) => Boolean(syncSinceDate) && item.expense_date < syncSinceDate
          )
        : payloadItems;

      let totalInserted = 0;
      let totalSkipped = 0;
      const chunkSize = 100;

      const sendChunks = async (
        items: typeof payloadItems,
        syncFlag: boolean
      ) => {
        for (let i = 0; i < items.length; i += chunkSize) {
          const chunk = items.slice(i, i + chunkSize);
          const { data, error: rpcErr } = await supabase.rpc(
            'import_split_expenses_batch',
            {
              p_group_id: groupId,
              p_items: chunk,
              p_sync_to_finances: syncFlag,
              p_batch_id: batchId,
              p_filename: fileName || 'SettleUp.csv',
            }
          );

          if (rpcErr) throw new Error(rpcErr.message);
          const res = data as { inserted?: number; skipped?: number } | null;
          totalInserted += res?.inserted ?? 0;
          totalSkipped += res?.skipped ?? 0;
        }
      };

      await sendChunks(itemsNoSync, false);
      await sendChunks(itemsToSync, true);

      let bankRemoved = 0;
      if (removeMatchedBankDuplicates && bankDuplicateMatches.length > 0) {
        const txIds = bankDuplicateMatches.map((m) => m.tx.id);
        const { error: delErr } = await supabase
          .from('transactions')
          .delete()
          .in('id', txIds);
        if (!delErr) {
          bankRemoved = txIds.length;
        }
      }

      setResult({
        inserted: totalInserted,
        skipped: totalSkipped + rows.filter((r) => !r.selected && r.alreadyImported).length,
        bankRemoved,
      });
      onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error durante la importación.');
    } finally {
      setImporting(false);
    }
  }

  const totalVolume = selectedRows
    .filter((r) => r.type === 'expense')
    .reduce((acc, r) => acc + r.totalAmount, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-4">
      <div className="w-full sm:max-w-2xl bg-slate-900 border border-slate-800 rounded-t-3xl sm:rounded-2xl max-h-[92vh] overflow-y-auto shadow-2xl">
        <div className="sticky top-0 bg-slate-900/95 backdrop-blur-xs flex items-center justify-between px-5 py-4 border-b border-slate-800 z-10">
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Upload className="w-4 h-4 text-emerald-400" />
            Importar CSV de Settle Up
          </h2>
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

        <div className="p-5 space-y-4">
          {result ? (
            <div className="space-y-4 text-center py-4">
              <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
              <div>
                <p className="text-base font-bold text-white">
                  Importación completada
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  <strong className="text-emerald-400">{result.inserted}</strong>{' '}
                  movimientos importados ·{' '}
                  <strong className="text-slate-200">{result.skipped}</strong>{' '}
                  ya existentes omitidos
                  {result.bankRemoved > 0 && (
                    <>
                      {' · '}
                      <strong className="text-sky-300">{result.bankRemoved}</strong>{' '}
                      duplicado(s) del banco conciliado(s)
                    </>
                  )}
                  .
                </p>
                <p className="text-[11px] text-slate-500 mt-2">
                  Si necesitas deshacer esta carga, podrás revertirla en 1 clic desde{' '}
                  <strong className="text-slate-300">Grupo y Sync → Cargas CSV</strong>.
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
              <div className="bg-slate-950 border border-dashed border-slate-700 rounded-2xl p-5 text-center space-y-2">
                <p className="text-xs text-slate-300">
                  {fileName
                    ? `Archivo cargado: ${fileName}`
                    : 'Selecciona el archivo .csv exportado desde Settle Up.'}
                </p>
                <label className="inline-flex items-center gap-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white rounded-xl cursor-pointer transition">
                  <Upload className="w-4 h-4 text-emerald-400" />
                  {fileName ? 'Cambiar archivo CSV' : 'Elegir archivo CSV'}
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
              </div>

              {rows.length > 0 && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                      <span className="text-slate-400 block">Nuevos a subir</span>
                      <span className="text-base font-bold text-white">
                        {selectedRows.length} / {newRowsCount}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                      <span className="text-slate-400 block">Ya en el grupo</span>
                      <span className="text-base font-bold text-slate-300">
                        {alreadyImportedCount}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                      <span className="text-slate-400 block">Autoclasificados</span>
                      <span className="text-base font-bold text-emerald-400">
                        {autoClassifiedCount}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowEditor(true);
                        setEditorFilter(
                          reviewCount > 0
                            ? 'review'
                            : newRowsCount > 0
                              ? 'new'
                              : 'all'
                        );
                      }}
                      className={`text-left border rounded-xl p-3 transition cursor-pointer ${
                        reviewCount > 0
                          ? 'bg-amber-500/10 border-amber-500/40 hover:bg-amber-500/15'
                          : 'bg-slate-950 border-slate-800'
                      }`}
                    >
                      <span className="text-slate-400 block">Por revisar</span>
                      <span
                        className={`text-base font-bold flex items-center gap-1 ${
                          reviewCount > 0 ? 'text-amber-300' : 'text-emerald-400'
                        }`}
                      >
                        {reviewCount > 0 && <AlertTriangle className="w-4 h-4" />}
                        {reviewCount}
                      </span>
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400 -mt-1.5">
                    Gastos nuevos seleccionados:{' '}
                    <strong className="text-white">{formatEUR(totalVolume)}</strong>
                    {alreadyImportedCount > 0 && (
                      <span className="text-slate-400">
                        {' '}
                        · {alreadyImportedCount} filas del CSV ya estaban en el grupo y se omitirán automáticamente.
                      </span>
                    )}
                    {reviewCount > 0 && (
                      <span className="text-amber-300">
                        {' '}
                        · Los {reviewCount} movimientos sin coincidencia automática están marcados abajo para asignarles categoría.
                      </span>
                    )}
                  </p>

                  {/* Emparejamiento de personas */}
                  <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Users className="w-4 h-4 text-sky-400" />
                      Empareja los nombres del CSV con este grupo
                    </div>
                    {detectedNames.map((csvName) => (
                      <div
                        key={csvName}
                        className="flex items-center justify-between gap-3"
                      >
                        <span className="text-xs font-medium text-slate-200 truncate">
                          CSV: <strong>{csvName}</strong>
                        </span>
                        <select
                          value={nameMapping[csvName] ?? '__create_guest__'}
                          onChange={(e) =>
                            setNameMapping((prev) => ({
                              ...prev,
                              [csvName]: e.target.value,
                            }))
                          }
                          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-500"
                        >
                          {members.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.display_name}
                              {m.user_id ? ' (Cuenta real)' : ' (Invitado)'}
                            </option>
                          ))}
                          <option value="__create_guest__">
                            + Crear "{csvName}" como invitado
                          </option>
                        </select>
                      </div>
                    ))}
                  </div>

                  {/* Vista previa y editor fila a fila antes de subir */}
                  <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowEditor((v) => !v)}
                      className="w-full flex items-center justify-between px-4 py-3 text-xs font-semibold text-slate-200 hover:bg-slate-900/70 transition cursor-pointer"
                    >
                      <span>
                        Revisar o editar filas antes de importar ({selectedRows.length} activas)
                      </span>
                      {showEditor ? (
                        <ChevronUp className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      )}
                    </button>

                    {showEditor && (
                      <div className="border-t border-slate-800 p-3 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setEditorFilter('new')}
                              className={`px-2.5 py-1 rounded-lg font-semibold border cursor-pointer ${
                                editorFilter === 'new'
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                              }`}
                            >
                              Nuevos ({newRowsCount})
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditorFilter('review')}
                              className={`px-2.5 py-1 rounded-lg font-semibold border cursor-pointer ${
                                editorFilter === 'review'
                                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                              }`}
                            >
                              Por revisar ({reviewCount})
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditorFilter('all')}
                              className={`px-2.5 py-1 rounded-lg font-semibold border cursor-pointer ${
                                editorFilter === 'all'
                                  ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                              }`}
                            >
                              Todos ({rows.length})
                            </button>
                          </div>

                          <div className="relative flex-1 min-w-[160px]">
                            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={rowSearch}
                              onChange={(e) => setRowSearch(e.target.value)}
                              placeholder="Filtrar por concepto, fecha o persona..."
                              className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-500"
                            />
                          </div>
                          <div className="flex items-center gap-1.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => toggleAllVisible(true)}
                              className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg cursor-pointer"
                            >
                              Marcar visibles
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleAllVisible(false)}
                              className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-400 rounded-lg cursor-pointer"
                            >
                              Desmarcar
                            </button>
                          </div>
                        </div>

                        <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                          {filteredEditorRows.length === 0 ? (
                            <p className="text-center text-xs text-slate-400 py-4">
                              No hay movimientos pendientes en esta vista.
                            </p>
                          ) : (
                            filteredEditorRows.map((r) => {
                              const bankMatch = bankMatchByRowKey.get(r.rowKey);
                              return (
                                <div
                                  key={r.rowKey}
                                  className={`p-2 rounded-xl border text-xs space-y-1 ${
                                    r.selected
                                      ? r.needsReview
                                        ? 'bg-slate-900 border-amber-500/40'
                                        : 'bg-slate-900 border-slate-800'
                                      : 'bg-slate-950 border-slate-900 opacity-50'
                                  }`}
                                >
                                  <div className="grid grid-cols-12 items-center gap-1.5">
                                    <input
                                      type="checkbox"
                                      checked={r.selected}
                                      onChange={(e) =>
                                        updateRow(r.rowKey, { selected: e.target.checked })
                                      }
                                      className="col-span-1 w-4 h-4 accent-emerald-500 cursor-pointer"
                                    />
                                    <input
                                      type="date"
                                      value={r.dateISO}
                                      onChange={(e) =>
                                        updateRow(r.rowKey, { dateISO: e.target.value })
                                      }
                                      className="col-span-3 bg-slate-950 border border-slate-800 rounded-lg px-1.5 py-1 text-[11px] text-slate-300"
                                    />
                                    <input
                                      type="text"
                                      value={r.description}
                                      onChange={(e) =>
                                        updateRow(r.rowKey, { description: e.target.value })
                                      }
                                      placeholder="Concepto"
                                      className="col-span-3 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-[11px] text-white"
                                    />
                                    <select
                                      value={r.categoryName}
                                      onChange={(e) =>
                                        updateRow(r.rowKey, {
                                          categoryName: e.target.value,
                                          needsReview: e.target.value === 'Otros gastos',
                                        })
                                      }
                                      className={`col-span-3 bg-slate-950 border rounded-lg px-1.5 py-1 text-[11px] ${
                                        r.needsReview
                                          ? 'border-amber-500/50 text-amber-200'
                                          : 'border-slate-800 text-slate-200'
                                      }`}
                                    >
                                      {!DEFAULT_EXPENSE_CATEGORY_NAMES.includes(
                                        r.categoryName as (typeof DEFAULT_EXPENSE_CATEGORY_NAMES)[number]
                                      ) && (
                                        <option value={r.categoryName}>
                                          {r.categoryName}
                                        </option>
                                      )}
                                      {DEFAULT_EXPENSE_CATEGORY_NAMES.map((cat) => (
                                        <option key={cat} value={cat}>
                                          {cat}
                                        </option>
                                      ))}
                                    </select>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0.01"
                                      defaultValue={r.totalAmount}
                                      onBlur={(e) =>
                                        updateRowAmount(r.rowKey, e.target.value)
                                      }
                                      className="col-span-2 bg-slate-950 border border-slate-800 rounded-lg px-1.5 py-1 text-[11px] text-right font-semibold text-orange-300"
                                    />
                                  </div>
                                  {(r.alreadyImported || bankMatch) && (
                                    <div className="flex flex-wrap items-center gap-1.5 pl-6 text-[10px]">
                                      {r.alreadyImported && (
                                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                                          Ya en grupo (se omitirá)
                                        </span>
                                      )}
                                      {bankMatch && (
                                        <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300">
                                          En tu banco: {bankMatch.description} ({bankMatch.transaction_date})
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Sincronización automática con Finanzas desde fecha de corte */}
                  <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-xl space-y-2.5">
                    <label className="flex items-start justify-between gap-3 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-white">
                          Sincronizar tu parte con tus Finanzas automáticamente
                        </p>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          {mySyncEnabled
                            ? `Activado por defecto. Se copiarán a tu cuenta conectada ${syncEligibleCount} de ${selectedRows.length} movimientos seleccionados.`
                            : 'Activa primero tu sincronización en el grupo si quieres que pasen a tus finanzas.'}
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        disabled={!mySyncEnabled}
                        checked={mySyncEnabled && syncToFinances}
                        onChange={(e) => setSyncToFinances(e.target.checked)}
                        className="w-4 h-4 accent-emerald-500 mt-0.5 cursor-pointer shrink-0"
                      />
                    </label>

                    {mySyncEnabled && syncToFinances && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-[11px]">
                        <div className="flex items-center gap-2">
                          <span className="text-slate-400">
                            Solo sincronizar desde fecha (vacío = todos):
                          </span>
                          <HelpToggle
                            guideKeys={['settleup_sync_and_bank_match', 'csv_settleup_reupload']}
                            buttonLabel="Guía"
                            modalTitle="Importar CSV de Settle Up"
                            compact
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="date"
                            value={syncSinceDate}
                            onChange={(e) => setSyncSinceDate(e.target.value)}
                            className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-emerald-500"
                          />
                          {syncSinceDate && (
                            <button
                              type="button"
                              onClick={() => setSyncSinceDate('')}
                              className="text-slate-400 hover:text-white underline cursor-pointer"
                            >
                              Sincronizar todo
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {bankDuplicateMatches.length > 0 && (
                    <div className="p-3.5 bg-sky-500/10 border border-sky-500/30 rounded-xl space-y-2">
                      <label className="flex items-start justify-between gap-3 cursor-pointer">
                        <div>
                          <p className="text-xs font-semibold text-sky-200">
                            Conciliar y quitar {bankDuplicateMatches.length}{' '}
                            cargo(s) duplicado(s) de tu banco
                          </p>
                          <p className="text-[11px] text-sky-300/85 mt-0.5">
                            Ya están en tus Movimientos bancarios y se reemplazarán por tu parte exacta del grupo:
                          </p>
                          <ul className="mt-1 space-y-0.5 text-[11px] text-slate-300">
                            {bankDuplicateMatches.slice(0, 4).map((m) => (
                              <li key={m.rowKey}>
                                • {m.desc} ({formatEUR(m.amount)}) ↔{' '}
                                <strong>{m.tx.description}</strong> ({m.tx.transaction_date})
                              </li>
                            ))}
                            {bankDuplicateMatches.length > 4 && (
                              <li>
                                • Y {bankDuplicateMatches.length - 4} más...
                              </li>
                            )}
                          </ul>
                        </div>
                        <input
                          type="checkbox"
                          checked={removeMatchedBankDuplicates}
                          onChange={(e) =>
                            setRemoveMatchedBankDuplicates(e.target.checked)
                          }
                          className="w-4 h-4 accent-sky-400 mt-0.5 cursor-pointer shrink-0"
                        />
                      </label>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={importing || selectedRows.length === 0}
                    onClick={handleImport}
                    className="w-full py-3 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-sm rounded-xl transition cursor-pointer"
                  >
                    {importing
                      ? 'Importando movimientos...'
                      : selectedRows.length === 0
                        ? 'Todos los movimientos de este CSV ya están en el grupo'
                        : `Importar ${selectedRows.length} movimientos nuevos`}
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
    </div>
  );
}