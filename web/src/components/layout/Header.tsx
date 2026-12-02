'use client';

import React from 'react';
import Link from 'next/link';
import {
  RefreshCw,
  Download,
  MessageSquare,
  Plus,
  Lock,
  LogOut,
  WifiOff,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { MonetraLogo } from '@/components/brand/MonetraLogo';
import { usePwa } from '@/components/pwa/PwaProvider';
import { useSms } from '@/components/sms/SmsProvider';
import { useAuth } from '@/components/auth/AuthProvider';
import { useFinanceStore } from '@/components/finance/FinanceStoreProvider';

interface HeaderProps {
  title?: string;
  subtitle?: string;
  onRefresh?: () => void;
  isRefreshing?: boolean;
}

function formatSyncAge(iso?: string | null): string {
  if (!iso) return 'Syncing';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Syncing';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

export function Header({ title, subtitle, onRefresh, isRefreshing }: HeaderProps) {
  const { isInstallable, isInstalled, isIos, triggerInstall } = usePwa();
  const { openSyncModal, pendingLocalCount } = useSms();
  const { user, profile, biometricEnabled, lockSession, signOut } = useAuth();
  const {
    syncStatus,
    isSyncing,
    realtimeConnected,
    lastSyncedAt,
    pendingMutationCount,
    refreshAll,
    retryPendingSync,
  } = useFinanceStore();

  const refreshing = isRefreshing ?? isSyncing;
  const handleRefresh = onRefresh ?? (() => void refreshAll(true));
  const totalQueued = pendingLocalCount + pendingMutationCount;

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

  const todayFormatted = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date());

  return (
    <header
      className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-30"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="h-16 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto flex items-center justify-between gap-3">
        {/* Left: Mobile Logo or Desktop Page Context */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="md:hidden">
            <MonetraLogo size="sm" subtitle={title || todayFormatted} />
          </div>
          <div className="hidden md:block min-w-0">
            <h1 className="text-[15px] font-bold text-[#0B1220] tracking-tight truncate">
              {title || 'Financial Overview'}
            </h1>
            <p className="text-[11px] font-medium text-slate-500 truncate">
              {subtitle || `${todayFormatted}${profile?.full_name ? ` • ${profile.full_name.split(' ')[0]}` : ''}`}
            </p>
          </div>
        </div>

        {/* Right: Sync Status Pill + Quick Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {!isInstalled && (isInstallable || isIos) && (
            <button
              type="button"
              onClick={triggerInstall}
              className="hidden lg:inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200/80 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Install App</span>
            </button>
          )}

          {/* Live Sync Status Indicator */}
          <button
            type="button"
            onClick={() => (totalQueued > 0 ? void retryPendingSync() : handleRefresh())}
            className={`inline-flex items-center gap-1.5 h-9 px-2.5 sm:px-3 rounded-full text-[11px] font-semibold border transition-colors ${
              syncStatus === 'offline'
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : syncStatus === 'error'
                ? 'bg-rose-50 text-rose-700 border-rose-200'
                : syncStatus === 'syncing'
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : 'bg-emerald-50/80 text-emerald-800 border-emerald-200/80'
            }`}
            title={
              totalQueued > 0
                ? `${totalQueued} pending item(s) — click to retry sync`
                : `Last synced ${formatSyncAge(lastSyncedAt)}`
            }
          >
            {syncStatus === 'offline' ? (
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
            ) : syncStatus === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            ) : syncStatus === 'syncing' ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="hidden sm:inline">
              {syncStatus === 'offline'
                ? totalQueued > 0
                  ? `Offline (${totalQueued})`
                  : 'Offline'
                : syncStatus === 'error'
                ? 'Retry Sync'
                : syncStatus === 'syncing'
                ? 'Syncing...'
                : realtimeConnected
                ? `Live • ${formatSyncAge(lastSyncedAt)}`
                : `Synced • ${formatSyncAge(lastSyncedAt)}`}
            </span>
          </button>

          {/* Record Entry (Mobile / Tablet shortcut) */}
          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(new CustomEvent('monetra:open-add-tx', { detail: { tab: 'EXPENSE' } }))
            }
            className="md:hidden inline-flex items-center justify-center w-9 h-9 rounded-xl bg-[#0F172A] text-white shadow-sm active:scale-95 transition-transform"
            aria-label="Record Entry"
          >
            <Plus className="w-4 h-4 text-emerald-400" />
          </button>

          {/* SMS Sync Pill */}
          <button
            type="button"
            onClick={openSyncModal}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-2.5 sm:px-3 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors"
            title="SMS Sync Center"
            aria-label="SMS Sync Center"
          >
            <MessageSquare className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="hidden sm:inline">SMS Sync</span>
            {pendingLocalCount > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-amber-100 text-amber-800 leading-none">
                {pendingLocalCount}
              </span>
            )}
          </button>

          {/* Manual Refresh */}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="w-9 h-9 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors disabled:opacity-50"
            title="Refresh data"
            aria-label="Refresh data"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-emerald-600' : ''}`} />
          </button>

          {biometricEnabled && (
            <button
              type="button"
              onClick={() => lockSession()}
              className="md:hidden w-9 h-9 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
              aria-label="Lock session"
            >
              <Lock className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => signOut()}
            className="md:hidden w-9 h-9 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-rose-600 hover:bg-rose-50"
            aria-label="Sign Out"
          >
            <LogOut className="w-4 h-4" />
          </button>

          <Link
            href="/settings"
            className="hidden sm:flex w-9 h-9 rounded-full bg-[#0F172A] text-white items-center justify-center font-bold text-xs shrink-0 hover:opacity-90 transition-opacity"
            title={profile?.full_name || user?.email || 'Settings'}
          >
            {initials}
          </Link>
        </div>
      </div>
    </header>
  );
}
