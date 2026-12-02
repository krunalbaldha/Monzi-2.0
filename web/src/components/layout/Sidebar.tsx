'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutGrid,
  ArrowLeftRight,
  Landmark,
  BarChart3,
  Settings,
  Plus,
  MessageSquare,
  Lock,
  LogOut,
  Radio,
  WifiOff,
  RefreshCw,
} from 'lucide-react';
import { clsx } from 'clsx';
import { MonetraLogo } from '@/components/brand/MonetraLogo';
import { useSms } from '@/components/sms/SmsProvider';
import { useAuth } from '@/components/auth/AuthProvider';
import { useFinanceStore } from '@/components/finance/FinanceStoreProvider';
import { APP_VERSION } from '@/lib/version';

const primaryNav = [
  { name: 'Overview', href: '/', icon: LayoutGrid },
  { name: 'Ledger', href: '/transactions', icon: ArrowLeftRight },
  { name: 'Accounts', href: '/accounts', icon: Landmark },
  { name: 'Analytics', href: '/analytics', icon: BarChart3 },
];

const secondaryNav = [{ name: 'Settings', href: '/settings', icon: Settings }];

export function Sidebar() {
  const pathname = usePathname() || '/';
  const { isListening, openSyncModal, permissionState } = useSms();
  const { user, profile, biometricEnabled, lockSession, signOut } = useAuth();
  const { syncStatus, realtimeConnected, pendingMutationCount, retryPendingSync } = useFinanceStore();
  const isSmsConnected = isListening || permissionState === 'granted';

  const initials =
    profile?.initials ||
    (profile?.full_name
      ? profile.full_name
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((p) => p[0].toUpperCase())
          .join('')
      : user?.email
      ? String(user.email).slice(0, 2).toUpperCase()
      : 'U');

  const openQuickAdd = () => {
    window.dispatchEvent(new CustomEvent('monetra:open-add-tx', { detail: { tab: 'EXPENSE' } }));
  };

  return (
    <aside className="hidden md:flex flex-col fixed left-0 top-0 bottom-0 w-[248px] bg-white border-r border-slate-200/90 z-30">
      <div className="flex flex-col h-full px-4 py-5 overflow-y-auto scrollbar-thin">
        {/* Brand Mark */}
        <Link href="/" className="px-2 mb-6 block">
          <MonetraLogo size="md" subtitle="Personal Finance OS" />
        </Link>

        {/* Primary Action */}
        <button
          type="button"
          onClick={openQuickAdd}
          className="w-full mb-5 flex items-center justify-center gap-2 h-11 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-[13px] font-semibold shadow-sm transition-all active:scale-[0.98]"
        >
          <Plus className="w-4 h-4 text-emerald-400" />
          <span>Record Entry</span>
        </button>

        {/* Navigation Links */}
        <div className="flex-1 space-y-6">
          <div>
            <p className="px-3 mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-400">
              Workspace
            </p>
            <nav className="space-y-1">
              {primaryNav.map((item) => {
                const Icon = item.icon;
                const isActive =
                  item.href === '/'
                    ? pathname === '/'
                    : pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.name}
                    href={item.href}
                    className={clsx(
                      'flex items-center gap-3 px-3 h-10 rounded-xl text-[13.5px] font-semibold transition-all',
                      isActive
                        ? 'bg-slate-100 text-[#0B1220]'
                        : 'text-slate-600 hover:text-[#0B1220] hover:bg-slate-50'
                    )}
                  >
                    <Icon
                      className={clsx(
                        'w-[18px] h-[18px] shrink-0',
                        isActive ? 'text-[#059669]' : 'text-slate-400'
                      )}
                    />
                    <span>{item.name}</span>
                    {isActive && (
                      <span className="ml-auto w-1.5 h-1.5 rounded-full bg-emerald-600" />
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div>
            <p className="px-3 mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-400">
              System
            </p>
            <nav className="space-y-1">
              {secondaryNav.map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.name}
                    href={item.href}
                    className={clsx(
                      'flex items-center gap-3 px-3 h-10 rounded-xl text-[13.5px] font-semibold transition-all',
                      isActive
                        ? 'bg-slate-100 text-[#0B1220]'
                        : 'text-slate-600 hover:text-[#0B1220] hover:bg-slate-50'
                    )}
                  >
                    <Icon
                      className={clsx(
                        'w-[18px] h-[18px] shrink-0',
                        isActive ? 'text-[#059669]' : 'text-slate-400'
                      )}
                    />
                    <span>{item.name}</span>
                  </Link>
                );
              })}
            </nav>
          </div>
        </div>

        {/* Real-Time Sync & SMS Pipeline Widget */}
        <div className="mt-4 space-y-2.5">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {syncStatus === 'offline' ? (
                  <WifiOff className="w-3.5 h-3.5 text-amber-600" />
                ) : syncStatus === 'syncing' ? (
                  <RefreshCw className="w-3.5 h-3.5 text-blue-600 animate-spin" />
                ) : (
                  <Radio className="w-3.5 h-3.5 text-emerald-600" />
                )}
                <span className="text-[11px] font-bold text-slate-800">
                  {syncStatus === 'offline'
                    ? 'Offline Mode'
                    : syncStatus === 'syncing'
                    ? 'Syncing Ledger...'
                    : realtimeConnected
                    ? 'Realtime Active'
                    : 'Cloud Synced'}
                </span>
              </div>
              <span
                className={clsx(
                  'w-2 h-2 rounded-full',
                  syncStatus === 'offline'
                    ? 'bg-amber-500'
                    : syncStatus === 'error'
                    ? 'bg-rose-500'
                    : 'bg-emerald-500 animate-pulse-soft'
                )}
              />
            </div>

            {pendingMutationCount > 0 && (
              <button
                type="button"
                onClick={() => void retryPendingSync()}
                className="w-full py-1.5 px-2.5 rounded-lg bg-amber-100/90 hover:bg-amber-200/80 text-amber-900 text-[11px] font-bold transition-colors text-center"
              >
                Retry {pendingMutationCount} queued change{pendingMutationCount === 1 ? '' : 's'}
              </button>
            )}

            <button
              type="button"
              onClick={openSyncModal}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg bg-white border border-slate-200 hover:border-slate-300 text-xs font-semibold text-slate-700 transition-colors"
            >
              <span className="flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                <span>SMS Sync Center</span>
              </span>
              <span
                className={clsx(
                  'text-[10px] font-bold px-1.5 py-0.5 rounded',
                  isSmsConnected ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                )}
              >
                {isSmsConnected ? 'ON' : 'OPEN'}
              </span>
            </button>
          </div>

          {/* User Profile Bar */}
          <div className="p-2.5 rounded-xl bg-white border border-slate-200/80 space-y-2">
            <Link href="/settings" className="flex items-center gap-2.5 min-w-0 group">
              <div className="w-8 h-8 rounded-full bg-[#0F172A] text-white flex items-center justify-center font-bold text-[11px] shrink-0">
                {initials}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-slate-900 truncate group-hover:text-emerald-700 transition-colors">
                  {profile?.full_name || 'Account'}
                </p>
                <p className="text-[10px] text-slate-500 truncate">
                  {profile?.email || user?.email || ''}
                </p>
              </div>
            </Link>
            <div className="flex items-center gap-1.5">
              {biometricEnabled && (
                <button
                  type="button"
                  onClick={() => lockSession()}
                  className="flex-1 flex items-center justify-center gap-1 h-8 rounded-lg text-[11px] font-semibold bg-slate-50 border border-slate-200 text-slate-700 hover:bg-slate-100 transition-colors"
                >
                  <Lock className="w-3 h-3" />
                  <span>Lock</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => signOut()}
                className="flex-1 flex items-center justify-center gap-1 h-8 rounded-lg text-[11px] font-semibold bg-slate-50 border border-slate-200 text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 transition-colors"
              >
                <LogOut className="w-3 h-3" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>

          <p className="text-center text-[10px] font-semibold tracking-wider text-slate-400">
            Monetra Build v{APP_VERSION}
          </p>
        </div>
      </div>
    </aside>
  );
}
