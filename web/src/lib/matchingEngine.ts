import type {
  Account,
  Transaction,
} from '@/lib/types';

export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function round2(val: number): number {
  if (!Number.isFinite(val)) return 0;
  const sign = val < 0 ? -1 : 1;
  return sign * (Math.round((Math.abs(val) + Number.EPSILON) * 100) / 100);
}

export function round1(val: number): number {
  if (!Number.isFinite(val)) return 0;
  const sign = val < 0 ? -1 : 1;
  return sign * (Math.round((Math.abs(val) + Number.EPSILON) * 10) / 10);
}

export function parseMs(isoOrDate?: string | null): number {
  if (!isoOrDate) return 0;
  const ms = new Date(isoOrDate).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Deterministic chronological ordering:
 * transaction_date ASC -> created_at ASC -> id ASC
 */
export function compareTransactionsChrono(a: Transaction, b: Transaction): number {
  const ta = parseMs(a.transaction_date);
  const tb = parseMs(b.transaction_date);
  if (ta !== tb) return ta - tb;

  const ca = parseMs(a.created_at);
  const cb = parseMs(b.created_at);
  if (ca !== cb) return ca - cb;

  return (a.id || '').localeCompare(b.id || '');
}

export function normalizeRef(ref?: string | null): string {
  return (ref || '').trim().toUpperCase();
}

export function normalizeMerchant(m?: string | null): string {
  return (m || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeMerchantSimilarity(a?: string | null, b?: string | null): number {
  const na = normalizeMerchant(a);
  const nb = normalizeMerchant(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1.0;

  // Reject tiny generic prefixes causing false positives (require len >= 4 for substring)
  if ((na.length >= 4 && nb.includes(na)) || (nb.length >= 4 && na.includes(nb))) {
    return 0.85;
  }

  const tokensA = new Set(na.split(' ').filter((w) => w.length >= 3));
  const tokensB = new Set(nb.split(' ').filter((w) => w.length >= 3));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let overlap = 0;
  for (const w of tokensA) {
    if (tokensB.has(w)) overlap += 1;
  }
  if (overlap === 0) return 0;
  return overlap / Math.max(tokensA.size, tokensB.size);
}

export function isIgnoredTransaction(tx: Transaction): boolean {
  return (
    tx.transaction_status === 'FAILED' ||
    tx.transaction_status === 'REVERSED' ||
    tx.duplicate_status === 'EXACT_DUPLICATE'
  );
}

export function isRefundTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx)) return false;
  return (
    Boolean(tx.is_refund) ||
    tx.transaction_type === 'REFUND' ||
    tx.transaction_type === 'REVERSAL' ||
    tx.transaction_type === 'UNMATCHED_REFUND' ||
    tx.transaction_source === 'REFUND_REVERSAL'
  );
}

export function isReversalTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx)) return false;
  return tx.transaction_type === 'REVERSAL';
}

export function isCashbackTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx) || isRefundTransaction(tx)) return false;
  if (tx.direction !== 'CREDIT') return false;
  if (tx.transaction_type === 'CASHBACK') return true;
  const catName = (tx.categories?.name || '').toLowerCase();
  const merchant = (tx.merchant || '').toLowerCase();
  return catName === 'cashback' || /\bcashback\b/i.test(merchant);
}

export function isCcBillPaymentTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx)) return false;
  return tx.transaction_type === 'CC_BILL_PAYMENT';
}

export function isLoanDisbursalTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx)) return false;
  return (
    tx.transaction_type === 'LOAN_DISBURSAL' ||
    (tx.transaction_type === 'OTHER' &&
      tx.direction === 'CREDIT' &&
      (tx.categories?.name || '').toLowerCase() === 'loan disbursement')
  );
}

export function isLoanRepaymentTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx)) return false;
  return (
    tx.transaction_type === 'LOAN_REPAYMENT' ||
    (tx.transaction_type === 'OTHER' &&
      tx.direction === 'DEBIT' &&
      (tx.categories?.name || '').toLowerCase() === 'loans & emi')
  );
}

export function isInvestmentTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx)) return false;
  return (
    tx.transaction_type === 'INVESTMENT' ||
    (tx.transaction_type === 'OTHER' &&
      tx.direction === 'DEBIT' &&
      (tx.categories?.name || '').toLowerCase() === 'investments')
  );
}

export function isCashMovementTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx)) return false;
  return (
    tx.transaction_type === 'ATM_WITHDRAWAL' ||
    tx.transaction_type === 'CASH_WITHDRAWAL' ||
    tx.transaction_type === 'CASH_DEPOSIT'
  );
}

export function isInternalTransferTransaction(tx: Transaction): boolean {
  if (isIgnoredTransaction(tx) || isRefundTransaction(tx)) return false;
  if (tx.transaction_type === 'CC_BILL_PAYMENT') return false;
  if (tx.transfer_status === 'NOT_A_TRANSFER') return false;
  return tx.transaction_type === 'TRANSFER' || Boolean(tx.is_self_transfer);
}

const TRANSFER_EVIDENCE_REGEX =
  /\b(self|own\s*a\/?c|own\s*account|internal\s*transfer|linked\s*account|trf\s*to\s*self|between\s*your\s*accounts|cred\.?club|cred\s*pay|cc\s*bill|cc\s*payment|credit\s*card\s*bill|credit\s*card\s*payment|card\s*payment|card\s*bill)\b/i;

export function hasTransferEvidence(tx: Transaction): boolean {
  if (
    tx.transaction_type === 'TRANSFER' ||
    tx.transaction_type === 'CC_BILL_PAYMENT' ||
    tx.is_self_transfer
  ) {
    return true;
  }
  const text = `${tx.merchant || ''} ${tx.notes || ''} ${tx.categories?.name || ''}`;
  return TRANSFER_EVIDENCE_REGEX.test(text);
}

export interface TransferPairingResult {
  partnerByTxId: Map<string, string>;
  autoTransferIds: Set<string>;
  autoCcPairIds: Set<string>;
}

/**
 * Pairs cross-account internal transfer and CC payment legs strictly:
 * 1. Honours explicit linked_transaction_id (unless marked NOT_A_TRANSFER or same account/dir).
 * 2. Rejects pairs with conflicting non-empty reference_ids (len >= 6).
 * 3. Requires matching reference_id OR transfer/CC payment evidence (never blindly pairing unrelated salary + rent).
 */
const EXTERNAL_NON_TRANSFER_REGEX =
  /\b(salary|payroll|freelance|client|landlord|rent|lease|swiggy|zomato|amazon|flipkart|uber|ola|bigbasket|blinkit|zepto|netflix|spotify|airtel|jio|bescom|hospital|pharmacy|apollo|school|college|tuition|tax|gst|dividend)\b/i;

function canAutoPairTightWindow(a: Transaction, b: Transaction, diffMs: number): boolean {
  const TIGHT_WINDOW_MS = 30 * 60 * 1000;
  if (diffMs > TIGHT_WINDOW_MS) return false;
  const textA = `${a.merchant || ''} ${a.notes || ''} ${a.categories?.name || ''}`;
  const textB = `${b.merchant || ''} ${b.notes || ''} ${b.categories?.name || ''}`;
  if (EXTERNAL_NON_TRANSFER_REGEX.test(textA) || EXTERNAL_NON_TRANSFER_REGEX.test(textB)) {
    return false;
  }
  const normA = normalizeMerchant(a.merchant);
  const normB = normalizeMerchant(b.merchant);
  if (
    normA &&
    normB &&
    normA !== normB &&
    !normA.includes('bank transaction') &&
    !normB.includes('bank transaction') &&
    !normA.includes('merchant') &&
    !normB.includes('merchant') &&
    computeMerchantSimilarity(normA, normB) < 0.5
  ) {
    return false;
  }
  return true;
}

export function pairCrossAccountTransfers(
  sortedValidTxns: Transaction[],
  accountMap: Map<string, Account>
): TransferPairingResult {
  const partnerByTxId = new Map<string, string>();
  const autoTransferIds = new Set<string>();
  const autoCcPairIds = new Set<string>();
  const paired = new Set<string>();
  const TRANSFER_WINDOW_MS = 24 * 60 * 60 * 1000;

  const byId = new Map(sortedValidTxns.map((t) => [t.id, t]));

  // Pass 1: Honour explicit database links first
  for (const tx of sortedValidTxns) {
    if (!tx.linked_transaction_id || tx.transfer_status === 'NOT_A_TRANSFER') continue;
    if (isRefundTransaction(tx)) continue;
    const partner = byId.get(tx.linked_transaction_id);
    if (!partner || partner.transfer_status === 'NOT_A_TRANSFER' || isRefundTransaction(partner)) {
      continue;
    }
    if (tx.account_id && partner.account_id && tx.account_id !== partner.account_id && tx.direction !== partner.direction) {
      paired.add(tx.id);
      paired.add(partner.id);
      partnerByTxId.set(tx.id, partner.id);
      partnerByTxId.set(partner.id, tx.id);
      const accA = accountMap.get(tx.account_id);
      const accB = accountMap.get(partner.account_id);
      const isCc =
        accA?.account_type === 'CREDIT_CARD' ||
        accB?.account_type === 'CREDIT_CARD' ||
        isCcBillPaymentTransaction(tx) ||
        isCcBillPaymentTransaction(partner);
      if (isCc) {
        autoCcPairIds.add(tx.id);
        autoCcPairIds.add(partner.id);
      } else {
        autoTransferIds.add(tx.id);
        autoTransferIds.add(partner.id);
      }
    }
  }

  // Pass 2: Strict evidence-based implicit pairing
  for (let i = 0; i < sortedValidTxns.length; i++) {
    const a = sortedValidTxns[i];
    if (
      paired.has(a.id) ||
      !a.account_id ||
      a.transfer_status === 'NOT_A_TRANSFER' ||
      isRefundTransaction(a) ||
      isLoanDisbursalTransaction(a) ||
      isLoanRepaymentTransaction(a) ||
      isInvestmentTransaction(a) ||
      isCashbackTransaction(a)
    ) {
      continue;
    }

    const tA = parseMs(a.transaction_date);
    const amtA = Number(a.amount) || 0;
    const refA = normalizeRef(a.reference_id);
    const accA = accountMap.get(a.account_id);

    let bestIdx = -1;
    let bestScore = -1;
    let bestTimeDiff = Number.MAX_SAFE_INTEGER;

    for (let j = i + 1; j < sortedValidTxns.length; j++) {
      const b = sortedValidTxns[j];
      if (
        paired.has(b.id) ||
        !b.account_id ||
        b.account_id === a.account_id ||
        b.transfer_status === 'NOT_A_TRANSFER' ||
        isRefundTransaction(b) ||
        isLoanDisbursalTransaction(b) ||
        isLoanRepaymentTransaction(b) ||
        isInvestmentTransaction(b) ||
        isCashbackTransaction(b)
      ) {
        continue;
      }

      const tB = parseMs(b.transaction_date);
      const diffMs = Math.abs(tB - tA);
      if (tB - tA > TRANSFER_WINDOW_MS) break;
      if (diffMs > TRANSFER_WINDOW_MS) continue;
      if (a.direction === b.direction) continue;
      if (Math.abs(amtA - (Number(b.amount) || 0)) > 0.01) continue;

      const refB = normalizeRef(b.reference_id);
      // Reject pairs with conflicting non-empty reference IDs
      if (refA.length >= 6 && refB.length >= 6 && refA !== refB) {
        continue;
      }

      const accB = accountMap.get(b.account_id);
      const involvesCc = accA?.account_type === 'CREDIT_CARD' || accB?.account_type === 'CREDIT_CARD';
      const refsMatch = refA.length >= 6 && refB.length >= 6 && refA === refB;
      const evidenceA = hasTransferEvidence(a);
      const evidenceB = hasTransferEvidence(b);

      const ccPaymentDirectionOk =
        involvesCc &&
        ((accA?.account_type === 'CREDIT_CARD' && a.direction === 'CREDIT' && (evidenceA || evidenceB)) ||
          (accB?.account_type === 'CREDIT_CARD' && b.direction === 'CREDIT' && (evidenceA || evidenceB)));

      const tightGenericSelfTransfer = !involvesCc && canAutoPairTightWindow(a, b, diffMs);

      if (!refsMatch && !ccPaymentDirectionOk && !(evidenceA || evidenceB) && !tightGenericSelfTransfer) {
        continue;
      }

      const score = (refsMatch ? 10 : 0) + (evidenceA && evidenceB ? 4 : evidenceA || evidenceB ? 2 : 0);
      if (score > bestScore || (score === bestScore && diffMs < bestTimeDiff)) {
        bestScore = score;
        bestTimeDiff = diffMs;
        bestIdx = j;
      }
    }

    if (bestIdx !== -1) {
      const b = sortedValidTxns[bestIdx];
      const accB = accountMap.get(b.account_id!);
      const isCc =
        accA?.account_type === 'CREDIT_CARD' ||
        accB?.account_type === 'CREDIT_CARD' ||
        isCcBillPaymentTransaction(a) ||
        isCcBillPaymentTransaction(b);

      paired.add(a.id);
      paired.add(b.id);
      partnerByTxId.set(a.id, b.id);
      partnerByTxId.set(b.id, a.id);

      if (isCc) {
        autoCcPairIds.add(a.id);
        autoCcPairIds.add(b.id);
      } else {
        autoTransferIds.add(a.id);
        autoTransferIds.add(b.id);
      }
    }
  }

  return { partnerByTxId, autoTransferIds, autoCcPairIds };
}

export interface RefundMatchInfo {
  refundTxId: string;
  originalTxId: string | null;
  originalCategoryName: string | null;
  originalPeriodDate: string | null;
  matchedAmount: number;
  isUnmatched: boolean;
  isReversal: boolean;
}

/**
 * Matches refunds & reversals strictly against eligible prior purchase transactions:
 * - Enforces cumulative refund cap (sum of refunds against an original <= original.amount + 0.01)
 * - Prevents cross-merchant cross-account amount-only false positives
 * - Returns linked original category & purchase timestamp so category/budget attribution matches 100%
 */
export function matchRefundTransactions(
  sortedValidTxns: Transaction[]
): Map<string, RefundMatchInfo> {
  const result = new Map<string, RefundMatchInfo>();
  const remainingRefundable = new Map<string, number>();
  const byId = new Map<string, Transaction>();

  const REFUND_WINDOW_MS = 90 * 86400000;

  // Initialize refundable pools for debit purchases
  for (const tx of sortedValidTxns) {
    byId.set(tx.id, tx);
    if (
      tx.direction === 'DEBIT' &&
      !isCcBillPaymentTransaction(tx) &&
      !isInternalTransferTransaction(tx) &&
      !isInvestmentTransaction(tx) &&
      !isLoanRepaymentTransaction(tx)
    ) {
      remainingRefundable.set(tx.id, Number(tx.amount) || 0);
    }
  }

  for (const tx of sortedValidTxns) {
    if (!isRefundTransaction(tx)) continue;

    const refAmt = Number(tx.amount) || 0;
    const isReversal = isReversalTransaction(tx);
    const txTime = parseMs(tx.transaction_date);

    // 1. Check explicit linked_transaction_id first
    if (tx.linked_transaction_id && byId.has(tx.linked_transaction_id)) {
      const orig = byId.get(tx.linked_transaction_id)!;
      const avail = remainingRefundable.get(orig.id) ?? 0;
      if (avail >= refAmt - 0.01) {
        remainingRefundable.set(orig.id, Math.max(0, round2(avail - refAmt)));
        result.set(tx.id, {
          refundTxId: tx.id,
          originalTxId: orig.id,
          originalCategoryName: orig.categories?.name || null,
          originalPeriodDate: orig.transaction_date,
          matchedAmount: refAmt,
          isUnmatched: false,
          isReversal,
        });
        continue;
      }
      // Original already refunded in full -> prevent double deduction (Audit #8)
      result.set(tx.id, {
        refundTxId: tx.id,
        originalTxId: null,
        originalCategoryName: null,
        originalPeriodDate: null,
        matchedAmount: 0,
        isUnmatched: true,
        isReversal,
      });
      continue;
    }

    // 2. Score candidate prior purchases
    const txRef = normalizeRef(tx.reference_id);
    let bestOrig: Transaction | null = null;
    let bestScore = -1;
    let bestTimeDiff = Number.MAX_SAFE_INTEGER;

    for (const orig of sortedValidTxns) {
      if (orig.id === tx.id) break;
      const avail = remainingRefundable.get(orig.id) ?? 0;
      if (avail + 0.01 < refAmt) continue;

      const origTime = parseMs(orig.transaction_date);
      const diffMs = txTime - origTime;
      if (diffMs < 0 || diffMs > REFUND_WINDOW_MS) continue;

      const origRef = normalizeRef(orig.reference_id);
      const sameRef = txRef.length >= 6 && origRef.length >= 6 && txRef === origRef;
      const sameAccount = Boolean(tx.account_id && orig.account_id && tx.account_id === orig.account_id);
      const sim = computeMerchantSimilarity(tx.merchant, orig.merchant);
      const exactAmt = Math.abs((Number(orig.amount) || 0) - refAmt) <= 0.01;

      if (!sameRef && sim < 0.5) {
        // Require either matching reference OR matching merchant (never match by amount alone)
        continue;
      }

      const score =
        (sameRef ? 10 : 0) +
        (sim >= 0.8 ? 6 : sim >= 0.5 ? 4 : 0) +
        (sameAccount ? 3 : 0) +
        (exactAmt ? 2 : 1) +
        (diffMs <= 14 * 86400000 ? 1 : 0);

      if (score >= 6 && (score > bestScore || (score === bestScore && diffMs < bestTimeDiff))) {
        bestScore = score;
        bestTimeDiff = diffMs;
        bestOrig = orig;
      }
    }

    if (bestOrig) {
      const avail = remainingRefundable.get(bestOrig.id) ?? 0;
      remainingRefundable.set(bestOrig.id, Math.max(0, round2(avail - refAmt)));
      result.set(tx.id, {
        refundTxId: tx.id,
        originalTxId: bestOrig.id,
        originalCategoryName: bestOrig.categories?.name || null,
        originalPeriodDate: bestOrig.transaction_date,
        matchedAmount: refAmt,
        isUnmatched: false,
        isReversal,
      });
    } else {
      result.set(tx.id, {
        refundTxId: tx.id,
        originalTxId: null,
        originalCategoryName: tx.categories?.name || null,
        originalPeriodDate: null,
        matchedAmount: 0,
        isUnmatched: true,
        isReversal,
      });
    }
  }

  return result;
}

export interface BudgetInput {
  id: string;
  category_id?: string | null;
  category_name: string;
  monthly_limit: number;
  alert_threshold?: number; // default 80
}

export interface EvaluatedBudget {
  id: string;
  category_name: string;
  monthly_limit: number;
  spent: number;
  remaining: number;
  usage_pct: number;
  projected_month_end_spend: number;
  status: 'UNCONFIGURED' | 'SAFE' | 'APPROACHING' | 'WARNING' | 'EXCEEDED';
}

/**
 * Unified Budget Evaluator (Audit #42, #43, #44, #45)
 * Uses days in the target monthKey (not current clock month), handles 0-limit explicitly,
 * and ensures consistent net category spending.
 */
export function evaluateBudgets(
  budgets: BudgetInput[],
  categorySpendByName: Record<string, number>,
  monthKey: string, // YYYY-MM
  now: Date = new Date()
): EvaluatedBudget[] {
  const [yStr, mStr] = monthKey.split('-');
  const year = Number(yStr) || 2026;
  const month = Number(mStr) || 1;
  const totalDaysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const currentMonthKey = istNow.toISOString().slice(0, 7);
  const elapsedDays =
    monthKey === currentMonthKey
      ? Math.max(1, istNow.getUTCDate())
      : monthKey < currentMonthKey
      ? totalDaysInMonth
      : 1;

  return budgets.map((b) => {
    const spent = round2(Math.max(0, categorySpendByName[b.category_name] || 0));
    const limit = round2(Number(b.monthly_limit) || 0);
    const threshold = b.alert_threshold ?? 80;

    if (limit <= 0) {
      return {
        id: b.id,
        category_name: b.category_name,
        monthly_limit: 0,
        spent,
        remaining: 0,
        usage_pct: 0,
        projected_month_end_spend: round2((spent / elapsedDays) * totalDaysInMonth),
        status: 'UNCONFIGURED',
      };
    }

    const remaining = round2(limit - spent);
    const usagePct = round1((spent / limit) * 100);
    const projected = round2((spent / elapsedDays) * totalDaysInMonth);
    const status: EvaluatedBudget['status'] =
      usagePct >= 100
        ? 'EXCEEDED'
        : usagePct >= threshold
        ? 'WARNING'
        : usagePct >= 50
        ? 'APPROACHING'
        : 'SAFE';

    return {
      id: b.id,
      category_name: b.category_name,
      monthly_limit: limit,
      spent,
      remaining,
      usage_pct: usagePct,
      projected_month_end_spend: projected,
      status,
    };
  });
}

export interface CcStatementInput {
  id: string;
  account_id: string;
  total_due: number;
  minimum_due: number;
  due_date?: string | null; // YYYY-MM-DD or ISO
  paid_amount?: number;
}

export interface EvaluatedStatement {
  id: string;
  account_id: string;
  total_due: number;
  paid_amount: number;
  remaining_due: number;
  overpaid_amount: number;
  status: 'PAID' | 'PARTIALLY_PAID' | 'UNPAID' | 'OVERDUE';
}

/**
 * Evaluates a credit card statement supporting cumulative partial payments and
 * IST end-of-day (23:59:59.999 +05:30) due date checking (Audit #46, #47, #50).
 */
export function evaluateCreditCardStatement(
  stmt: CcStatementInput,
  linkedPaymentsTotal: number = 0,
  now: Date = new Date()
): EvaluatedStatement {
  const totalDue = round2(Math.max(0, stmt.total_due || 0));
  const paidAmount = round2(Math.max(stmt.paid_amount || 0, linkedPaymentsTotal));
  const remainingDue = round2(Math.max(0, totalDue - paidAmount));
  const overpaidAmount = round2(Math.max(0, paidAmount - totalDue));

  let isPastDue = false;
  if (stmt.due_date) {
    const dateKey = stmt.due_date.slice(0, 10);
    const endOfDueDayUtcMs = new Date(`${dateKey}T23:59:59.999+05:30`).getTime();
    if (Number.isFinite(endOfDueDayUtcMs)) {
      isPastDue = now.getTime() > endOfDueDayUtcMs;
    }
  }

  let status: EvaluatedStatement['status'];
  if (totalDue <= 0 || remainingDue <= 0.01) {
    status = 'PAID';
  } else if (isPastDue) {
    status = 'OVERDUE';
  } else if (paidAmount > 0.01) {
    status = 'PARTIALLY_PAID';
  } else {
    status = 'UNPAID';
  }

  return {
    id: stmt.id,
    account_id: stmt.account_id,
    total_due: totalDue,
    paid_amount: paidAmount,
    remaining_due: remainingDue,
    overpaid_amount: overpaidAmount,
    status,
  };
}
