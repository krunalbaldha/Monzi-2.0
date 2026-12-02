'use client';

import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Header } from '@/components/layout/Header';
import { SummaryCards } from '@/components/dashboard/SummaryCards';
import { CategoryBreakdown } from '@/components/dashboard/CategoryBreakdown';
import { RecentTransactions } from '@/components/dashboard/RecentTransactions';
import { AddAccountModal } from '@/components/dashboard/AddAccountModal';
import { AddTransactionModal, EntryMode } from '@/components/dashboard/AddTransactionModal';
import { GlassCard } from '@/components/ui/GlassCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { AnimatedNumber } from '@/components/ui/AnimatedNumber';
import { useFinanceStore } from '@/components/finance/FinanceStoreProvider';
import { useSms } from '@/components/sms/SmsProvider';
import type { AccountType, StatsPeriodKey } from '@/lib/types';
import {
  Plus,
  ArrowRight,
  ArrowLeftRight,
  CreditCard,
  Landmark,
  AlertCircle,
  Database,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  TrendingDown,
  RotateCcw,
  Coins,
  MessageSquare,
  Wallet,
} from 'lucide-react';

const CashFlowChart = dynamic(
  () => import('@/components/dashboard/CashFlowChart').then((m) => m.CashFlowChart),
  {
    ssr: false,
    loading: () => (
      <GlassCard className="p-6 h-[340px]">
        <Skeleton className="h-4 w-36 rounded-full mb-2" />
        <Skeleton className="h-3 w-56 rounded-full mb-6" />
        <Skeleton className="h-[230px] w-full rounded-xl" />
      </GlassCard>
    ),
  }
);

const PERIOD_OPTIONS: Array<{ key: StatsPeriodKey; label: string }> = [
  { key: 'TODAY', label: 'Today' },
  { key: 'THIS_WEEK', label: 'Week' },
  { key: 'THIS_MONTH', label: 'This Month' },
  { key: 'PREVIOUS_MONTH', label: 'Last Month' },
  { key: 'FINANCIAL_YEAR', label: 'FY' },
  { key: 'ALL_TIME', label: 'All Time' },
];

const formatInr = (val: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Math.round(val));

function formatAccountType(type: AccountType): string {
  switch (type) {
    case 'CREDIT_CARD':
      return 'Credit Card';
    case 'SAVINGS':
      return 'Savings';
    case 'CURRENT':
      return 'Current';
    case 'WALLET':
      return 'Wallet';
    default:
      return type;
  }
}

export default function DashboardPage() {
  const {
    report,
    accounts,
    ledgers,
    recentTransactions,
    period,
    setPeriod,
    loading,
    isSyncing,
    error,
    schemaMigrationRequired,
    refreshAll,
  } = useFinanceStore();

  const { openSyncModal, openSetupModal } = useSms();

  const [isAddAccountOpen, setIsAddAccountOpen] = useState(false);
  const [entryModalMode, setEntryModalMode] = useState<EntryMode | null>(null);

  const { summary, today, cashFlow, categoryBreakdown } = report;

  return (
    <div className="flex flex-col min-h-screen">
      <Header
        title="Financial Overview"
        subtitle={`${report.period_label} • Verified Ledger`}
        onRefresh={() => void refreshAll(true)}
        isRefreshing={isSyncing}
      />

      <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto w-full">
        {/* Schema Migration Notice */}
        {schemaMigrationRequired && (
          <GlassCard className="p-4 border-amber-200 bg-amber-50/70 flex items-start gap-3">
            <Database className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-amber-950">Database Upgrade Available</p>
              <p className="text-xs text-amber-800 mt-0.5">
                Run{' '}
                <code className="font-mono bg-amber-100 px-1.5 py-0.5 rounded">
                  supabase/migrations/006_financial_engine_upgrade.sql
                </code>{' '}
                in Supabase SQL Editor for transfer auto-matching, idempotency, and credit card polarity RPCs.
              </p>
            </div>
          </GlassCard>
        )}

        {/* Sync Error Banner */}
        {error && (
          <GlassCard className="p-4 border-rose-200 bg-rose-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
              <div>
                <p className="text-sm font-bold text-rose-950">Synchronization Notice</p>
                <p className="text-xs text-rose-700">{error}</p>
              </div>
            </div>
            <button onClick={() => void refreshAll(true)} className="btn-secondary text-xs h-9">
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </GlassCard>
        )}

        {/* ── HERO: NET WORTH + BALANCE SHEET + PERIOD SWITCHER ───────────── */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          <GlassCard className="lg:col-span-7 p-5 sm:p-6 flex flex-col justify-between bg-[#0F172A] text-white border-[#0F172A]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-emerald-400">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Verified Net Worth</span>
                </span>
                <div className="mt-2 text-3xl sm:text-4xl font-extrabold font-mono tabular-nums tracking-tight">
                  {loading ? (
                    <Skeleton className="h-10 w-48 bg-slate-800" />
                  ) : (
                    <AnimatedNumber value={summary.net_worth} format={formatInr} />
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  Total Assets ({formatInr(summary.total_assets)}) − Total Liabilities (
                  {formatInr(summary.total_liabilities)})
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEntryModalMode('TRANSFER')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold transition-colors"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Transfer</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEntryModalMode('CC_BILL_PAYMENT')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold transition-colors"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>Pay CC Bill</span>
                </button>
              </div>
            </div>

            <div className="mt-6 pt-4 border-t border-slate-800 grid grid-cols-3 gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Total Assets
                </p>
                <p className="text-sm sm:text-base font-bold font-mono tabular-nums text-emerald-400 mt-0.5">
                  {formatInr(summary.total_assets)}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Total Liabilities
                </p>
                <p className="text-sm sm:text-base font-bold font-mono tabular-nums text-rose-400 mt-0.5">
                  {formatInr(summary.total_liabilities)}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Period Savings
                </p>
                <p className="text-sm sm:text-base font-bold font-mono tabular-nums text-white mt-0.5">
                  {formatInr(summary.savings)}{' '}
                  <span className="text-[11px] font-semibold text-slate-400">
                    ({summary.savings_rate}%)
                  </span>
                </p>
              </div>
            </div>
          </GlassCard>

          {/* Today's Pulse & Quick Actions */}
          <GlassCard className="lg:col-span-5 p-5 sm:p-6 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="text-sm font-bold text-[#0B1220] tracking-tight">
                  Today&apos;s Pulse
                </h2>
                <p className="text-[11px] text-slate-500">
                  Live intraday activity ({today.transaction_count} valid txns)
                </p>
              </div>
              <button
                type="button"
                onClick={openSetupModal}
                className="text-[11px] font-semibold text-slate-600 hover:text-[#0B1220] px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/70 transition-colors"
              >
                Pipeline Status
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Inflow
                </p>
                <p className="text-sm sm:text-base font-bold font-mono tabular-nums text-emerald-700 mt-1">
                  {formatInr(today.income)}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Outflow
                </p>
                <p className="text-sm sm:text-base font-bold font-mono tabular-nums text-rose-600 mt-1">
                  {formatInr(today.expenses)}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Transfers
                </p>
                <p className="text-sm sm:text-base font-bold font-mono tabular-nums text-indigo-700 mt-1">
                  {formatInr(today.internal_transfers)}
                </p>
              </div>
            </div>

            <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setEntryModalMode('EXPENSE')}
                className="flex-1 min-w-[100px] h-9 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Add Expense</span>
              </button>
              <button
                type="button"
                onClick={() => setEntryModalMode('INCOME')}
                className="flex-1 min-w-[100px] h-9 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-[#0B1220] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
                <span>Add Income</span>
              </button>
              <button
                type="button"
                onClick={openSyncModal}
                className="h-9 px-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>SMS</span>
              </button>
            </div>
          </GlassCard>
        </section>

        {/* ── PERIOD FILTER BAR & CORE CASH FLOW KPIs ──────────────────────── */}
        <section className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Cash Flow &amp; Ledger Overview — {report.period_label}
              </h2>
            </div>
            <div className="flex items-center gap-1 p-1 rounded-xl bg-white border border-slate-200 overflow-x-auto max-w-full scrollbar-none">
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setPeriod(opt.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                    period === opt.key
                      ? 'bg-[#0F172A] text-white'
                      : 'text-slate-600 hover:text-[#0B1220] hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <SummaryCards summary={summary} periodLabel={report.period_label} loading={loading} />

          {/* Audit Transparency Strip: CC Bill Payments, Refunds & Cashback */}
          {!loading && (
            <GlassCard className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
              <span className="text-xs font-medium text-slate-600">
                Settlements &amp; Adjustments (preventing double-counting):
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700">
                  <CreditCard className="w-3.5 h-3.5 text-amber-600" />
                  <span>CC Bills Paid:</span>
                  <span className="font-mono tabular-nums font-bold">
                    {formatInr(summary.cc_bill_payments)}
                  </span>
                  {summary.cc_bill_payments_covered > 0 && (
                    <span className="text-[10px] text-emerald-700 font-semibold">
                      ({formatInr(summary.cc_bill_payments_covered)} matched to card spend)
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700">
                  <RotateCcw className="w-3.5 h-3.5 text-teal-600" />
                  <span>Refunds:</span>
                  <span className="font-mono tabular-nums font-bold">
                    {formatInr(summary.refunds_total)}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700">
                  <Coins className="w-3.5 h-3.5 text-amber-500" />
                  <span>Cashback:</span>
                  <span className="font-mono tabular-nums font-bold">
                    {formatInr(summary.cashback_total)}
                  </span>
                </span>
              </div>
            </GlassCard>
          )}
        </section>

        {/* ── ACCOUNT BALANCES & LEDGER STRIP ──────────────────────────────── */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
              Accounts &amp; Reconciled Balances ({accounts.length})
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsAddAccountOpen(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-[#0B1220] hover:bg-slate-50 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Account</span>
              </button>
              <Link
                href="/accounts"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-[#0B1220] hover:bg-white transition-colors"
              >
                <span>Balance Sheet</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[0, 1, 2].map((i) => (
                <GlassCard key={i} className="p-5">
                  <Skeleton className="h-4 w-32 rounded-full mb-4" />
                  <Skeleton className="h-8 w-36 rounded-lg mb-3" />
                  <Skeleton className="h-3 w-24 rounded-full" />
                </GlassCard>
              ))}
            </div>
          ) : accounts.length === 0 ? (
            <EmptyState
              icon={Wallet}
              title="No Accounts Linked Yet"
              description="Link your bank accounts or credit cards to track opening balances, internal transfers, and net worth."
              actionLabel="Link First Account"
              onAction={() => setIsAddAccountOpen(true)}
              className="!py-10"
            />
          ) : (
            <div className="flex overflow-x-auto snap-x snap-mandatory gap-3.5 pb-2 scrollbar-none md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-4 md:pb-0">
              {(ledgers.length > 0 ? ledgers : accounts.map((a) => ({
                account_id: a.id,
                bank_name: a.bank_name,
                account_name: a.account_name,
                account_number_mask: a.account_number_mask,
                account_type: a.account_type,
                opening_balance: Number(a.opening_balance ?? a.initial_balance ?? 0),
                total_inflows: 0,
                total_outflows: 0,
                internal_transfers_in: 0,
                internal_transfers_out: 0,
                closing_balance: Number(a.current_balance) || 0,
                calculated_balance: Number(a.current_balance) || 0,
                discrepancy_amount: 0,
                balance_source: a.balance_source || 'CALCULATED',
                reconciliation_status: a.reconciliation_status || 'CALCULATED_ONLY',
                tx_count: 0,
              }))).map((acc) => {
                const isCard = acc.account_type === 'CREDIT_CARD';
                return (
                  <Link
                    key={acc.account_id}
                    href={`/transactions?account=${acc.account_id}`}
                    className="min-w-[82vw] sm:min-w-[290px] md:min-w-0 snap-center shrink-0 md:shrink block group"
                  >
                    <GlassCard className="p-5 hover:shadow-card-hover hover:border-slate-300 transition-all">
                      <div className="flex items-start justify-between gap-2 mb-4">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-9 h-9 rounded-xl bg-slate-100 text-[#0B1220] flex items-center justify-center shrink-0">
                            {isCard ? (
                              <CreditCard className="w-4 h-4" />
                            ) : (
                              <Landmark className="w-4 h-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-[#0B1220] truncate">
                              {acc.account_name || acc.bank_name}
                            </p>
                            <p className="text-[11px] text-slate-500 font-mono truncate">
                              {formatAccountType(acc.account_type)} • {acc.account_number_mask}
                            </p>
                          </div>
                        </div>

                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-md border shrink-0 ${
                            acc.balance_source === 'BANK_REPORTED'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-slate-50 text-slate-600 border-slate-200'
                          }`}
                        >
                          {acc.balance_source === 'BANK_REPORTED' ? 'Bank Verified' : 'Calculated'}
                        </span>
                      </div>

                      <div className="flex items-end justify-between gap-2">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            {isCard ? 'Outstanding Due' : 'Closing Balance'}
                          </p>
                          <p
                            className={`text-2xl font-extrabold font-mono tabular-nums tracking-tight mt-0.5 ${
                              isCard && acc.closing_balance > 0
                                ? 'text-rose-600'
                                : acc.closing_balance < 0
                                ? 'text-rose-600'
                                : 'text-[#0B1220]'
                            }`}
                          >
                            {formatInr(acc.closing_balance)}
                          </p>
                        </div>

                        <div className="text-right text-[10px] text-slate-500 font-mono tabular-nums">
                          <p>Open: {formatInr(acc.opening_balance)}</p>
                          <p className="text-slate-400">{acc.tx_count} txns</p>
                        </div>
                      </div>

                      {(acc.total_inflows > 0 || acc.total_outflows > 0) && (
                        <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] font-mono tabular-nums font-semibold">
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <TrendingUp className="w-3 h-3" />+{formatInr(acc.total_inflows)}
                          </span>
                          <span className="inline-flex items-center gap-1 text-rose-600">
                            <TrendingDown className="w-3 h-3" />-{formatInr(acc.total_outflows)}
                          </span>
                        </div>
                      )}
                    </GlassCard>
                  </Link>
                );
              })}
            </div>
          )}
        </section>

        {/* ── CASH FLOW VISUALIZATION (LAZY LOADED) ────────────────────────── */}
        <section>
          <CashFlowChart data={cashFlow} loading={loading} />
        </section>

        {/* ── CATEGORY ALLOCATION + RECENT LEDGER ──────────────────────────── */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          <div className="lg:col-span-5">
            <CategoryBreakdown categories={categoryBreakdown} loading={loading} />
          </div>
          <div className="lg:col-span-7">
            <RecentTransactions
              transactions={recentTransactions}
              loading={loading}
              onRefresh={() => void refreshAll(true)}
            />
          </div>
        </section>
      </div>

      <AddAccountModal
        isOpen={isAddAccountOpen}
        onClose={() => setIsAddAccountOpen(false)}
      />

      <AddTransactionModal
        isOpen={entryModalMode !== null}
        initialMode={entryModalMode || 'EXPENSE'}
        onClose={() => setEntryModalMode(null)}
      />
    </div>
  );
}
