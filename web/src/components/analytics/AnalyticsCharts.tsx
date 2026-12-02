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
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { GlassCard } from '@/components/ui/GlassCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { BarChart3, PieChart as PieChartIcon } from 'lucide-react';

interface AnalyticsChartsProps {
  periodLabel: string;
  trendData: Array<{ label: string; income: number; expense: number }>;
  categoryBreakdown: Array<{ name: string; value: number; color: string; pct?: number }>;
}

function formatInr(val: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Math.round(val));
}

function formatInrShort(val: number): string {
  if (val >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
  if (val >= 1000) return `₹${Math.round(val / 1000)}K`;
  return `₹${val}`;
}

function TrendTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ dataKey?: string | number; value?: number | string }>;
  label?: string | number;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const income = Number(payload.find((p) => p.dataKey === 'income')?.value ?? 0);
  const expense = Number(payload.find((p) => p.dataKey === 'expense')?.value ?? 0);
  const net = income - expense;

  return (
    <div className="bg-white border border-slate-200 shadow-lg rounded-xl px-3.5 py-2.5 text-xs">
      <p className="font-bold text-[#0B1220] mb-1.5">{label}</p>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-5">
          <span className="text-slate-500">Income</span>
          <span className="font-bold font-mono tabular-nums text-emerald-700">
            {formatInr(income)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="text-slate-500">Expenses</span>
          <span className="font-bold font-mono tabular-nums text-rose-600">
            {formatInr(expense)}
          </span>
        </div>
        <div className="pt-1 border-t border-slate-100 flex items-center justify-between gap-5">
          <span className="font-semibold text-slate-600">Net</span>
          <span
            className={`font-bold font-mono tabular-nums ${
              net >= 0 ? 'text-[#0B1220]' : 'text-rose-600'
            }`}
          >
            {net >= 0 ? '+' : ''}
            {formatInr(net)}
          </span>
        </div>
      </div>
    </div>
  );
}

function CategoryPieTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number | string; payload?: { color?: string; pct?: number } }>;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0];
  return (
    <div className="bg-white border border-slate-200 shadow-lg rounded-xl px-3 py-2 text-xs">
      <div className="flex items-center gap-2 mb-0.5">
        <span
          className="w-2.5 h-2.5 rounded-full"
          style={{ backgroundColor: item.payload?.color || '#0F172A' }}
        />
        <span className="font-bold text-[#0B1220]">{item.name}</span>
      </div>
      <div className="font-mono tabular-nums font-bold text-slate-800">
        {formatInr(Number(item.value ?? 0))}{' '}
        <span className="text-slate-400 font-normal">({item.payload?.pct ?? 0}%)</span>
      </div>
    </div>
  );
}

export const AnalyticsCharts = React.memo(function AnalyticsCharts({
  periodLabel,
  trendData,
  categoryBreakdown,
}: AnalyticsChartsProps) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Cash Flow Trend */}
      <GlassCard className="lg:col-span-7 p-5 sm:p-6">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="text-sm sm:text-base font-bold text-[#0B1220] tracking-tight">
              Cash Flow Breakdown
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">{periodLabel}</p>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-semibold">
            <span className="inline-flex items-center gap-1.5 text-slate-600">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" />
              Income
            </span>
            <span className="inline-flex items-center gap-1.5 text-slate-600">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-600" />
              Expenses
            </span>
          </div>
        </div>

        {trendData.length === 0 ? (
          <EmptyState
            icon={BarChart3}
            title="No Movement in Selected Period"
            description="Select another period or record transactions to inspect cash flow."
            className="h-[260px] !py-6 !shadow-none border border-dashed border-slate-200 bg-slate-50/50"
          />
        ) : (
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={trendData} margin={{ top: 8, right: 6, left: -12, bottom: 0 }} barGap={4}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" opacity={0.7} />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: '#64748B', fontSize: 11, fontWeight: 600 }}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: '#64748B', fontSize: 11 }}
                  tickFormatter={formatInrShort}
                  width={50}
                />
                <Tooltip content={<TrendTooltip />} cursor={{ fill: '#F1F5F9', radius: 6 }} />
                <Bar dataKey="income" fill="#059669" radius={[5, 5, 0, 0]} maxBarSize={24} />
                <Bar dataKey="expense" fill="#E11D48" radius={[5, 5, 0, 0]} maxBarSize={24} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </GlassCard>

      {/* Category Donut */}
      <GlassCard className="lg:col-span-5 p-5 sm:p-6 flex flex-col">
        <div className="mb-4">
          <h3 className="text-sm sm:text-base font-bold text-[#0B1220] tracking-tight">
            Category Distribution
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">Net expenses (refunds deducted)</p>
        </div>

        {categoryBreakdown.length === 0 ? (
          <EmptyState
            icon={PieChartIcon}
            title="No Expenses in Period"
            description="Categorized debits will populate this distribution chart."
            className="flex-1 !py-8 !shadow-none border border-dashed border-slate-200 bg-slate-50/50"
          />
        ) : (
          <div className="flex flex-col sm:flex-row lg:flex-col items-center gap-4 flex-1">
            <div className="h-[190px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={categoryBreakdown.slice(0, 7)}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={52}
                    outerRadius={80}
                    paddingAngle={2}
                  >
                    {categoryBreakdown.slice(0, 7).map((entry) => (
                      <Cell key={entry.name} fill={entry.color || '#475569'} />
                    ))}
                  </Pie>
                  <Tooltip content={<CategoryPieTooltip />} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="w-full space-y-2">
              {categoryBreakdown.slice(0, 5).map((cat) => (
                <div key={cat.name} className="flex items-center justify-between text-xs gap-2">
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: cat.color }}
                    />
                    <span className="font-semibold text-slate-700 truncate">{cat.name}</span>
                  </span>
                  <span className="font-mono tabular-nums font-bold text-[#0B1220] shrink-0">
                    {formatInr(cat.value)} ({cat.pct ?? 0}%)
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </GlassCard>
    </div>
  );
});
