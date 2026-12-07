export type CategoryType = 'income' | 'expense' | 'investment';
export type TransactionType = CategoryType | 'refund';

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  avatar_color: string;
}

export interface Workspace {
  id: string;
  name: string;
  type: 'personal' | 'shared';
  currency: string;
  initial_balance: number;
  created_by: string;
}

export interface Category {
  id: string;
  workspace_id: string;
  name: string;
  type: CategoryType;
  icon: string;
  color: string;
  monthly_budget: number | null;
  is_archived: boolean;
}

export interface Transaction {
  id: string;
  workspace_id: string;
  user_id: string;
  category_id: string | null;
  type: TransactionType;
  amount: number;
  transaction_date: string;
  description: string;
  payment_method: string;
  is_fixed: boolean;
  recurring_rule_id: string | null;
  recurring_month: string | null;
  split_expense_id?: string | null;
  split_member_id?: string | null;
  matched_split_expense_id?: string | null;
  external_ref?: string | null;
  import_batch_id?: string | null;
  import_filename?: string | null;
  created_at: string;
  profiles?: { full_name: string; avatar_color: string } | null;
}

export interface RecurringRule {
  id: string;
  workspace_id: string;
  user_id: string;
  category_id: string | null;
  type: CategoryType;
  amount: number;
  description: string;
  payment_method: string;
  day_of_month: number;
  start_date: string;
  end_date: string | null;
  is_active: boolean;
}

export interface SavingsGoal {
  id: string;
  workspace_id: string;
  name: string;
  target_amount: number;
  current_amount: number;
  deadline: string | null;
  icon: string;
  color: string;
}

export interface SplitGroup {
  id: string;
  name: string;
  icon: string;
  color: string;
  created_by: string;
  created_at: string;
}

export interface SplitGroupMember {
  id: string;
  group_id: string;
  user_id: string | null;
  display_name: string;
  role: 'owner' | 'member';
  created_at: string;
}

export interface SplitSyncSetting {
  member_id: string;
  user_id: string;
  workspace_id: string | null;
  sync_enabled: boolean;
  sync_start_date?: string | null;
}

export interface SplitExpenseShare {
  id?: string;
  expense_id?: string;
  member_id: string;
  share_amount: number;
}

export interface SplitExpense {
  id: string;
  group_id: string;
  created_by: string;
  paid_by_member_id: string;
  type: 'expense' | 'settlement';
  total_amount: number;
  expense_date: string;
  description: string;
  category_name: string;
  payment_method: string;
  external_ref: string | null;
  import_batch_id?: string | null;
  import_filename?: string | null;
  created_at: string;
  split_expense_shares: SplitExpenseShare[];
}

export interface SplitMatchContext {
  myMemberIds: Set<string>;
  groupNameById: Map<string, string>;
  syncedGroupIds?: Set<string>;
  syncStartDateByGroup?: Map<string, string>;
  expenses: SplitExpense[];
}

export type ImportRuleSourceFilter = 'imaginbank' | 'trade_republic' | 'sabadell';

export interface ImportRule {
  id: string;
  workspace_id: string;
  user_id: string;
  pattern: string;
  match_amount: number | null;
  source_filter: ImportRuleSourceFilter | null;
  tx_type: TransactionType;
  category_id: string | null;
  custom_description: string | null;
  is_fixed: boolean;
  is_active: boolean;
  created_at: string;
}

export const PAYMENT_METHODS = [
  'Tarjeta',
  'Efectivo',
  'Bizum',
  'Transferencia',
  'Domiciliación',
] as const;

export const DEFAULT_EXPENSE_CATEGORY_NAMES = [
  'Comida y Restaurantes',
  'Supermercado',
  'Ocio',
  'Compras',
  'Transporte / Coche',
  'Viajes',
  'Vivienda / Alquiler',
  'Suministros',
  'Salud y Deporte',
  'Suscripciones',
  'Otros gastos',
] as const;