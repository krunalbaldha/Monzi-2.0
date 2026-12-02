import React from 'react';
import { clsx } from 'clsx';

type GlassCardVariant = 'default' | 'elevated' | 'flat' | 'colored';

interface GlassCardProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  className?: string;
  variant?: GlassCardVariant;
  color?: 'blue' | 'emerald' | 'rose' | 'amber' | 'violet' | 'cyan' | 'slate';
}

const colorMap: Record<string, string> = {
  blue: 'border-l-blue-600',
  emerald: 'border-l-emerald-600',
  rose: 'border-l-rose-600',
  amber: 'border-l-amber-500',
  violet: 'border-l-indigo-600',
  cyan: 'border-l-teal-600',
  slate: 'border-l-slate-400',
};

export function GlassCard({
  children,
  className,
  variant = 'default',
  color = 'blue',
  ...props
}: GlassCardProps) {
  return (
    <div
      className={clsx(
        'rounded-2xl transition-all duration-200',
        variant === 'default' && 'bg-white border border-slate-200/90 shadow-card',
        variant === 'elevated' && 'bg-white border border-slate-200 shadow-card-hover',
        variant === 'flat' && 'bg-slate-50/80 border border-slate-200/80',
        variant === 'colored' && [
          'bg-white border border-slate-200/90 shadow-card',
          'border-l-4',
          colorMap[color] ?? colorMap.blue,
        ],
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}
