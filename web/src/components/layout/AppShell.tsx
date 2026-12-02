'use client';

import React, { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Sidebar } from '@/components/layout/Sidebar';
import { BottomNav } from '@/components/layout/BottomNav';
import { BiometricEnrollBanner } from '@/components/auth/BiometricEnrollBanner';
import { AddTransactionModal } from '@/components/dashboard/AddTransactionModal';

const AUTH_ROUTES = ['/login', '/signup', '/forgot-password', '/reset-password'];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '/';
  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [quickModalTab, setQuickModalTab] = useState<'EXPENSE' | 'INCOME' | 'TRANSFER' | 'CC_BILL_PAYMENT'>('EXPENSE');

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ tab?: 'EXPENSE' | 'INCOME' | 'TRANSFER' | 'CC_BILL_PAYMENT' }>).detail;
      setQuickModalTab(detail?.tab || 'EXPENSE');
      setQuickModalOpen(true);
    };
    window.addEventListener('monetra:open-add-tx', handler);
    return () => window.removeEventListener('monetra:open-add-tx', handler);
  }, []);

  const isAuthRoute =
    AUTH_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`)) ||
    pathname.startsWith('/auth/');

  if (isAuthRoute) {
    return (
      <main className="min-h-screen bg-[#F6F7F9]">{children}</main>
    );
  }

  return (
    <>
      <div className="flex min-h-screen bg-[#F6F7F9]">
        {/* Desktop Left Navigation Rail — 248px */}
        <Sidebar />

        {/* Main Content Canvas */}
        <div className="flex-1 w-full pl-0 md:pl-[248px] flex flex-col min-h-screen">
          <div className="px-4 sm:px-6 lg:px-8 pt-3 max-w-7xl mx-auto w-full empty:hidden">
            <BiometricEnrollBanner />
          </div>
          <main className="flex-1 pb-24 md:pb-10">{children}</main>
        </div>
      </div>

      {/* Mobile Docked Navigation */}
      <BottomNav />

      {/* Global Quick Entry Modal (Expense / Income / Transfer / CC Bill Pay) */}
      <AddTransactionModal
        isOpen={quickModalOpen}
        initialMode={quickModalTab}
        onClose={() => setQuickModalOpen(false)}
        onSuccess={() => {}}
      />
    </>
  );
}
