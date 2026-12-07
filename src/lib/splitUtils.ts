import type {
  SplitExpense,
  SplitGroupMember,
  SplitMatchContext,
  Transaction,
} from './types';
import {
  classifyMerchantCategory,
  mapExternalCategoryName,
} from './categoryClassifier';

export interface MemberBalance {
  memberId: string;
  name: string;
  paid: number;
  consumed: number;
  netBalance: number;
}

export interface SimplifiedDebt {
  fromMemberId: string;
  fromName: string;
  toMemberId: string;
  toName: string;
  amount: number;
}

export function formatRelativeDateES(isoDate: string): string {
  if (!isoDate) return '';
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3) return isoDate;

  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round(
    (today.getTime() - target.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (diffDays === 0) return 'Hoy';
  if (diffDays === 1) return 'Ayer';
  if (diffDays > 1 && diffDays <= 7) return `Hace ${diffDays} días`;

  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(target);
}

export function calculateGroupBalances(
  members: SplitGroupMember[],
  expenses: SplitExpense[]
): { balances: MemberBalance[]; debts: SimplifiedDebt[] } {
  const map = new Map<string, MemberBalance>();

  for (const m of members) {
    map.set(m.id, {
      memberId: m.id,
      name: m.display_name,
      paid: 0,
      consumed: 0,
      netBalance: 0,
    });
  }

  for (const exp of expenses) {
    const total = Number(exp.total_amount);
    const payer = map.get(exp.paid_by_member_id);

    if (payer) {
      payer.netBalance += total;
      if (exp.type === 'expense') {
        payer.paid += total;
      }
    }

    for (const share of exp.split_expense_shares ?? []) {
      const amt = Number(share.share_amount);
      const target = map.get(share.member_id);
      if (target) {
        target.netBalance -= amt;
        if (exp.type === 'expense') {
          target.consumed += amt;
        }
      }
    }
  }

  const balances = Array.from(map.values()).map((b) => ({
    ...b,
    paid: Number(b.paid.toFixed(2)),
    consumed: Number(b.consumed.toFixed(2)),
    netBalance: Number(b.netBalance.toFixed(2)),
  }));

  const debtors = balances
    .filter((b) => b.netBalance < -0.01)
    .map((b) => ({ id: b.memberId, name: b.name, amount: -b.netBalance }))
    .sort((a, b) => b.amount - a.amount);

  const creditors = balances
    .filter((b) => b.netBalance > 0.01)
    .map((b) => ({ id: b.memberId, name: b.name, amount: b.netBalance }))
    .sort((a, b) => b.amount - a.amount);

  const debts: SimplifiedDebt[] = [];
  let i = 0;
  let j = 0;

  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].amount, creditors[j].amount);
    const rounded = Number(pay.toFixed(2));
    if (rounded > 0.01) {
      debts.push({
        fromMemberId: debtors[i].id,
        fromName: debtors[i].name,
        toMemberId: creditors[j].id,
        toName: creditors[j].name,
        amount: rounded,
      });
    }
    debtors[i].amount = Number((debtors[i].amount - pay).toFixed(2));
    creditors[j].amount = Number((creditors[j].amount - pay).toFixed(2));

    if (debtors[i].amount <= 0.01) i++;
    if (creditors[j].amount <= 0.01) j++;
  }

  return { balances, debts };
}

export function calculateSyncedGroupsBalance(
  splitContext: SplitMatchContext | null | undefined,
  cutoffDateISO?: string
): { netBalance: number; groupNames: string[] } {
  if (!splitContext || !splitContext.syncedGroupIds || splitContext.syncedGroupIds.size === 0) {
    return { netBalance: 0, groupNames: [] };
  }

  const groupNames: string[] = [];
  for (const gid of splitContext.syncedGroupIds) {
    const gName = splitContext.groupNameById.get(gid);
    if (gName) groupNames.push(gName);
  }

  let net = 0;
  for (const exp of splitContext.expenses) {
    if (!splitContext.syncedGroupIds.has(exp.group_id)) continue;
    const minStartDate = splitContext.syncStartDateByGroup?.get(exp.group_id);
    if (minStartDate && exp.expense_date < minStartDate) continue;
    if (cutoffDateISO && exp.expense_date > cutoffDateISO) continue;
    if (splitContext.myMemberIds.has(exp.paid_by_member_id)) {
      net += Number(exp.total_amount);
    }
    for (const share of exp.split_expense_shares ?? []) {
      if (splitContext.myMemberIds.has(share.member_id)) {
        net -= Number(share.share_amount);
      }
    }
  }

  return {
    netBalance: Number(net.toFixed(2)),
    groupNames,
  };
}

export interface BankSplitCandidate {
  tx: Transaction;
  daysDiff: number;
  amountDiff: number;
  score: number;
  isExactAmount: boolean;
}

function normalizeSplitMatchText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function diffDaysISO(aISO: string, bISO: string): number {
  const pa = aISO.split('-').map(Number);
  const pb = bISO.split('-').map(Number);
  if (pa.length !== 3 || pb.length !== 3) return 9999;
  return Math.round(
    (Date.UTC(pa[0], pa[1] - 1, pa[2]) - Date.UTC(pb[0], pb[1] - 1, pb[2])) /
      86400000
  );
}

/**
 * Busca movimientos bancarios ya importados en Movimientos que correspondan
 * con un saldado ('settlement') o gasto compartido ('expense') para conciliarlos sin duplicar.
 */
export function findBankCandidatesForSplit(params: {
  modeType: 'expense' | 'settlement';
  amount: number;
  referenceDateISO: string;
  direction: 'inbound' | 'outbound';
  counterpartyName?: string;
  conceptHint?: string;
  transactions: Transaction[];
}): BankSplitCandidate[] {
  const {
    modeType,
    amount,
    referenceDateISO,
    direction,
    counterpartyName = '',
    conceptHint = '',
    transactions,
  } = params;

  if (!Number.isFinite(amount) || amount <= 0) return [];

  const maxDays = modeType === 'settlement' ? 21 : 14;
  const maxAmtDiff = modeType === 'settlement' ? 0.5 : 0.05;
  const nameTokens = normalizeSplitMatchText(counterpartyName)
    .split(/[\s.,]+/)
    .filter((t) => t.length >= 3);
  const hintTokens = normalizeSplitMatchText(conceptHint)
    .split(/[\s.,]+/)
    .filter((t) => t.length >= 3);

  const candidates: BankSplitCandidate[] = [];

  for (const tx of transactions) {
    if (tx.split_expense_id || tx.matched_split_expense_id) continue;

    if (direction === 'inbound') {
      if (tx.type !== 'refund' && tx.type !== 'income') continue;
    } else {
      if (tx.type !== 'expense') continue;
    }

    const txAmt = Number(tx.amount);
    const amountDiff = Number(Math.abs(txAmt - amount).toFixed(2));
    if (amountDiff > maxAmtDiff) continue;

    const daysDiff = Math.abs(diffDaysISO(tx.transaction_date, referenceDateISO));
    if (daysDiff > maxDays) continue;

    if (modeType === 'settlement' && tx.payment_method === 'Efectivo') continue;

    const normDesc = normalizeSplitMatchText(tx.description);
    let score = 100 - daysDiff * 2 - amountDiff * 40;
    if (amountDiff <= 0.01) score += 40;
    if (
      modeType === 'settlement' &&
      (tx.payment_method === 'Bizum' || tx.payment_method === 'Transferencia')
    ) {
      score += 25;
    }
    if (nameTokens.some((tok) => normDesc.includes(tok))) score += 30;
    if (hintTokens.some((tok) => normDesc.includes(tok))) score += 20;
    if (tx.import_batch_id) score += 10;

    candidates.push({
      tx,
      daysDiff,
      amountDiff,
      score,
      isExactAmount: amountDiff <= 0.01,
    });
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, 5);
}

// ============================================================================
// PARSER CSV DE SETTLE UP (UTF-16 / UTF-8 + AJUSTE EXACTO DE CÉNTIMOS)
// ============================================================================

export interface ParsedSettleUpRow {
  whoPaid: string;
  totalAmount: number;
  dateISO: string;
  description: string;
  categoryName: string;
  needsReview: boolean;
  type: 'expense' | 'settlement';
  shares: { name: string; amount: number }[];
  externalRef: string;
}

function normHeader(raw: string): string {
  return raw
    .split('\0')
    .join('')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseFlexibleNumber(raw: string): number {
  const cleaned = raw.replace(/[^\d.,-]/g, '').trim();
  if (!cleaned) return NaN;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;
  if (lastComma !== -1 && lastDot !== -1) {
    normalized =
      lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (lastComma !== -1) {
    normalized = cleaned.replace(',', '.');
  }
  return parseFloat(normalized);
}

function parseDateToISO(rawDateTime: string): string {
  const trimmed = rawDateTime.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return new Date().toISOString().slice(0, 10);
}

function decodeCsvBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let encoding = 'utf-8';

  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
    else {
      const sampleLen = Math.min(bytes.length, 400);
      let evenNulls = 0;
      let oddNulls = 0;
      for (let i = 0; i < sampleLen; i++) {
        if (bytes[i] === 0) {
          if (i % 2 === 0) evenNulls++;
          else oddNulls++;
        }
      }
      if (oddNulls > 8 && oddNulls > evenNulls * 3) encoding = 'utf-16le';
      else if (evenNulls > 8 && evenNulls > oddNulls * 3) encoding = 'utf-16be';
    }
  }

  return new TextDecoder(encoding)
    .decode(buffer)
    .replace(/^\uFEFF/, '')
    .split('\0')
    .join('');
}

function detectDelimiter(text: string): { delimiter: string; bodyText: string } {
  const lines = text.split(/\r?\n/);
  let startIdx = 0;
  while (startIdx < lines.length && lines[startIdx].trim() === '') startIdx++;

  const firstLine = (lines[startIdx] ?? '').trim();
  const sepMatch = firstLine.match(/^sep=(.)$/i);
  if (sepMatch) {
    return {
      delimiter: sepMatch[1],
      bodyText: lines.slice(startIdx + 1).join('\n'),
    };
  }

  const sampleText = lines.slice(startIdx, startIdx + 5).join('\n');
  let inQuotes = false;
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  for (let i = 0; i < sampleText.length; i++) {
    const ch = sampleText[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && ch in counts) {
      counts[ch]++;
    }
  }

  let best = ',';
  let bestCount = counts[','];
  if (counts[';'] > bestCount) {
    best = ';';
    bestCount = counts[';'];
  }
  if (counts['\t'] > bestCount) {
    best = '\t';
  }

  return { delimiter: best, bodyText: text };
}

function parseCSVLines(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        currentRow.push(field);
        field = '';
      } else if (ch === '\r' && next === '\n') {
        currentRow.push(field);
        rows.push(currentRow);
        currentRow = [];
        field = '';
        i++;
      } else if (ch === '\n') {
        currentRow.push(field);
        rows.push(currentRow);
        currentRow = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || currentRow.length > 0) {
    currentRow.push(field);
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function findHeaderCol(headers: string[], aliases: string[]): number {
  for (const alias of aliases) {
    const found = headers.indexOf(alias);
    if (found !== -1) return found;
  }
  return -1;
}

export async function parseSettleUpFile(file: File): Promise<{
  rows: ParsedSettleUpRow[];
  detectedNames: string[];
}> {
  const buffer = await file.arrayBuffer();
  const decoded = decodeCsvBuffer(buffer);
  const { delimiter, bodyText } = detectDelimiter(decoded);
  const matrix = parseCSVLines(bodyText, delimiter);

  if (matrix.length < 2) {
    throw new Error('El archivo CSV está vacío o no tiene filas de datos.');
  }

  let headerRowIdx = -1;
  let idx = {
    whoPaid: -1,
    amount: -1,
    converted: -1,
    forWhom: -1,
    splitAmounts: -1,
    purpose: -1,
    category: -1,
    dateTime: -1,
    type: -1,
  };

  const scanLimit = Math.min(matrix.length, 6);
  for (let r = 0; r < scanLimit; r++) {
    const candidateHeaders = matrix[r].map(normHeader);
    const candidateIdx = {
      whoPaid: findHeaderCol(candidateHeaders, [
        'who paid',
        'quien pago',
        'quien ha pagado',
        'pagado por',
        'paid by',
        'payer',
      ]),
      amount: findHeaderCol(candidateHeaders, [
        'amount',
        'importe',
        'cantidad',
        'total',
        'cost',
        'coste',
      ]),
      converted: findHeaderCol(candidateHeaders, [
        'converted amount',
        'importe convertido',
        'cantidad convertida',
      ]),
      forWhom: findHeaderCol(candidateHeaders, [
        'for whom',
        'para quien',
        'dividido entre',
        'split between',
        'participantes',
      ]),
      splitAmounts: findHeaderCol(candidateHeaders, [
        'split amounts',
        'cantidades divididas',
        'importes divididos',
        'importes repartidos',
        'cantidades',
        'reparto',
      ]),
      purpose: findHeaderCol(candidateHeaders, [
        'purpose',
        'proposito',
        'concepto',
        'descripcion',
        'description',
      ]),
      category: findHeaderCol(candidateHeaders, ['category', 'categoria']),
      dateTime: findHeaderCol(candidateHeaders, [
        'date & time',
        'date and time',
        'fecha y hora',
        'fecha',
        'date',
      ]),
      type: findHeaderCol(candidateHeaders, ['type', 'tipo']),
    };

    if (
      candidateIdx.whoPaid !== -1 &&
      candidateIdx.forWhom !== -1 &&
      candidateIdx.splitAmounts !== -1
    ) {
      headerRowIdx = r;
      idx = candidateIdx;
      break;
    }
  }

  if (headerRowIdx === -1) {
    const rawPreview = matrix[0]
      .slice(0, 6)
      .map((c) => c.trim())
      .filter(Boolean)
      .join(' | ');
    throw new Error(
      `Formato no reconocido. Asegúrate de exportar el CSV estándar desde Settle Up. Cabeceras detectadas: ${rawPreview || '(vacío)'}`
    );
  }

  const namesSet = new Set<string>();
  const parsed: ParsedSettleUpRow[] = [];
  let oddAdjustCount = 0;

  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const cols = matrix[r];
    const rawWhoPaid = (cols[idx.whoPaid] ?? '').trim();
    const whoPaid = rawWhoPaid.split(';')[0]?.trim() ?? '';
    if (!whoPaid) continue;

    const rawAmtStr =
      (idx.converted !== -1 && cols[idx.converted]?.trim()) ||
      (idx.amount !== -1 ? cols[idx.amount] : '') ||
      '0';
    const parsedAmt = parseFlexibleNumber(rawAmtStr);
    const totalAmount = Number(parsedAmt.toFixed(2));
    if (isNaN(totalAmount) || totalAmount <= 0) continue;

    const forWhomList = (cols[idx.forWhom] ?? '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const splitCentsList = (cols[idx.splitAmounts] ?? '')
      .split(';')
      .map((s) => Math.round(parseFlexibleNumber(s) * 100));

    const validEntries: { name: string; cents: number }[] = [];
    for (let k = 0; k < forWhomList.length; k++) {
      const name = forWhomList[k];
      const cents = splitCentsList[k];
      if (name && !isNaN(cents) && cents > 0) {
        validEntries.push({ name, cents });
        namesSet.add(name);
      }
    }

    if (validEntries.length === 0) continue;
    namesSet.add(whoPaid);

    // Corrige el +0,01 € que Settle Up mete al redondear mitades impares en el CSV
    const totalCents = Math.round(totalAmount * 100);
    const sumCents = validEntries.reduce((acc, e) => acc + e.cents, 0);
    const diffCents = sumCents - totalCents;

    if (diffCents !== 0 && Math.abs(diffCents) <= validEntries.length) {
      const step = diffCents > 0 ? -1 : 1;
      for (let k = 0; k < Math.abs(diffCents); k++) {
        const targetIdx = (oddAdjustCount + k) % validEntries.length;
        if (validEntries[targetIdx].cents + step > 0) {
          validEntries[targetIdx].cents += step;
        }
      }
      oddAdjustCount++;
    }

    const shares = validEntries.map((e) => ({
      name: e.name,
      amount: Number((e.cents / 100).toFixed(2)),
    }));

    const rawDateTime =
      idx.dateTime !== -1 ? (cols[idx.dateTime] ?? '').trim() : '';
    const dateISO = parseDateToISO(rawDateTime);

    const rawType =
      idx.type !== -1 ? normHeader(cols[idx.type] ?? 'expense') : 'expense';
    const type: 'expense' | 'settlement' =
      rawType === 'transfer' ||
      rawType === 'transferencia' ||
      rawType === 'settlement' ||
      rawType === 'liquidacion' ||
      rawType === 'pago'
        ? 'settlement'
        : 'expense';

    const description =
      idx.purpose !== -1 ? (cols[idx.purpose] ?? '').trim() : '';
    const rawCat =
      idx.category !== -1 ? (cols[idx.category] ?? '').trim() : '';

    let categoryName = 'Otros gastos';
    let needsReview = false;

    if (type === 'settlement') {
      categoryName = 'Transferencia';
      needsReview = false;
    } else {
      const mappedRawCat = mapExternalCategoryName(rawCat);
      if (mappedRawCat) {
        categoryName = mappedRawCat;
      } else {
        const inferred = classifyMerchantCategory(description);
        categoryName = inferred;
        if (inferred === 'Otros gastos') {
          needsReview = true;
        }
      }
    }

    const externalRef = `su|${rawDateTime}|${whoPaid}|${totalAmount.toFixed(2)}|${description}|${forWhomList.join(';')}`;

    parsed.push({
      whoPaid,
      totalAmount,
      dateISO,
      description,
      categoryName,
      needsReview,
      type,
      shares,
      externalRef,
    });
  }

  return {
    rows: parsed,
    detectedNames: Array.from(namesSet).sort((a, b) => a.localeCompare(b)),
  };
}