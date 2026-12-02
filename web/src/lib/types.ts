export type TransactionDirection = 'CREDIT' | 'DEBIT';

export type TransactionType =
  | 'EXPENSE'
  | 'INCOME'
  | 'TRANSFER'
  | 'REFUND'
  | 'REVERSAL'
  | 'INVESTMENT'
  | 'CC_BILL_PAYMENT'
  | 'CC_PURCHASE'
  | 'INTEREST'
  | 'CASHBACK'
  | 'LOAN_DISBURSAL'
  | 'LOAN_REPAYMENT'
  | 'BANK_CHARGES'
  | 'ATM_WITHDRAWAL'
  | 'CASH_DEPOSIT'
  | 'CASH_WITHDRAWAL'
  | 'UNMATCHED_REFUND'
  | 'OTHER'
  | 'UNCLASSIFIED';

export type AccountType = 'SAVINGS' | 'CURRENT' | 'CREDIT_CARD' | 'WALLET' | 'LOAN' | 'INVESTMENT' | 'CASH';

export type SmsProcessingStatus =
  | 'PROCESSED'
  | 'DUPLICATE'
  | 'IGNORED'
  | 'FAILED'
  | 'UNCLASSIFIED';

export type BalanceSource = 'BANK_REPORTED' | 'CALCULATED' | 'ESTIMATED' | 'UNAVAILABLE';

export type TransactionSource =
  | 'HISTORICAL_SMS'
  | 'INCOMING_SMS'
  | 'REFUND_REVERSAL'
  | 'MANUAL'
  | 'INTEGRATION';

export type TransactionStatus = 'COMPLETED' | 'FAILED' | 'PENDING' | 'REVERSED';

export interface Account {
  id: string;
  user_id?: string;
  bank_name: string;
  account_name?: string | null;
  account_number_mask: string;
  account_type: AccountType;
  initial_balance: number;
  opening_balance?: number;
  opening_balance_date?: string | null;
  current_balance: number;
  available_balance?: number | null;
  credit_limit?: number | null;
  balance_source?: BalanceSource;
  reconciliation_status?: string;
  ledger_completeness?: string | null;
  mapping_status?: string | null;
  account_status?: string;
  last_synced_at?: string;
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: string;
  name: string;
  icon?: string;
  color: string;
  is_income: boolean;
  created_at?: string;
}

export interface Transaction {
  id: string;
  user_id?: string;
  account_id?: string | null;
  category_id?: string | null;
  amount: number;
  direction: TransactionDirection;
  transaction_type: TransactionType;
  merchant?: string | null;
  payment_mode?: string | null;
  reference_id?: string | null;
  sms_fingerprint: string;
  idempotency_key?: string | null;
  parsed_available_balance?: number | null;
  is_self_transfer?: boolean;
  is_refund?: boolean;
  is_excluded_from_totals: boolean;
  duplicate_status?: string | null;
  transfer_status?: string | null;
  refund_status?: string | null;
  linked_transaction_id?: string | null;
  transfer_group_id?: string | null;
  target_card_mask?: string | null;
  settlement_target?: string | null;
  notes?: string | null;
  currency?: string;
  transaction_source?: TransactionSource;
  transaction_status?: TransactionStatus;
  transaction_date: string;
  created_at: string;
  updated_at?: string;

  // Joined relation fields
  accounts?: {
    bank_name: string;
    account_number_mask: string;
    account_type: AccountType;
  } | null;
  categories?: {
    id?: string;
    name: string;
    icon?: string;
    color: string;
  } | null;
}

export interface AccountBalanceSnapshot {
  id: string;
  account_id: string;
  reported_balance: number;
  calculated_balance_at_snapshot?: number | null;
  discrepancy_amount?: number;
  source_transaction_id?: string | null;
  snapshot_at: string;
}

export interface AccountBalanceAdjustment {
  id: string;
  account_id: string;
  adjustment_amount: number;
  reason: string;
  approved: boolean;
  created_at: string;
}

export interface ParsedTransaction {
  amount: number;
  direction: TransactionDirection;
  bank_name: string;
  account_mask: string;
  merchant?: string;
  reference_id?: string;
  payment_mode?: string;
  parsed_available_balance?: number;
  parsed_credit_limit?: number;
  target_card_mask?: string;
  transaction_date?: string;
  transaction_type: TransactionType;
  transaction_category?: string;
  is_duplicate?: boolean;
  is_failed?: boolean;
  is_self_transfer?: boolean;
  is_cashback?: boolean;
  is_refund?: boolean;
  is_card_transaction?: boolean;
  is_investment?: boolean;
  is_loan?: boolean;
}

export interface SmsProcessingLog {
  id: string;
  user_id?: string;
  device_id?: string | null;
  sender?: string | null;
  status: SmsProcessingStatus;
  reason?: string | null;
  extracted_type?: string | null;
  extracted_amount?: number | null;
  extracted_bank?: string | null;
  extracted_date?: string | null;
  reference_id?: string | null;
  sms_fingerprint?: string | null;
  created_at: string;
}

export type StatsPeriodKey =
  | 'TODAY'
  | 'YESTERDAY'
  | 'THIS_WEEK'
  | 'THIS_MONTH'
  | 'PREVIOUS_MONTH'
  | 'FINANCIAL_YEAR'
  | 'ALL_TIME'
  | 'CUSTOM';

export interface AccountLedgerSummary {
  account_id: string;
  bank_name: string;
  account_name?: string | null;
  account_number_mask: string;
  account_type: AccountType;
  opening_balance: number;
  total_inflows: number;
  total_outflows: number;
  internal_transfers_in: number;
  internal_transfers_out: number;
  closing_balance: number;
  calculated_balance: number;
  discrepancy_amount: number;
  balance_source: BalanceSource;
  reconciliation_status: string;
  tx_count: number;
  credit_limit?: number | null;
  available_credit?: number | null;
  utilization_pct?: number;
  opening_debt_remaining?: number;
  current_spend_outstanding?: number;
  ledger_completeness?: 'COMPLETE' | 'INCOMPLETE_HISTORY' | 'UNMAPPED';
  missing_history_detected?: boolean;
  needs_account_mapping?: boolean;
}

export type ComparisonStatus = 'PERCENT' | 'NO_BASELINE' | 'NEW';

export interface FinancialSummary {
  total_balance: number;
  total_assets: number;
  total_liabilities: number;
  credit_outstanding: number;
  net_worth: number;
  total_income: number;
  total_expenses: number;
  net_cash_flow: number;
  savings: number;
  monthly_income: number;
  monthly_expense: number;
  net_savings: number;
  savings_rate: number;
  internal_transfers: number;
  cc_bill_payments: number;
  cc_bill_payments_covered: number;
  cc_bill_payments_uncovered: number;
  unmatched_cc_payments_total: number;
  opening_debt_settled_total: number;
  investments_total: number;
  loan_credits_total: number;
  loan_repayments_total: number;
  cash_withdrawals_total: number;
  cash_deposits_total: number;
  unmatched_refunds_total: number;
  all_time_income: number;
  all_time_expenses: number;
  all_time_net_cash_flow: number;
  all_time_internal_transfers: number;
  income_change_pct: number | null;
  expense_change_pct: number | null;
  income_change_status: ComparisonStatus;
  expense_change_status: ComparisonStatus;
  refunds_total: number;
  cashback_total: number;
  valid_tx_count: number;
  total_tx_count?: number;
}

export interface TodaySummary {
  income: number;
  expenses: number;
  net: number;
  internal_transfers: number;
  transaction_count: number;
  top_category: string | null;
  yesterday_expenses: number;
  expense_delta_pct: number;
}

export interface BankSummaryItem {
  bank_name: string;
  account_count: number;
  balance: number;
  total_credit: number;
  total_debit: number;
  internal_transfer_volume: number;
  tx_count: number;
}

export interface FinancialReport {
  period: StatsPeriodKey;
  period_label: string;
  prev_label: string;
  summary: FinancialSummary;
  today: TodaySummary;
  accountLedgers: AccountLedgerSummary[];
  bankSummary: BankSummaryItem[];
  dailyTrend: Array<{ date: string; label: string; income: number; expense: number }>;
  periodTrend: Array<{ label: string; income: number; expense: number }>;
  cashFlow: Array<{ month: string; monthKey?: string; income: number; expense: number }>;
  categoryBreakdown: Array<{ name: string; value: number; color: string; count?: number; pct?: number }>;
  topMerchants: Array<{ merchant: string; total: number; count: number }>;
  insights: string[];
  source?: string;
}

export interface IncomingSmsPayload {
  device_id?: string;
  sync_secret?: string;
  device_sync_token?: string;
  transactions: Array<{
    client_tx_id?: string;
    sms_fingerprint?: string;
    transaction_date?: string;
    sender?: string;
    amount?: number;
    direction?: TransactionDirection;
    transaction_type?: TransactionType;
    transaction_category?: string;
    bank_name?: string;
    account_mask?: string;
    merchant?: string;
    reference_id?: string;
    payment_mode?: string;
    parsed_available_balance?: number;
    is_self_transfer?: boolean;
    is_refund?: boolean;
    transaction_source?: TransactionSource;
    transaction_status?: TransactionStatus;
    currency?: string;
    raw_body?: string;
  }>;
}

export interface TransactionRule {
  id: string;
  user_id?: string;
  matching_rule: string;
  category_id: string;
  priority: number;
  enabled: boolean;
  categories?: Category;
  created_at: string;
}

export interface DeviceRecord {
  id: string;
  device_identifier: string;
  platform: string;
  app_version?: string;
  last_seen_at: string;
  created_at: string;
}

export interface SetupStatusPayload {
  account_created: boolean;
  email_verified: boolean;
  device_registered: boolean;
  sms_access_granted: boolean;
  historical_sync_status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  live_monitoring_active: boolean;
  cloud_sync_active: boolean;
  last_processed_at: string | null;
  last_sync_at: string | null;
  device_count: number;
}
