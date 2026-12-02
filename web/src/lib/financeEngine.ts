import type {
  Account,
  AccountBalanceAdjustment,
  AccountBalanceSnapshot,
  AccountLedgerSummary,
  BankSummaryItem,
  ComparisonStatus,
  FinancialReport,
  FinancialSummary,
  StatsPeriodKey,
  Transaction,
} from '@/lib/types';
import {
  compareTransactionsChrono,
  hasTransferEvidence,
  isCashbackTransaction,
  isCashMovementTransaction,
  isCcBillPaymentTransaction,
  isIgnoredTransaction,
  isInternalTransferTransaction,
  isInvestmentTransaction,
  isLoanDisbursalTransaction,
  isLoanRepaymentTransaction,
  isRefundTransaction,
  matchRefundTransactions,
  pairCrossAccountTransfers,
  parseMs,
  round1,
  round2,
  type RefundMatchInfo,
} from './matchingEngine';

export {
  round1,
  round2,
  compareTransactionsChrono,
  isIgnoredTransaction,
  isRefundTransaction,
  isCashbackTransaction,
  isCcBillPaymentTransaction,
  isInternalTransferTransaction,
  isLoanDisbursalTransaction,
  isLoanRepaymentTransaction,
  isInvestmentTransaction,
  isCashMovementTransaction,
  hasTransferEvidence,
};

export const IST_TZ = 'Asia/Kolkata';

export function toIstDateKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function toIstShortLabel(date: Date): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    day: 'numeric',
    month: 'short',
  }).format(date);
}

export function makeIstDate(dateKey: string, endOfDay = false): Date {
  return new Date(`${dateKey}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`);
}

export function shiftIstDateKey(dateKey: string, deltaDays: number): string {
  const base = makeIstDate(dateKey, false);
  return toIstDateKey(new Date(base.getTime() + deltaDays * 86400000));
}

export function resolvePeriodWindow(
  period: StatsPeriodKey,
  customFrom?: string | null,
  customTo?: string | null,
  now: Date = new Date()
): {
  startMs: number | null;
  endMs: number | null;
  prevStartMs: number | null;
  prevEndMs: number | null;
  days: number;
  label: string;
  prevLabel: string;
} {
  const curKey = toIstDateKey(now);
  const [curY, curM, curD] = curKey.split('-').map(Number);
  const pad2 = (n: number) => String(n).padStart(2, '0');

  if (period === 'ALL_TIME') {
    return {
      startMs: null,
      endMs: null,
      prevStartMs: null,
      prevEndMs: null,
      days: 365,
      label: 'All Time',
      prevLabel: 'Historical Total',
    };
  }

  if (period === 'TODAY') {
    const start = makeIstDate(curKey, false);
    const end = makeIstDate(curKey, true);
    const prevKey = shiftIstDateKey(curKey, -1);
    return {
      startMs: start.getTime(),
      endMs: end.getTime(),
      prevStartMs: makeIstDate(prevKey, false).getTime(),
      prevEndMs: makeIstDate(prevKey, true).getTime(),
      days: 1,
      label: `Today (${toIstShortLabel(start)})`,
      prevLabel: 'vs Yesterday',
    };
  }

  if (period === 'YESTERDAY') {
    const yKey = shiftIstDateKey(curKey, -1);
    const prevKey = shiftIstDateKey(curKey, -2);
    const start = makeIstDate(yKey, false);
    return {
      startMs: start.getTime(),
      endMs: makeIstDate(yKey, true).getTime(),
      prevStartMs: makeIstDate(prevKey, false).getTime(),
      prevEndMs: makeIstDate(prevKey, true).getTime(),
      days: 1,
      label: `Yesterday (${toIstShortLabel(start)})`,
      prevLabel: 'vs Day Before',
    };
  }

  if (period === 'THIS_WEEK') {
    const weekdayShort = new Intl.DateTimeFormat('en-US', {
      timeZone: IST_TZ,
      weekday: 'short',
    }).format(now);
    const offsetMap: Record<string, number> = {
      Mon: 0,
      Tue: 1,
      Wed: 2,
      Thu: 3,
      Fri: 4,
      Sat: 5,
      Sun: 6,
    };
    const offset = offsetMap[weekdayShort] ?? 0;
    const weekStartKey = shiftIstDateKey(curKey, -offset);
    const prevWeekStartKey = shiftIstDateKey(weekStartKey, -7);
    const prevWeekEndKey = shiftIstDateKey(weekStartKey, -1);
    const start = makeIstDate(weekStartKey, false);
    return {
      startMs: start.getTime(),
      endMs: makeIstDate(curKey, true).getTime(),
      prevStartMs: makeIstDate(prevWeekStartKey, false).getTime(),
      prevEndMs: makeIstDate(prevWeekEndKey, true).getTime(),
      days: offset + 1,
      label: `This Week (${toIstShortLabel(start)} – Today)`,
      prevLabel: 'vs Last Week',
    };
  }

  if (period === 'PREVIOUS_MONTH') {
    const pmDate = new Date(Date.UTC(curY, curM - 2, 1));
    const pmY = pmDate.getUTCFullYear();
    const pmM = pmDate.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(pmY, pmM, 0)).getUTCDate();
    const startKey = `${pmY}-${pad2(pmM)}-01`;
    const endKey = `${pmY}-${pad2(pmM)}-${pad2(lastDay)}`;

    const pm2Date = new Date(Date.UTC(pmY, pmM - 2, 1));
    const pm2Y = pm2Date.getUTCFullYear();
    const pm2M = pm2Date.getUTCMonth() + 1;
    const pm2LastDay = new Date(Date.UTC(pm2Y, pm2M, 0)).getUTCDate();
    const start = makeIstDate(startKey, false);
    return {
      startMs: start.getTime(),
      endMs: makeIstDate(endKey, true).getTime(),
      prevStartMs: makeIstDate(`${pm2Y}-${pad2(pm2M)}-01`, false).getTime(),
      prevEndMs: makeIstDate(`${pm2Y}-${pad2(pm2M)}-${pad2(pm2LastDay)}`, true).getTime(),
      days: lastDay,
      label: start.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: IST_TZ }),
      prevLabel: 'vs 2 Months Ago',
    };
  }

  if (period === 'FINANCIAL_YEAR') {
    const fyStartYear = curM >= 4 ? curY : curY - 1;
    const fyStartKey = `${fyStartYear}-04-01`;
    const fyEndKey = `${fyStartYear + 1}-03-31`;
    const effectiveEndKey = curKey < fyEndKey ? curKey : fyEndKey;
    const start = makeIstDate(fyStartKey, false);
    const end = makeIstDate(effectiveEndKey, true);
    const days = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86400000));
    return {
      startMs: start.getTime(),
      endMs: end.getTime(),
      prevStartMs: makeIstDate(`${fyStartYear - 1}-04-01`, false).getTime(),
      prevEndMs: makeIstDate(`${fyStartYear}-03-31`, true).getTime(),
      days,
      label: `FY ${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`,
      prevLabel: `vs FY ${fyStartYear - 1}-${String(fyStartYear % 100).padStart(2, '0')}`,
    };
  }

  if (period === 'CUSTOM') {
    const fromKey = customFrom || `${curY}-${pad2(curM)}-01`;
    const toKey = customTo || curKey;
    const safeFrom = fromKey <= toKey ? fromKey : toKey;
    const safeTo = fromKey <= toKey ? toKey : fromKey;
    const start = makeIstDate(safeFrom, false);
    const end = makeIstDate(safeTo, true);
    const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000));
    const prevEndKey = shiftIstDateKey(safeFrom, -1);
    const prevStartKey = shiftIstDateKey(safeFrom, -days);
    return {
      startMs: start.getTime(),
      endMs: end.getTime(),
      prevStartMs: makeIstDate(prevStartKey, false).getTime(),
      prevEndMs: makeIstDate(prevEndKey, true).getTime(),
      days,
      label: `${safeFrom} – ${safeTo}`,
      prevLabel: 'vs Prior Period',
    };
  }

  // THIS_MONTH default
  const startKey = `${curY}-${pad2(curM)}-01`;
  const lastDayCur = new Date(Date.UTC(curY, curM, 0)).getUTCDate();
  const endKey = `${curY}-${pad2(curM)}-${pad2(lastDayCur)}`;
  const pmDate = new Date(Date.UTC(curY, curM - 2, 1));
  const pmY = pmDate.getUTCFullYear();
  const pmM = pmDate.getUTCMonth() + 1;
  const pmLastDay = new Date(Date.UTC(pmY, pmM, 0)).getUTCDate();
  const start = makeIstDate(startKey, false);
  return {
    startMs: start.getTime(),
    endMs: makeIstDate(endKey, true).getTime(),
    prevStartMs: makeIstDate(`${pmY}-${pad2(pmM)}-01`, false).getTime(),
    prevEndMs: makeIstDate(`${pmY}-${pad2(pmM)}-${pad2(pmLastDay)}`, true).getTime(),
    days: Math.max(1, curD),
    label: start.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: IST_TZ }),
    prevLabel: 'vs Previous Month',
  };
}

/**
 * Reconciles an account's opening balance, inflows, outflows, internal transfers,
 * and closing balance using snapshots/parsed anchors and deterministic chronological transactions.
 */
export function reconcileAccountLedger(
  account: Account,
  allTransactions: Transaction[],
  snapshots: AccountBalanceSnapshot[] = [],
  adjustments: AccountBalanceAdjustment[] = []
): AccountLedgerSummary & { raw_signed_balance?: number } {
  const opening = round2(Number(account.opening_balance ?? account.initial_balance ?? 0) || 0);
  const openingDateMs = account.opening_balance_date ? parseMs(account.opening_balance_date) : null;
  const needsMapping =
    (account.account_number_mask || '').trim().toUpperCase() === 'XX0000' ||
    account.mapping_status === 'NEEDS_ACCOUNT_MAPPING' ||
    account.account_status === 'NEEDS_ACCOUNT_MAPPING';

  const validTxns = allTransactions
    .filter((tx) => {
      if (tx.account_id !== account.id || isIgnoredTransaction(tx)) return false;
      if (openingDateMs !== null && parseMs(tx.transaction_date) < openingDateMs) return false;
      return true;
    })
    .sort(compareTransactionsChrono);

  const txById = new Map(validTxns.map((t) => [t.id, t]));

  let totalInflows = 0;
  let totalOutflows = 0;
  let internalTransfersIn = 0;
  let internalTransfersOut = 0;

  for (const tx of validTxns) {
    const amt = Number(tx.amount) || 0;
    const isTransferOrPay = isInternalTransferTransaction(tx) || isCcBillPaymentTransaction(tx);
    if (tx.direction === 'CREDIT') {
      totalInflows = round2(totalInflows + amt);
      if (isTransferOrPay) internalTransfersIn = round2(internalTransfersIn + amt);
    } else {
      totalOutflows = round2(totalOutflows + amt);
      if (isTransferOrPay) internalTransfersOut = round2(internalTransfersOut + amt);
    }
  }

  const approvedAdjustments = adjustments
    .filter((a) => a.account_id === account.id && a.approved !== false)
    .reduce((sum, a) => round2(sum + (Number(a.adjustment_amount) || 0)), 0);

  if (account.account_type === 'CREDIT_CARD') {
    const rawOutstanding = round2(opening + totalOutflows - totalInflows + approvedAdjustments);
    const calculatedOutstanding = Math.max(0, rawOutstanding);
    const hasLedgerOrOpening = validTxns.length > 0 || opening !== 0 || approvedAdjustments !== 0;
    const closingBalance = hasLedgerOrOpening
      ? calculatedOutstanding
      : Math.max(0, round2(Number(account.current_balance) || 0));

    // Only infer credit limit if account.available_balance corresponds cleanly to latest SMS or verified balance
    let inferredLimit: number | null = null;
    if (account.credit_limit !== undefined && account.credit_limit !== null && Number(account.credit_limit) > 0) {
      inferredLimit = Number(account.credit_limit);
    } else if (account.available_balance !== undefined && account.available_balance !== null) {
      const avail = Number(account.available_balance);
      const latestWithBal = [...validTxns].reverse().find((t) => t.parsed_available_balance != null);
      const matchesLatestSnapshot =
        validTxns.length === 0 ||
        (latestWithBal &&
          latestWithBal.id === validTxns[validTxns.length - 1].id &&
          Math.abs((latestWithBal.parsed_available_balance || 0) - avail) <= 1);
      if (matchesLatestSnapshot && avail >= 0) {
        const candidateLimit = round2(avail + (hasLedgerOrOpening ? Math.max(0, rawOutstanding) : closingBalance));
        if (candidateLimit > 0 && candidateLimit >= closingBalance) {
          inferredLimit = candidateLimit;
        }
      }
    }

    const availCredit =
      inferredLimit !== null
        ? Math.max(0, round2(inferredLimit - rawOutstanding))
        : account.available_balance !== undefined && account.available_balance !== null
        ? Number(account.available_balance)
        : null;

    const utilizationPct =
      inferredLimit !== null && inferredLimit > 0 ? round1((closingBalance / inferredLimit) * 100) : 0;

    return {
      account_id: account.id,
      bank_name: account.bank_name,
      account_name: account.account_name ?? null,
      account_number_mask: account.account_number_mask,
      account_type: account.account_type,
      opening_balance: opening,
      total_inflows: totalInflows,
      total_outflows: totalOutflows,
      internal_transfers_in: internalTransfersIn,
      internal_transfers_out: internalTransfersOut,
      closing_balance: closingBalance,
      calculated_balance: calculatedOutstanding,
      discrepancy_amount: 0,
      balance_source: account.balance_source || 'CALCULATED',
      reconciliation_status: account.reconciliation_status || 'CALCULATED_ONLY',
      tx_count: validTxns.length,
      credit_limit: inferredLimit,
      available_credit: availCredit,
      utilization_pct: utilizationPct,
      ledger_completeness: needsMapping ? 'UNMAPPED' : 'COMPLETE',
      missing_history_detected: false,
      needs_account_mapping: needsMapping,
      raw_signed_balance: rawOutstanding,
    };
  }

  // Bank / Wallet / Loan / Investment / Cash accounts
  const calculatedBalance = round2(opening + totalInflows - totalOutflows + approvedAdjustments);

  // Select latest valid snapshot (snapshots sorted DESC by snapshot_at then id)
  const accSnapshots = snapshots
    .filter((s) => s.account_id === account.id && s.reported_balance !== null && s.reported_balance !== undefined)
    .sort((a, b) => {
      const diff = parseMs(b.snapshot_at) - parseMs(a.snapshot_at);
      if (diff !== 0) return diff;
      return (b.id || '').localeCompare(a.id || '');
    });

  let anchorMs: number | null = null;
  let anchorBalance: number | null = null;
  let anchorTxId: string | null = null;

  if (accSnapshots.length > 0) {
    anchorMs = parseMs(accSnapshots[0].snapshot_at);
    anchorBalance = Number(accSnapshots[0].reported_balance);
    anchorTxId = accSnapshots[0].source_transaction_id || null;
  } else {
    const withBal = [...validTxns]
      .reverse()
      .find((t) => t.parsed_available_balance !== undefined && t.parsed_available_balance !== null);
    if (withBal) {
      anchorMs = parseMs(withBal.transaction_date);
      anchorBalance = Number(withBal.parsed_available_balance);
      anchorTxId = withBal.id;
    }
  }

  const anchorTx = anchorTxId ? txById.get(anchorTxId) || null : null;

  let closingBalance = calculatedBalance;
  let discrepancy = 0;
  let balanceSource: AccountLedgerSummary['balance_source'] =
    account.balance_source || (validTxns.length > 0 || opening !== 0 ? 'CALCULATED' : 'UNAVAILABLE');
  let reconciliationStatus = 'CALCULATED_ONLY';
  let missingHistoryDetected = false;

  if (anchorMs !== null && anchorBalance !== null && !Number.isNaN(anchorBalance)) {
    const postAnchorTxns = validTxns.filter((tx) => {
      if (anchorTxId && tx.id === anchorTxId) return false;
      const tMs = parseMs(tx.transaction_date);
      if (tMs > anchorMs!) return true;
      if (tMs < anchorMs!) return false;
      // Same-millisecond deterministic ordering (fixes Scenario 13):
      if (anchorTx) {
        return compareTransactionsChrono(tx, anchorTx) > 0;
      }
      // Manual snapshot at exact same timestamp without source_transaction_id:
      // only count transactions explicitly created strictly after snapshot timestamp or with created_at > snapshot_at
      const txCreated = parseMs(tx.created_at);
      return txCreated > anchorMs!;
    });

    let bal = anchorBalance;
    for (const tx of postAnchorTxns) {
      const amt = Number(tx.amount) || 0;
      bal = tx.direction === 'CREDIT' ? round2(bal + amt) : round2(bal - amt);
    }

    closingBalance = round2(bal);
    discrepancy = round2(closingBalance - calculatedBalance);
    balanceSource = 'BANK_REPORTED';
    if (Math.abs(discrepancy) <= 1) {
      reconciliationStatus = 'RECONCILED';
    } else {
      reconciliationStatus = 'DISCREPANCY_DETECTED';
      missingHistoryDetected = true;
    }
  } else if (
    validTxns.length === 0 &&
    opening === 0 &&
    approvedAdjustments === 0 &&
    Number(account.current_balance) !== 0
  ) {
    closingBalance = round2(Number(account.current_balance) || 0);
  }

  return {
    account_id: account.id,
    bank_name: account.bank_name,
    account_name: account.account_name ?? null,
    account_number_mask: account.account_number_mask,
    account_type: account.account_type,
    opening_balance: opening,
    total_inflows: totalInflows,
    total_outflows: totalOutflows,
    internal_transfers_in: internalTransfersIn,
    internal_transfers_out: internalTransfersOut,
    closing_balance: closingBalance,
    calculated_balance: calculatedBalance,
    discrepancy_amount: discrepancy,
    balance_source: balanceSource,
    reconciliation_status: reconciliationStatus,
    tx_count: validTxns.length,
    credit_limit: account.credit_limit ?? null,
    available_credit: null,
    utilization_pct: 0,
    ledger_completeness: needsMapping
      ? 'UNMAPPED'
      : missingHistoryDetected
      ? 'INCOMPLETE_HISTORY'
      : 'COMPLETE',
    missing_history_detected: missingHistoryDetected,
    needs_account_mapping: needsMapping,
    raw_signed_balance: closingBalance,
  };
}

export type EffectiveTxKind =
  | 'INCOME'
  | 'EXPENSE'
  | 'REFUND'
  | 'REVERSAL'
  | 'CASHBACK'
  | 'LOAN_DISBURSAL'
  | 'LOAN_REPAYMENT'
  | 'INVESTMENT'
  | 'CASH_MOVEMENT'
  | 'INTERNAL_TRANSFER_DEBIT'
  | 'INTERNAL_TRANSFER_CREDIT'
  | 'CC_BILL_PAYMENT_DEBIT'
  | 'CC_BILL_PAYMENT_CREDIT_SKIP';

export interface NormalizedLedgerItem {
  tx: Transaction;
  effectiveKind: EffectiveTxKind;
  linkedCardAccountId?: string | null;
  openingDebtSettledAmount: number;
  coveredCcPayAmount: number;
  uncoveredCcPayAmount: number;
  isMissingBankLeg?: boolean;
  refundMatch?: RefundMatchInfo;
}

function normalizeMaskLast4(raw?: string | null): string {
  if (!raw) return '';
  const cleaned = raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return cleaned.length >= 4 ? cleaned.slice(-4) : cleaned;
}

function extractMaskFromText(text?: string | null): string {
  if (!text) return '';
  const m = text.match(/(?:xx|\*{2,4}|card(?:\s*ending|\s*no\.?)?\s*)([0-9]{4})/i);
  return m ? m[1] : '';
}

export interface NormalizedLedgerResult {
  items: NormalizedLedgerItem[];
  cardPoolRemaining: Map<string, { openingDebtRemaining: number; currentSpendRemaining: number }>;
}

export function buildNormalizedLedger(
  transactions: Transaction[],
  accounts: Account[]
): NormalizedLedgerItem[] {
  return buildNormalizedLedgerWithPools(transactions, accounts).items;
}

export function buildNormalizedLedgerWithPools(
  transactions: Transaction[],
  accounts: Account[]
): NormalizedLedgerResult {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const ccAccounts = accounts.filter((a) => a.account_type === 'CREDIT_CARD');

  const validSorted = transactions
    .filter((tx) => !isIgnoredTransaction(tx))
    .sort(compareTransactionsChrono);

  const { partnerByTxId, autoTransferIds, autoCcPairIds } = pairCrossAccountTransfers(
    validSorted,
    accountMap
  );
  const refundMatches = matchRefundTransactions(validSorted);

  // Strict INDEPENDENT per-card pools (never shared globally across cards!)
  const cardOpeningDebt = new Map<string, number>();
  const cardCurrentSpend = new Map<string, number>();

  for (const cc of ccAccounts) {
    const openingDebt = Math.max(0, round2(Number(cc.opening_balance ?? cc.initial_balance ?? 0) || 0));
    cardOpeningDebt.set(cc.id, openingDebt);
    cardCurrentSpend.set(cc.id, 0);
  }

  const resolveTargetCardId = (tx: Transaction): string | null => {
    const acc = tx.account_id ? accountMap.get(tx.account_id) : undefined;
    if (acc?.account_type === 'CREDIT_CARD') return acc.id;

    const partnerId = partnerByTxId.get(tx.id);
    if (partnerId) {
      const partnerTx = validSorted.find((t) => t.id === partnerId);
      const partnerAcc = partnerTx?.account_id ? accountMap.get(partnerTx.account_id) : undefined;
      if (partnerAcc?.account_type === 'CREDIT_CARD') return partnerAcc.id;
    }

    // 1. Explicit target_card_mask on transaction
    const explicitLast4 =
      normalizeMaskLast4(tx.target_card_mask) || extractMaskFromText(`${tx.merchant || ''} ${tx.notes || ''}`);
    if (explicitLast4 && explicitLast4 !== '0000') {
      const maskMatches = ccAccounts.filter((c) => normalizeMaskLast4(c.account_number_mask) === explicitLast4);
      if (maskMatches.length === 1) return maskMatches[0].id;
    }

    // 2. Bank-scoped unique CC (only if user has a single card with that bank OR only 1 card overall)
    if (acc?.bank_name) {
      const sameBankCcs = ccAccounts.filter(
        (c) => c.bank_name.trim().toLowerCase() === acc.bank_name.trim().toLowerCase()
      );
      if (sameBankCcs.length === 1) return sameBankCcs[0].id;
    }

    if (ccAccounts.length === 1) return ccAccounts[0].id;
    return null;
  };

  const result: NormalizedLedgerItem[] = [];

  for (const tx of validSorted) {
    const amt = round2(Number(tx.amount) || 0);
    const acc = tx.account_id ? accountMap.get(tx.account_id) : undefined;

    if (isRefundTransaction(tx)) {
      const matchInfo = refundMatches.get(tx.id);
      if (acc?.account_type === 'CREDIT_CARD' && acc.id) {
        const curSpend = cardCurrentSpend.get(acc.id) || 0;
        const deductCur = Math.min(amt, curSpend);
        cardCurrentSpend.set(acc.id, round2(curSpend - deductCur));
        const remAfterCur = round2(amt - deductCur);
        if (remAfterCur > 0) {
          const curOpening = cardOpeningDebt.get(acc.id) || 0;
          cardOpeningDebt.set(acc.id, Math.max(0, round2(curOpening - remAfterCur)));
        }
      }
      result.push({
        tx,
        effectiveKind: matchInfo?.isReversal ? 'REVERSAL' : 'REFUND',
        openingDebtSettledAmount: 0,
        coveredCcPayAmount: 0,
        uncoveredCcPayAmount: 0,
        refundMatch: matchInfo,
      });
      continue;
    }

    // Check explicit CC bill payment OR matched Bank->CC payment pair
    const isPairedCc = autoCcPairIds.has(tx.id);
    if (isCcBillPaymentTransaction(tx) || isPairedCc) {
      const partnerId = partnerByTxId.get(tx.id);
      const hasLinkedPartner = Boolean(partnerId);
      if (tx.direction === 'CREDIT' && acc?.account_type === 'CREDIT_CARD' && hasLinkedPartner) {
        result.push({
          tx,
          effectiveKind: 'CC_BILL_PAYMENT_CREDIT_SKIP',
          linkedCardAccountId: acc.id,
          openingDebtSettledAmount: 0,
          coveredCcPayAmount: 0,
          uncoveredCcPayAmount: 0,
        });
        continue;
      }

      const isMissingBankLeg = tx.direction === 'CREDIT' && acc?.account_type === 'CREDIT_CARD' && !hasLinkedPartner;
      const targetCardId = resolveTargetCardId(tx);

      let openingSettled = 0;
      let covered = 0;
      let uncovered = amt;

      if (targetCardId) {
        const availOpening = cardOpeningDebt.get(targetCardId) || 0;
        const availCurrent = cardCurrentSpend.get(targetCardId) || 0;

        if (tx.settlement_target === 'CURRENT_SPEND') {
          covered = round2(Math.min(amt, availCurrent));
          cardCurrentSpend.set(targetCardId, round2(availCurrent - covered));
          const rem = round2(amt - covered);
          openingSettled = round2(Math.min(rem, availOpening));
          cardOpeningDebt.set(targetCardId, round2(availOpening - openingSettled));
          uncovered = round2(amt - covered - openingSettled);
        } else {
          // FIFO: settle historical opening debt first, then current tracked period purchases
          openingSettled = round2(Math.min(amt, availOpening));
          cardOpeningDebt.set(targetCardId, round2(availOpening - openingSettled));
          const rem = round2(amt - openingSettled);
          covered = round2(Math.min(rem, availCurrent));
          cardCurrentSpend.set(targetCardId, round2(availCurrent - covered));
          uncovered = round2(amt - openingSettled - covered);
        }
      }

      result.push({
        tx,
        effectiveKind: 'CC_BILL_PAYMENT_DEBIT',
        linkedCardAccountId: targetCardId,
        openingDebtSettledAmount: openingSettled,
        coveredCcPayAmount: covered,
        uncoveredCcPayAmount: uncovered,
        isMissingBankLeg,
      });
      continue;
    }

    if (isInternalTransferTransaction(tx) || autoTransferIds.has(tx.id)) {
      result.push({
        tx,
        effectiveKind: tx.direction === 'DEBIT' ? 'INTERNAL_TRANSFER_DEBIT' : 'INTERNAL_TRANSFER_CREDIT',
        openingDebtSettledAmount: 0,
        coveredCcPayAmount: 0,
        uncoveredCcPayAmount: 0,
      });
      continue;
    }

    if (isLoanDisbursalTransaction(tx)) {
      result.push({
        tx,
        effectiveKind: 'LOAN_DISBURSAL',
        openingDebtSettledAmount: 0,
        coveredCcPayAmount: 0,
        uncoveredCcPayAmount: 0,
      });
      continue;
    }

    if (isLoanRepaymentTransaction(tx)) {
      result.push({
        tx,
        effectiveKind: 'LOAN_REPAYMENT',
        openingDebtSettledAmount: 0,
        coveredCcPayAmount: 0,
        uncoveredCcPayAmount: 0,
      });
      continue;
    }

    if (isInvestmentTransaction(tx)) {
      result.push({
        tx,
        effectiveKind: 'INVESTMENT',
        openingDebtSettledAmount: 0,
        coveredCcPayAmount: 0,
        uncoveredCcPayAmount: 0,
      });
      continue;
    }

    if (isCashMovementTransaction(tx)) {
      result.push({
        tx,
        effectiveKind: 'CASH_MOVEMENT',
        openingDebtSettledAmount: 0,
        coveredCcPayAmount: 0,
        uncoveredCcPayAmount: 0,
      });
      continue;
    }

    if (tx.direction === 'CREDIT') {
      result.push({
        tx,
        effectiveKind: isCashbackTransaction(tx) ? 'CASHBACK' : 'INCOME',
        openingDebtSettledAmount: 0,
        coveredCcPayAmount: 0,
        uncoveredCcPayAmount: 0,
      });
      continue;
    }

    // DEBIT purchase / bank charge / CC spend
    if (acc?.account_type === 'CREDIT_CARD' && acc.id) {
      cardCurrentSpend.set(acc.id, round2((cardCurrentSpend.get(acc.id) || 0) + amt));
    }

    result.push({
      tx,
      effectiveKind: 'EXPENSE',
      openingDebtSettledAmount: 0,
      coveredCcPayAmount: 0,
      uncoveredCcPayAmount: 0,
    });
  }

  const cardPoolRemaining = new Map<
    string,
    { openingDebtRemaining: number; currentSpendRemaining: number }
  >();
  for (const cc of ccAccounts) {
    cardPoolRemaining.set(cc.id, {
      openingDebtRemaining: cardOpeningDebt.get(cc.id) || 0,
      currentSpendRemaining: cardCurrentSpend.get(cc.id) || 0,
    });
  }

  return { items: result, cardPoolRemaining };
}

function summarizeSlice(
  items: NormalizedLedgerItem[],
  allItemsById: Map<string, NormalizedLedgerItem>
) {
  let income = 0;
  let grossExpense = 0;
  let matchedRefunds = 0;
  let unmatchedRefunds = 0;
  let cashback = 0;
  let ccBillTotal = 0;
  let ccBillCovered = 0;
  let ccBillUncovered = 0;
  let openingDebtSettled = 0;
  let investments = 0;
  let loanCredits = 0;
  let loanRepayments = 0;
  let cashWithdrawals = 0;
  let cashDeposits = 0;
  let validTxCount = 0;

  const sliceIds = new Set(items.map((i) => i.tx.id));
  let internalTransfers = 0;

  const categoryTotals: Record<string, { value: number; count: number; color: string }> = {};
  const categoryRefunds: Record<string, number> = {};
  const merchantMap: Record<string, { total: number; count: number }> = {};
  let highestExpense: Transaction | null = null;

  for (const item of items) {
    const tx = item.tx;
    const amt = Number(tx.amount) || 0;

    if (item.effectiveKind === 'INTERNAL_TRANSFER_DEBIT') {
      internalTransfers = round2(internalTransfers + amt);
      continue;
    }
    if (item.effectiveKind === 'INTERNAL_TRANSFER_CREDIT') {
      if (!tx.linked_transaction_id || !sliceIds.has(tx.linked_transaction_id)) {
        const hasDebitPartnerInSlice = items.some(
          (other) =>
            other.effectiveKind === 'INTERNAL_TRANSFER_DEBIT' &&
            other.tx.account_id !== tx.account_id &&
            Math.abs(Number(other.tx.amount) - amt) <= 0.01 &&
            Math.abs(parseMs(other.tx.transaction_date) - parseMs(tx.transaction_date)) <= 86400000
        );
        if (!hasDebitPartnerInSlice) {
          internalTransfers = round2(internalTransfers + amt);
        }
      }
      continue;
    }
    if (item.effectiveKind === 'CC_BILL_PAYMENT_CREDIT_SKIP') {
      continue;
    }

    if (item.effectiveKind === 'CC_BILL_PAYMENT_DEBIT') {
      ccBillTotal = round2(ccBillTotal + amt);
      openingDebtSettled = round2(openingDebtSettled + item.openingDebtSettledAmount);
      ccBillCovered = round2(ccBillCovered + item.coveredCcPayAmount + item.openingDebtSettledAmount);
      ccBillUncovered = round2(ccBillUncovered + item.uncoveredCcPayAmount);
      // CRITICAL AUDIT RULE (#25, Scenario 8, Scenario 17):
      // Unmatched CC bill payments MUST NOT be silently counted as confirmed expenses!
      // They are surfaced explicitly via unmatched_cc_payments_total / cc_bill_payments_uncovered.
      validTxCount += 1;
      continue;
    }

    validTxCount += 1;

    if (item.effectiveKind === 'INCOME') {
      income = round2(income + amt);
      continue;
    }

    if (item.effectiveKind === 'CASHBACK') {
      cashback = round2(cashback + amt);
      continue;
    }

    if (item.effectiveKind === 'LOAN_DISBURSAL') {
      loanCredits = round2(loanCredits + amt);
      continue;
    }

    if (item.effectiveKind === 'LOAN_REPAYMENT') {
      loanRepayments = round2(loanRepayments + amt);
      continue;
    }

    if (item.effectiveKind === 'INVESTMENT') {
      investments = round2(investments + amt);
      continue;
    }

    if (item.effectiveKind === 'CASH_MOVEMENT') {
      if (tx.direction === 'DEBIT') cashWithdrawals = round2(cashWithdrawals + amt);
      else cashDeposits = round2(cashDeposits + amt);
      continue;
    }

    if (item.effectiveKind === 'REFUND' || item.effectiveKind === 'REVERSAL') {
      const match = item.refundMatch;
      if (match && !match.isUnmatched && match.matchedAmount > 0) {
        matchedRefunds = round2(matchedRefunds + match.matchedAmount);
        const origItem = match.originalTxId ? allItemsById.get(match.originalTxId) : undefined;
        const catName =
          match.originalCategoryName ||
          origItem?.tx.categories?.name ||
          tx.categories?.name ||
          'Uncategorized';
        categoryRefunds[catName] = round2((categoryRefunds[catName] || 0) + match.matchedAmount);
      } else {
        unmatchedRefunds = round2(unmatchedRefunds + amt);
      }
      continue;
    }

    if (item.effectiveKind === 'EXPENSE') {
      grossExpense = round2(grossExpense + amt);
      if (!highestExpense || amt > (Number(highestExpense.amount) || 0)) {
        highestExpense = tx;
      }

      const catName = tx.categories?.name || 'Uncategorized';
      const catColor = tx.categories?.color || '#64748b';
      if (!categoryTotals[catName]) {
        categoryTotals[catName] = { value: 0, count: 0, color: catColor };
      }
      categoryTotals[catName].value = round2(categoryTotals[catName].value + amt);
      categoryTotals[catName].count += 1;

      const mName = (tx.merchant || 'Merchant').trim() || 'Merchant';
      if (!merchantMap[mName]) merchantMap[mName] = { total: 0, count: 0 };
      merchantMap[mName].total = round2(merchantMap[mName].total + amt);
      merchantMap[mName].count += 1;
    }
  }

  for (const [catName, refVal] of Object.entries(categoryRefunds)) {
    if (categoryTotals[catName]) {
      categoryTotals[catName].value = Math.max(0, round2(categoryTotals[catName].value - refVal));
    }
  }

  const netExpenses = Math.max(0, round2(grossExpense - matchedRefunds));
  const netCashFlow = round2(income - netExpenses); // Allows valid negative savings!
  const savingsRate = income > 0 ? round1((netCashFlow / income) * 100) : 0;

  const categoryBreakdown = Object.entries(categoryTotals)
    .filter(([, data]) => data.value > 0)
    .map(([name, data]) => ({
      name,
      value: Math.round(data.value),
      color: data.color,
      count: data.count,
      pct: netExpenses > 0 ? round1((data.value / netExpenses) * 100) : 0,
    }))
    .sort((a, b) => b.value - a.value);

  const topMerchants = Object.entries(merchantMap)
    .map(([merchant, data]) => ({
      merchant,
      total: Math.round(data.total),
      count: data.count,
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 6);

  return {
    income,
    expenses: netExpenses,
    grossExpense,
    netCashFlow,
    savingsRate,
    internalTransfers,
    ccBillTotal,
    ccBillCovered,
    ccBillUncovered,
    openingDebtSettled,
    investments,
    loanCredits,
    loanRepayments,
    cashWithdrawals,
    cashDeposits,
    refunds: matchedRefunds,
    unmatchedRefunds,
    cashback,
    validTxCount,
    categoryBreakdown,
    topMerchants,
    highestExpense,
  };
}

function computeComparison(
  current: number,
  previous: number
): { pct: number | null; status: ComparisonStatus } {
  if (previous > 0) {
    return {
      pct: round1(((current - previous) / previous) * 100),
      status: 'PERCENT',
    };
  }
  return {
    pct: null,
    status: current > 0 ? 'NEW' : 'NO_BASELINE',
  };
}

/**
 * Generates the unified FinancialReport powering Overview, Accounts, Analytics, and Tests.
 */
export function computeFinancialReport(params: {
  accounts: Account[];
  transactions: Transaction[];
  snapshots?: AccountBalanceSnapshot[];
  adjustments?: AccountBalanceAdjustment[];
  period?: StatsPeriodKey;
  customFrom?: string | null;
  customTo?: string | null;
  now?: Date;
  source?: string;
}): FinancialReport {
  const {
    accounts,
    transactions,
    snapshots = [],
    adjustments = [],
    period = 'THIS_MONTH',
    customFrom,
    customTo,
    now = new Date(),
    source,
  } = params;

  const { items: normalized, cardPoolRemaining } = buildNormalizedLedgerWithPools(transactions, accounts);
  const allItemsById = new Map(normalized.map((i) => [i.tx.id, i]));

  // 1. Account Ledgers + Net Worth (Assets vs Liabilities including overdrafts & card credit surplus)
  const accountLedgers = accounts.map((acc) => {
    const base = reconcileAccountLedger(acc, transactions, snapshots, adjustments);
    if (acc.account_type === 'CREDIT_CARD') {
      const pool = cardPoolRemaining.get(acc.id);
      if (pool) {
        base.opening_debt_remaining = pool.openingDebtRemaining;
        base.current_spend_outstanding = pool.currentSpendRemaining;
      }
    }
    return base;
  });

  let totalAssets = 0;
  let totalLiabilities = 0;
  let creditOutstanding = 0;

  for (const ledger of accountLedgers) {
    if (ledger.account_type === 'CREDIT_CARD') {
      const rawSigned = ledger.raw_signed_balance ?? ledger.closing_balance;
      if (rawSigned >= 0) {
        totalLiabilities = round2(totalLiabilities + ledger.closing_balance);
        creditOutstanding = round2(creditOutstanding + ledger.closing_balance);
      } else {
        // Card overpayment surplus acts as asset balance
        totalAssets = round2(totalAssets + Math.abs(rawSigned));
      }
    } else if (ledger.account_type === 'LOAN') {
      totalLiabilities = round2(totalLiabilities + Math.abs(ledger.closing_balance));
    } else if (ledger.closing_balance >= 0) {
      totalAssets = round2(totalAssets + ledger.closing_balance);
    } else {
      // Negative bank balance (overdraft) treated as liability (Audit #35)
      totalLiabilities = round2(totalLiabilities + Math.abs(ledger.closing_balance));
    }
  }
  const netWorth = round2(totalAssets - totalLiabilities);

  // 2. Period Window Slices
  const windowInfo = resolvePeriodWindow(period, customFrom, customTo, now);
  const inWindow = (tx: Transaction, s: number | null, e: number | null) => {
    if (s === null && e === null) return true;
    const ms = parseMs(tx.transaction_date);
    if (s !== null && ms < s) return false;
    if (e !== null && ms > e) return false;
    return true;
  };

  const periodItems = normalized.filter((item) => inWindow(item.tx, windowInfo.startMs, windowInfo.endMs));
  const prevItems =
    windowInfo.prevStartMs !== null && windowInfo.prevEndMs !== null
      ? normalized.filter((item) => inWindow(item.tx, windowInfo.prevStartMs, windowInfo.prevEndMs))
      : [];

  const monthWindow = resolvePeriodWindow('THIS_MONTH', null, null, now);
  const monthItems = normalized.filter((item) => inWindow(item.tx, monthWindow.startMs, monthWindow.endMs));

  const periodStats = summarizeSlice(periodItems, allItemsById);
  const prevStats = summarizeSlice(prevItems, allItemsById);
  const monthStats = summarizeSlice(monthItems, allItemsById);
  const allTimeStats = summarizeSlice(normalized, allItemsById);

  const incomeComp = computeComparison(periodStats.income, prevStats.income);
  const expenseComp = computeComparison(periodStats.expenses, prevStats.expenses);

  // 3. Today & Yesterday pulse
  const todayKey = toIstDateKey(now);
  const yesterdayKey = shiftIstDateKey(todayKey, -1);
  const todayItems = normalized.filter((item) => toIstDateKey(new Date(item.tx.transaction_date)) === todayKey);
  const yesterdayItems = normalized.filter(
    (item) => toIstDateKey(new Date(item.tx.transaction_date)) === yesterdayKey
  );
  const todaySlice = summarizeSlice(todayItems, allItemsById);
  const yesterdaySlice = summarizeSlice(yesterdayItems, allItemsById);
  const expenseDeltaPct =
    yesterdaySlice.expenses > 0
      ? round1(((todaySlice.expenses - yesterdaySlice.expenses) / yesterdaySlice.expenses) * 100)
      : 0;

  // Helper for adding item deltas into chart buckets (never adds unmatched CC payments as expenses)
  const accumulateChartBucket = (
    bucket: { income: number; expense: number },
    item: NormalizedLedgerItem
  ) => {
    const amt = Number(item.tx.amount) || 0;
    if (item.effectiveKind === 'INCOME') {
      bucket.income = round2(bucket.income + amt);
    } else if (item.effectiveKind === 'EXPENSE') {
      bucket.expense = round2(bucket.expense + amt);
    } else if (
      (item.effectiveKind === 'REFUND' || item.effectiveKind === 'REVERSAL') &&
      item.refundMatch &&
      !item.refundMatch.isUnmatched
    ) {
      bucket.expense = Math.max(0, round2(bucket.expense - item.refundMatch.matchedAmount));
    }
  };

  // 4. Daily Trend (14 days)
  const dailyMap = new Map<string, { date: string; label: string; income: number; expense: number }>();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    const key = toIstDateKey(d);
    dailyMap.set(key, { date: key, label: toIstShortLabel(d), income: 0, expense: 0 });
  }
  for (const item of normalized) {
    const key = toIstDateKey(new Date(item.tx.transaction_date));
    const bucket = dailyMap.get(key);
    if (bucket) accumulateChartBucket(bucket, item);
  }

  // 5. Monthly Cash Flow (last 6 months)
  const monthlyMap = new Map<string, { label: string; income: number; expense: number }>();
  const curMonthKey = todayKey.slice(0, 7);
  const [curY, curM] = curMonthKey.split('-').map(Number);
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(curY, curM - 1 - i, 15));
    const mk = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const label = d.toLocaleString('en-IN', { month: 'short', timeZone: IST_TZ });
    monthlyMap.set(mk, { label, income: 0, expense: 0 });
  }
  for (const item of normalized) {
    const mk = toIstDateKey(new Date(item.tx.transaction_date)).slice(0, 7);
    if (!monthlyMap.has(mk)) {
      const [y, m] = mk.split('-').map(Number);
      const label = new Date(Date.UTC(y, m - 1, 15)).toLocaleString('en-IN', {
        month: 'short',
        timeZone: IST_TZ,
      });
      monthlyMap.set(mk, { label, income: 0, expense: 0 });
    }
    accumulateChartBucket(monthlyMap.get(mk)!, item);
  }
  const cashFlow = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([monthKey, val]) => ({
      monthKey,
      month: val.label,
      income: Math.round(val.income),
      expense: Math.round(val.expense),
    }));

  // 6. Period-adaptive trend
  const periodTrend: Array<{ label: string; income: number; expense: number }> = (() => {
    if (
      period === 'FINANCIAL_YEAR' ||
      period === 'ALL_TIME' ||
      (period === 'CUSTOM' && windowInfo.days > 45)
    ) {
      const buckets = new Map<string, { label: string; income: number; expense: number }>();
      for (const item of periodItems) {
        const mk = toIstDateKey(new Date(item.tx.transaction_date)).slice(0, 7);
        if (!buckets.has(mk)) {
          const [y, m] = mk.split('-').map(Number);
          buckets.set(mk, {
            label: new Date(Date.UTC(y, m - 1, 15)).toLocaleString('en-IN', {
              month: 'short',
              year: '2-digit',
              timeZone: IST_TZ,
            }),
            income: 0,
            expense: 0,
          });
        }
        accumulateChartBucket(buckets.get(mk)!, item);
      }
      return Array.from(buckets.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, v]) => ({
          label: v.label,
          income: Math.round(v.income),
          expense: Math.round(v.expense),
        }));
    }

    if (
      period === 'TODAY' ||
      period === 'YESTERDAY' ||
      period === 'THIS_WEEK' ||
      (period === 'CUSTOM' && windowInfo.days <= 14)
    ) {
      const buckets = new Map<string, { label: string; income: number; expense: number }>();
      for (const item of periodItems) {
        const dk = toIstDateKey(new Date(item.tx.transaction_date));
        if (!buckets.has(dk)) {
          buckets.set(dk, {
            label: toIstShortLabel(makeIstDate(dk, false)),
            income: 0,
            expense: 0,
          });
        }
        accumulateChartBucket(buckets.get(dk)!, item);
      }
      return Array.from(buckets.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, v]) => ({
          label: v.label,
          income: Math.round(v.income),
          expense: Math.round(v.expense),
        }));
    }

    const weeks = [
      { label: 'Days 1–7', income: 0, expense: 0 },
      { label: 'Days 8–14', income: 0, expense: 0 },
      { label: 'Days 15–21', income: 0, expense: 0 },
      { label: 'Days 22–28', income: 0, expense: 0 },
      { label: 'Days 29+', income: 0, expense: 0 },
    ];
    for (const item of periodItems) {
      const day = Number(toIstDateKey(new Date(item.tx.transaction_date)).slice(8, 10));
      const idx = Math.min(4, Math.floor((day - 1) / 7));
      accumulateChartBucket(weeks[idx], item);
    }
    return weeks
      .filter((_, idx) => idx < 4 || weeks[4].income > 0 || weeks[4].expense > 0)
      .map((w) => ({
        label: w.label,
        income: Math.round(w.income),
        expense: Math.round(w.expense),
      }));
  })();

  // 7. Bank-wise summary
  const bankMap = new Map<string, BankSummaryItem>();
  const accountIdToBank = new Map<string, string>();
  for (const ledger of accountLedgers) {
    const bName = (ledger.bank_name || 'Bank').trim();
    accountIdToBank.set(ledger.account_id, bName);
    const cur = bankMap.get(bName) || {
      bank_name: bName,
      account_count: 0,
      balance: 0,
      total_credit: 0,
      total_debit: 0,
      internal_transfer_volume: 0,
      tx_count: 0,
    };
    cur.account_count += 1;
    cur.balance = round2(
      cur.balance + (ledger.account_type === 'CREDIT_CARD' ? -ledger.closing_balance : ledger.closing_balance)
    );
    bankMap.set(bName, cur);
  }
  for (const item of periodItems) {
    const tx = item.tx;
    if (!tx.account_id || !accountIdToBank.has(tx.account_id)) continue;
    const b = bankMap.get(accountIdToBank.get(tx.account_id)!);
    if (!b) continue;
    const amt = Number(tx.amount) || 0;
    b.tx_count += 1;
    if (tx.direction === 'CREDIT') b.total_credit = round2(b.total_credit + amt);
    else b.total_debit = round2(b.total_debit + amt);
    if (
      item.effectiveKind === 'INTERNAL_TRANSFER_DEBIT' ||
      item.effectiveKind === 'INTERNAL_TRANSFER_CREDIT'
    ) {
      b.internal_transfer_volume = round2(b.internal_transfer_volume + amt);
    }
  }
  const bankSummary = Array.from(bankMap.values()).sort((a, b) => b.balance - a.balance);

  // 8. Insights
  const insights: string[] = [];
  if (periodStats.categoryBreakdown.length > 0) {
    const top = periodStats.categoryBreakdown[0];
    insights.push(`Highest spend category is ${top.name} (${top.pct ?? 0}% of net expenses).`);
  }
  if (periodStats.internalTransfers > 0) {
    insights.push(
      `₹${Math.round(periodStats.internalTransfers).toLocaleString('en-IN')} moved via internal bank transfers (excluded from income & expenses).`
    );
  }
  if (periodStats.ccBillCovered > 0) {
    insights.push(
      `₹${Math.round(periodStats.ccBillCovered).toLocaleString('en-IN')} in credit card bill payments settled tracked spend or opening debt (prevented double-counting).`
    );
  }
  if (periodStats.ccBillUncovered > 0) {
    insights.push(
      `₹${Math.round(periodStats.ccBillUncovered).toLocaleString('en-IN')} in unmatched credit card bill payments detected without prior purchase history (flagged separately).`
    );
  }
  if (periodStats.income > 0) {
    insights.push(
      `Net cash flow is ${periodStats.netCashFlow >= 0 ? 'positive' : 'negative'} (${periodStats.savingsRate}% savings rate) for ${windowInfo.label}.`
    );
  }
  if (periodStats.refunds > 0 || periodStats.cashback > 0) {
    insights.push(
      `Recovered ₹${Math.round(periodStats.refunds + periodStats.cashback).toLocaleString('en-IN')} via matched refunds & cashback.`
    );
  }

  return {
    period,
    period_label: windowInfo.label,
    prev_label: windowInfo.prevLabel,
    summary: {
      total_balance: totalAssets,
      total_assets: totalAssets,
      total_liabilities: totalLiabilities,
      credit_outstanding: creditOutstanding,
      net_worth: netWorth,
      total_income: periodStats.income,
      total_expenses: periodStats.expenses,
      net_cash_flow: periodStats.netCashFlow,
      savings: periodStats.netCashFlow,
      monthly_income: monthStats.income,
      monthly_expense: monthStats.expenses,
      net_savings: monthStats.netCashFlow,
      savings_rate: periodStats.savingsRate,
      internal_transfers: periodStats.internalTransfers,
      cc_bill_payments: periodStats.ccBillTotal,
      cc_bill_payments_covered: periodStats.ccBillCovered,
      cc_bill_payments_uncovered: periodStats.ccBillUncovered,
      unmatched_cc_payments_total: periodStats.ccBillUncovered,
      opening_debt_settled_total: periodStats.openingDebtSettled,
      investments_total: periodStats.investments,
      loan_credits_total: periodStats.loanCredits,
      loan_repayments_total: periodStats.loanRepayments,
      cash_withdrawals_total: periodStats.cashWithdrawals,
      cash_deposits_total: periodStats.cashDeposits,
      unmatched_refunds_total: periodStats.unmatchedRefunds,
      all_time_income: allTimeStats.income,
      all_time_expenses: allTimeStats.expenses,
      all_time_net_cash_flow: allTimeStats.netCashFlow,
      all_time_internal_transfers: allTimeStats.internalTransfers,
      income_change_pct: incomeComp.pct,
      expense_change_pct: expenseComp.pct,
      income_change_status: incomeComp.status,
      expense_change_status: expenseComp.status,
      refunds_total: periodStats.refunds,
      cashback_total: periodStats.cashback,
      valid_tx_count: periodStats.validTxCount,
      total_tx_count: transactions.length,
    },
    today: {
      income: todaySlice.income,
      expenses: todaySlice.expenses,
      net: todaySlice.netCashFlow,
      internal_transfers: todaySlice.internalTransfers,
      transaction_count: todaySlice.validTxCount,
      top_category: todaySlice.categoryBreakdown[0]?.name || null,
      yesterday_expenses: yesterdaySlice.expenses,
      expense_delta_pct: expenseDeltaPct,
    },
    accountLedgers: accountLedgers.map((l) => {
      const copy = { ...l };
      delete copy.raw_signed_balance;
      return copy;
    }),
    bankSummary,
    dailyTrend: Array.from(dailyMap.values()).map((d) => ({
      ...d,
      income: Math.round(d.income),
      expense: Math.round(d.expense),
    })),
    periodTrend,
    cashFlow,
    categoryBreakdown: periodStats.categoryBreakdown,
    topMerchants: periodStats.topMerchants,
    insights,
    source,
  };
}
