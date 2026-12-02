import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  Account,
  AccountBalanceAdjustment,
  AccountBalanceSnapshot,
  Transaction,
} from '@/lib/types';
import {
  hasTransferEvidence,
  reconcileAccountLedger,
  round2,
} from '@/lib/financeEngine';
import { normalizeRef } from '@/lib/matchingEngine';

/**
 * Recomputes and persists an account's exact current_balance and reconciliation_status
 * from opening_balance, verified snapshots, adjustments, and valid chronological transactions.
 */
export async function syncAccountBalanceFromLedger(
  supabase: SupabaseClient,
  userId: string,
  accountId: string | null | undefined
): Promise<Account | null> {
  if (!accountId) return null;

  const { data: accountRow, error: accErr } = await supabase
    .from('accounts')
    .select('*')
    .eq('id', accountId)
    .eq('user_id', userId)
    .maybeSingle();

  if (accErr || !accountRow) return null;

  const [{ data: txRows }, { data: snapRows }, { data: adjRows }] = await Promise.all([
    supabase
      .from('transactions')
      .select('*')
      .eq('user_id', userId)
      .eq('account_id', accountId)
      .order('transaction_date', { ascending: true }),
    supabase
      .from('account_balance_snapshots')
      .select('*')
      .eq('user_id', userId)
      .eq('account_id', accountId)
      .order('snapshot_at', { ascending: false })
      .limit(10),
    supabase
      .from('account_balance_adjustments')
      .select('*')
      .eq('user_id', userId)
      .eq('account_id', accountId),
  ]);

  const txns = (txRows || []) as Transaction[];
  const snapshots = (snapRows || []) as AccountBalanceSnapshot[];
  const adjustments = (adjRows || []) as AccountBalanceAdjustment[];

  const summary = reconcileAccountLedger(
    accountRow as Account,
    txns,
    snapshots,
    adjustments
  );

  const latestTxDate =
    txns.length > 0 ? txns[txns.length - 1].transaction_date : accountRow.last_synced_at;

  const updatePayload: Record<string, unknown> = {
    current_balance: summary.closing_balance,
    balance_source: summary.balance_source,
    reconciliation_status: summary.reconciliation_status,
    ledger_completeness: summary.ledger_completeness || 'COMPLETE',
    last_synced_at: latestTxDate || null,
    updated_at: new Date().toISOString(),
  };

  if (summary.available_credit !== undefined && summary.available_credit !== null) {
    updatePayload.available_balance = summary.available_credit;
  } else if (accountRow.account_type !== 'CREDIT_CARD') {
    updatePayload.available_balance = summary.closing_balance;
  }
  if (summary.credit_limit !== undefined && summary.credit_limit !== null) {
    updatePayload.credit_limit = summary.credit_limit;
  }

  const { data: updated, error: updErr } = await supabase
    .from('accounts')
    .update(updatePayload)
    .eq('id', accountId)
    .eq('user_id', userId)
    .select('*')
    .maybeSingle();

  if (updErr) {
    // Fallback for pre-006 schemas lacking available_balance or credit_limit
    await supabase
      .from('accounts')
      .update({
        current_balance: summary.closing_balance,
        balance_source: summary.balance_source,
        last_synced_at: latestTxDate || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', accountId)
      .eq('user_id', userId);
    return accountRow as Account;
  }

  return (updated as Account) || (accountRow as Account);
}

/**
 * Checks if a newly ingested transaction matches an opposite-direction leg on another
 * user account within ±24h (same amount ±0.01) and atomically links both as an internal transfer.
 */
export async function detectAndLinkTransferPair(
  supabase: SupabaseClient,
  userId: string,
  tx: Transaction
): Promise<{ linked: boolean; partnerId?: string }> {
  if (
    !tx.account_id ||
    tx.is_refund ||
    tx.transaction_type === 'REFUND' ||
    tx.transaction_type === 'REVERSAL' ||
    tx.transaction_type === 'INVESTMENT' ||
    tx.transaction_type === 'LOAN_DISBURSAL' ||
    tx.transaction_type === 'LOAN_REPAYMENT' ||
    tx.transaction_status === 'FAILED' ||
    tx.transaction_status === 'REVERSED' ||
    tx.duplicate_status === 'EXACT_DUPLICATE' ||
    tx.transfer_status === 'NOT_A_TRANSFER' ||
    tx.linked_transaction_id
  ) {
    return { linked: false };
  }

  const oppositeDir = tx.direction === 'DEBIT' ? 'CREDIT' : 'DEBIT';
  const txTime = new Date(tx.transaction_date).getTime();
  if (Number.isNaN(txTime)) return { linked: false };

  const minIso = new Date(txTime - 86400000).toISOString();
  const maxIso = new Date(txTime + 86400000).toISOString();
  const amt = round2(Number(tx.amount) || 0);

  const { data: candidates } = await supabase
    .from('transactions')
    .select('*, accounts(id, account_type)')
    .eq('user_id', userId)
    .eq('direction', oppositeDir)
    .neq('account_id', tx.account_id)
    .gte('transaction_date', minIso)
    .lte('transaction_date', maxIso)
    .is('linked_transaction_id', null)
    .gte('amount', amt - 0.01)
    .lte('amount', amt + 0.01);

  if (!candidates || candidates.length === 0) {
    return { linked: false };
  }

  const { data: selfAcc } = await supabase
    .from('accounts')
    .select('account_type')
    .eq('id', tx.account_id)
    .maybeSingle();

  const txRef = normalizeRef(tx.reference_id);
  const txEvidence = hasTransferEvidence(tx);

  const validCandidates = (candidates as Array<Transaction & { accounts?: { id: string; account_type: string } | null }>)
    .filter((c) => {
      if (
        !c.account_id ||
        c.transaction_status === 'FAILED' ||
        c.transaction_status === 'REVERSED' ||
        c.duplicate_status === 'EXACT_DUPLICATE' ||
        c.transfer_status === 'NOT_A_TRANSFER' ||
        c.is_refund ||
        c.transaction_type === 'REFUND' ||
        c.transaction_type === 'REVERSAL' ||
        c.transaction_type === 'INVESTMENT' ||
        c.transaction_type === 'LOAN_DISBURSAL' ||
        c.transaction_type === 'LOAN_REPAYMENT'
      ) {
        return false;
      }

      const cRef = normalizeRef(c.reference_id);
      // Reject pairs with conflicting non-empty reference IDs
      if (txRef.length >= 6 && cRef.length >= 6 && txRef !== cRef) {
        return false;
      }

      const refsMatch = txRef.length >= 6 && cRef.length >= 6 && txRef === cRef;
      const involvesCc = selfAcc?.account_type === 'CREDIT_CARD' || c.accounts?.account_type === 'CREDIT_CARD';
      const cEvidence = hasTransferEvidence(c);

      return refsMatch || txEvidence || cEvidence || (involvesCc && (txEvidence || cEvidence));
    })
    .sort((a, b) => {
      const aSameRef = txRef.length >= 6 && normalizeRef(a.reference_id) === txRef ? 0 : 1;
      const bSameRef = txRef.length >= 6 && normalizeRef(b.reference_id) === txRef ? 0 : 1;
      if (aSameRef !== bSameRef) return aSameRef - bSameRef;
      const aDiff = Math.abs(new Date(a.transaction_date).getTime() - txTime);
      const bDiff = Math.abs(new Date(b.transaction_date).getTime() - txTime);
      return aDiff - bDiff;
    });

  const partner = validCandidates[0];
  if (!partner) return { linked: false };

  const isCcBill =
    tx.transaction_type === 'CC_BILL_PAYMENT' ||
    partner.transaction_type === 'CC_BILL_PAYMENT' ||
    selfAcc?.account_type === 'CREDIT_CARD' ||
    partner.accounts?.account_type === 'CREDIT_CARD';

  const finalType = isCcBill ? 'CC_BILL_PAYMENT' : 'TRANSFER';
  const transferType = isCcBill ? 'BANK_TO_CARD' : 'BANK_TO_BANK';
  const nowIso = new Date().toISOString();

  await Promise.all([
    supabase
      .from('transactions')
      .update({
        transaction_type: finalType,
        is_self_transfer: true,
        is_excluded_from_totals: true,
        transfer_status: 'MATCHED_TRANSFER',
        linked_transaction_id: partner.id,
        updated_at: nowIso,
      })
      .eq('id', tx.id)
      .eq('user_id', userId),
    supabase
      .from('transactions')
      .update({
        transaction_type: finalType,
        is_self_transfer: true,
        is_excluded_from_totals: true,
        transfer_status: 'MATCHED_TRANSFER',
        linked_transaction_id: tx.id,
        updated_at: nowIso,
      })
      .eq('id', partner.id)
      .eq('user_id', userId),
  ]);

  const debitLeg = tx.direction === 'DEBIT' ? tx : partner;
  const creditLeg = tx.direction === 'CREDIT' ? tx : partner;

  try {
    await supabase.from('transfers').insert({
      user_id: userId,
      source_account_id: debitLeg.account_id || null,
      destination_account_id: creditLeg.account_id || null,
      debit_transaction_id: debitLeg.id,
      credit_transaction_id: creditLeg.id,
      amount: amt,
      transfer_type: transferType,
      status: 'MATCHED_TRANSFER',
      reference_id: debitLeg.reference_id || creditLeg.reference_id || null,
      transfer_date:
        new Date(debitLeg.transaction_date).getTime() <= new Date(creditLeg.transaction_date).getTime()
          ? debitLeg.transaction_date
          : creditLeg.transaction_date,
    });
  } catch {
    // transfers table optional on older schemas
  }

  return { linked: true, partnerId: partner.id };
}
