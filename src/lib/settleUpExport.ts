import type { SplitExpense, SplitGroupMember } from './types';

type SplitExpenseWithCreated = SplitExpense & {
  created_at?: string | null;
};

export interface SettleUpExportRow {
  expenseId: string;
  monthKey: string; // YYYY-MM
  dateTime: string; // YYYY-MM-DD HH:MM:SS
  timezone: string; // +01:00 / +02:00
  paidByName: string;
  amount: number;
  currency: string;
  forWhom: string;
  splitAmounts: string;
  purpose: string;
  category: string;
  type: 'expense' | 'transfer';
  fingerprint: string;
  isInternalDuplicate: boolean;
}

export interface ExportHistory {
  exportedIds: string[];
  exportedFingerprints: string[];
  lastExportAt: string | null;
}

const HEADERS = [
  'Who paid',
  'Amount',
  'Currency',
  'For whom',
  'Split amounts',
  'Purpose',
  'Category',
  'Date & time',
  'Timezone',
  'Exchange rate',
  'Converted amount',
  'Type',
  'Receipt',
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatNumber(value: number): string {
  // Igual que Settle Up: 27.00 -> "27", 7.30 -> "7.3", 12.75 -> "12.75"
  return Number(value.toFixed(2)).toString();
}

function escapeCsvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function extractDateTimeAndTimezone(
  expenseDate: string,
  createdAt?: string | null
): { dateTime: string; timezone: string; monthKey: string } {
  const dateMatch = expenseDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const now = new Date();

  const year = dateMatch ? Number(dateMatch[1]) : now.getFullYear();
  const month = dateMatch ? Number(dateMatch[2]) : now.getMonth() + 1;
  const day = dateMatch ? Number(dateMatch[3]) : now.getDate();

  let hours = 12;
  let minutes = 0;
  let seconds = 0;

  const explicitTime = expenseDate.match(/[T ](\d{2}):(\d{2}):(\d{2})/);
  if (explicitTime) {
    hours = Number(explicitTime[1]);
    minutes = Number(explicitTime[2]);
    seconds = Number(explicitTime[3]);
  } else if (createdAt) {
    const created = new Date(createdAt);
    if (!Number.isNaN(created.getTime())) {
      hours = created.getHours();
      minutes = created.getMinutes();
      seconds = created.getSeconds();
    }
  }

  const localDate = new Date(year, month - 1, day, hours, minutes, seconds);
  const offsetMin = -localDate.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const timezone = `${sign}${pad2(Math.floor(absMin / 60))}:${pad2(absMin % 60)}`;

  const dateTime = `${year}-${pad2(month)}-${pad2(day)} ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  const monthKey = `${year}-${pad2(month)}`;

  return { dateTime, timezone, monthKey };
}

export function buildSettleUpExportRows(
  expenses: SplitExpense[],
  members: SplitGroupMember[],
  includeCategories = false,
  nameOverrides: Record<string, string> = {}
): SettleUpExportRow[] {
  const memberMap = new Map(
    members.map((m) => [
      m.id,
      nameOverrides[m.id]?.trim() || m.display_name.trim(),
    ])
  );

  const sorted = [...expenses].sort((a, b) => {
    const dateCmp = a.expense_date.localeCompare(b.expense_date);
    if (dateCmp !== 0) return dateCmp;
    const ca = (a as SplitExpenseWithCreated).created_at ?? '';
    const cb = (b as SplitExpenseWithCreated).created_at ?? '';
    return ca.localeCompare(cb);
  });

  const seenFingerprints = new Set<string>();

  return sorted.map((exp) => {
    const typedExp = exp as SplitExpenseWithCreated;
    const { dateTime, timezone, monthKey } = extractDateTimeAndTimezone(
      exp.expense_date,
      typedExp.created_at
    );

    const paidByName = memberMap.get(exp.paid_by_member_id) ?? 'Desconocido';
    const amount = Number(Number(exp.total_amount).toFixed(2));
    const type: 'expense' | 'transfer' =
      exp.type === 'settlement' ? 'transfer' : 'expense';

    const activeShares = (exp.split_expense_shares ?? [])
      .map((s) => ({
        name: memberMap.get(s.member_id) ?? 'Desconocido',
        amount: Number(Number(s.share_amount).toFixed(2)),
      }))
      .filter((s) => s.amount > 0)
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));

    const forWhom = activeShares.map((s) => s.name).join(';');
    const splitAmounts = activeShares.map((s) => formatNumber(s.amount)).join(';');

    const rawDesc = (exp.description ?? '').trim();
    const purpose =
      type === 'transfer' && !rawDesc ? 'Pago de deudas' : rawDesc;

    const category =
      includeCategories && exp.category_name?.trim()
        ? exp.category_name.trim()
        : ' ';

    const sharesSig = activeShares
      .map((s) => `${s.name.toLowerCase()}:${Math.round(s.amount * 100)}`)
      .join(';');
    const fingerprint = [
      dateTime,
      type,
      paidByName.toLowerCase(),
      String(Math.round(amount * 100)),
      sharesSig,
      purpose.toLowerCase(),
    ].join('|');

    const isInternalDuplicate = seenFingerprints.has(fingerprint);
    seenFingerprints.add(fingerprint);

    return {
      expenseId: exp.id,
      monthKey,
      dateTime,
      timezone,
      paidByName,
      amount,
      currency: 'EUR',
      forWhom,
      splitAmounts,
      purpose,
      category,
      type,
      fingerprint,
      isInternalDuplicate,
    };
  });
}

function storageKey(groupId: string): string {
  return `finanzas_settleup_export_history_${groupId}`;
}

function aliasStorageKey(groupId: string): string {
  return `finanzas_settleup_export_aliases_${groupId}`;
}

export function getExportNameOverrides(groupId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(aliasStorageKey(groupId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        result[k] = v;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveExportNameOverrides(
  groupId: string,
  overrides: Record<string, string>
): void {
  try {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(overrides)) {
      if (v.trim()) cleaned[k] = v.trim();
    }
    if (Object.keys(cleaned).length === 0) {
      localStorage.removeItem(aliasStorageKey(groupId));
    } else {
      localStorage.setItem(aliasStorageKey(groupId), JSON.stringify(cleaned));
    }
  } catch {
    // Si localStorage falla, no bloqueamos el modal
  }
}

export function getExportHistory(groupId: string): ExportHistory {
  try {
    const raw = localStorage.getItem(storageKey(groupId));
    if (!raw) {
      return { exportedIds: [], exportedFingerprints: [], lastExportAt: null };
    }
    const parsed = JSON.parse(raw) as Partial<ExportHistory>;
    return {
      exportedIds: Array.isArray(parsed.exportedIds) ? parsed.exportedIds : [],
      exportedFingerprints: Array.isArray(parsed.exportedFingerprints)
        ? parsed.exportedFingerprints
        : [],
      lastExportAt:
        typeof parsed.lastExportAt === 'string' ? parsed.lastExportAt : null,
    };
  } catch {
    return { exportedIds: [], exportedFingerprints: [], lastExportAt: null };
  }
}

export function markRowsAsExported(
  groupId: string,
  rows: SettleUpExportRow[]
): ExportHistory {
  const prev = getExportHistory(groupId);
  const idSet = new Set(prev.exportedIds);
  const fpSet = new Set(prev.exportedFingerprints);

  for (const r of rows) {
    idSet.add(r.expenseId);
    fpSet.add(r.fingerprint);
  }

  const next: ExportHistory = {
    exportedIds: Array.from(idSet),
    exportedFingerprints: Array.from(fpSet),
    lastExportAt: new Date().toISOString(),
  };

  try {
    localStorage.setItem(storageKey(groupId), JSON.stringify(next));
  } catch {
    // Si el almacenamiento local falla, no bloqueamos la descarga
  }
  return next;
}

export function clearExportHistory(groupId: string): ExportHistory {
  const empty: ExportHistory = {
    exportedIds: [],
    exportedFingerprints: [],
    lastExportAt: null,
  };
  try {
    localStorage.removeItem(storageKey(groupId));
  } catch {
    // ignore
  }
  return empty;
}

function encodeUtf16LeWithBom(content: string): ArrayBuffer {
  const buffer = new ArrayBuffer(2 + content.length * 2);
  const view = new DataView(buffer);
  // BOM UTF-16 LE (0xFF 0xFE), idéntico a Settle Up
  view.setUint8(0, 0xff);
  view.setUint8(1, 0xfe);

  for (let i = 0; i < content.length; i++) {
    view.setUint16(2 + i * 2, content.charCodeAt(i), true);
  }
  return buffer;
}

export function downloadSettleUpCsv(
  rows: SettleUpExportRow[],
  fileBaseName: string
): void {
  const lines: string[] = [HEADERS.map(escapeCsvCell).join(',')];

  for (const r of rows) {
    const amountStr = formatNumber(r.amount);
    const cols = [
      r.paidByName,
      amountStr,
      r.currency,
      r.forWhom,
      r.splitAmounts,
      r.purpose,
      r.category,
      r.dateTime,
      r.timezone,
      '',
      amountStr,
      r.type,
      '',
    ];
    lines.push(cols.map(escapeCsvCell).join(','));
  }

  const csvContent = lines.join('\n') + '\n';
  const buffer = encodeUtf16LeWithBom(csvContent);
  const blob = new Blob([buffer], { type: 'text/csv;charset=utf-16le;' });

  const safeName =
    fileBaseName
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '_') || 'SettleUp';

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}