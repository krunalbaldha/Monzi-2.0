'use client';

import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import { Header } from '@/components/layout/Header';
import { GlassCard } from '@/components/ui/GlassCard';
import { Skeleton } from '@/components/ui/Skeleton';
import { AnimatedNumber } from '@/components/ui/AnimatedNumber';
import { useFinanceStore } from '@/components/finance/FinanceStoreProvider';
import type { StatsPeriodKey } from '@/lib/types';
import {
  TrendingUp,
  TrendingDown,
  Activity,
  ArrowLeftRight,
  Store,
  Landmark,
  Lightbulb,
  CreditCard,
} from 'lucide-react';

const AnalyticsCharts = dynamic(
  () => import('@/components/analytics/AnalyticsCharts').then((m) => m.AnalyticsCharts),
  {
    ssr: false,
    loading: () => (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <GlassCard className="lg:col-span-7 p-6 h-[340px]">
          <Skeleton className="h-4 w-36 rounded-full mb-4" />
          <Skeleton className="h-[250px] w-full rounded-xl" />
        </GlassCard>
        <GlassCard className="lg:col-span-5 p-6 h-[340px]">
          <Skeleton className="h-4 w-36 rounded-full mb-4" />
          <Skeleton className="h-[250px] w-full rounded-xl" />
        </GlassCard>
      </div>
    ),
  }
);

const PERIOD_TABS: Array<{ key: StatsPeriodKey; label: string }> = [
  { key: 'TODAY', label: 'Today' },
  { key: 'YESTERDAY', label: 'Yesterday' },
  { key: 'THIS_WEEK', label: 'This Week' },
  { key: 'THIS_MONTH', label: 'This Month' },
  { key: 'PREVIOUS_MONTH', label: 'Last Month' },
  { key: 'FINANCIAL_YEAR', label: 'Financial Year' },
  { key: 'ALL_TIME', label: 'All Time' },
  { key: 'CUSTOM', label: 'Custom' },
];

const formatInr = (val: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Math.round(val));

export default function AnalyticsPage() {
  const {
    report,
    period,
    customFrom,
    customTo,
    setPeriod,
    setCustomRange,
    loading,
    isSyncing,
    refreshAll,
  } = useFinanceStore();

  const [draftFrom, setDraftFrom] = useState(customFrom);
  const [draftTo, setDraftTo] = useState(customTo);

  const { summary, periodTrend, categoryBreakdown, topMerchants, bankSummary, insights } = report;

  return (
    <div className="flex flex-col min-h-screen">
      <Header
        title="Financial Analytics"
        subtitle={`${report.period_label} • Identical Ledger Source`}
        onRefresh={() => void refreshAll(true)}
        isRefreshing={isSyncing || loading}
      />

      <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto w-full">
        {/* Period Filter Strip */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
            {PERIOD_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setPeriod(tab.key)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap border transition-colors ${
                  period === tab.key
                    ? 'bg-[#0F172A] text-white border-[#0F172A]'
                    : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {period === 'CUSTOM' && (
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={draftFrom}
                onChange={(e) => setDraftFrom(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold"
              />
              <span className="text-xs text-slate-400">to</span>
              <input
                type="date"
                value={draftTo}
                onChange={(e) => setDraftTo(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold"
              />
              <button
                type="button"
                onClick={() => setCustomRange(draftFrom, draftTo)}
                className="btn-primary !min-h-[34px] !py-1 !px-3 text-xs"
              >
                Apply
              </button>
            </div>
          )}
        </div>

        {/* Core Period KPIs */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
          <GlassCard className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Income
              </span>
              <TrendingUp className="w-4 h-4 text-emerald-600" />
            </div>
            <p className="text-xl font-extrabold font-mono tabular-nums text-emerald-700">
              <AnimatedNumber value={summary.total_income} format={formatInr} />
            </p>
          </GlassCard>

          <GlassCard className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Net Expenses
              </span>
              <TrendingDown className="w-4 h-4 text-rose-600" />
            </div>
            <p className="text-xl font-extrabold font-mono tabular-nums text-rose-600">
              <AnimatedNumber value={summary.total_expenses} format={formatInr} />
            </p>
          </GlassCard>

          <GlassCard className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Net Cash Flow
              </span>
              <Activity className="w-4 h-4 text-[#0B1220]" />
            </div>
            <p
              className={`text-xl font-extrabold font-mono tabular-nums ${
                summary.net_cash_flow >= 0 ? 'text-[#0B1220]' : 'text-rose-600'
              }`}
            >
              <AnimatedNumber value={summary.net_cash_flow} format={formatInr} />
            </p>
          </GlassCard>

          <GlassCard className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Internal Transfers
              </span>
              <ArrowLeftRight className="w-4 h-4 text-indigo-600" />
            </div>
            <p className="text-xl font-extrabold font-mono tabular-nums text-indigo-700">
              <AnimatedNumber value={summary.internal_transfers} format={formatInr} />
            </p>
          </GlassCard>

          <GlassCard className="p-4 col-span-2 lg:col-span-1">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                CC Bills Paid
              </span>
              <CreditCard className="w-4 h-4 text-amber-600" />
            </div>
            <p className="text-xl font-extrabold font-mono tabular-nums text-amber-700">
              <AnimatedNumber value={summary.cc_bill_payments} format={formatInr} />
            </p>
          </GlassCard>
        </div>

        {/* Charts (Lazy Loaded) */}
        <AnalyticsCharts
          periodLabel={report.period_label}
          trendData={periodTrend}
          categoryBreakdown={categoryBreakdown}
        />

        {/* Insights + Top Merchants + Bank Activity */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Top Merchants */}
          <GlassCard className="lg:col-span-6 p-5 sm:p-6">
            <div className="flex items-center gap-2 mb-4">
              <Store className="w-4 h-4 text-slate-500" />
              <h3 className="text-sm font-bold text-[#0B1220]">Top Expense Merchants</h3>
            </div>
            {topMerchants.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                No merchant spend recorded in {report.period_label}.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {topMerchants.map((m) => (
                  <div key={m.merchant} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#0B1220] truncate">{m.merchant}</p>
                      <p className="text-[10px] text-slate-400">
                        {m.count} {m.count === 1 ? 'transaction' : 'transactions'}
                      </p>
                    </div>
                    <span className="text-xs font-mono tabular-nums font-bold text-[#0B1220] shrink-0">
                      {formatInr(m.total)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </GlassCard>

          {/* Bank Activity & Automated Insights */}
          <div className="lg:col-span-6 space-y-5">
            <GlassCard className="p-5 sm:p-6">
              <div className="flex items-center gap-2 mb-4">
                <Landmark className="w-4 h-4 text-slate-500" />
                <h3 className="text-sm font-bold text-[#0B1220]">Institution Summary</h3>
              </div>
              {bankSummary.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">No institutions linked.</p>
              ) : (
                <div className="space-y-2.5">
                  {bankSummary.map((b) => (
                    <div
                      key={b.bank_name}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#0B1220] truncate">{b.bank_name}</p>
                        <p className="text-[10px] text-slate-500">
                          {b.account_count} acct • {b.tx_count} txns
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <p className="text-xs font-bold text-[#0B1220]">{formatInr(b.balance)}</p>
                        <p className="text-[10px] text-slate-500">
                          <span className="text-emerald-700">+{formatInr(b.total_credit)}</span> /{' '}
                          <span className="text-rose-600">-{formatInr(b.total_debit)}</span>
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>

            {insights.length > 0 && (
              <GlassCard className="p-5 sm:p-6">
                <div className="flex items-center gap-2 mb-3">
                  <Lightbulb className="w-4 h-4 text-amber-500" />
                  <h3 className="text-sm font-bold text-[#0B1220]">Audit &amp; Cash Flow Insights</h3>
                </div>
                <ul className="space-y-2">
                  {insights.map((line, idx) => (
                    <li
                      key={idx}
                      className="text-xs text-slate-600 leading-relaxed flex items-start gap-2"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 mt-1.5 shrink-0" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </GlassCard>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
