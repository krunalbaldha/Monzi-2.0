import React from 'react';
import { clsx } from 'clsx';
import { TransactionType } from '@/lib/types';

interface BadgeProps {
  type: TransactionType | string;
  label?: string;
  dot?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

const badgeStyles: Record<string, { container: string; dot: string; label?: string }> = {
  INCOME: {
    container: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
    dot: 'bg-emerald-500',
  },
  CREDIT: {
    container: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
    dot: 'bg-emerald-500',
  },
  EXPENSE: {
    container: 'bg-rose-50 text-rose-700 border-rose-200/80',
    dot: 'bg-rose-500',
  },
  CC_PURCHASE: {
    container: 'bg-rose-50 text-rose-700 border-rose-200/80',
    dot: 'bg-rose-500',
    label: 'Card Spend',
  },
  DEBIT: {
    container: 'bg-rose-50 text-rose-700 border-rose-200/80',
    dot: 'bg-rose-500',
  },
  TRANSFER: {
    container: 'bg-indigo-50 text-indigo-700 border-indigo-200/80',
    dot: 'bg-indigo-500',
    label: 'Internal Transfer',
  },
  INVESTMENT: {
    container: 'bg-sky-50 text-sky-700 border-sky-200/80',
    dot: 'bg-sky-500',
  },
  CC_BILL_PAYMENT: {
    container: 'bg-amber-50 text-amber-800 border-amber-200/80',
    dot: 'bg-amber-500',
    label: 'CC Bill Pay',
  },
  REFUND: {
    container: 'bg-teal-50 text-teal-700 border-teal-200/80',
    dot: 'bg-teal-500',
  },
  REVERSAL: {
    container: 'bg-teal-50 text-teal-700 border-teal-200/80',
    dot: 'bg-teal-500',
  },
};

export function Badge({ type, label, dot = false, size = 'md', className }: BadgeProps) {
  const key = type?.toUpperCase?.() ?? '';
  const style = badgeStyles[key] ?? {
    container: 'bg-slate-100 text-slate-700 border-slate-200',
    dot: 'bg-slate-400',
  };

  const displayLabel =
    label ??
    style.label ??
    (type ? type.charAt(0).toUpperCase() + type.slice(1).toLowerCase().replace(/_/g, ' ') : '');

  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-md font-semibold border tracking-tight',
        size === 'sm' ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]',
        style.container,
        className
      )}
    >
      {dot && <span className={clsx('w-1.5 h-1.5 rounded-full shrink-0', style.dot)} />}
      {displayLabel}
    </span>
  );
}
