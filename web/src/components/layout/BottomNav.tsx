'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LayoutGrid, ArrowLeftRight, BarChart3, Landmark, Settings } from 'lucide-react';
import { clsx } from 'clsx';

const navItems = [
  { name: 'Overview', href: '/', icon: LayoutGrid },
  { name: 'Ledger', href: '/transactions', icon: ArrowLeftRight },
  { name: 'Accounts', href: '/accounts', icon: Landmark },
  { name: 'Analytics', href: '/analytics', icon: BarChart3 },
  { name: 'Settings', href: '/settings', icon: Settings },
];

export function BottomNav() {
  const pathname = usePathname() || '/';

  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-lg border-t border-slate-200/90 shadow-[0_-4px_20px_rgba(15,23,42,0.06)]"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      aria-label="Primary Bottom Navigation"
    >
      <div className="flex items-center justify-around px-1 h-16 max-w-lg mx-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive =
            item.href === '/'
              ? pathname === '/'
              : pathname === item.href || pathname.startsWith(`${item.href}/`);

          return (
            <Link
              key={item.name}
              href={item.href}
              aria-current={isActive ? 'page' : undefined}
              className={clsx(
                'flex flex-col items-center justify-center flex-1 py-1.5 min-h-[44px] rounded-xl transition-colors',
                isActive ? 'text-[#0B1220]' : 'text-slate-400 hover:text-slate-600'
              )}
            >
              <div
                className={clsx(
                  'flex items-center justify-center w-9 h-7 rounded-full transition-colors',
                  isActive ? 'bg-emerald-50 text-emerald-700' : ''
                )}
              >
                <Icon className="w-[18px] h-[18px]" />
              </div>
              <span
                className={clsx(
                  'text-[10px] mt-0.5 leading-none',
                  isActive ? 'font-bold text-[#0B1220]' : 'font-medium text-slate-500'
                )}
              >
                {item.name}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
