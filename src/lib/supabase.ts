import { createClient } from '@supabase/supabase-js';
import type {
  SplitExpense,
  SplitGroup,
  SplitGroupMember,
  SplitMatchContext,
  SplitSyncSetting,
} from './types';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Faltan VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY en .env');
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

export const SUPABASE_PAGE_SIZE = 1000;

export async function fetchAllPaginated<T>(
  fetchPage: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = SUPABASE_PAGE_SIZE
): Promise<{ data: T[]; error: { message: string } | null }> {
  const all: T[] = [];
  let from = 0;

  while (true) {
    const to = from + pageSize - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) {
      return { data: all, error };
    }
    const batch = data ?? [];
    all.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
    from += pageSize;
  }

  return { data: all, error: null };
}

export async function fetchUserSplitContext(
  userId: string,
  workspaceId: string
): Promise<SplitMatchContext> {
  const empty: SplitMatchContext = {
    myMemberIds: new Set(),
    groupNameById: new Map(),
    syncedGroupIds: new Set(),
    syncStartDateByGroup: new Map(),
    expenses: [],
  };

  if (!userId) return empty;

  const { data: myMembersData } = await supabase
    .from('split_group_members')
    .select('id, group_id')
    .eq('user_id', userId);

  const myMems =
    (myMembersData as Pick<SplitGroupMember, 'id' | 'group_id'>[]) ?? [];
  if (myMems.length === 0) return empty;

  const groupIds = Array.from(new Set(myMems.map((m) => m.group_id)));
  const myMemberIds = new Set(myMems.map((m) => m.id));
  const memberIdToGroupId = new Map(myMems.map((m) => [m.id, m.group_id]));

  const [{ data: groupsData }, { data: syncData }, { data: expensesData }] =
    await Promise.all([
      supabase.from('split_groups').select('id, name').in('id', groupIds),
      supabase
        .from('split_member_sync_settings')
        .select('member_id, workspace_id, sync_enabled, sync_start_date')
        .eq('user_id', userId),
      fetchAllPaginated<SplitExpense>((from, to) =>
        supabase
          .from('split_expenses')
          .select('*, split_expense_shares(*)')
          .in('group_id', groupIds)
          .order('expense_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      ),
    ]);

  const groupNameById = new Map(
    ((groupsData as Pick<SplitGroup, 'id' | 'name'>[]) ?? []).map((g) => [
      g.id,
      g.name,
    ])
  );

  const syncedGroupIds = new Set<string>();
  const syncStartDateByGroup = new Map<string, string>();
  for (const s of (syncData as Pick<
    SplitSyncSetting,
    'member_id' | 'workspace_id' | 'sync_enabled' | 'sync_start_date'
  >[]) ?? []) {
    if (s.sync_enabled && s.workspace_id === workspaceId) {
      const gid = memberIdToGroupId.get(s.member_id);
      if (gid) {
        syncedGroupIds.add(gid);
        if (s.sync_start_date) {
          syncStartDateByGroup.set(gid, s.sync_start_date);
        }
      }
    }
  }

  return {
    myMemberIds,
    groupNameById,
    syncedGroupIds,
    syncStartDateByGroup,
    expenses: (expensesData as unknown as SplitExpense[]) ?? [],
  };
}