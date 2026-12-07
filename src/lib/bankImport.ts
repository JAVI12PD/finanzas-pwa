import type {
  Category,
  CategoryType,
  ImportRule,
  RecurringRule,
  SplitExpense,
  SplitMatchContext,
  Transaction,
  TransactionType,
} from './types';
import { findMatchingImportRule, resolveRuleCategory } from './importRules';
import { classifyMerchantCategory } from './categoryClassifier';

export type { SplitMatchContext };

export type BankSource = 'trade_republic' | 'imaginbank' | 'sabadell';

export type SkipReason =
  | 'already_imported'
  | 'split_expense'
  | 'split_settlement'
  | 'recurring_match'
  | 'existing_tx'
  | 'pending'
  | 'internal_transfer'
  | 'preauth_cancelled';

export interface ParsedBankRow {
  id: string;
  source: BankSource;
  sourceLabel: string;
  filename: string;
  dateISO: string;
  rawConcept: string;
  description: string;
  amountSigned: number;
  amount: number;
  type: TransactionType;
  categoryId: string;
  suggestedCategoryName: string;
  paymentMethod: string;
  isFixed: boolean;
  externalRef: string;
  needsReview: boolean;
  skipReason: SkipReason | null;
  skipLabel: string | null;
  selected: boolean;
  meta: {
    accountIban?: string;
    accountHolderName?: string;
    counterpartyIban?: string;
    counterpartyName?: string;
    mcc?: string;
    trType?: string;
    assetClass?: string;
    balanceAfter?: number;
    rawIndex?: number;
    isPending?: boolean;
    isInternalDirection?: 'inbound' | 'outbound';
    isOwnCounterparty?: boolean;
    pairedInCurrentBatch?: boolean;
    matchedSplitExpenseId?: string;
    matchedSplitDetail?: string;
    isApproximateSplitMatch?: boolean;
    appliedRuleId?: string;
  };
}

function ownIbansStorageKey(userId?: string): string {
  return userId
    ? `finanzas_bank_own_ibans_v2_${userId}`
    : 'finanzas_bank_own_ibans_v1';
}

function ownNamesStorageKey(userId?: string): string {
  return userId
    ? `finanzas_bank_own_names_v1_${userId}`
    : 'finanzas_bank_own_names_v1';
}

export function getSavedOwnIbans(userId?: string): string[] {
  try {
    const raw = localStorage.getItem(ownIbansStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function saveOwnIbans(ibans: string[], userId?: string): void {
  try {
    const unique = Array.from(
      new Set(ibans.map(normalizeIban).filter((v) => v.length >= 10))
    );
    localStorage.setItem(ownIbansStorageKey(userId), JSON.stringify(unique));
  } catch {
    // Ignore storage errors in private mode
  }
}

export function getSavedOwnNames(userId?: string): string[] {
  try {
    const raw = localStorage.getItem(ownNamesStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length >= 3)
      : [];
  } catch {
    return [];
  }
}

export function saveOwnNames(names: string[], userId?: string): void {
  try {
    const seenNorm = new Set<string>();
    const unique: string[] = [];
    for (const rawName of names) {
      const cleaned = cleanSpaces(rawName);
      const norm = normalizeText(cleaned);
      if (cleaned.length < 3 || seenNorm.has(norm)) continue;
      seenNorm.add(norm);
      unique.push(cleaned);
    }
    localStorage.setItem(ownNamesStorageKey(userId), JSON.stringify(unique));
  } catch {
    // Ignore storage errors in private mode
  }
}

function normalizeIban(iban: string): string {
  return iban.replace(/\s+/g, '').toUpperCase();
}

function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function daysBetweenISO(aISO: string, bISO: string): number {
  const pa = aISO.split('-').map(Number);
  const pb = bISO.split('-').map(Number);
  if (pa.length !== 3 || pb.length !== 3) return 9999;
  const utcA = Date.UTC(pa[0], pa[1] - 1, pa[2]);
  const utcB = Date.UTC(pb[0], pb[1] - 1, pb[2]);
  return Math.round((utcA - utcB) / 86400000);
}

function parseDelimitedCSV(text: string, delimiter: ',' | ';'): string[][] {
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

function parseSpanishAmount(raw: string): number {
  const cleaned = raw
    .replace(/EUR|€/gi, '')
    .replace(/\s+/g, '')
    .trim();
  if (!cleaned) return NaN;

  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');
  let normalized = cleaned;
  if (hasComma && hasDot) {
    normalized =
      cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (hasComma) {
    normalized = cleaned.replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, '');
  }

  const num = parseFloat(normalized);
  return isNaN(num) ? NaN : Number(num.toFixed(2));
}

function parseFlexibleAmount(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Number(raw.toFixed(2)) : NaN;
  }
  return parseSpanishAmount(String(raw ?? ''));
}

function parseSpanishDateToISO(raw: string): string | null {
  const s = raw.trim();
  const dmy = s.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  return null;
}

function parseFlexibleDateToISO(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 100000) {
    const utcMs = Date.UTC(1899, 11, 30) + Math.floor(raw) * 86400000;
    return new Date(utcMs).toISOString().slice(0, 10);
  }
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  return parseSpanishDateToISO(String(raw ?? ''));
}

export function resolveCategoryId(
  categories: Category[],
  txType: TransactionType,
  preferredName: string
): string {
  const targetCatType: CategoryType = txType === 'refund' ? 'expense' : txType;
  const pool = categories.filter((c) => c.type === targetCatType);
  const activePool = pool.filter((c) => !c.is_archived);
  const searchPool = activePool.length > 0 ? activePool : pool;

  const normTarget = normalizeText(preferredName);
  const exact = searchPool.find((c) => normalizeText(c.name) === normTarget);
  if (exact) return exact.id;

  const fallbackName =
    targetCatType === 'expense'
      ? 'Otros gastos'
      : targetCatType === 'income'
      ? 'Otros ingresos'
      : 'Otros activos';
  const fallback = searchPool.find(
    (c) => normalizeText(c.name) === normalizeText(fallbackName)
  );
  if (fallback) return fallback.id;

  return searchPool[0]?.id ?? '';
}

function tokenMatchesCorruptedAccent(
  haystackNorm: string,
  token: string
): boolean {
  if (haystackNorm.includes(token)) return true;
  if (token.length < 5) return false;
  for (let i = 1; i < token.length - 1; i++) {
    if ('AEIOU'.includes(token[i])) {
      const gapped = `${token.slice(0, i)} ${token.slice(i + 1)}`;
      if (haystackNorm.includes(gapped)) return true;
    }
  }
  return false;
}

function isOwnCounterparty(
  counterpartyIban: string,
  counterpartyName: string,
  ownIbans: Set<string>,
  ownNames: string | string[]
): boolean {
  const normIban = normalizeIban(counterpartyIban);
  if (normIban && ownIbans.has(normIban)) return true;

  const normCounter = normalizeText(counterpartyName);
  if (!normCounter) return false;

  const candidateNames = Array.isArray(ownNames) ? ownNames : [ownNames];
  for (const rawOwnName of candidateNames) {
    const normProfile = normalizeText(rawOwnName);
    if (!normProfile) continue;
    if (normCounter === normProfile) return true;
    const profileTokens = normProfile.split(' ').filter((t) => t.length >= 2);
    if (
      profileTokens.length >= 2 &&
      profileTokens.every((t) => tokenMatchesCorruptedAccent(normCounter, t))
    ) {
      return true;
    }
  }
  return false;
}

function cleanSpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function isSabadellHeaderRow(cells: string[]): boolean {
  const norm = cells.map((c) => normalizeText(c));
  return (
    norm.includes('CONCEPTO') &&
    norm.includes('IMPORTE') &&
    (norm.includes('SALDO') || norm.includes('SALDO DISPONIBLE')) &&
    (norm.includes('F. OPERATIVA') || norm.includes('FECHA OPERATIVA') || norm.includes('F. VALOR'))
  );
}

function isImaginHeaderRow(cells: string[]): boolean {
  const norm = cells.map((c) => normalizeText(c));
  return (
    norm.includes('CONCEPTO') &&
    norm.includes('FECHA') &&
    norm.includes('IMPORTE') &&
    norm.includes('SALDO DISPONIBLE') &&
    !norm.includes('F. OPERATIVA')
  );
}

function isTradeRepublicHeaderRow(cells: string[]): boolean {
  const lower = cells.map((c) => c.trim().toLowerCase());
  return (
    lower.includes('date') &&
    lower.includes('type') &&
    lower.includes('amount') &&
    lower.includes('transaction_id')
  );
}

function isBinarySpreadsheetBuffer(buffer: ArrayBuffer, filename: string): boolean {
  const bytes = new Uint8Array(buffer);
  const isOle2Xls =
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0;
  const isZipXlsx =
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;
  if (isOle2Xls || isZipXlsx) return true;
  const lower = filename.toLowerCase();
  return lower.endsWith('.xls') || lower.endsWith('.xlsx');
}

function formatMatrixCellForCsv(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'number') return String(cell);
  return String(cell);
}

export function detectBankSource(decodedText: string): BankSource {
  const lines = decodedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 15);

  if (lines.length === 0) {
    throw new Error('El archivo está vacío.');
  }

  const firstCommaCols = parseDelimitedCSV(lines[0], ',')[0];
  if (firstCommaCols && isTradeRepublicHeaderRow(firstCommaCols)) {
    return 'trade_republic';
  }

  for (const line of lines) {
    for (const sep of [';', ',', '\t'] as const) {
      const cols = line.split(sep);
      if (isSabadellHeaderRow(cols)) return 'sabadell';
      if (sep === ';' && isImaginHeaderRow(cols)) return 'imaginbank';
    }
  }

  throw new Error(
    'Formato no reconocido. Sube un extracto de Trade Republic, imaginBank o Banco Sabadell (.csv, .xls o .xlsx).'
  );
}

export async function parseBankCsvFile(
  file: File,
  options: {
    categories: Category[];
    ownIbans: string[];
    ownNames?: string[];
    profileFullName: string;
  }
): Promise<{
  source: BankSource;
  rows: ParsedBankRow[];
  detectedOwnIbans: string[];
  detectedOwnNames: string[];
}> {
  const buffer = await file.arrayBuffer();

  if (isBinarySpreadsheetBuffer(buffer, file.name)) {
    const XLSX = await import('xlsx');
    const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });

    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) continue;
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        raw: true,
        defval: '',
      });
      const sampleRows = matrix.slice(0, 25).map((r) => r.map(formatMatrixCellForCsv));

      if (sampleRows.some(isSabadellHeaderRow)) {
        return parseSabadellMatrix(matrix, file.name, options);
      }
      if (sampleRows[0] && isTradeRepublicHeaderRow(sampleRows[0])) {
        const csvText = matrix
          .map((r) =>
            r
              .map((c) => `"${formatMatrixCellForCsv(c).replace(/"/g, '""')}"`)
              .join(',')
          )
          .join('\n');
        return {
          source: 'trade_republic',
          rows: parseTradeRepublicCSV(csvText, file.name, options),
          detectedOwnIbans: [],
          detectedOwnNames: [],
        };
      }
      if (sampleRows.some(isImaginHeaderRow)) {
        const semiText = matrix
          .map((r) => r.map((c) => formatMatrixCellForCsv(c).replace(/;/g, ' ')).join(';'))
          .join('\n');
        const imgRes = parseImaginBankCSV(semiText, file.name, options);
        return { ...imgRes, detectedOwnNames: [] };
      }
    }

    throw new Error(
      `Formato Excel no reconocido en "${file.name}". Sube un extracto válido de Banco Sabadell, imaginBank o Trade Republic.`
    );
  }

  const decoded = new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');
  const source = detectBankSource(decoded);

  if (source === 'trade_republic') {
    const rows = parseTradeRepublicCSV(decoded, file.name, options);
    return { source, rows, detectedOwnIbans: [], detectedOwnNames: [] };
  }

  if (source === 'sabadell') {
    const sep: ';' | ',' = decoded.includes(';') ? ';' : ',';
    const matrix = parseDelimitedCSV(decoded, sep);
    return parseSabadellMatrix(matrix, file.name, options);
  }

  const imgRes = parseImaginBankCSV(decoded, file.name, options);
  return { ...imgRes, detectedOwnNames: [] };
}

function parseTradeRepublicCSV(
  decoded: string,
  filename: string,
  options: {
    categories: Category[];
    ownIbans: string[];
    ownNames?: string[];
    profileFullName: string;
  }
): ParsedBankRow[] {
  const matrix = parseDelimitedCSV(decoded, ',');
  if (matrix.length < 2) {
    throw new Error(`"${filename}" no contiene movimientos.`);
  }

  const headers = matrix[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name);
  const idx = {
    date: col('date'),
    category: col('category'),
    type: col('type'),
    assetClass: col('asset_class'),
    name: col('name'),
    amount: col('amount'),
    fee: col('fee'),
    tax: col('tax'),
    description: col('description'),
    txId: col('transaction_id'),
    counterpartyName: col('counterparty_name'),
    counterpartyIban: col('counterparty_iban'),
    mcc: col('mcc_code'),
  };

  let maxDateISO = '';
  for (let i = 1; i < matrix.length; i++) {
    const d = (matrix[i]?.[idx.date] ?? '').trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > maxDateISO) {
      maxDateISO = d;
    }
  }

  const ownIbanSet = new Set(options.ownIbans.map(normalizeIban));
  const ownNameCandidates = [options.profileFullName, ...(options.ownNames ?? [])].filter(
    Boolean
  );
  const out: ParsedBankRow[] = [];

  for (let i = 1; i < matrix.length; i++) {
    const r = matrix[i];
    const dateISO = (r[idx.date] ?? '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) continue;

    const trCategory = (r[idx.category] ?? '').trim().toUpperCase();
    const trType = (r[idx.type] ?? '').trim().toUpperCase();
    const assetClass = (r[idx.assetClass] ?? '').trim().toUpperCase();
    const rawName = cleanSpaces(r[idx.name] ?? '');
    const rawDesc = cleanSpaces(r[idx.description] ?? '');
    const rawAmount = parseFloat((r[idx.amount] ?? '').replace(',', '.'));
    const rawFee =
      idx.fee >= 0 ? parseFloat((r[idx.fee] ?? '0').replace(',', '.')) || 0 : 0;
    const rawTax = parseFloat((r[idx.tax] ?? '0').replace(',', '.')) || 0;
    const txId = (r[idx.txId] ?? '').trim();
    const counterpartyName = cleanSpaces(r[idx.counterpartyName] ?? '');
    const counterpartyIban = normalizeIban(r[idx.counterpartyIban] ?? '');
    const mcc = (r[idx.mcc] ?? '').trim();

    if (isNaN(rawAmount)) continue;

    const externalRef = txId
      ? `tr|${txId}`
      : `tr|${dateISO}|${trType}|${rawAmount.toFixed(2)}|${i}`;

    // Comercios como UBER * EATS PENDING mantienen "PENDING" incluso meses después de cobrarse;
    // solo excluimos como pendiente si está en los últimos 5 días del extracto.
    const hasPendingText =
      rawName.toUpperCase().includes('PENDING') ||
      rawDesc.toUpperCase().includes('PENDING');
    const isPending =
      hasPendingText &&
      Math.abs(daysBetweenISO(maxDateISO || dateISO, dateISO)) <= 5;

    let type: TransactionType = 'expense';
    let amountSigned = rawAmount;
    let amount = Number(Math.abs(rawAmount).toFixed(2));
    let description = rawName || rawDesc || trType;
    let suggestedCategoryName = 'Otros gastos';
    let paymentMethod = 'Tarjeta';
    let isFixed = false;
    let needsReview = false;
    let skipReason: SkipReason | null = null;
    let skipLabel: string | null = null;
    let isInternalDirection: 'inbound' | 'outbound' | undefined;
    let isOwn = false;

    if (trType === 'BUY' || (trCategory === 'TRADING' && trType === 'BUY')) {
      type = 'investment';
      amount = Number(Math.abs(rawAmount).toFixed(2));
      paymentMethod = 'Transferencia';
      suggestedCategoryName =
        assetClass === 'FUND'
          ? 'Fondos / ETFs'
          : assetClass === 'STOCK'
          ? 'Acciones'
          : 'Otros activos';
      description = rawName || 'Compra activo Trade Republic';
    } else if (trType === 'SELL') {
      type = 'income';
      amount = Number(Math.abs(rawAmount).toFixed(2));
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros ingresos';
      description = rawName ? `Venta ${rawName}` : 'Venta Trade Republic';
      needsReview = true;
    } else if (
      trType === 'INTEREST_PAYMENT' ||
      trType === 'BENEFITS_SAVEBACK' ||
      trType === 'DIVIDEND' ||
      trType === 'REFERRAL' ||
      trType === 'REWARD' ||
      trType === 'BONUS'
    ) {
      const net = Number((rawAmount + rawTax).toFixed(2));
      amountSigned = net;
      amount = Math.max(0, net);
      type = 'income';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros ingresos';
      if (trType === 'INTEREST_PAYMENT') {
        description = 'Intereses Trade Republic';
      } else if (trType === 'BENEFITS_SAVEBACK') {
        description = rawName ? `Saveback ${rawName}` : 'Saveback Trade Republic';
      } else if (trType === 'DIVIDEND') {
        description = rawName ? `Dividendo ${rawName}` : 'Dividendo Trade Republic';
      } else {
        description = rawName
          ? `Bonus ${rawName} · Trade Republic`
          : 'Bonus / Recompensa Trade Republic';
      }
    } else if (
      trType === 'TRANSFER_INBOUND' ||
      trType === 'TRANSFER_INSTANT_INBOUND' ||
      trType === 'TRANSFER_OUTBOUND' ||
      trType === 'TRANSFER_INSTANT_OUTBOUND'
    ) {
      const inbound = trType.includes('INBOUND');
      isInternalDirection = inbound ? 'inbound' : 'outbound';
      paymentMethod = 'Transferencia';
      isOwn = isOwnCounterparty(
        counterpartyIban,
        counterpartyName || rawName,
        ownIbanSet,
        ownNameCandidates
      );

      if (rawAmount >= 0) {
        type = 'income';
        suggestedCategoryName = 'Otros ingresos';
        description = counterpartyName
          ? `Transferencia de ${counterpartyName}`
          : rawDesc || 'Transferencia recibida';
      } else {
        type = 'expense';
        amount = Number(Math.abs(rawAmount).toFixed(2));
        description = counterpartyName
          ? `Transferencia a ${counterpartyName}`
          : rawDesc || 'Transferencia enviada';
        suggestedCategoryName = 'Otros gastos';
        needsReview = !isOwn;
      }

      if (isOwn) {
        skipReason = 'internal_transfer';
        skipLabel = 'Traspaso interno (propio)';
      }
    } else {
      // CARD_TRANSACTION, CARD_TRANSACTION_INTERNATIONAL, etc.
      paymentMethod = 'Tarjeta';
      const cleanedName = cleanSpaces(
        rawName.replace(/\s+PENDING$/i, '') || rawDesc
      );
      description =
        cleanedName.toUpperCase() === 'WWW.AMAZON' && rawDesc
          ? rawDesc
          : cleanedName || 'Pago tarjeta';
      suggestedCategoryName = classifyMerchantCategory(
        cleanedName === rawDesc ? cleanedName : `${cleanedName} | ${rawDesc}`,
        mcc
      );

      if (rawAmount > 0) {
        type = 'refund';
        amount = Number(rawAmount.toFixed(2));
      } else {
        type = 'expense';
        amount = Number(Math.abs(rawAmount).toFixed(2));
      }

      if (suggestedCategoryName === 'Otros gastos') {
        needsReview = true;
      }
    }

    if (isPending) {
      skipReason = 'pending';
      skipLabel = 'Pendiente de liquidar';
    }

    const categoryId = resolveCategoryId(
      options.categories,
      type,
      suggestedCategoryName
    );

    out.push({
      id: `tr-${i}-${externalRef}`,
      source: 'trade_republic',
      sourceLabel: 'Trade Republic',
      filename,
      dateISO,
      rawConcept: rawName || rawDesc,
      description,
      amountSigned,
      amount,
      type,
      categoryId,
      suggestedCategoryName,
      paymentMethod,
      isFixed,
      externalRef,
      needsReview,
      skipReason,
      skipLabel,
      selected: skipReason === null && amount > 0,
      meta: {
        counterpartyIban: counterpartyIban || undefined,
        counterpartyName: counterpartyName || undefined,
        mcc: mcc || undefined,
        trType,
        assetClass: assetClass || undefined,
        isPending: isPending || undefined,
        isInternalDirection,
        isOwnCounterparty: isOwn,
      },
    });

    // Trade Republic cobra 1,00 € aparte en compras/ventas puntuales en la columna "fee"
    if ((trType === 'BUY' || trType === 'SELL') && rawFee < -0.005) {
      const feeAmount = Number(Math.abs(rawFee).toFixed(2));
      const feeExternalRef = `${externalRef}|fee`;
      out.push({
        id: `tr-${i}-${feeExternalRef}`,
        source: 'trade_republic',
        sourceLabel: 'Trade Republic',
        filename,
        dateISO,
        rawConcept: `Comisión ${rawName || 'Trade Republic'}`,
        description: rawName
          ? `Comisión compra ${rawName}`
          : 'Comisión Trade Republic',
        amountSigned: -feeAmount,
        amount: feeAmount,
        type: 'expense',
        categoryId: resolveCategoryId(options.categories, 'expense', 'Otros gastos'),
        suggestedCategoryName: 'Otros gastos',
        paymentMethod: 'Transferencia',
        isFixed: false,
        externalRef: feeExternalRef,
        needsReview: false,
        skipReason: isPending ? 'pending' : null,
        skipLabel: isPending ? 'Pendiente de liquidar' : null,
        selected: !isPending && feeAmount > 0,
        meta: {
          trType: `${trType}_FEE`,
          assetClass: assetClass || undefined,
          isPending: isPending || undefined,
        },
      });
    }
  }

  return out;
}

function parseImaginBankCSV(
  decoded: string,
  filename: string,
  options: {
    categories: Category[];
    ownIbans: string[];
    profileFullName: string;
  }
): {
  source: BankSource;
  rows: ParsedBankRow[];
  detectedOwnIbans: string[];
} {
  const matrix = parseDelimitedCSV(decoded, ';');
  let headerIdx = -1;
  const detectedOwnIbans: string[] = [];

  for (let i = 0; i < Math.min(matrix.length, 6); i++) {
    const normRow = matrix[i].map((c) => normalizeText(c));
    if (normRow[0] === 'IBAN' && matrix[i + 1]?.[0]) {
      const candidate = normalizeIban(matrix[i + 1][0]);
      if (/^[A-Z]{2}\d{10,}$/.test(candidate)) {
        detectedOwnIbans.push(candidate);
      }
    }
    if (
      normRow.includes('CONCEPTO') &&
      normRow.includes('FECHA') &&
      normRow.includes('IMPORTE') &&
      normRow.includes('SALDO DISPONIBLE')
    ) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1 || headerIdx + 1 >= matrix.length) {
    throw new Error(
      `No se encontró la cabecera esperada de imaginBank en "${filename}".`
    );
  }

  const headers = matrix[headerIdx].map((h) => normalizeText(h));
  const idxConcept = headers.indexOf('CONCEPTO');
  const idxDate = headers.indexOf('FECHA');
  const idxAmount = headers.indexOf('IMPORTE');
  const idxBalance = headers.indexOf('SALDO DISPONIBLE');

  const occurrenceCounter = new Map<string, number>();
  const rawRows: ParsedBankRow[] = [];

  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const r = matrix[i];
    const rawConcept = cleanSpaces(r[idxConcept] ?? '');
    const dateISO = parseSpanishDateToISO(r[idxDate] ?? '');
    const amountSigned = parseSpanishAmount(r[idxAmount] ?? '');
    const balanceAfter = parseSpanishAmount(r[idxBalance] ?? '');

    if (!rawConcept || !dateISO || isNaN(amountSigned) || isNaN(balanceAfter)) {
      continue;
    }

    const normConcept = normalizeText(rawConcept);
    const baseKey = `img|${dateISO}|${amountSigned.toFixed(2)}|${balanceAfter.toFixed(2)}|${normConcept}`;
    const count = (occurrenceCounter.get(baseKey) ?? 0) + 1;
    occurrenceCounter.set(baseKey, count);
    const externalRef = count === 1 ? baseKey : `${baseKey}#${count}`;

    const amount = Number(Math.abs(amountSigned).toFixed(2));
    let type: TransactionType = amountSigned >= 0 ? 'income' : 'expense';
    let description = rawConcept;
    let suggestedCategoryName = 'Otros gastos';
    let paymentMethod = 'Tarjeta';
    let isFixed = false;
    let needsReview = false;
    let skipReason: SkipReason | null = null;
    let skipLabel: string | null = null;
    let isInternalDirection: 'inbound' | 'outbound' | undefined;

    if (normConcept.startsWith('NOMINA')) {
      type = 'income';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Nómina';
      description = 'Nómina';
    } else if (
      normConcept.startsWith('PREST. DESEMPLEO') ||
      normConcept.startsWith('DEVOLUCION HACIENDA') ||
      normConcept.startsWith('TRANSF. A SU FAVOR')
    ) {
      type = 'income';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros ingresos';
      if (normConcept.startsWith('TRANSF. A SU FAVOR')) needsReview = true;
    } else if (
      /\bTRADE\b/i.test(normConcept) ||
      normConcept.includes('TRADE REPUBLIC')
    ) {
      type = 'expense';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros gastos';
      skipReason = 'internal_transfer';
      skipLabel = 'Traspaso interno (Trade Republic)';
      isInternalDirection = 'outbound';
    } else if (normConcept.startsWith('PAGO TRANSFERENCIAS')) {
      paymentMethod = 'Transferencia';
      isInternalDirection = amountSigned < 0 ? 'outbound' : 'inbound';
      type = amountSigned >= 0 ? 'income' : 'expense';
      suggestedCategoryName = amountSigned >= 0 ? 'Otros ingresos' : 'Otros gastos';
      needsReview = true;
    } else if (normConcept.startsWith('TRANSFER INMEDIATA')) {
      paymentMethod = 'Transferencia';
      isInternalDirection = amountSigned >= 0 ? 'inbound' : 'outbound';
      type = amountSigned >= 0 ? 'income' : 'expense';
      suggestedCategoryName = amountSigned >= 0 ? 'Otros ingresos' : 'Otros gastos';
      needsReview = true;
    } else if (normConcept.startsWith('BIZUM ENVIADO')) {
      type = 'expense';
      paymentMethod = 'Bizum';
      suggestedCategoryName = 'Otros gastos';
      description = 'Bizum enviado';
      needsReview = true;
    } else if (normConcept.startsWith('BIZUM RECIBIDO')) {
      type = 'refund';
      paymentMethod = 'Bizum';
      suggestedCategoryName = 'Otros gastos';
      description = 'Bizum recibido';
      needsReview = true;
    } else if (
      normConcept.startsWith('REINTEGRO CON CODIG') ||
      normConcept.startsWith('REINT.CAJERO')
    ) {
      type = 'expense';
      paymentMethod = 'Efectivo';
      suggestedCategoryName = 'Otros gastos';
      description = 'Retirada en cajero (efectivo)';
      needsReview = false;
    } else {
      paymentMethod = 'Tarjeta';
      suggestedCategoryName = classifyMerchantCategory(rawConcept);
      if (amountSigned > 0) {
        type = 'refund';
      } else {
        type = 'expense';
      }
      if (suggestedCategoryName === 'Otros gastos' && !normConcept.startsWith('DEVOLUCION COMPRA')) {
        needsReview = true;
      }
    }

    const categoryId = resolveCategoryId(
      options.categories,
      type,
      suggestedCategoryName
    );

    rawRows.push({
      id: `img-${i}-${externalRef}`,
      source: 'imaginbank',
      sourceLabel: 'imaginBank',
      filename,
      dateISO,
      rawConcept,
      description,
      amountSigned,
      amount,
      type,
      categoryId,
      suggestedCategoryName,
      paymentMethod,
      isFixed,
      externalRef,
      needsReview,
      skipReason,
      skipLabel,
      selected: skipReason === null && amount > 0,
      meta: {
        accountIban: detectedOwnIbans[0],
        balanceAfter,
        rawIndex: i,
        isInternalDirection,
      },
    });
  }

  // Emparejar pre-autorizaciones de gasolinera (-150/+150 y similares) y retenciones PENDING
  markImaginPreauthorizations(rawRows, options.categories);

  return { source: 'imaginbank', rows: rawRows, detectedOwnIbans };
}

function markImaginPreauthorizations(
  rows: ParsedBankRow[],
  categories: Category[]
): void {
  const consumedIds = new Set<string>();

  // 1. Preautorizaciones con "DEVOLUCION COMPRA" (+150 € / +20 €)
  for (const refundRow of rows) {
    if (normalizeText(refundRow.rawConcept) !== 'DEVOLUCION COMPRA') continue;
    if (refundRow.amountSigned <= 0) continue;

    const matchPreauth = rows.find((cand) => {
      if (consumedIds.has(cand.id) || cand.id === refundRow.id) return false;
      if (cand.amountSigned >= 0) return false;
      if (Math.abs(cand.amount - refundRow.amount) > 0.01) return false;
      if (Math.abs(daysBetweenISO(cand.dateISO, refundRow.dateISO)) > 1) {
        return false;
      }
      const norm = normalizeText(cand.rawConcept);
      return (
        norm.includes('PLENERGY') ||
        norm.includes('PLENOIL') ||
        norm.includes('ESTACION') ||
        norm.includes('ALCAMPO') ||
        /\bUS\d+\b/.test(norm) ||
        norm.includes('E.S.') ||
        norm.includes('E S ') ||
        norm.includes('REPSOL') ||
        norm.includes('CEPSA') ||
        norm.includes('MOEVE')
      );
    });

    if (!matchPreauth) continue;

    consumedIds.add(refundRow.id);
    consumedIds.add(matchPreauth.id);

    refundRow.skipReason = 'preauth_cancelled';
    refundRow.skipLabel = 'Preautorización anulada';
    refundRow.selected = false;
    refundRow.needsReview = false;

    matchPreauth.skipReason = 'preauth_cancelled';
    matchPreauth.skipLabel = 'Preautorización anulada';
    matchPreauth.selected = false;
    matchPreauth.needsReview = false;

    // Enriquecer la fila "COMPRA CON TARJETA" asociada del mismo día como gasolina
    const cardRow = rows.find((cand) => {
      if (consumedIds.has(cand.id)) return false;
      if (cand.amountSigned >= 0) return false;
      if (normalizeText(cand.rawConcept) !== 'COMPRA CON TARJETA') return false;
      return Math.abs(daysBetweenISO(cand.dateISO, refundRow.dateISO)) <= 1;
    });

    if (cardRow) {
      consumedIds.add(cardRow.id);
      cardRow.description = `${matchPreauth.rawConcept} (Repostaje)`;
      cardRow.suggestedCategoryName = 'Transporte / Coche';
      cardRow.categoryId = resolveCategoryId(
        categories,
        'expense',
        'Transporte / Coche'
      );
      cardRow.needsReview = false;
    }
  }

  // 2. Retenciones exactas PENDING / verificación (ej. UBR* PENDING.UBER -44/+44 o Clouding -1/+1)
  for (const posRow of rows) {
    if (consumedIds.has(posRow.id) || posRow.amountSigned <= 0) continue;
    const posNorm = normalizeText(posRow.rawConcept);
    if (
      !posNorm.includes('PENDING') &&
      !posNorm.includes('CLOUDING') &&
      !posNorm.includes('UBER')
    ) {
      continue;
    }

    const negRow = rows.find((cand) => {
      if (consumedIds.has(cand.id) || cand.id === posRow.id) return false;
      if (cand.amountSigned >= 0) return false;
      if (Math.abs(cand.amount - posRow.amount) > 0.01) return false;
      const diff = Math.abs(daysBetweenISO(posRow.dateISO, cand.dateISO));
      if (diff > 15) return false;
      const negNorm = normalizeText(cand.rawConcept);
      if (posNorm.includes('PENDING') && negNorm.includes('PENDING')) return true;
      if (posNorm.includes('UBER') && negNorm.includes('UBER')) return true;
      if (posNorm.includes('CLOUDING') && negNorm.includes('CLOUDING')) return true;
      return false;
    });

    if (negRow) {
      consumedIds.add(posRow.id);
      consumedIds.add(negRow.id);
      posRow.skipReason = 'preauth_cancelled';
      posRow.skipLabel = 'Retención anulada';
      posRow.selected = false;
      posRow.needsReview = false;

      negRow.skipReason = 'preauth_cancelled';
      negRow.skipLabel = 'Retención anulada';
      negRow.selected = false;
      negRow.needsReview = false;
    }
  }
}

function stripSabadellCardPrefix(rawConcept: string): string {
  return cleanSpaces(
    rawConcept
      .replace(
        /^(?:ANUL\s+COMPRA\s+TARJ\.|COMPRA\s+TARJ\.|DEVOLUCION(?:\s+TAR\.)?)\s*[0-9X*]*\s*/i,
        ''
      )
      .replace(/^\d{2}\.\d{2}\s+/, '')
      .replace(/\s+PENDING$/i, '')
  );
}

function cleanSabadellTitleCaseConcept(rawConcept: string): string {
  return cleanSpaces(rawConcept.replace(/^NOMINA(?:\s+DE)?\s+/i, 'Nómina · '));
}

function parseSabadellMatrix(
  matrix: unknown[][],
  filename: string,
  options: {
    categories: Category[];
    ownIbans: string[];
    ownNames?: string[];
    profileFullName: string;
  }
): {
  source: BankSource;
  rows: ParsedBankRow[];
  detectedOwnIbans: string[];
  detectedOwnNames: string[];
} {
  let headerIdx = -1;
  const detectedOwnIbans: string[] = [];
  let detectedHolderName = '';

  for (let i = 0; i < Math.min(matrix.length, 25); i++) {
    const rowStrings = (matrix[i] ?? []).map((c) => formatMatrixCellForCsv(c));
    const normRow = rowStrings.map((c) => normalizeText(c));

    if (normRow[0]?.startsWith('CUENTA')) {
      for (const cell of rowStrings.slice(1)) {
        const candidate = normalizeIban(cell);
        if (/^[A-Z]{2}\d{10,}$/.test(candidate)) {
          detectedOwnIbans.push(candidate);
          break;
        }
      }
    }

    if (normRow[0]?.startsWith('TITULAR') && rowStrings[1]) {
      const cleanedHolder = cleanSpaces(rowStrings[1].replace(/\*/g, ' '));
      if (cleanedHolder.length >= 3) detectedHolderName = cleanedHolder;
    }

    if (isSabadellHeaderRow(rowStrings)) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1 || headerIdx + 1 >= matrix.length) {
    throw new Error(
      `No se encontró la cabecera esperada de Banco Sabadell en "${filename}".`
    );
  }

  const headers = (matrix[headerIdx] ?? []).map((h) =>
    normalizeText(formatMatrixCellForCsv(h))
  );
  const idxDate = headers.findIndex(
    (h) => h === 'F. OPERATIVA' || h === 'FECHA OPERATIVA' || h === 'F. VALOR'
  );
  const idxConcept = headers.indexOf('CONCEPTO');
  const idxAmount = headers.indexOf('IMPORTE');
  const idxBalance = headers.findIndex(
    (h) => h === 'SALDO' || h === 'SALDO DISPONIBLE'
  );
  const idxRef1 = headers.indexOf('REFERENCIA 1');
  const idxRef2 = headers.indexOf('REFERENCIA 2');

  if (idxDate < 0 || idxConcept < 0 || idxAmount < 0) {
    throw new Error(`Faltan columnas obligatorias de Sabadell en "${filename}".`);
  }

  const occurrenceCounter = new Map<string, number>();
  const rawRows: ParsedBankRow[] = [];

  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const r = matrix[i] ?? [];
    const dateISO = parseFlexibleDateToISO(r[idxDate]);
    const rawConcept = cleanSpaces(formatMatrixCellForCsv(r[idxConcept]));
    const amountSigned = parseFlexibleAmount(r[idxAmount]);
    const parsedBalance =
      idxBalance >= 0 ? parseFlexibleAmount(r[idxBalance]) : NaN;
    const balanceAfter = isNaN(parsedBalance) ? undefined : parsedBalance;

    if (!dateISO || !rawConcept || isNaN(amountSigned)) continue;

    const ref1 = idxRef1 >= 0 ? cleanSpaces(formatMatrixCellForCsv(r[idxRef1])) : '';
    const ref2 = idxRef2 >= 0 ? cleanSpaces(formatMatrixCellForCsv(r[idxRef2])) : '';
    const normConcept = normalizeText(rawConcept);
    const balKey =
      balanceAfter !== undefined
        ? balanceAfter.toFixed(2)
        : cleanSpaces(`${ref1}|${ref2}`) || 'nb';
    const baseKey = `sbd|${dateISO}|${amountSigned.toFixed(2)}|${balKey}|${normConcept}`;
    const count = (occurrenceCounter.get(baseKey) ?? 0) + 1;
    occurrenceCounter.set(baseKey, count);
    const externalRef = count === 1 ? baseKey : `${baseKey}#${count}`;

    const amount = Number(Math.abs(amountSigned).toFixed(2));
    let type: TransactionType = amountSigned >= 0 ? 'income' : 'expense';
    let description = rawConcept;
    let suggestedCategoryName = amountSigned >= 0 ? 'Otros ingresos' : 'Otros gastos';
    let paymentMethod = 'Tarjeta';
    let isFixed = false;
    let needsReview = false;
    let skipReason: SkipReason | null = null;
    let skipLabel: string | null = null;
    let isInternalDirection: 'inbound' | 'outbound' | undefined;
    let isOwn = false;
    let counterpartyName = '';

    if (normConcept.startsWith('NOMINA')) {
      type = 'income';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Nómina';
      description = cleanSabadellTitleCaseConcept(rawConcept);
    } else if (
      normConcept.startsWith('SUBSIDIO DESEMPLEO') ||
      normConcept.startsWith('PREST. DESEMPLEO') ||
      normConcept.startsWith('TRANSFERENCIA DEVOLUCIONES TRIBUTARIAS') ||
      normConcept.startsWith('DEVOLUCION HACIENDA')
    ) {
      type = 'income';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros ingresos';
      if (normConcept.startsWith('SUBSIDIO DESEMPLEO')) {
        description = 'Subsidio desempleo (SEPE)';
      } else if (normConcept.includes('TRIBUTARIAS') || normConcept.includes('HACIENDA')) {
        description = 'Devolución Agencia Tributaria';
      }
    } else if (normConcept.startsWith('BONIFIC. COMISION')) {
      type = amountSigned >= 0 ? 'refund' : 'expense';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros gastos';
      description = 'Bonificación comisión cuenta';
    } else if (normConcept.startsWith('INTERESES Y/O COMISIONES')) {
      type = amountSigned >= 0 ? 'income' : 'expense';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = amountSigned >= 0 ? 'Otros ingresos' : 'Otros gastos';
      description =
        amountSigned >= 0 ? 'Intereses cuenta' : 'Comisión / intereses cuenta';
    } else if (normConcept.startsWith('INGRESO EFECTIVO')) {
      type = 'income';
      paymentMethod = 'Efectivo';
      suggestedCategoryName = 'Otros ingresos';
      description = 'Ingreso efectivo cajero';
      needsReview = true;
    } else if (normConcept.startsWith('REINTEGRO CAJERO')) {
      type = 'expense';
      paymentMethod = 'Efectivo';
      suggestedCategoryName = 'Otros gastos';
      description = 'Retirada en cajero (efectivo)';
    } else if (normConcept.startsWith('ENVIO DE INSTANT MONEY')) {
      type = 'expense';
      paymentMethod = 'Efectivo';
      suggestedCategoryName = 'Otros gastos';
      description = 'Instant Money (cajero/efectivo)';
    } else if (normConcept.startsWith('COMISION ') || normConcept.startsWith('COMISIÓN ')) {
      type = 'expense';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros gastos';
    } else if (normConcept.startsWith('ABONO BIZUM')) {
      type = 'refund';
      paymentMethod = 'Bizum';
      suggestedCategoryName = 'Otros gastos';
      description = cleanSpaces(rawConcept.replace(/^ABONO BIZUM(?:\s+DE)?\s+/i, 'Bizum de '));
      needsReview = true;
    } else if (normConcept.startsWith('PAGO BIZUM')) {
      type = 'expense';
      paymentMethod = 'Bizum';
      suggestedCategoryName = 'Otros gastos';
      description = cleanSpaces(rawConcept.replace(/^PAGO BIZUM\s+/i, 'Bizum a '));
      needsReview = true;
    } else if (normConcept.startsWith('COMPRA BIZUM')) {
      const merchant = cleanSpaces(rawConcept.replace(/^COMPRA BIZUM\s+/i, ''));
      paymentMethod = 'Bizum';
      type = amountSigned > 0 ? 'refund' : 'expense';
      description = merchant || rawConcept;
      suggestedCategoryName = classifyMerchantCategory(merchant || rawConcept);
      if (suggestedCategoryName === 'Otros gastos') needsReview = true;
    } else if (normConcept.startsWith('PARA AHORRO SABADELL')) {
      type = amountSigned >= 0 ? 'refund' : 'expense';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros gastos';
      description = 'Hucha / Ahorro Sabadell';
      isInternalDirection = amountSigned < 0 ? 'outbound' : 'inbound';
      skipReason = 'internal_transfer';
      skipLabel = 'Traspaso interno (Hucha Sabadell)';
      needsReview = false;
    } else if (normConcept.startsWith('TRASPASO')) {
      type = amountSigned >= 0 ? 'refund' : 'expense';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros gastos';
      isInternalDirection = amountSigned < 0 ? 'outbound' : 'inbound';
      const cleanedTr = cleanSpaces(
        rawConcept.replace(/\s+[A-Z0-9]{14,}$/i, '')
      );
      description =
        amountSigned < 0
          ? cleanedTr.replace(/^TRASPASO A\s+/i, 'Traspaso a ')
          : cleanedTr.replace(/^TRASPASO\s+/i, 'Traspaso desde ');
      // No se omiten salvo que en la misma carga venga el extracto de la otra subcuenta (applyCrossCsvTransferMatches)
      needsReview = true;
    } else if (
      normConcept.startsWith('TRANSFERENCIA') ||
      normConcept.startsWith('ABONO TRANSFERENCIA')
    ) {
      paymentMethod = 'Transferencia';
      isInternalDirection = amountSigned < 0 ? 'outbound' : 'inbound';
      counterpartyName = cleanSpaces(
        rawConcept.replace(
          /^(?:ABONO\s+TRANSFERENCIA(?:\s+DE)?|TRANSFERENCIA(?:\s+DE|\s+A)?)\s+/i,
          ''
        )
      );
      isOwn = isOwnCounterparty(
        '',
        counterpartyName,
        new Set(options.ownIbans.map(normalizeIban)),
        [options.profileFullName, detectedHolderName, ...(options.ownNames ?? [])].filter(
          Boolean
        )
      );
      if (amountSigned >= 0) {
        type = 'income';
        suggestedCategoryName = 'Otros ingresos';
        description = counterpartyName
          ? `Transferencia de ${counterpartyName}`
          : rawConcept;
      } else {
        type = 'expense';
        suggestedCategoryName = 'Otros gastos';
        description = counterpartyName
          ? `Transferencia a ${counterpartyName}`
          : rawConcept;
      }
      needsReview = true;
    } else if (normConcept.startsWith('PRESTAMOS')) {
      type = amountSigned >= 0 ? 'income' : 'expense';
      paymentMethod = 'Domiciliación';
      suggestedCategoryName = amountSigned >= 0 ? 'Otros ingresos' : 'Otros gastos';
      isFixed = normConcept.includes('ADEUDO CUOTA');
      needsReview = true;
    } else if (normConcept.startsWith('IMPUESTOS')) {
      type = amountSigned >= 0 ? 'refund' : 'expense';
      paymentMethod = 'Transferencia';
      suggestedCategoryName = 'Otros gastos';
      needsReview = true;
    } else if (normConcept.startsWith('ADEUDO RECIBO')) {
      const merchant = cleanSpaces(rawConcept.replace(/^ADEUDO RECIBO\s+/i, ''));
      type = 'expense';
      paymentMethod = 'Domiciliación';
      description = merchant ? `Recibo · ${merchant}` : rawConcept;
      suggestedCategoryName = classifyMerchantCategory(merchant || rawConcept);
      if (suggestedCategoryName === 'Otros gastos') needsReview = true;
    } else if (normConcept.startsWith('ANUL COMPRA TARJ')) {
      const merchant = stripSabadellCardPrefix(rawConcept);
      type = 'refund';
      paymentMethod = 'Tarjeta';
      description = merchant ? `Anulación · ${merchant}` : rawConcept;
      suggestedCategoryName = classifyMerchantCategory(merchant || rawConcept);
      if (suggestedCategoryName === 'Otros gastos') needsReview = true;
    } else if (normConcept.startsWith('ANUL.') || normConcept.startsWith('ANULACION')) {
      type = amountSigned >= 0 ? 'refund' : 'expense';
      paymentMethod =
        normConcept.includes('CAJERO') || normConcept.includes('INSTANT MONEY')
          ? 'Efectivo'
          : 'Tarjeta';
      suggestedCategoryName = 'Otros gastos';
      description = cleanSpaces(rawConcept.replace(/^ANUL\.?(?:ACION)?(?:\s+DE)?\s*/i, 'Anulación · '));
      needsReview = true;
    } else if (normConcept.startsWith('DEVOLUCION')) {
      const merchant = stripSabadellCardPrefix(rawConcept);
      type = 'refund';
      paymentMethod = 'Tarjeta';
      description = merchant ? `Devolución · ${merchant}` : rawConcept;
      suggestedCategoryName = classifyMerchantCategory(merchant || rawConcept);
      if (suggestedCategoryName === 'Otros gastos') needsReview = true;
    } else if (normConcept.startsWith('COMPRA TARJ')) {
      const merchant = stripSabadellCardPrefix(rawConcept);
      paymentMethod = 'Tarjeta';
      type = amountSigned > 0 ? 'refund' : 'expense';
      description = merchant || rawConcept;
      suggestedCategoryName = classifyMerchantCategory(merchant || rawConcept);
      if (suggestedCategoryName === 'Otros gastos') needsReview = true;
    } else {
      paymentMethod = normConcept.includes('TRANSFER') ? 'Transferencia' : 'Tarjeta';
      type = amountSigned > 0 ? 'income' : 'expense';
      suggestedCategoryName =
        amountSigned > 0 ? 'Otros ingresos' : classifyMerchantCategory(rawConcept);
      if (amountSigned <= 0 && suggestedCategoryName === 'Otros gastos') {
        needsReview = true;
      }
    }

    const categoryId = resolveCategoryId(
      options.categories,
      type,
      suggestedCategoryName
    );

    rawRows.push({
      id: `sbd-${i}-${externalRef}`,
      source: 'sabadell',
      sourceLabel: 'Banco Sabadell',
      filename,
      dateISO,
      rawConcept,
      description,
      amountSigned,
      amount,
      type,
      categoryId,
      suggestedCategoryName,
      paymentMethod,
      isFixed,
      externalRef,
      needsReview,
      skipReason,
      skipLabel,
      selected: skipReason === null && amount > 0,
      meta: {
        accountIban: detectedOwnIbans[0],
        accountHolderName: detectedHolderName || undefined,
        counterpartyName: counterpartyName || undefined,
        balanceAfter,
        rawIndex: i,
        isInternalDirection,
        isOwnCounterparty: isOwn,
      },
    });
  }

  markSabadellCancellations(rawRows);

  return {
    source: 'sabadell',
    rows: rawRows,
    detectedOwnIbans,
    detectedOwnNames: detectedHolderName ? [detectedHolderName] : [],
  };
}

function markSabadellCancellations(rows: ParsedBankRow[]): void {
  const consumedIds = new Set<string>();

  for (const posRow of rows) {
    if (consumedIds.has(posRow.id) || posRow.amountSigned <= 0) continue;
    const posNorm = normalizeText(posRow.rawConcept);
    if (!posNorm.startsWith('ANUL COMPRA TARJ')) continue;

    const posMerchantTokens = normalizeText(stripSabadellCardPrefix(posRow.rawConcept))
      .split(/[\s-]+/)
      .filter((t) => t.length >= 3);

    const matchDebit = rows.find((cand) => {
      if (consumedIds.has(cand.id) || cand.id === posRow.id) return false;
      if (cand.amountSigned >= 0) return false;
      if (Math.abs(cand.amount - posRow.amount) > 0.01) return false;
      if (Math.abs(daysBetweenISO(posRow.dateISO, cand.dateISO)) > 15) return false;
      const candNorm = normalizeText(stripSabadellCardPrefix(cand.rawConcept));
      return posMerchantTokens.some((tok) => candNorm.includes(tok));
    });

    if (!matchDebit) continue;

    consumedIds.add(posRow.id);
    consumedIds.add(matchDebit.id);

    for (const row of [posRow, matchDebit]) {
      row.skipReason = 'preauth_cancelled';
      row.skipLabel = 'Compra anulada';
      row.selected = false;
      row.needsReview = false;
    }
  }
}

export function applyCrossCsvTransferMatches(
  rows: ParsedBankRow[],
  ownIbans: string[],
  profileFullName: string,
  extraOwnNames: string[] = []
): ParsedBankRow[] {
  const ownSet = new Set(ownIbans.map(normalizeIban));
  const ownNamesSet = new Set<string>();
  if (profileFullName.trim()) ownNamesSet.add(profileFullName.trim());
  for (const name of extraOwnNames) {
    if (name.trim()) ownNamesSet.add(name.trim());
  }

  for (const r of rows) {
    if (r.meta.accountIban) ownSet.add(normalizeIban(r.meta.accountIban));
    if (r.meta.accountHolderName) ownNamesSet.add(r.meta.accountHolderName);
  }
  const ownNames = Array.from(ownNamesSet);

  const next = rows.map((r) => ({ ...r, meta: { ...r.meta } }));

  // Re-evaluar si alguna transferencia entre bancos subidos coincide con IBAN o titular propios
  for (const r of next) {
    if (r.source === 'trade_republic' && r.meta.isInternalDirection) {
      const own = isOwnCounterparty(
        r.meta.counterpartyIban ?? '',
        r.meta.counterpartyName ?? '',
        ownSet,
        ownNames
      );
      if (own && r.skipReason === null) {
        r.meta.isOwnCounterparty = true;
        r.skipReason = 'internal_transfer';
        r.skipLabel = 'Traspaso interno (propio)';
        r.selected = false;
        r.needsReview = false;
      }
    }
  }

  const trInbound = next.filter(
    (r) =>
      r.source === 'trade_republic' &&
      r.meta.isInternalDirection === 'inbound' &&
      r.meta.isOwnCounterparty
  );
  const trOutbound = next.filter(
    (r) =>
      r.source === 'trade_republic' &&
      r.meta.isInternalDirection === 'outbound' &&
      r.meta.isOwnCounterparty
  );

  const usedIds = new Set<string>();

  const pairCrossTransfer = (
    rowA: ParsedBankRow,
    candidates: ParsedBankRow[],
    label: string
  ) => {
    const match = candidates
      .filter((cand) => !usedIds.has(cand.id) && cand.id !== rowA.id && cand.filename !== rowA.filename)
      .filter((cand) => Math.abs(cand.amount - rowA.amount) <= 0.01)
      .filter((cand) => Math.abs(daysBetweenISO(rowA.dateISO, cand.dateISO)) <= 4)
      .sort(
        (a, b) =>
          Math.abs(daysBetweenISO(rowA.dateISO, a.dateISO)) -
          Math.abs(daysBetweenISO(rowA.dateISO, b.dateISO))
      )[0];

    if (!match) return;
    usedIds.add(rowA.id);
    usedIds.add(match.id);

    for (const row of [rowA, match]) {
      row.skipReason = 'internal_transfer';
      row.skipLabel = label;
      row.selected = false;
      row.needsReview = false;
      row.meta.pairedInCurrentBatch = true;
    }
  };

  for (const row of next) {
    if ((row.source !== 'imaginbank' && row.source !== 'sabadell') || row.isFixed) continue;
    if (usedIds.has(row.id)) continue;
    const norm = normalizeText(row.rawConcept);
    const shortBank = row.source === 'imaginbank' ? 'imagin' : 'Sabadell';

    if (row.amountSigned < 0) {
      const isOutgoingTransfer =
        row.meta.isInternalDirection === 'outbound' ||
        norm.startsWith('PAGO TRANSFERENCIAS') ||
        norm.startsWith('TRANSFER') ||
        norm.startsWith('TRASPASO') ||
        norm.includes('TRADE');
      if (isOutgoingTransfer) {
        pairCrossTransfer(row, trInbound, `Traspaso interno (${shortBank} → TR)`);
      }
    } else if (row.amountSigned > 0) {
      const isIncomingTransfer =
        row.meta.isInternalDirection === 'inbound' ||
        norm.startsWith('TRANSFER INMEDIATA') ||
        norm.startsWith('TRANSF. A SU FAVOR') ||
        norm.startsWith('ABONO TRANSFERENCIA') ||
        norm.startsWith('PAGO TRANSFERENCIAS') ||
        norm.startsWith('TRASPASO');
      if (isIncomingTransfer) {
        pairCrossTransfer(row, trOutbound, `Traspaso interno (TR → ${shortBank})`);
      }
    }
  }

  // Cruzar también traspasos/transferencias entre otros dos extractos distintos (ej. Sabadell ↔ imaginBank o 2 cuentas Sabadell)
  const otherOutbound = next.filter(
    (r) =>
      !usedIds.has(r.id) &&
      r.skipReason === null &&
      r.source !== 'trade_republic' &&
      r.amountSigned < 0 &&
      r.meta.isInternalDirection === 'outbound'
  );
  const otherInbound = next.filter(
    (r) =>
      !usedIds.has(r.id) &&
      r.skipReason === null &&
      r.source !== 'trade_republic' &&
      r.amountSigned > 0 &&
      r.meta.isInternalDirection === 'inbound'
  );
  for (const outRow of otherOutbound) {
    if (usedIds.has(outRow.id)) continue;
    pairCrossTransfer(outRow, otherInbound, 'Traspaso interno entre cuentas');
  }

  return next;
}

export function applyUserImportRules(
  rows: ParsedBankRow[],
  rules: ImportRule[],
  categories: Category[]
): ParsedBankRow[] {
  if (!rules || rules.length === 0) return rows;

  return rows.map((row) => {
    if (
      row.skipReason === 'already_imported' ||
      row.skipReason === 'internal_transfer' ||
      row.skipReason === 'preauth_cancelled' ||
      row.skipReason === 'pending'
    ) {
      return row;
    }

    const matchedRule = findMatchingImportRule(
      {
        source: row.source,
        rawConcept: row.rawConcept,
        description: row.description,
        amount: row.amount,
        amountSigned: row.amountSigned,
      },
      rules
    );

    if (!matchedRule) return row;

    const matchedCat = resolveRuleCategory(matchedRule, categories);
    const nextCategoryId =
      matchedCat?.id ??
      resolveCategoryId(categories, matchedRule.tx_type, row.suggestedCategoryName);
    const nextCategoryName = matchedCat?.name ?? row.suggestedCategoryName;
    const nextDescription =
      matchedRule.custom_description && matchedRule.custom_description.trim().length > 0
        ? matchedRule.custom_description.trim()
        : row.description;

    return {
      ...row,
      type: matchedRule.tx_type,
      categoryId: nextCategoryId,
      suggestedCategoryName: nextCategoryName,
      description: nextDescription,
      isFixed: matchedRule.is_fixed,
      needsReview: false,
      meta: {
        ...row.meta,
        appliedRuleId: matchedRule.id,
      },
    };
  });
}

export function applyDatabaseDeduplication(
  rows: ParsedBankRow[],
  existingTransactions: Transaction[],
  recurringRules: RecurringRule[],
  splitContext: SplitMatchContext | null,
  ownNames: string[] = [],
  profileFullName = ''
): ParsedBankRow[] {
  const existingByExternalRef = new Map<string, Transaction>();
  for (const t of existingTransactions) {
    if (t.external_ref) existingByExternalRef.set(t.external_ref, t);
  }

  // Qué gastos compartidos están realmente sincronizados en transactions (evita omitir histórico pre-corte)
  const syncedSplitExpenseIds = new Set(
    existingTransactions
      .map((t) => t.split_expense_id)
      .filter((v): v is string => Boolean(v))
  );

  const minSyncedDateByGroup = new Map<string, string>();
  if (splitContext) {
    for (const exp of splitContext.expenses) {
      if (!syncedSplitExpenseIds.has(exp.id)) continue;
      const prev = minSyncedDateByGroup.get(exp.group_id);
      if (!prev || exp.expense_date < prev) {
        minSyncedDateByGroup.set(exp.group_id, exp.expense_date);
      }
    }
  }

  const isSplitTrackedInFinances = (exp: SplitExpense): boolean => {
    if (syncedSplitExpenseIds.has(exp.id)) return true;
    if (!splitContext) return false;

    const minSyncedDate = minSyncedDateByGroup.get(exp.group_id);
    if (!minSyncedDate || exp.expense_date < minSyncedDate) return false;

    if (exp.type === 'settlement') return true;

    const myShare = (exp.split_expense_shares ?? []).reduce(
      (acc, s) =>
        splitContext.myMemberIds.has(s.member_id)
          ? acc + Number(s.share_amount)
          : acc,
      0
    );
    // Si es un gasto pagado 100 % para otro miembro dentro del periodo ya sincronizado (myShare === 0),
    // SQL no crea fila en transactions pero su deuda sí queda contabilizada en el grupo.
    return myShare <= 0.005;
  };

  const usedSplitExpenseIds = new Set<string>(
    existingTransactions
      .map((t) => t.matched_split_expense_id)
      .filter((v): v is string => Boolean(v))
  );
  const usedExistingTxIds = new Set<string>();

  const isSplitWithinSyncStart = (exp: SplitExpense): boolean => {
    const start = splitContext?.syncStartDateByGroup?.get(exp.group_id);
    return !start || exp.expense_date >= start;
  };

  const scoreSplitCandidate = (row: ParsedBankRow, exp: SplitExpense): number => {
    const diffDays = Math.abs(daysBetweenISO(row.dateISO, exp.expense_date));
    let score = 100 - diffDays * 3;
    if (exp.type === 'settlement') {
      if (row.paymentMethod === 'Bizum' || row.paymentMethod === 'Transferencia') {
        score += 30;
      }
    } else if (row.paymentMethod === exp.payment_method) {
      score += 15;
    }
    const conceptNorm = normalizeText(`${row.description} ${row.rawConcept}`);
    const expTokens = normalizeText(exp.description || exp.category_name)
      .split(' ')
      .filter((t) => t.length >= 3);
    if (expTokens.some((tok) => conceptNorm.includes(tok))) {
      score += 25;
    }
    return score;
  };

  const formatShortSplitDate = (iso: string) =>
    `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

  const activeRules = recurringRules.filter((r) => r.is_active);

  const result = rows.map((row) => {
    const updated: ParsedBankRow = { ...row };

    // 1. Duplicado exacto por external_ref ya en BD
    const existingRefTx = existingByExternalRef.get(updated.externalRef);
    if (existingRefTx) {
      usedExistingTxIds.add(existingRefTx.id);
      updated.skipReason = 'already_imported';
      updated.skipLabel = 'Ya importado';
      updated.selected = false;
      updated.needsReview = false;
      return updated;
    }

    // Respetar exclusiones técnicas previas (pendiente, preautorización, traspaso interno),
    // salvo que una transferencia propia de Trade Republic tenga su pareja SIN omitir ya en BD:
    // en ese caso compensamos esa pata previa para no descuadrar la liquidez total.
    if (
      updated.skipReason === 'internal_transfer' &&
      updated.source === 'trade_republic' &&
      updated.meta.isInternalDirection &&
      !updated.meta.pairedInCurrentBatch
    ) {
      const ownCandidates = [profileFullName, ...ownNames].filter(Boolean);
      const wantOppositeType: TransactionType =
        updated.meta.isInternalDirection === 'inbound' ? 'expense' : 'income';
      const dbCounterLeg = existingTransactions
        .filter((t) => !usedExistingTxIds.has(t.id))
        .filter((t) => {
          const ref = t.external_ref ?? '';
          if (!ref.startsWith('sbd|') && !ref.startsWith('img|')) return false;
          if (t.type !== wantOppositeType) return false;
          if (Math.abs(Number(t.amount) - updated.amount) > 0.01) return false;
          if (Math.abs(daysBetweenISO(updated.dateISO, t.transaction_date)) > 4) {
            return false;
          }
          const normDesc = normalizeText(t.description);
          const normRef = normalizeText(ref);
          const looksTransfer =
            normDesc.includes('TRANSFER') ||
            normDesc.includes('TRASPASO') ||
            normRef.includes('TRANSFER') ||
            normRef.includes('TRASPASO');
          if (!looksTransfer) return false;
          return (
            isOwnCounterparty('', t.description, new Set(), ownCandidates) ||
            isOwnCounterparty('', ref, new Set(), ownCandidates)
          );
        })
        .sort(
          (a, b) =>
            Math.abs(daysBetweenISO(updated.dateISO, a.transaction_date)) -
            Math.abs(daysBetweenISO(updated.dateISO, b.transaction_date))
        )[0];

      if (dbCounterLeg) {
        usedExistingTxIds.add(dbCounterLeg.id);
        updated.skipReason = null;
        updated.skipLabel = null;
        updated.selected = true;
        updated.needsReview = false;
      } else {
        return updated;
      }
    } else if (updated.skipReason !== null) {
      return updated;
    }

    // 2. Cruce inteligente con gastos compartidos y liquidaciones sincronizadas
    if (splitContext && splitContext.expenses.length > 0) {
      if (updated.type === 'expense') {
        // 2a. Gasto pagado por mí en grupo compartido dentro del periodo sincronizado (±7 días)
        const splitExpMatch = splitContext.expenses
          .filter((e) => !usedSplitExpenseIds.has(e.id))
          .filter(
            (e) =>
              e.type === 'expense' &&
              splitContext.myMemberIds.has(e.paid_by_member_id) &&
              isSplitWithinSyncStart(e) &&
              isSplitTrackedInFinances(e) &&
              (updated.paymentMethod !== 'Efectivo' || e.payment_method === 'Efectivo') &&
              Math.abs(Number(e.total_amount) - updated.amount) <= 0.01 &&
              Math.abs(daysBetweenISO(updated.dateISO, e.expense_date)) <= 7
          )
          .sort(
            (a, b) => scoreSplitCandidate(updated, b) - scoreSplitCandidate(updated, a)
          )[0];

        if (splitExpMatch) {
          usedSplitExpenseIds.add(splitExpMatch.id);
          const groupName =
            splitContext.groupNameById.get(splitExpMatch.group_id) ?? 'Grupo';
          const diffDays = Math.abs(
            daysBetweenISO(updated.dateISO, splitExpMatch.expense_date)
          );
          updated.skipReason = 'split_expense';
          updated.skipLabel =
            diffDays > 3
              ? `Ya en grupo (${groupName} · ±${diffDays}d)`
              : `Ya en grupo (${groupName})`;
          updated.selected = false;
          updated.needsReview = diffDays > 3;
          updated.meta = {
            ...updated.meta,
            matchedSplitExpenseId: splitExpMatch.id,
            matchedSplitDetail: `${groupName} · ${splitExpMatch.description || splitExpMatch.category_name} (${formatShortSplitDate(splitExpMatch.expense_date)})`,
            isApproximateSplitMatch: diffDays > 3,
          };
          return updated;
        }

        // 2b. Pago saldando una deuda mía (Bizum / Transferencia ±14 días)
        const settleOutMatch = splitContext.expenses
          .filter((e) => !usedSplitExpenseIds.has(e.id))
          .filter(
            (e) =>
              e.type === 'settlement' &&
              splitContext.myMemberIds.has(e.paid_by_member_id) &&
              isSplitWithinSyncStart(e) &&
              isSplitTrackedInFinances(e) &&
              updated.paymentMethod !== 'Efectivo' &&
              Math.abs(Number(e.total_amount) - updated.amount) <= 0.01 &&
              Math.abs(daysBetweenISO(updated.dateISO, e.expense_date)) <= 14
          )
          .sort(
            (a, b) => scoreSplitCandidate(updated, b) - scoreSplitCandidate(updated, a)
          )[0];

        if (settleOutMatch) {
          usedSplitExpenseIds.add(settleOutMatch.id);
          const groupName =
            splitContext.groupNameById.get(settleOutMatch.group_id) ?? 'Grupo';
          const diffDays = Math.abs(
            daysBetweenISO(updated.dateISO, settleOutMatch.expense_date)
          );
          updated.skipReason = 'split_settlement';
          updated.skipLabel =
            diffDays > 3
              ? `Salda deuda en grupo (${groupName} · ±${diffDays}d)`
              : `Salda deuda en grupo (${groupName})`;
          updated.selected = false;
          updated.needsReview = diffDays > 5;
          updated.meta = {
            ...updated.meta,
            matchedSplitExpenseId: settleOutMatch.id,
            matchedSplitDetail: `${groupName} · Saldado (${formatShortSplitDate(settleOutMatch.expense_date)})`,
            isApproximateSplitMatch: diffDays > 3,
          };
          return updated;
        }
      } else if (
        updated.type === 'refund' ||
        (updated.type === 'income' &&
          (updated.paymentMethod === 'Transferencia' ||
            updated.paymentMethod === 'Bizum'))
      ) {
        // 2c. Bizum o transferencia recibida que salda una deuda a mi favor (±14 días)
        const settleInMatch = splitContext.expenses
          .filter((e) => !usedSplitExpenseIds.has(e.id))
          .filter(
            (e) =>
              e.type === 'settlement' &&
              isSplitWithinSyncStart(e) &&
              isSplitTrackedInFinances(e) &&
              (e.split_expense_shares ?? []).some(
                (s) =>
                  splitContext.myMemberIds.has(s.member_id) &&
                  Number(s.share_amount) > 0
              ) &&
              Math.abs(Number(e.total_amount) - updated.amount) <= 0.01 &&
              Math.abs(daysBetweenISO(updated.dateISO, e.expense_date)) <= 14
          )
          .sort(
            (a, b) => scoreSplitCandidate(updated, b) - scoreSplitCandidate(updated, a)
          )[0];

        if (settleInMatch) {
          usedSplitExpenseIds.add(settleInMatch.id);
          const groupName =
            splitContext.groupNameById.get(settleInMatch.group_id) ?? 'Grupo';
          const diffDays = Math.abs(
            daysBetweenISO(updated.dateISO, settleInMatch.expense_date)
          );
          updated.skipReason = 'split_settlement';
          updated.skipLabel =
            diffDays > 3
              ? `Salda deuda en grupo (${groupName} · ±${diffDays}d)`
              : `Salda deuda en grupo (${groupName})`;
          updated.selected = false;
          updated.needsReview = diffDays > 5;
          updated.meta = {
            ...updated.meta,
            matchedSplitExpenseId: settleInMatch.id,
            matchedSplitDetail: `${groupName} · Saldado (${formatShortSplitDate(settleInMatch.expense_date)})`,
            isApproximateSplitMatch: diffDays > 3,
          };
          return updated;
        }
      }
    }

    // 3. Cruce bidireccional con movimientos fijos manuales y reglas recurrentes
    const rowMonth = updated.dateISO.slice(0, 7);
    const matchingActiveRule = activeRules.find(
      (r) =>
        r.type === updated.type &&
        Math.abs(Number(r.amount) - updated.amount) <= 0.01
    );

    const fixedTxMatch = existingTransactions
      .filter((t) => !usedExistingTxIds.has(t.id))
      .filter((t) => {
        if (t.type !== updated.type) return false;
        if (Math.abs(Number(t.amount) - updated.amount) > 0.01) return false;

        const sameMonth = t.transaction_date.slice(0, 7) === rowMonth;
        const closeDays = Math.abs(daysBetweenISO(updated.dateISO, t.transaction_date)) <= 5;
        const dbIsFixed = t.is_fixed || Boolean(t.recurring_rule_id);

        // Si en la BD ya está marcado como fijo o procede de Fijos, detecta en todo el mes (o ±5 días)
        if (dbIsFixed && (sameMonth || closeDays)) return true;
        // Si el CSV o una regla lo marcan como fijo, comprueba cualquier movimiento manual equivalente en el mes
        if ((updated.isFixed || Boolean(matchingActiveRule)) && !t.import_batch_id && (sameMonth || closeDays)) {
          return true;
        }
        return false;
      })
      .sort((a, b) => {
        const aRec = a.recurring_rule_id || a.is_fixed ? 0 : 1;
        const bRec = b.recurring_rule_id || b.is_fixed ? 0 : 1;
        if (aRec !== bRec) return aRec - bRec;
        return (
          Math.abs(daysBetweenISO(updated.dateISO, a.transaction_date)) -
          Math.abs(daysBetweenISO(updated.dateISO, b.transaction_date))
        );
      })[0];

    if (fixedTxMatch) {
      usedExistingTxIds.add(fixedTxMatch.id);
      updated.skipReason = 'recurring_match';
      updated.skipLabel = fixedTxMatch.recurring_rule_id
        ? 'Ya aplicado por Fijos'
        : fixedTxMatch.is_fixed
        ? 'Ya existe fijo en Movimientos'
        : 'Ya existe en Movimientos';
      updated.selected = false;
      updated.needsReview = false;
      return updated;
    }

    // Si hay una regla activa en Fijos que aún no ha generado fila en este mes, heredamos su info
    if (matchingActiveRule && !updated.meta.appliedRuleId) {
      updated.isFixed = true;
      if (matchingActiveRule.category_id) {
        updated.categoryId = matchingActiveRule.category_id;
      }
      if (matchingActiveRule.description.trim()) {
        updated.description = matchingActiveRule.description.trim();
      }
      updated.needsReview = false;
    }

    // 4. Cruce con movimientos manuales existentes (excluyendo filas sincronizadas de grupos o ya importadas por CSV)
    const txMatch = existingTransactions
      .filter(
        (t) =>
          !t.split_expense_id &&
          !t.import_batch_id &&
          !usedExistingTxIds.has(t.id)
      )
      .filter(
        (t) =>
          t.type === updated.type &&
          Math.abs(Number(t.amount) - updated.amount) <= 0.01 &&
          Math.abs(daysBetweenISO(updated.dateISO, t.transaction_date)) <= 4
      )
      .sort(
        (a, b) =>
          Math.abs(daysBetweenISO(updated.dateISO, a.transaction_date)) -
          Math.abs(daysBetweenISO(updated.dateISO, b.transaction_date))
      )[0];

    if (txMatch) {
      usedExistingTxIds.add(txMatch.id);
      updated.skipReason = 'existing_tx';
      updated.skipLabel = 'Ya anotado manualmente';
      updated.selected = false;
      return updated;
    }

    return updated;
  });

  // 2d. Pares fraccionados (ej. 2 cargos de Wallapop 12,04 + 9,54 = 21,58 € en grupo sincronizado)
  if (splitContext && splitContext.expenses.length > 0) {
    for (const exp of splitContext.expenses) {
      if (usedSplitExpenseIds.has(exp.id)) continue;
      if (exp.type !== 'expense') continue;
      if (!splitContext.myMemberIds.has(exp.paid_by_member_id)) continue;
      if (!isSplitTrackedInFinances(exp)) continue;

      const targetAmount = Number(exp.total_amount);
      const candidates = result.filter(
        (r) =>
          r.selected &&
          r.skipReason === null &&
          r.type === 'expense' &&
          r.amount < targetAmount &&
          Math.abs(daysBetweenISO(r.dateISO, exp.expense_date)) <= 7
      );

      let matchedPair: [ParsedBankRow, ParsedBankRow] | null = null;
      for (let i = 0; i < candidates.length && !matchedPair; i++) {
        for (let j = i + 1; j < candidates.length; j++) {
          const a = candidates[i];
          const b = candidates[j];
          if (a.source !== b.source) continue;
          const sum = Number((a.amount + b.amount).toFixed(2));
          if (Math.abs(sum - targetAmount) <= 0.01) {
            const sameMerchant =
              normalizeText(a.rawConcept).slice(0, 8) ===
              normalizeText(b.rawConcept).slice(0, 8);
            if (sameMerchant || Math.abs(sum - targetAmount) < 0.005) {
              matchedPair = [a, b];
              break;
            }
          }
        }
      }

      if (matchedPair) {
        usedSplitExpenseIds.add(exp.id);
        const groupName =
          splitContext.groupNameById.get(exp.group_id) ?? 'Grupo';
        for (const r of matchedPair) {
          r.skipReason = 'split_expense';
          r.skipLabel = `Ya en grupo (${groupName} · fraccionado)`;
          r.selected = false;
          r.needsReview = false;
          r.meta = {
            ...r.meta,
            matchedSplitExpenseId: exp.id,
            matchedSplitDetail: `${groupName} · ${exp.description || exp.category_name} (fraccionado)`,
          };
        }
      }
    }
  }

  return result;
}
