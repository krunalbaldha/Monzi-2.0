'use client';

import React from 'react';
import {
  TrendingUp,
  TrendingDown,
  Activity,
  PiggyBank,
  ArrowLeftRight,
  ArrowUpRight,
  ArrowDownRight,
  Minus,
} from 'lucide-react';
import { GlassCard } from '@/components/ui/GlassCard';
import { Skeleton } from '@/components/ui/Skeleton';
import { AnimatedNumber } from '@/components/ui/AnimatedNumber';
import type { FinancialSummary } from '@/lib/types';

interface SummaryCardsProps {
  summary: FinancialSummary;
  periodLabel?: string;
  loading?: boolean;
}

const formatInr = (val: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Math.round(val));

function SummarySkeletonCard() {
  return (
    <GlassCard className="p-4 sm:p-5 min-h-[116px]">
      <div className="flex items-center justify-between mb-3">
        <Skeleton className="h-3 w-20 rounded-full" />
        <Skeleton className="w-8 h-8 rounded-lg" />
      </div>
      <Skeleton className="h-7 w-28 rounded-lg mb-2.5" />
      <Skeleton className="h-3 w-24 rounded-full" />
    </GlassCard>
  );
}

export const SummaryCards = React.memo(function SummaryCards({
  summary,
  periodLabel = 'This Month',
  loading = false,
}: SummaryCardsProps) {
  if (loading) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
        {[0, 1, 2, 3].map((i) => (
          <SummarySkeletonCard key={i} />
        ))}
      </div>
    );
  }

  const incomeDelta = summary.income_change_pct ?? 0;
  const expenseDelta = summary.expense_change_pct ?? 0;
  const incomeStatus = summary.income_change_status ?? (summary.income_change_pct !== null ? 'PERCENT' : 'NO_BASELINE');
  const expenseStatus = summary.expense_change_status ?? (summary.expense_change_pct !== null ? 'PERCENT' : 'NO_BASELINE');

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
      {/* 1. Total Income */}
      <GlassCard className="p-4 sm:p-5 flex flex-col justify-between">
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
            Total Income
          </span>
          <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <TrendingUp className="w-4 h-4" />
          </div>
        </div>
        <div className="text-xl sm:text-2xl font-bold tracking-tight text-emerald-700 font-mono tabular-nums">
          <AnimatedNumber value={summary.total_income} format={formatInr} />
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-1 text-[11px] font-medium">
          <span className="inline-flex items-center gap-1 text-slate-500 truncate">
            {incomeStatus === 'NEW' ? (
              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold text-[10px]">
                NEW
              </span>
            ) : incomeStatus === 'NO_BASELINE' ? (
              <span>No baseline</span>
            ) : incomeDelta !== 0 ? (
              <>
                {incomeDelta > 0 ? (
                  <ArrowUpRight className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <ArrowDownRight className="w-3.5 h-3.5 text-rose-600" />
                )}
                <span className={incomeDelta > 0 ? 'text-emerald-700 font-semibold' : 'text-rose-600 font-semibold'}>
                  {incomeDelta > 0 ? `+${incomeDelta}%` : `${incomeDelta}%`}
                </span>
              </>
            ) : (
              <>
                <Minus className="w-3 h-3 text-slate-400" />
                <span>0% · {periodLabel}</span>
              </>
            )}
          </span>
          <span className="text-[10px] text-slate-400 font-mono hidden sm:inline">
            All: {formatInr(summary.all_time_income)}
          </span>
        </div>
      </GlassCard>

      {/* 2. Total Expenses */}
      <GlassCard className="p-4 sm:p-5 flex flex-col justify-between">
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
            Total Expenses
          </span>
          <div className="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
            <TrendingDown className="w-4 h-4" />
          </div>
        </div>
        <div className="text-xl sm:text-2xl font-bold tracking-tight text-rose-600 font-mono tabular-nums">
          <AnimatedNumber value={summary.total_expenses} format={formatInr} />
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-1 text-[11px] font-medium">
          <span className="inline-flex items-center gap-1 text-slate-500 truncate">
            {expenseStatus === 'NEW' ? (
              <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold text-[10px]">
                NEW
              </span>
            ) : expenseStatus === 'NO_BASELINE' ? (
              <span>No baseline</span>
            ) : expenseDelta !== 0 ? (
              <>
                {expenseDelta > 0 ? (
                  <ArrowUpRight className="w-3.5 h-3.5 text-rose-600" />
                ) : (
                  <ArrowDownRight className="w-3.5 h-3.5 text-emerald-600" />
                )}
                <span className={expenseDelta > 0 ? 'text-rose-600 font-semibold' : 'text-emerald-700 font-semibold'}>
                  {expenseDelta > 0 ? `+${expenseDelta}%` : `${expenseDelta}%`}
                </span>
              </>
            ) : (
              <>
                <Minus className="w-3 h-3 text-slate-400" />
                <span>0% · {periodLabel}</span>
              </>
            )}
          </span>
          <span className="text-[10px] text-slate-400 font-mono hidden sm:inline">
            All: {formatInr(summary.all_time_expenses)}
          </span>
        </div>
      </GlassCard>

      {/* 3. Net Cash Flow & Savings */}
      <GlassCard className="p-4 sm:p-5 flex flex-col justify-between">
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
            Net Cash Flow
          </span>
          <div className="w-8 h-8 rounded-lg bg-slate-100 text-[#0B1220] flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4" />
          </div>
        </div>
        <div
          className={`text-xl sm:text-2xl font-bold tracking-tight font-mono tabular-nums ${
            summary.net_cash_flow >= 0 ? 'text-[#0B1220]' : 'text-rose-600'
          }`}
        >
          {summary.net_cash_flow > 0 ? '+' : ''}
          <AnimatedNumber value={summary.net_cash_flow} format={formatInr} />
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold">
            <PiggyBank className="w-3 h-3 text-emerald-600" />
            <span>{summary.savings_rate}% saved</span>
          </span>
          <span className="text-[10px] text-slate-400 truncate hidden sm:inline">
            Income − Expenses
          </span>
        </div>
      </GlassCard>

      {/* 4. Internal Transfers (Isolated from Income/Expense) */}
      <GlassCard className="p-4 sm:p-5 flex flex-col justify-between">
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
            Internal Transfers
          </span>
          <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <ArrowLeftRight className="w-4 h-4" />
          </div>
        </div>
        <div className="text-xl sm:text-2xl font-bold tracking-tight text-indigo-700 font-mono tabular-nums">
          <AnimatedNumber value={summary.internal_transfers} format={formatInr} />
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-1 text-[11px] text-slate-500 font-medium">
          <span className="truncate">Excluded from P&amp;L</span>
          <span className="text-[10px] text-slate-400 font-mono hidden sm:inline">
            All: {formatInr(summary.all_time_internal_transfers)}
          </span>
        </div>
      </GlassCard>
    </div>
  );
});
