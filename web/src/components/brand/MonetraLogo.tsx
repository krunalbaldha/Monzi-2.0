'use client';

import React from 'react';

interface MonetraLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showText?: boolean;
  subtitle?: string;
}

export function MonetraLogo({
  size = 'md',
  showText = true,
  subtitle = 'Wealth Ledger',
}: MonetraLogoProps) {
  const dim = size === 'sm' ? 'w-8 h-8 rounded-lg' : size === 'lg' ? 'w-11 h-11 rounded-xl' : 'w-9 h-9 rounded-xl';
  const svgDim = size === 'sm' ? 'w-4 h-4' : size === 'lg' ? 'w-6 h-6' : 'w-5 h-5';

  return (
    <div className="flex items-center gap-2.5 min-w-0 select-none">
      <div
        className={`${dim} bg-[#0F172A] flex items-center justify-center shadow-sm ring-1 ring-slate-900/10 shrink-0`}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={svgDim}
          aria-hidden="true"
        >
          <path
            d="M4 17V7L9.5 13L15 7V17"
            stroke="#FFFFFF"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M15 11.5L19.5 7V17"
            stroke="#10B981"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      {showText && (
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[16px] font-extrabold tracking-tight text-[#0B1220] leading-none">
              Monetra
            </span>
            <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/80 leading-none">
              Live
            </span>
          </div>
          {subtitle && (
            <p className="text-[11px] font-medium text-slate-500 leading-none mt-1 truncate">
              {subtitle}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
