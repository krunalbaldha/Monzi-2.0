'use client';

import React from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { GlassCard } from '@/components/ui/GlassCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { BarChart3 } from 'lucide-react';

interface CashFlowProps {
  data: Array<{ month: string; income: number; expense: number }>;
  loading?: boolean;
  title?: string;
  subtitle?: string;
}

function formatINRShort(val: number): string {
  if (val >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
  if (val >= 1000) return `₹${Math.round(val / 1000)}K`;
  return `₹${val}`;
}

function formatINRFull(val: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(val);
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{
    dataKey?: string | number;
    value?: number | string;
  }>;
  label?: string | number;
}

function CustomTooltip({ active, payload, label }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const income = Number(payload.find((p) => p.dataKey === 'income')?.value ?? 0);
  const expense = Number(payload.find((p) => p.dataKey === 'expense')?.value ?? 0);
  const net = income - expense;

  return (
    <div className="bg-white border border-slate-200 shadow-lg rounded-xl px-3.5 py-2.5 text-xs">
      <p className="font-bold text-[#0B1220] mb-1.5">{label}</p>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-1.5 text-slate-500 font-medium">
            <span className="w-2 h-2 rounded-full bg-emerald-600 inline-block" />
            Income
          </span>
          <span className="font-bold text-emerald-700 font-mono tabular-nums">
            {formatINRFull(income)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-1.5 text-slate-500 font-medium">
            <span className="w-2 h-2 rounded-full bg-rose-500 inline-block" />
            Expenses
          </span>
          <span className="font-bold text-rose-600 font-mono tabular-nums">
            {formatINRFull(expense)}
          </span>
        </div>
        <div className="pt-1 mt-1 border-t border-slate-100 flex items-center justify-between gap-6">
          <span className="text-slate-600 font-semibold">Net Cash Flow</span>
          <span
            className={`font-bold font-mono tabular-nums ${
              net >= 0 ? 'text-[#0B1220]' : 'text-rose-600'
            }`}
          >
            {net >= 0 ? '+' : ''}
            {formatINRFull(net)}
          </span>
        </div>
      </div>
    </div>
  );
}

export const CashFlowChart = React.memo(function CashFlowChart({
  data,
  loading = false,
  title = 'Cash Flow Trend',
  subtitle = 'Verified monthly income vs net expenses (excludes internal transfers)',
}: CashFlowProps) {
  return (
    <GlassCard className="p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
        <div>
          <h3 className="text-sm sm:text-base font-bold text-[#0B1220] tracking-tight">
            {title}
          </h3>
          <p className="text-[11px] sm:text-xs text-slate-500 font-medium mt-0.5">{subtitle}</p>
        </div>
        {data && data.length > 0 && !loading && (
          <div className="flex items-center gap-4 text-[11px] font-semibold">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" />
              <span className="text-slate-600">Income</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
              <span className="text-slate-600">Expenses</span>
            </div>
          </div>
        )}
      </div>

      {loading ? (
        <div className="h-[240px] sm:h-[280px] flex items-end gap-4 px-4 pb-4">
          {[55, 82, 48, 92, 68, 76].map((h, i) => (
            <div key={i} className="flex-1 flex items-end gap-1.5 h-full pt-6">
              <Skeleton
                className="flex-1 rounded-t-md"
                style={{ height: `${h}%` } as React.CSSProperties}
              />
              <Skeleton
                className="flex-1 rounded-t-md"
                style={{ height: `${Math.round(h * 0.65)}%` } as React.CSSProperties}
              />
            </div>
          ))}
        </div>
      ) : !data || data.length === 0 ? (
        <EmptyState
          icon={BarChart3}
          title="No Cash Flow History Yet"
          description="Income and expense movements will populate your monthly trend automatically."
          className="h-[240px] sm:h-[280px] !py-6 !shadow-none border border-dashed border-slate-200 bg-slate-50/50"
        />
      ) : (
        <div className="h-[240px] sm:h-[280px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 6, left: -10, bottom: 0 }} barGap={5}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" opacity={0.7} />
              <XAxis
                dataKey="month"
                tickLine={false}
                axisLine={false}
                tick={{ fill: '#64748B', fontSize: 11, fontWeight: 600 }}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tick={{ fill: '#64748B', fontSize: 11 }}
                tickFormatter={formatINRShort}
                width={50}
              />
              <Tooltip content={<CustomTooltip />} cursor={{ fill: '#F1F5F9', radius: 6 }} />
              <Bar dataKey="income" fill="#059669" radius={[5, 5, 0, 0]} maxBarSize={24} />
              <Bar dataKey="expense" fill="#E11D48" radius={[5, 5, 0, 0]} maxBarSize={24} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </GlassCard>
  );
});
