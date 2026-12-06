import type { Category, ImportRule, Transaction, TransactionType } from './types';

export function isTransactionNeedsReview(
  tx: Transaction,
  categoryName?: string
): boolean {
  const desc = (tx.description || '').trim().toUpperCase();
  if (desc === 'BIZUM ENVIADO' || desc === 'BIZUM RECIBIDO' || desc === 'BIZUM') {
    return true;
  }
  if (!tx.category_id) return true;
  if (
    (tx.type === 'expense' || tx.type === 'refund') &&
    categoryName === 'Otros gastos' &&
    !tx.is_fixed &&
    !desc.includes('CAJERO') &&
    !desc.includes('EFECTIVO')
  ) {
    return true;
  }
  return false;
}

export function normalizeRuleText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function isGenericBankConcept(rawConcept: string): boolean {
  const norm = normalizeRuleText(rawConcept);
  return (
    norm.startsWith('BIZUM ENVIADO') ||
    norm.startsWith('BIZUM RECIBIDO') ||
    norm.startsWith('PAGO BIZUM') ||
    norm.startsWith('ABONO BIZUM') ||
    norm.startsWith('PAGO TRANSFERENCIAS') ||
    norm.startsWith('TRANSFER INMEDIATA') ||
    norm.startsWith('TRANSF. A SU FAVOR') ||
    norm.startsWith('TRANSFERENCIA A') ||
    norm.startsWith('ABONO TRANSFERENCIA') ||
    norm.startsWith('TRASPASO') ||
    norm.startsWith('PARA AHORRO SABADELL') ||
    norm.startsWith('COMPRA CON TARJETA') ||
    norm.startsWith('REINTEGRO') ||
    norm.startsWith('ENVIO DE INSTANT MONEY') ||
    norm.startsWith('PRESTAMOS') ||
    norm.startsWith('ADEUDO RECIBO') ||
    norm.startsWith('TRANSFER_')
  );
}

export function suggestPatternFromConcept(
  rawConcept: string,
  fallbackDescription?: string
): string {
  const cleanedRaw = rawConcept.replace(/\s+/g, ' ').trim();
  if (cleanedRaw.length >= 2) {
    // Recorta sufijos numéricos/códigos largos al final si es un comercio reconocible
    const withoutLongTrailingNums = cleanedRaw
      .replace(/\s+\d{4,}$/, '')
      .replace(/\s+PENDING$/i, '')
      .trim();
    if (withoutLongTrailingNums.length >= 2) {
      return withoutLongTrailingNums;
    }
    return cleanedRaw;
  }
  const fallback = (fallbackDescription ?? '').replace(/\s+/g, ' ').trim();
  return fallback.length >= 2 ? fallback : '';
}

function isPolarityCompatible(
  amountSigned: number,
  targetType: TransactionType
): boolean {
  const isInflow = amountSigned > 0;
  if (isInflow) {
    return targetType === 'income' || targetType === 'refund';
  }
  return targetType === 'expense' || targetType === 'investment';
}

export interface RuleMatchCandidate {
  source?: 'imaginbank' | 'trade_republic' | 'sabadell';
  rawConcept: string;
  description: string;
  amount: number;
  amountSigned: number;
}

export function findMatchingImportRule(
  candidate: RuleMatchCandidate,
  rules: ImportRule[]
): ImportRule | null {
  const active = rules.filter((r) => r.is_active && r.pattern.trim().length >= 2);
  if (active.length === 0) return null;

  // Prioridad: importe exacto + origen concreto + patrón más largo + más reciente
  const sorted = [...active].sort((a, b) => {
    const aAmt = a.match_amount !== null ? 1 : 0;
    const bAmt = b.match_amount !== null ? 1 : 0;
    if (aAmt !== bAmt) return bAmt - aAmt;

    const aSrc = a.source_filter !== null ? 1 : 0;
    const bSrc = b.source_filter !== null ? 1 : 0;
    if (aSrc !== bSrc) return bSrc - aSrc;

    const lenDiff = b.pattern.trim().length - a.pattern.trim().length;
    if (lenDiff !== 0) return lenDiff;

    return b.created_at.localeCompare(a.created_at);
  });

  const normConcept = normalizeRuleText(candidate.rawConcept);
  const normDesc = normalizeRuleText(candidate.description);

  for (const rule of sorted) {
    if (
      rule.source_filter &&
      candidate.source &&
      rule.source_filter !== candidate.source
    ) {
      continue;
    }
    if (
      rule.match_amount !== null &&
      Math.abs(Number(rule.match_amount) - candidate.amount) > 0.01
    ) {
      continue;
    }
    if (!isPolarityCompatible(candidate.amountSigned, rule.tx_type)) {
      continue;
    }

    const normPattern = normalizeRuleText(rule.pattern);
    if (
      normPattern.length >= 2 &&
      (normConcept.includes(normPattern) || normDesc.includes(normPattern))
    ) {
      return rule;
    }
  }

  return null;
}

export function resolveRuleCategory(
  rule: ImportRule,
  categories: Category[]
): Category | undefined {
  if (!rule.category_id) return undefined;
  const targetType = rule.tx_type === 'refund' ? 'expense' : rule.tx_type;
  return categories.find(
    (c) => c.id === rule.category_id && c.type === targetType
  );
}
