import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFinancialReport, reconcileAccountLedger } from '../src/lib/financeEngine';
import { evaluateBudgets, evaluateCreditCardStatement } from '../src/lib/matchingEngine';
import { inspectBankSms } from '../src/lib/parser';
import { generateSmsFingerprint } from '../src/lib/deduplication';
import type { Account, AccountBalanceSnapshot, Transaction } from '../src/lib/types';

function makeAccount(overrides: Partial<Account> & { id: string; bank_name: string }): Account {
  return {
    account_number_mask: 'XX0000',
    account_type: 'SAVINGS',
    initial_balance: 0,
    opening_balance: 0,
    current_balance: 0,
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeTx(
  overrides: Partial<Transaction> & {
    id: string;
    amount: number;
    direction: 'CREDIT' | 'DEBIT';
    transaction_type: Transaction['transaction_type'];
  }
): Transaction {
  return {
    sms_fingerprint: `fp-${overrides.id}`,
    is_excluded_from_totals:
      overrides.transaction_type === 'TRANSFER' || overrides.transaction_type === 'CC_BILL_PAYMENT',
    is_self_transfer:
      overrides.transaction_type === 'TRANSFER' || overrides.transaction_type === 'CC_BILL_PAYMENT',
    is_refund:
      overrides.transaction_type === 'REFUND' || overrides.transaction_type === 'REVERSAL',
    transaction_status: 'COMPLETED',
    duplicate_status: 'UNIQUE',
    transaction_date: '2026-11-15T10:00:00.000Z',
    created_at: '2026-11-15T10:00:00.000Z',
    ...overrides,
  };
}

test('Scenario 1: Transfer ₹2,500 Kotak -> HDFC and pay ₹2,498 CC bill from HDFC', () => {
  const kotak = makeAccount({
    id: 'acc-kotak',
    bank_name: 'Kotak Bank',
    account_number_mask: 'XX1001',
    opening_balance: 10000,
    initial_balance: 10000,
  });
  const hdfc = makeAccount({
    id: 'acc-hdfc',
    bank_name: 'HDFC Bank',
    account_number_mask: 'XX2002',
    opening_balance: 0,
    initial_balance: 0,
  });

  const txTransferOut = makeTx({
    id: 'tx-trf-out',
    account_id: kotak.id,
    amount: 2500,
    direction: 'DEBIT',
    transaction_type: 'TRANSFER',
    linked_transaction_id: 'tx-trf-in',
    merchant: 'Transfer → HDFC Bank',
    transaction_date: '2026-11-15T09:00:00.000Z',
  });
  const txTransferIn = makeTx({
    id: 'tx-trf-in',
    account_id: hdfc.id,
    amount: 2500,
    direction: 'CREDIT',
    transaction_type: 'TRANSFER',
    linked_transaction_id: 'tx-trf-out',
    merchant: 'Transfer ← Kotak Bank',
    transaction_date: '2026-11-15T09:00:00.000Z',
  });
  const txCcBill = makeTx({
    id: 'tx-cc-bill',
    account_id: hdfc.id,
    amount: 2498,
    direction: 'DEBIT',
    transaction_type: 'CC_BILL_PAYMENT',
    merchant: 'Credit Card Bill Payment',
    transaction_date: '2026-11-15T11:00:00.000Z',
  });

  const report = computeFinancialReport({
    accounts: [kotak, hdfc],
    transactions: [txTransferOut, txTransferIn, txCcBill],
    period: 'THIS_MONTH',
    now: new Date('2026-11-20T12:00:00.000Z'),
  });

  assert.equal(report.summary.total_income, 0);
  // Audit #25 / Scenario 17: Unmatched CC payment without tracked spend or opening debt is flagged separately, not counted as confirmed expense
  assert.equal(report.summary.total_expenses, 0);
  assert.equal(report.summary.unmatched_cc_payments_total, 2498);
  assert.equal(report.summary.cc_bill_payments, 2498);
  assert.equal(report.summary.cc_bill_payments_covered, 0);
  assert.equal(report.summary.cc_bill_payments_uncovered, 2498);
  assert.equal(report.summary.net_cash_flow, 0);
  assert.equal(report.summary.internal_transfers, 2500);

  const hdfcLedger = report.accountLedgers.find((l) => l.account_id === hdfc.id)!;
  const kotakLedger = report.accountLedgers.find((l) => l.account_id === kotak.id)!;
  assert.equal(hdfcLedger.closing_balance, 2);
  assert.equal(kotakLedger.closing_balance, 7500);
  assert.equal(report.summary.total_assets, 7502);
  assert.equal(report.summary.total_liabilities, 0);
  assert.equal(report.summary.net_worth, 7502);
});

test('Scenario 2: Prevent double-counting tracked CC purchases and subsequent CC bill payment', () => {
  const kotak = makeAccount({
    id: 'acc-kotak',
    bank_name: 'Kotak Bank',
    account_number_mask: 'XX1001',
    opening_balance: 10000,
    initial_balance: 10000,
  });
  const hdfc = makeAccount({
    id: 'acc-hdfc',
    bank_name: 'HDFC Bank',
    account_number_mask: 'XX2002',
    opening_balance: 0,
    initial_balance: 0,
  });
  const card = makeAccount({
    id: 'acc-cc',
    bank_name: 'HDFC Bank',
    account_number_mask: 'XX8888',
    account_type: 'CREDIT_CARD',
    opening_balance: 0,
    credit_limit: 100000,
  });

  const ccPurchase = makeTx({
    id: 'tx-cc-spend',
    account_id: card.id,
    amount: 2498,
    direction: 'DEBIT',
    transaction_type: 'CC_PURCHASE',
    merchant: 'Amazon',
    transaction_date: '2026-11-10T10:00:00.000Z',
  });
  const trfOut = makeTx({
    id: 'tx-t-out',
    account_id: kotak.id,
    amount: 2500,
    direction: 'DEBIT',
    transaction_type: 'TRANSFER',
    linked_transaction_id: 'tx-t-in',
    transaction_date: '2026-11-15T09:00:00.000Z',
  });
  const trfIn = makeTx({
    id: 'tx-t-in',
    account_id: hdfc.id,
    amount: 2500,
    direction: 'CREDIT',
    transaction_type: 'TRANSFER',
    linked_transaction_id: 'tx-t-out',
    transaction_date: '2026-11-15T09:00:00.000Z',
  });
  const ccBillDebit = makeTx({
    id: 'tx-bill-d',
    account_id: hdfc.id,
    amount: 2498,
    direction: 'DEBIT',
    transaction_type: 'CC_BILL_PAYMENT',
    linked_transaction_id: 'tx-bill-c',
    transaction_date: '2026-11-15T12:00:00.000Z',
  });
  const ccBillCredit = makeTx({
    id: 'tx-bill-c',
    account_id: card.id,
    amount: 2498,
    direction: 'CREDIT',
    transaction_type: 'CC_BILL_PAYMENT',
    linked_transaction_id: 'tx-bill-d',
    transaction_date: '2026-11-15T12:00:00.000Z',
  });

  const report = computeFinancialReport({
    accounts: [kotak, hdfc, card],
    transactions: [ccPurchase, trfOut, trfIn, ccBillDebit, ccBillCredit],
    period: 'THIS_MONTH',
    now: new Date('2026-11-20T12:00:00.000Z'),
  });

  assert.equal(report.summary.total_income, 0);
  assert.equal(report.summary.total_expenses, 2498); // NOT 4996!
  assert.equal(report.summary.internal_transfers, 2500);
  assert.equal(report.summary.cc_bill_payments, 2498);
  assert.equal(report.summary.cc_bill_payments_covered, 2498);
  assert.equal(report.summary.cc_bill_payments_uncovered, 0);

  const hdfcLedger = report.accountLedgers.find((l) => l.account_id === hdfc.id)!;
  const cardLedger = report.accountLedgers.find((l) => l.account_id === card.id)!;
  assert.equal(hdfcLedger.closing_balance, 2);
  assert.equal(cardLedger.closing_balance, 0);
  assert.equal(report.summary.total_liabilities, 0);
  assert.equal(report.summary.net_worth, 7502);
});

test('Scenario 3: Out-of-order unlinked cross-account SMS auto-pairs as internal transfer', () => {
  const kotak = makeAccount({ id: 'kotak', bank_name: 'Kotak Bank', opening_balance: 5000 });
  const hdfc = makeAccount({ id: 'hdfc', bank_name: 'HDFC Bank', opening_balance: 1000 });

  // Arrived out of order without TRANSFER classification or linked_transaction_id
  const hdfcCredit = makeTx({
    id: 'u2',
    account_id: hdfc.id,
    amount: 2500,
    direction: 'CREDIT',
    transaction_type: 'INCOME',
    is_self_transfer: false,
    is_excluded_from_totals: false,
    transaction_date: '2026-11-18T10:05:00.000Z',
  });
  const kotakDebit = makeTx({
    id: 'u1',
    account_id: kotak.id,
    amount: 2500,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    is_self_transfer: false,
    is_excluded_from_totals: false,
    transaction_date: '2026-11-18T10:00:00.000Z',
  });

  const report = computeFinancialReport({
    accounts: [kotak, hdfc],
    transactions: [hdfcCredit, kotakDebit],
    period: 'THIS_MONTH',
    now: new Date('2026-11-20T12:00:00.000Z'),
  });

  assert.equal(report.summary.total_income, 0);
  assert.equal(report.summary.total_expenses, 0);
  assert.equal(report.summary.internal_transfers, 2500);
});

test('Scenario 4: Opening balances, historical transactions & verified snapshot anchor', () => {
  const sbi = makeAccount({
    id: 'sbi',
    bank_name: 'SBI',
    opening_balance: 5000,
    balance_source: 'BANK_REPORTED',
  });
  const snapshot: AccountBalanceSnapshot = {
    id: 'snap-1',
    account_id: sbi.id,
    reported_balance: 12000,
    source_transaction_id: 't-snap',
    snapshot_at: '2026-11-10T12:00:00.000Z',
  };
  const historicalBeforeSnap = makeTx({
    id: 't-hist',
    account_id: sbi.id,
    amount: 500,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    transaction_date: '2026-11-05T10:00:00.000Z',
  });
  const snapTx = makeTx({
    id: 't-snap',
    account_id: sbi.id,
    amount: 7500,
    direction: 'CREDIT',
    transaction_type: 'INCOME',
    parsed_available_balance: 12000,
    transaction_date: '2026-11-10T12:00:00.000Z',
  });
  const afterSnap = makeTx({
    id: 't-after',
    account_id: sbi.id,
    amount: 1500,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    transaction_date: '2026-11-12T10:00:00.000Z',
  });

  const ledger = reconcileAccountLedger(
    sbi,
    [afterSnap, historicalBeforeSnap, snapTx],
    [snapshot]
  );

  // Historical txn before snapshot must NOT corrupt verified snapshot balance; post-snapshot debit deducts cleanly
  assert.equal(ledger.closing_balance, 10500);
  assert.equal(ledger.calculated_balance, 10500);
  assert.equal(ledger.discrepancy_amount, 0);
  assert.equal(ledger.reconciliation_status, 'RECONCILED');
});

test('Scenario 5: Duplicates, Failed transactions, Refunds, and Cashback separation', () => {
  const acc = makeAccount({ id: 'acc-1', bank_name: 'HDFC Bank', opening_balance: 20000 });
  const salary = makeTx({
    id: 'sal',
    account_id: acc.id,
    amount: 50000,
    direction: 'CREDIT',
    transaction_type: 'INCOME',
    merchant: 'Employer Payroll',
  });
  const cashback = makeTx({
    id: 'cb',
    account_id: acc.id,
    amount: 200,
    direction: 'CREDIT',
    transaction_type: 'INCOME',
    merchant: 'Amazon Cashback',
    categories: { name: 'Cashback', color: '#06B6D4' },
  });
  const spend = makeTx({
    id: 'sp',
    account_id: acc.id,
    amount: 3000,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    merchant: 'Amazon',
    categories: { name: 'Shopping', color: '#EC4899' },
  });
  const refund = makeTx({
    id: 'rf',
    account_id: acc.id,
    amount: 1000,
    direction: 'CREDIT',
    transaction_type: 'REFUND',
    linked_transaction_id: 'sp',
    merchant: 'Amazon Refund',
  });
  const exactDup = makeTx({
    id: 'dup',
    account_id: acc.id,
    amount: 3000,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    duplicate_status: 'EXACT_DUPLICATE',
  });
  const failed = makeTx({
    id: 'fail',
    account_id: acc.id,
    amount: 9999,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    transaction_status: 'FAILED',
  });

  const report = computeFinancialReport({
    accounts: [acc],
    transactions: [salary, cashback, spend, refund, exactDup, failed],
    period: 'THIS_MONTH',
    now: new Date('2026-11-20T12:00:00.000Z'),
  });

  assert.equal(report.summary.total_income, 50000);
  assert.equal(report.summary.cashback_total, 200);
  assert.equal(report.summary.total_expenses, 2000);
  assert.equal(report.summary.refunds_total, 1000);
  assert.equal(report.summary.net_cash_flow, 48000);
  assert.equal(report.accountLedgers[0].closing_balance, 68200);
});

test('Scenario 6: SMS parser & SHA-256 fingerprint determinism', () => {
  const otp = inspectBankSms('482910 is your OTP for Rs. 5,000 transaction.', 'VM-HDFCBK');
  assert.equal(otp.status, 'IGNORED');

  const ccBill = inspectBankSms(
    'HDFC Bank: Rs.2,498.00 debited from A/c XX2002 for Credit Card Bill Payment Ref 88219012 on 15-11-26.',
    'VM-HDFCBK'
  );
  assert.equal(ccBill.status, 'VALID');
  assert.equal(ccBill.parsed?.transaction_type, 'CC_BILL_PAYMENT');
  assert.equal(ccBill.parsed?.direction, 'DEBIT');
  assert.equal(ccBill.parsed?.amount, 2498);

  const fp1 = generateSmsFingerprint({
    transaction_date: '2026-11-15T10:00:00.000Z',
    amount: 2498,
    direction: 'DEBIT',
    bank_name: 'HDFC Bank',
    account_mask: 'XX2002',
    reference_id: '88219012',
  });
  const fp2 = generateSmsFingerprint({
    transaction_date: '2026-11-15T18:30:00.000Z',
    amount: 2498.0,
    direction: 'debit',
    bank_name: 'hdfc bank',
    account_mask: 'xx2002',
    reference_id: '88219012',
  });
  assert.equal(fp1, fp2);
});

// ──────────────────────────────────────────────────────────────────────────────
// MONZI 2.0 FINANCIAL LOGIC AUDIT — ALL 20 MANDATORY SCENARIOS
// ──────────────────────────────────────────────────────────────────────────────

test('Audit S01: Salary credit ₹50,000 increases income and bank balance', () => {
  const sbi = makeAccount({ id: 's01-sbi', bank_name: 'SBI', account_number_mask: 'XX1001', opening_balance: 5000 });
  const salary = makeTx({
    id: 's01-tx1',
    account_id: sbi.id,
    amount: 50000,
    direction: 'CREDIT',
    transaction_type: 'INCOME',
    merchant: 'ACME Corp Salary',
    categories: { name: 'Salary', color: '#10b981' },
  });
  const report = computeFinancialReport({
    accounts: [sbi],
    transactions: [salary],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_income, 50000);
  assert.equal(report.summary.total_expenses, 0);
  assert.equal(report.summary.net_cash_flow, 50000);
  assert.equal(report.accountLedgers[0].closing_balance, 55000);
});

test('Audit S02: Bank transfer ₹10,000 excluded; unrelated Freelance + Landlord with distinct refs NOT paired', () => {
  const hdfc = makeAccount({ id: 's02-hdfc', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 30000 });
  const sbi = makeAccount({ id: 's02-sbi', bank_name: 'SBI', account_number_mask: 'XX2222', opening_balance: 10000 });

  const linkedOut = makeTx({
    id: 's02-trf-d',
    account_id: hdfc.id,
    amount: 10000,
    direction: 'DEBIT',
    transaction_type: 'TRANSFER',
    reference_id: 'TRF998877',
    transaction_date: '2026-11-10T10:00:00.000Z',
  });
  const linkedIn = makeTx({
    id: 's02-trf-c',
    account_id: sbi.id,
    amount: 10000,
    direction: 'CREDIT',
    transaction_type: 'TRANSFER',
    reference_id: 'TRF998877',
    linked_transaction_id: 's02-trf-d',
    transaction_date: '2026-11-10T10:01:00.000Z',
  });
  const freelance = makeTx({
    id: 's02-inc',
    account_id: hdfc.id,
    amount: 10000,
    direction: 'CREDIT',
    transaction_type: 'INCOME',
    merchant: 'Freelance Client',
    reference_id: 'UTR_INC_1',
    transaction_date: '2026-11-12T09:00:00.000Z',
  });
  const rent = makeTx({
    id: 's02-exp',
    account_id: sbi.id,
    amount: 10000,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    merchant: 'Landlord Rent',
    reference_id: 'UTR_EXP_2',
    transaction_date: '2026-11-12T18:00:00.000Z',
  });

  const report = computeFinancialReport({
    accounts: [hdfc, sbi],
    transactions: [linkedOut, linkedIn, freelance, rent],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });

  assert.equal(report.summary.internal_transfers, 10000);
  assert.equal(report.summary.total_income, 10000);
  assert.equal(report.summary.total_expenses, 10000);
  assert.equal(report.accountLedgers.find((l) => l.account_id === hdfc.id)!.closing_balance, 30000);
  assert.equal(report.accountLedgers.find((l) => l.account_id === sbi.id)!.closing_balance, 10000);
});

test('Audit S03: Standard purchase ₹5,000 increases expenses and reduces balance', () => {
  const hdfc = makeAccount({ id: 's03-hdfc', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 20000 });
  const purchase = makeTx({
    id: 's03-tx1',
    account_id: hdfc.id,
    amount: 5000,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    merchant: 'Amazon',
    categories: { name: 'Shopping', color: '#ec4899' },
  });
  const report = computeFinancialReport({
    accounts: [hdfc],
    transactions: [purchase],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_expenses, 5000);
  assert.equal(report.accountLedgers[0].closing_balance, 15000);
});

test('Audit S04 & S16: Purchase ₹5,000 + unlinked partial refund ₹2,000 gives ₹3,000 net and Shopping = ₹3,000', () => {
  const hdfc = makeAccount({ id: 's04-hdfc', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 20000 });
  const buy = makeTx({
    id: 's04-buy',
    account_id: hdfc.id,
    amount: 5000,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    merchant: 'Amazon India',
    categories: { name: 'Shopping', color: '#ec4899' },
    transaction_date: '2026-11-10T10:00:00.000Z',
  });
  const partialRefund = makeTx({
    id: 's04-ref',
    account_id: hdfc.id,
    amount: 2000,
    direction: 'CREDIT',
    transaction_type: 'REFUND',
    is_refund: true,
    merchant: 'Amazon India Refund',
    categories: { name: 'Refund', color: '#10b981' },
    transaction_date: '2026-11-12T10:00:00.000Z',
  });
  const report = computeFinancialReport({
    accounts: [hdfc],
    transactions: [buy, partialRefund],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_expenses, 3000);
  assert.equal(report.summary.refunds_total, 2000);
  const shopping = report.categoryBreakdown.find((c) => c.name === 'Shopping');
  assert.equal(shopping?.value, 3000);
  assert.equal(report.accountLedgers[0].closing_balance, 17000);
});

test('Audit S05: Purchase ₹5,000 + full refund ₹5,000 leaves net ₹0 and blocks excess refund double-deduction', () => {
  const hdfc = makeAccount({ id: 's05-hdfc', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 20000 });
  const buy = makeTx({
    id: 's05-buy',
    account_id: hdfc.id,
    amount: 5000,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    merchant: 'Flipkart',
    categories: { name: 'Shopping', color: '#ec4899' },
    transaction_date: '2026-11-10T10:00:00.000Z',
  });
  const fullRefund = makeTx({
    id: 's05-ref1',
    account_id: hdfc.id,
    amount: 5000,
    direction: 'CREDIT',
    transaction_type: 'REFUND',
    linked_transaction_id: 's05-buy',
    merchant: 'Flipkart Refund',
    transaction_date: '2026-11-11T10:00:00.000Z',
  });
  const dupRefund = makeTx({
    id: 's05-ref2',
    account_id: hdfc.id,
    amount: 2000,
    direction: 'CREDIT',
    transaction_type: 'REFUND',
    linked_transaction_id: 's05-buy',
    merchant: 'Flipkart Duplicate Refund',
    transaction_date: '2026-11-12T10:00:00.000Z',
  });
  const report = computeFinancialReport({
    accounts: [hdfc],
    transactions: [buy, fullRefund, dupRefund],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_expenses, 0);
  assert.equal(report.summary.refunds_total, 5000);
  assert.equal(report.summary.unmatched_refunds_total, 2000);
});

test('Audit S06: CC purchase ₹10,000 + payment ₹10,000 counted once without doubling', () => {
  const bank = makeAccount({ id: 's06-bank', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 50000 });
  const cc = makeAccount({ id: 's06-cc', bank_name: 'HDFC Bank', account_number_mask: 'XX9001', account_type: 'CREDIT_CARD', opening_balance: 0 });
  const ccSpend = makeTx({
    id: 's06-spend',
    account_id: cc.id,
    amount: 10000,
    direction: 'DEBIT',
    transaction_type: 'CC_PURCHASE',
    merchant: 'Croma',
    transaction_date: '2026-11-05T10:00:00.000Z',
  });
  const bankPay = makeTx({
    id: 's06-pay-d',
    account_id: bank.id,
    amount: 10000,
    direction: 'DEBIT',
    transaction_type: 'CC_BILL_PAYMENT',
    target_card_mask: 'XX9001',
    transaction_date: '2026-11-15T10:00:00.000Z',
  });
  const ccPayCredit = makeTx({
    id: 's06-pay-c',
    account_id: cc.id,
    amount: 10000,
    direction: 'CREDIT',
    transaction_type: 'CC_BILL_PAYMENT',
    linked_transaction_id: 's06-pay-d',
    transaction_date: '2026-11-15T10:01:00.000Z',
  });

  const report = computeFinancialReport({
    accounts: [bank, cc],
    transactions: [ccSpend, bankPay, ccPayCredit],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_expenses, 10000);
  assert.equal(report.summary.unmatched_cc_payments_total, 0);
  assert.equal(report.summary.total_liabilities, 0);
  assert.equal(report.summary.net_worth, 40000);
});

test('Audit S07: Opening CC debt ₹10,000 + payment ₹10,000 settles opening debt without inflating current expenses', () => {
  const bank = makeAccount({ id: 's07-bank', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 50000 });
  const cc = makeAccount({ id: 's07-cc', bank_name: 'HDFC Bank', account_number_mask: 'XX9001', account_type: 'CREDIT_CARD', opening_balance: 10000 });
  const bankPay = makeTx({
    id: 's07-pay-d',
    account_id: bank.id,
    amount: 10000,
    direction: 'DEBIT',
    transaction_type: 'CC_BILL_PAYMENT',
    target_card_mask: 'XX9001',
    transaction_date: '2026-11-15T10:00:00.000Z',
  });
  const report = computeFinancialReport({
    accounts: [bank, cc],
    transactions: [bankPay],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_expenses, 0);
  assert.equal(report.summary.opening_debt_settled_total, 10000);
  assert.equal(report.summary.unmatched_cc_payments_total, 0);
});

test('Audit S08: Two credit cards have strictly isolated pools (no cross-card consumption)', () => {
  const bank = makeAccount({ id: 's08-bank', bank_name: 'ICICI Bank', account_number_mask: 'XX1111', opening_balance: 50000 });
  const cardA = makeAccount({ id: 's08-cca', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', account_type: 'CREDIT_CARD', opening_balance: 0 });
  const cardB = makeAccount({ id: 's08-ccb', bank_name: 'Axis Bank', account_number_mask: 'XX2222', account_type: 'CREDIT_CARD', opening_balance: 0 });

  const spendA = makeTx({
    id: 's08-spend-a',
    account_id: cardA.id,
    amount: 10000,
    direction: 'DEBIT',
    transaction_type: 'CC_PURCHASE',
    merchant: 'Apple Store',
    transaction_date: '2026-11-05T10:00:00.000Z',
  });
  const payB = makeTx({
    id: 's08-pay-b',
    account_id: bank.id,
    amount: 5000,
    direction: 'DEBIT',
    transaction_type: 'CC_BILL_PAYMENT',
    target_card_mask: 'XX2222',
    merchant: 'Axis Card XX2222 Payment',
    transaction_date: '2026-11-15T10:00:00.000Z',
  });

  const report = computeFinancialReport({
    accounts: [bank, cardA, cardB],
    transactions: [spendA, payB],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_expenses, 10000);
  assert.equal(report.summary.unmatched_cc_payments_total, 5000);
  const ledgerA = report.accountLedgers.find((l) => l.account_id === cardA.id)!;
  assert.equal(ledgerA.current_spend_outstanding, 10000);
});

test('Audit S09, S14, S15: Cashback ₹500, Loan credit ₹1,00,000, and Investment ₹10,000 classified outside earned Income/Expenses', () => {
  const bank = makeAccount({ id: 's09-bank', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 20000 });

  const cbSms = inspectBankSms('Rs.500.00 cashback credited to HDFC Bank A/c XX1111 Ref 111222 on 10-11-26.');
  assert.equal(cbSms.parsed?.transaction_type, 'CASHBACK');

  const loanSms = inspectBankSms('HDFC Bank: Personal Loan amount Rs.1,00,000.00 credited to A/c XX1111 Ref 333444 on 11-11-26.');
  assert.equal(loanSms.parsed?.transaction_type, 'LOAN_DISBURSAL');

  const invSms = inspectBankSms('Rs.10,000.00 debited from A/c XX1111 to Zerodha Broking via UPI Ref 555666 on 12-11-26.');
  assert.equal(invSms.parsed?.transaction_type, 'INVESTMENT');

  const cbTx = makeTx({ id: 's09-cb', account_id: bank.id, amount: 500, direction: 'CREDIT', transaction_type: 'CASHBACK', merchant: 'Cashback Reward' });
  const loanTx = makeTx({ id: 's14-loan', account_id: bank.id, amount: 100000, direction: 'CREDIT', transaction_type: 'LOAN_DISBURSAL', merchant: 'HDFC Personal Loan' });
  const invTx = makeTx({ id: 's15-inv', account_id: bank.id, amount: 10000, direction: 'DEBIT', transaction_type: 'INVESTMENT', merchant: 'Zerodha SIP' });

  const report = computeFinancialReport({
    accounts: [bank],
    transactions: [cbTx, loanTx, invTx],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_income, 0);
  assert.equal(report.summary.total_expenses, 0);
  assert.equal(report.summary.cashback_total, 500);
  assert.equal(report.summary.loan_credits_total, 100000);
  assert.equal(report.summary.investments_total, 10000);
  assert.equal(report.accountLedgers[0].closing_balance, 110500);
});

test('Audit S10, S11, S12: Failed ignored, Exact duplicate ignored, Rapid ₹500 same-hour txns preserved', () => {
  const bank = makeAccount({ id: 's10-bank', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 5000 });
  const failed = makeTx({ id: 's10-f', account_id: bank.id, amount: 2000, direction: 'DEBIT', transaction_type: 'EXPENSE', transaction_status: 'FAILED' });
  const valid2k = makeTx({ id: 's11-ok', account_id: bank.id, amount: 2000, direction: 'DEBIT', transaction_type: 'EXPENSE' });
  const dup2k = makeTx({ id: 's11-dup', account_id: bank.id, amount: 2000, direction: 'DEBIT', transaction_type: 'EXPENSE', duplicate_status: 'EXACT_DUPLICATE' });

  const fpA = generateSmsFingerprint({
    transaction_date: '2026-11-15T10:05:00.000Z',
    amount: 500,
    direction: 'DEBIT',
    bank_name: 'HDFC Bank',
    account_mask: 'XX1111',
    merchant: 'Starbucks',
  });
  const fpB = generateSmsFingerprint({
    transaction_date: '2026-11-15T10:25:00.000Z',
    amount: 500,
    direction: 'DEBIT',
    bank_name: 'HDFC Bank',
    account_mask: 'XX1111',
    merchant: 'Starbucks',
  });
  assert.notEqual(fpA, fpB);

  const coffee1 = makeTx({ id: 's12-a', account_id: bank.id, amount: 500, direction: 'DEBIT', transaction_type: 'EXPENSE', sms_fingerprint: fpA, transaction_date: '2026-11-15T10:05:00.000Z' });
  const coffee2 = makeTx({ id: 's12-b', account_id: bank.id, amount: 500, direction: 'DEBIT', transaction_type: 'EXPENSE', sms_fingerprint: fpB, transaction_date: '2026-11-15T10:25:00.000Z' });

  const report = computeFinancialReport({
    accounts: [bank],
    transactions: [failed, valid2k, dup2k, coffee1, coffee2],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_expenses, 3000);
  assert.equal(report.accountLedgers[0].closing_balance, 2000);
});

test('Audit S13: Snapshot ₹50,000 flags discrepancy when historical debit SMS missing & keeps same-ms ordering', () => {
  const bank = makeAccount({ id: 's13-bank', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 55000 });
  const snap: AccountBalanceSnapshot = {
    id: 's13-snap',
    account_id: bank.id,
    reported_balance: 50000,
    source_transaction_id: 's13-tx-anchor',
    snapshot_at: '2026-11-15T10:00:00.000Z',
  };
  const sameMsAfter = makeTx({
    id: 's13-tx-post-same-ms',
    account_id: bank.id,
    amount: 500,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    transaction_date: '2026-11-15T10:00:00.000Z',
    created_at: '2026-11-15T10:00:05.000Z',
  });
  const anchorTx = makeTx({
    id: 's13-tx-anchor',
    account_id: bank.id,
    amount: 0,
    direction: 'CREDIT',
    transaction_type: 'INCOME',
    transaction_date: '2026-11-15T10:00:00.000Z',
    created_at: '2026-11-15T10:00:01.000Z',
  });

  const ledger = reconcileAccountLedger(bank, [sameMsAfter, anchorTx], [snap]);
  assert.equal(ledger.closing_balance, 49500);
  assert.equal(ledger.calculated_balance, 54500);
  assert.equal(ledger.discrepancy_amount, -5000);
  assert.equal(ledger.reconciliation_status, 'DISCREPANCY_DETECTED');
  assert.equal(ledger.missing_history_detected, true);
});

test('Audit S17 & S18: Unmatched CC payment ₹5,000 flagged separately & zero previous-month returns NEW/NO_BASELINE', () => {
  const bank = makeAccount({ id: 's17-bank', bank_name: 'SBI', account_number_mask: 'XX1111', opening_balance: 20000 });
  const ccPay = makeTx({
    id: 's17-pay',
    account_id: bank.id,
    amount: 5000,
    direction: 'DEBIT',
    transaction_type: 'CC_BILL_PAYMENT',
    transaction_date: '2026-11-15T10:00:00.000Z',
  });
  const spend = makeTx({
    id: 's18-exp',
    account_id: bank.id,
    amount: 1200,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    transaction_date: '2026-11-16T10:00:00.000Z',
  });
  const report = computeFinancialReport({
    accounts: [bank],
    transactions: [ccPay, spend],
    period: 'THIS_MONTH',
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.summary.total_expenses, 1200);
  assert.equal(report.summary.unmatched_cc_payments_total, 5000);
  assert.equal(report.summary.expense_change_pct, null);
  assert.equal(report.summary.expense_change_status, 'NEW');
  assert.equal(report.summary.income_change_pct, null);
  assert.equal(report.summary.income_change_status, 'NO_BASELINE');
});

test('Audit S19 & Budget rules: Multiple CC payments settle statement sequentially; IST EOD due date & 0-limit budget', () => {
  const partialEval = evaluateCreditCardStatement(
    { id: 'st-1', account_id: 'cc-1', total_due: 10000, minimum_due: 1000, due_date: '2026-11-25', paid_amount: 0 },
    4000,
    new Date('2026-11-25T12:30:00.000Z') // 18:00 IST on due date (still NOT overdue until 23:59:59 IST!)
  );
  assert.equal(partialEval.status, 'PARTIALLY_PAID');
  assert.equal(partialEval.remaining_due, 6000);

  const settledEval = evaluateCreditCardStatement(
    { id: 'st-1', account_id: 'cc-1', total_due: 10000, minimum_due: 1000, due_date: '2026-11-25', paid_amount: 4000 },
    10000,
    new Date('2026-11-26T00:00:00.000Z')
  );
  assert.equal(settledEval.status, 'PAID');
  assert.equal(settledEval.remaining_due, 0);

  const budgets = evaluateBudgets(
    [{ id: 'b0', category_name: 'Shopping', monthly_limit: 0 }],
    { Shopping: 3000 },
    '2026-11'
  );
  assert.equal(budgets[0].status, 'UNCONFIGURED');
  assert.equal(budgets[0].usage_pct, 0);
});

test('Audit S20 & Overdraft Net Worth: Late out-of-order historical SMS recalculates closing balance accurately', () => {
  const bank = makeAccount({ id: 's20-bank', bank_name: 'HDFC Bank', account_number_mask: 'XX1111', opening_balance: 10000 });
  const laterTx = makeTx({
    id: 's20-t2',
    account_id: bank.id,
    amount: 5000,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    transaction_date: '2026-11-10T10:00:00.000Z',
  });
  const lateArrivedHistoricalTx = makeTx({
    id: 's20-t1-late',
    account_id: bank.id,
    amount: 7000,
    direction: 'DEBIT',
    transaction_type: 'EXPENSE',
    transaction_date: '2026-11-05T10:00:00.000Z',
  });

  // Pass transactions out of chronological order; result creates valid overdraft (-2000) -> Net Worth liability!
  const report = computeFinancialReport({
    accounts: [bank],
    transactions: [laterTx, lateArrivedHistoricalTx],
    now: new Date('2026-11-20T12:00:00.000Z'),
  });
  assert.equal(report.accountLedgers[0].closing_balance, -2000);
  assert.equal(report.summary.total_assets, 0);
  assert.equal(report.summary.total_liabilities, 2000);
  assert.equal(report.summary.net_worth, -2000);
});

test('Audit S21 (SMS Inflation Fix): Balances, Credit Limits, Refs, and LPA/Promo offers never inflate amounts to Lakhs', () => {
  const s1 = inspectBankSms('500.00 debited from A/c XX1234 on 01-12-26 to Zomato. Avl Bal Rs. 2,50,000.00', 'HDFCBK');
  assert.equal(s1.status, 'VALID');
  assert.equal(s1.parsed?.amount, 500);
  assert.equal(s1.parsed?.parsed_available_balance, 250000);

  const s2 = inspectBankSms('Dear Customer, Txn of 1,200 done on Credit Card XX8821 at Amazon. Avl Lmt Rs. 4,50,000.00', 'HDFCBK');
  assert.equal(s2.status, 'VALID');
  assert.equal(s2.parsed?.amount, 1200);
  assert.equal(s2.parsed?.parsed_available_balance, 450000);

  const s3 = inspectBankSms('A/c XX1234 has Avl Bal Rs. 3,40,000.00 after payment of 450.00 debited via UPI', 'SBIINB');
  assert.equal(s3.status, 'VALID');
  assert.equal(s3.parsed?.amount, 450);
  assert.equal(s3.parsed?.parsed_available_balance, 340000);

  const s4 = inspectBankSms('A/c XX1234 debited via Ref 412345678901 for 500 paid to Swiggy. Avl Bal INR 1,20,000', 'ICICIB');
  assert.equal(s4.status, 'VALID');
  assert.equal(s4.parsed?.amount, 500);
  assert.equal(s4.parsed?.parsed_available_balance, 120000);

  const s5 = inspectBankSms('Alert: A/c 50100123 credited by INR 500 on 01-12-26', 'AXISBK');
  assert.equal(s5.status, 'VALID');
  assert.equal(s5.parsed?.amount, 500);

  const promoLpa = inspectBankSms('Congrats! Salary package 12 LPA eligible for Personal Loan up to Rs. 5,00,000 credited in 5 mins', 'LOANBK');
  assert.equal(promoLpa.status, 'IGNORED');

  const limitInc = inspectBankSms('Your HDFC Credit Card limit has been increased to Rs. 5,00,000 and spent Rs 0', 'HDFCBK');
  assert.equal(limitInc.status, 'IGNORED');

  const mandateCap = inspectBankSms('UPI Mandate for max limit up to Rs. 1,00,000 approved for Netflix', 'HDFCBK');
  assert.equal(mandateCap.status, 'IGNORED');
});
