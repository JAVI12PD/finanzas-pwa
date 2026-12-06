import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  LayoutDashboard,
  List,
  PiggyBank,
  Settings as SettingsIcon,
  Plus,
  Users,
  User,
  Loader2,
  Wallet,
  ChevronDown,
  Upload,
  FileSpreadsheet,
  Download,
} from 'lucide-react';
import { fetchAllPaginated, fetchUserSplitContext, supabase } from './lib/supabase';
import type {
  Category,
  ImportRule,
  Profile as ProfileType,
  RecurringRule,
  SavingsGoal,
  SplitMatchContext,
  Transaction,
  Workspace,
} from './lib/types';
import { isTransactionNeedsReview } from './lib/importRules';
import { Auth, PasswordRecoveryScreen } from './components/Auth';
import { TransactionModal } from './components/TransactionModal';
import { BankImportModal } from './components/BankImportModal';
import { Dashboard, type TransactionNavigationFilters } from './pages/Dashboard';
import { Transactions } from './pages/Transactions';
import { Groups } from './pages/Groups';
import { Planning } from './pages/Planning';
import { Settings } from './pages/Settings';
import { Profile } from './pages/Profile';

type Tab =
  | 'groups'
  | 'dashboard'
  | 'transactions'
  | 'planning'
  | 'settings'
  | 'profile';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);

  const [profile, setProfile] = useState<ProfileType | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>('');

  const [categories, setCategories] = useState<Category[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [recurringRules, setRecurringRules] = useState<RecurringRule[]>([]);
  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [importRules, setImportRules] = useState<ImportRule[]>([]);
  const [splitContext, setSplitContext] = useState<SplitMatchContext | null>(null);
  const [loadingData, setLoadingData] = useState(false);

  const now = new Date();
  const [selectedYear, setSelectedYear] = useState(now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth());
  const [activeTab, setActiveTab] = useState<Tab>('groups');

  const [modalOpen, setModalOpen] = useState(false);
  const [bankImportOpen, setBankImportOpen] = useState(false);
  const [quickMenuOpen, setQuickMenuOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [groupNewTrigger, setGroupNewTrigger] = useState(0);
  const [groupImportTrigger, setGroupImportTrigger] = useState(0);
  const [groupExportTrigger, setGroupExportTrigger] = useState(0);
  const [pendingTxFilters, setPendingTxFilters] =
    useState<TransactionNavigationFilters | null>(null);
  const quickMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!quickMenuOpen) return;
    function onDocClick(e: MouseEvent) {
      if (
        quickMenuRef.current &&
        !quickMenuRef.current.contains(e.target as Node)
      ) {
        setQuickMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [quickMenuOpen]);

  // Arranque seguro: nunca se queda colgado en el spinner si falla la red al abrir la PWA
  useEffect(() => {
    let active = true;
    const safetyTimer = window.setTimeout(() => {
      if (active) setAuthReady(true);
    }, 4000);

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return;
        setSession(data.session);
        setAuthReady(true);
      })
      .catch(() => {
        if (!active) return;
        setSession(null);
        setAuthReady(true);
      })
      .finally(() => {
        window.clearTimeout(safetyTimer);
      });

    const { data: listener } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      setAuthReady(true);
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      }
    });

    return () => {
      active = false;
      window.clearTimeout(safetyTimer);
      listener.subscription.unsubscribe();
    };
  }, []);

  const loadBaseData = useCallback(async (userId: string) => {
    try {
      const [{ data: prof }, { data: wsList }] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', userId).single(),
        supabase.from('workspaces').select('*').order('created_at', { ascending: true }),
      ]);

      if (prof) setProfile(prof as ProfileType);
      if (wsList && wsList.length > 0) {
        const typed = wsList as Workspace[];
        setWorkspaces(typed);
        setActiveWorkspaceId((prev) =>
          typed.some((w) => w.id === prev) ? prev : typed[0].id
        );
      }
    } catch {
      // Evita bloqueos silenciosos si falla la red
    }
  }, []);

  const currentUserId = session?.user.id ?? '';

  const loadWorkspaceData = useCallback(
    async (wsId: string, autoSyncRecurring = false) => {
      if (!wsId) return;
      setLoadingData(true);

      try {
        if (autoSyncRecurring) {
          const d = new Date();
          const currentMonthStart = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
          await supabase.rpc('sync_recurring_transactions', {
            p_workspace_id: wsId,
            p_target_month: currentMonthStart,
          });
        }

        const [
          { data: cats },
          { data: txs },
          { data: rules },
          { data: gList },
          { data: iRules },
          splitCtx,
        ] = await Promise.all([
          supabase
            .from('categories')
            .select('*')
            .eq('workspace_id', wsId)
            .order('name', { ascending: true }),
          fetchAllPaginated((from, to) =>
            supabase
              .from('transactions')
              .select('*, profiles(full_name, avatar_color)')
              .eq('workspace_id', wsId)
              .order('transaction_date', { ascending: false })
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to)
          ),
          supabase
            .from('recurring_rules')
            .select('*')
            .eq('workspace_id', wsId)
            .order('day_of_month', { ascending: true }),
          supabase
            .from('savings_goals')
            .select('*')
            .eq('workspace_id', wsId)
            .order('created_at', { ascending: true }),
          supabase
            .from('import_rules')
            .select('*')
            .eq('workspace_id', wsId)
            .order('created_at', { ascending: false }),
          currentUserId
            ? fetchUserSplitContext(currentUserId, wsId)
            : Promise.resolve(null),
        ]);

        setCategories((cats as Category[]) ?? []);
        setTransactions((txs as unknown as Transaction[]) ?? []);
        setRecurringRules((rules as RecurringRule[]) ?? []);
        setGoals((gList as SavingsGoal[]) ?? []);
        setImportRules((iRules as ImportRule[]) ?? []);
        setSplitContext(splitCtx);
      } finally {
        setLoadingData(false);
      }
    },
    [currentUserId]
  );

  useEffect(() => {
    if (session?.user.id) {
      loadBaseData(session.user.id);
    }
  }, [session?.user.id, loadBaseData]);

  useEffect(() => {
    if (activeWorkspaceId) {
      loadWorkspaceData(activeWorkspaceId, true);
    }
  }, [activeWorkspaceId, loadWorkspaceData]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId]
  );

  const totalAccumulatedSavings = useMemo(() => {
    if (!activeWorkspace) return 0;
    let total = Number(activeWorkspace.initial_balance || 0);
    for (const t of transactions) {
      if (t.type === 'income' || t.type === 'refund') total += Number(t.amount);
      else if (t.type === 'expense') total -= Number(t.amount);
    }
    return total;
  }, [activeWorkspace, transactions]);

  const pendingReviewInSelectedMonth = useMemo(() => {
    const catMap = new Map(categories.map((c) => [c.id, c.name]));
    const monthKey = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}`;
    let count = 0;
    for (const t of transactions) {
      if (!t.transaction_date.startsWith(monthKey)) continue;
      if (isTransactionNeedsReview(t, t.category_id ? catMap.get(t.category_id) : undefined)) {
        count++;
      }
    }
    return count;
  }, [transactions, categories, selectedYear, selectedMonth]);

  function handleQuickAdd() {
    setQuickMenuOpen(false);
    if (activeTab === 'groups') {
      setGroupNewTrigger((n) => n + 1);
    } else {
      setEditingTx(null);
      setModalOpen(true);
    }
  }

  function handleNavigateToTransactions(filters: TransactionNavigationFilters) {
    setPendingTxFilters(filters);
    setActiveTab('transactions');
  }

  function goHome() {
    const today = new Date();
    setSelectedYear(today.getFullYear());
    setSelectedMonth(today.getMonth());
    setActiveTab('groups');
  }

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-emerald-400">
        <Loader2 className="w-8 h-8 animate-spin" />
      </div>
    );
  }

  if (isPasswordRecovery) {
    return (
      <PasswordRecoveryScreen onDone={() => setIsPasswordRecovery(false)} />
    );
  }

  if (!session) {
    return <Auth />;
  }

  const navItems: {
    id: Exclude<Tab, 'profile'>;
    label: string;
    mobileLabel: string;
    icon: typeof LayoutDashboard;
    badge?: number;
  }[] = [
    { id: 'groups', label: 'Grupos', mobileLabel: 'Grupos', icon: Users },
    { id: 'dashboard', label: 'Resumen', mobileLabel: 'Resumen', icon: LayoutDashboard },
    {
      id: 'transactions',
      label: 'Movimientos',
      mobileLabel: 'Movs.',
      icon: List,
      badge: pendingReviewInSelectedMonth > 0 ? pendingReviewInSelectedMonth : undefined,
    },
    { id: 'planning', label: 'Planificación', mobileLabel: 'Plan', icon: PiggyBank },
    { id: 'settings', label: 'Ajustes', mobileLabel: 'Ajustes', icon: SettingsIcon },
  ];

  const showWorkspaceSelector =
    activeTab !== 'groups' && activeTab !== 'profile' && workspaces.length > 0;

  const userInitial = (profile?.full_name || profile?.email || 'U')
    .trim()
    .charAt(0)
    .toUpperCase();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-24 md:pb-8">
      {/* Barra superior */}
      <header className="sticky top-0 z-30 bg-slate-950/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={goHome}
              title="Ir a inicio (Grupos)"
              className="w-9 h-9 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 flex items-center justify-center shrink-0 transition cursor-pointer focus:outline-none"
            >
              <Wallet className="w-5 h-5 text-emerald-400" />
            </button>

            {showWorkspaceSelector ? (
              <div className="relative flex items-center">
                <span className="pointer-events-none absolute left-3 flex items-center">
                  {activeWorkspace?.type === 'shared' ? (
                    <Users className="w-4 h-4 text-sky-400" />
                  ) : (
                    <User className="w-4 h-4 text-emerald-400" />
                  )}
                </span>
                <select
                  aria-label="Cambiar cuenta financiera"
                  value={activeWorkspaceId}
                  onChange={(e) => setActiveWorkspaceId(e.target.value)}
                  className="appearance-none bg-slate-900 hover:bg-slate-800/80 border border-slate-800 rounded-xl pl-9 pr-8 py-1.5 text-sm font-semibold text-white focus:outline-none focus:border-emerald-500 max-w-[160px] sm:max-w-[210px] truncate transition cursor-pointer"
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none w-4 h-4 text-slate-400 absolute right-2.5" />
              </div>
            ) : (
              <div className="min-w-0">
                <p className="text-sm font-bold text-white leading-tight truncate">
                  {activeTab === 'profile' ? 'Mi Perfil' : 'Mis Grupos'}
                </p>
                <p className="text-[11px] text-slate-400 leading-tight hidden sm:block">
                  {activeTab === 'profile'
                    ? 'Cuenta y seguridad'
                    : 'Gastos compartidos'}
                </p>
              </div>
            )}
          </div>

          {/* Navegación escritorio */}
          <nav className="hidden md:flex items-center gap-1">
            {navItems.map((item, idx) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <div key={item.id} className="flex items-center">
                  {idx === 1 && (
                    <span className="w-px h-5 bg-slate-800 mx-1.5" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-2 rounded-xl text-xs font-semibold transition cursor-pointer focus:outline-none ${
                      active
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'text-slate-400 hover:text-white hover:bg-slate-900'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                    {item.badge !== undefined && (
                      <span
                        title={`${item.badge} movimiento(s) por revisar este mes`}
                        className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30"
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </nav>

          {/* Derecha: botón principal contextual + menú rápido + Perfil */}
          <div className="flex items-center gap-2 shrink-0">
            {activeTab !== 'profile' && (
              <div ref={quickMenuRef} className="relative flex items-center">
                <button
                  type="button"
                  onClick={handleQuickAdd}
                  className="hidden sm:flex items-center gap-1.5 pl-3.5 pr-2.5 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs rounded-l-xl transition cursor-pointer focus:outline-none"
                >
                  <Plus className="w-4 h-4" />
                  {activeTab === 'groups' ? 'Gasto grupo' : 'Nuevo'}
                </button>
                <button
                  type="button"
                  onClick={() => setQuickMenuOpen((v) => !v)}
                  title="Accesos rápidos (importar CSV, Settle Up, nuevo movimiento)"
                  aria-label="Abrir accesos rápidos"
                  className="flex items-center justify-center p-2 sm:px-2 sm:py-2 bg-emerald-500 sm:bg-emerald-600 hover:bg-emerald-400 text-slate-950 rounded-xl sm:rounded-l-none sm:rounded-r-xl sm:border-l sm:border-emerald-700/40 transition cursor-pointer focus:outline-none"
                >
                  <ChevronDown className="w-4 h-4" />
                </button>

                {quickMenuOpen && (
                  <div className="absolute right-0 top-full mt-2 w-60 bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-1.5 z-50 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveTab('groups');
                        setGroupNewTrigger((n) => n + 1);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-slate-800 text-slate-200 cursor-pointer text-left"
                    >
                      <Users className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>Nuevo gasto compartido</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setEditingTx(null);
                        setModalOpen(true);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-slate-800 text-slate-200 cursor-pointer text-left"
                    >
                      <Plus className="w-4 h-4 text-sky-400 shrink-0" />
                      <span>Nuevo movimiento personal</span>
                    </button>
                    <div className="my-1 border-t border-slate-800" />
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setBankImportOpen(true);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-slate-800 text-emerald-300 font-medium cursor-pointer text-left"
                    >
                      <FileSpreadsheet className="w-4 h-4 shrink-0" />
                      <span>Subir extractos bancarios (CSV)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveTab('groups');
                        setGroupImportTrigger((n) => n + 1);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-slate-800 text-slate-200 cursor-pointer text-left"
                    >
                      <Upload className="w-4 h-4 text-sky-400 shrink-0" />
                      <span>Importar CSV Settle Up</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveTab('groups');
                        setGroupExportTrigger((n) => n + 1);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-slate-800 text-slate-200 cursor-pointer text-left"
                    >
                      <Download className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>Exportar CSV Settle Up</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('profile')}
              title="Mi Perfil y Contraseña"
              className={`flex items-center gap-2 pl-1 pr-2.5 py-1 rounded-full border transition cursor-pointer focus:outline-none ${
                activeTab === 'profile'
                  ? 'bg-emerald-500/15 border-emerald-500 text-white'
                  : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <span
                className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-extrabold text-white"
                style={{ backgroundColor: profile?.avatar_color || '#10B981' }}
              >
                {userInitial}
              </span>
              <span className="text-xs font-semibold hidden lg:inline">
                Perfil
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Contenido principal */}
      <main className="max-w-6xl mx-auto px-4 py-5">
        {loadingData && !activeWorkspace ? (
          <div className="flex justify-center py-20 text-emerald-400">
            <Loader2 className="w-7 h-7 animate-spin" />
          </div>
        ) : activeWorkspace ? (
          <>
            {activeTab === 'groups' && (
              <Groups
                userId={session.user.id}
                workspaces={workspaces}
                activeWorkspaceCategories={categories}
                onFinancesChanged={() => loadWorkspaceData(activeWorkspace.id)}
                openNewTrigger={groupNewTrigger}
                openImportTrigger={groupImportTrigger}
                openExportTrigger={groupExportTrigger}
              />
            )}

            {activeTab === 'dashboard' && (
              <Dashboard
                workspace={activeWorkspace}
                transactions={transactions}
                categories={categories}
                splitContext={splitContext}
                selectedYear={selectedYear}
                selectedMonth={selectedMonth}
                onChangeMonth={(y, m) => {
                  setSelectedYear(y);
                  setSelectedMonth(m);
                }}
                onGoToSettings={() => setActiveTab('settings')}
                onOpenBankImport={() => setBankImportOpen(true)}
                onNavigateToTransactions={handleNavigateToTransactions}
                onCategoriesUpdated={() => loadWorkspaceData(activeWorkspace.id)}
              />
            )}

            {activeTab === 'transactions' && (
              <Transactions
                workspace={activeWorkspace}
                transactions={transactions}
                categories={categories}
                recurringRules={recurringRules}
                importRules={importRules}
                selectedYear={selectedYear}
                selectedMonth={selectedMonth}
                initialFilters={pendingTxFilters}
                onConsumeInitialFilters={() => setPendingTxFilters(null)}
                onOpenBankImport={() => setBankImportOpen(true)}
                onChangeMonth={(y, m) => {
                  setSelectedYear(y);
                  setSelectedMonth(m);
                }}
                onEdit={(tx) => {
                  setEditingTx(tx);
                  setModalOpen(true);
                }}
                onDeleted={() => loadWorkspaceData(activeWorkspace.id)}
              />
            )}

            {activeTab === 'planning' && (
              <Planning
                workspaceId={activeWorkspace.id}
                workspaceName={activeWorkspace.name}
                recurringRules={recurringRules}
                goals={goals}
                categories={categories}
                importRules={importRules}
                totalAccumulatedSavings={totalAccumulatedSavings}
                onUpdated={() => loadWorkspaceData(activeWorkspace.id)}
              />
            )}

            {activeTab === 'settings' && (
              <Settings
                profile={profile}
                workspace={activeWorkspace}
                workspaces={workspaces}
                categories={categories}
                transactions={transactions}
                onRefreshAll={() => {
                  if (session?.user.id) loadBaseData(session.user.id);
                  loadWorkspaceData(activeWorkspace.id);
                }}
                onSelectWorkspace={(wsId) => setActiveWorkspaceId(wsId)}
              />
            )}

            {activeTab === 'profile' && (
              <Profile
                profile={profile}
                onUpdated={() => {
                  if (session?.user.id) loadBaseData(session.user.id);
                }}
              />
            )}
          </>
        ) : (
          <div className="text-center py-20 text-slate-400 text-sm">
            Cargando tu espacio financiero...
          </div>
        )}
      </main>

      {/* Botón flotante (+) para móvil */}
      {activeTab !== 'profile' && (
        <button
          type="button"
          onClick={handleQuickAdd}
          className="sm:hidden fixed right-5 bottom-20 z-40 w-14 h-14 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-xl shadow-emerald-500/30 flex items-center justify-center active:scale-95 transition cursor-pointer focus:outline-none"
          aria-label={
            activeTab === 'groups'
              ? 'Añadir gasto al grupo'
              : 'Añadir movimiento'
          }
        >
          <Plus className="w-7 h-7 stroke-[2.5]" />
        </button>
      )}

      {/* Barra inferior para móvil (5 pestañas amplias) */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-slate-950/95 backdrop-blur-md border-t border-slate-800 px-1.5 py-1.5">
        <div className="grid grid-cols-5 gap-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl text-[10px] font-medium transition cursor-pointer focus:outline-none ${
                  active ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5 mb-0.5" />
                {item.badge !== undefined && (
                  <span className="absolute top-1 right-3.5 w-2 h-2 rounded-full bg-amber-400" />
                )}
                {item.mobileLabel}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Modal de creación / edición rápida de finanzas */}
      {activeWorkspace && (
        <>
          <TransactionModal
            open={modalOpen}
            onClose={() => {
              setModalOpen(false);
              setEditingTx(null);
            }}
            workspaceId={activeWorkspace.id}
            categories={categories}
            editingTransaction={editingTx}
            onSaved={() => loadWorkspaceData(activeWorkspace.id)}
          />

          <BankImportModal
            open={bankImportOpen}
            onClose={() => setBankImportOpen(false)}
            workspaceId={activeWorkspace.id}
            workspaceName={activeWorkspace.name}
            workspaceInitialBalance={Number(activeWorkspace.initial_balance || 0)}
            userId={session.user.id}
            profileFullName={profile?.full_name ?? ''}
            categories={categories}
            existingTransactions={transactions}
            recurringRules={recurringRules}
            importRules={importRules}
            onRuleSaved={() => loadWorkspaceData(activeWorkspace.id)}
            onImported={() => loadWorkspaceData(activeWorkspace.id)}
          />
        </>
      )}
    </div>
  );
}