'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createBrowserSupabaseClient, isBrowserSupabaseConfigured } from '@/lib/supabase/client';
import { useAuth } from '@/components/auth/AuthProvider';
import { usePwa } from '@/components/pwa/PwaProvider';
import { computeFinancialReport } from '@/lib/financeEngine';
import {
  broadcastSyncMessage,
  enqueueBrowserSync,
  flushBrowserSyncQueue,
  getPendingBrowserSyncCount,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
  subscribeSyncBroadcast,
} from '@/lib/offlineStore';
import type {
  Account,
  AccountLedgerSummary,
  Category,
  FinancialReport,
  SetupStatusPayload,
  StatsPeriodKey,
  Transaction,
} from '@/lib/types';

export type SyncHealthStatus = 'live' | 'syncing' | 'cached' | 'offline' | 'error';

interface FinanceStoreContextValue {
  report: FinancialReport;
  accounts: Account[];
  ledgers: AccountLedgerSummary[];
  categories: Category[];
  recentTransactions: Transaction[];
  setupStatus: SetupStatusPayload | null;
  period: StatsPeriodKey;
  customFrom: string;
  customTo: string;
  setPeriod: (p: StatsPeriodKey) => void;
  setCustomRange: (from: string, to: string) => void;
  loading: boolean;
  isSyncing: boolean;
  syncStatus: SyncHealthStatus;
  realtimeConnected: boolean;
  lastSyncedAt: string | null;
  pendingMutationCount: number;
  error: string | null;
  schemaMigrationRequired: boolean;
  refreshAll: (force?: boolean) => Promise<void>;
  retryPendingSync: () => Promise<void>;
  createTransaction: (payload: Record<string, unknown>) => Promise<{ ok: boolean; queued?: boolean; duplicate?: boolean; error?: string }>;
  updateTransaction: (payload: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  deleteTransaction: (id: string, deleteLinked?: boolean) => Promise<{ ok: boolean; error?: string }>;
  createAccount: (payload: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  updateAccount: (payload: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  deleteAccount: (id: string) => Promise<{ ok: boolean; error?: string }>;
}

const FinanceStoreContext = createContext<FinanceStoreContextValue | undefined>(undefined);

const CACHE_KEY_REPORT = 'monetra_report_v1';
const CACHE_KEY_ACCOUNTS = 'monetra_accounts_v1';
const CACHE_KEY_LEDGERS = 'monetra_ledgers_v1';
const CACHE_KEY_CATEGORIES = 'monetra_categories_v1';
const CACHE_KEY_RECENT_TX = 'monetra_recent_tx_v1';
const CACHE_KEY_SETUP = 'monetra_setup_v1';

export function FinanceStoreProvider({ children }: { children: React.ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const { isOffline } = usePwa();
  const supabase = useMemo(() => createBrowserSupabaseClient(), []);

  const [period, setPeriodState] = useState<StatsPeriodKey>('THIS_MONTH');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');

  const [report, setReport] = useState<FinancialReport>(() =>
    computeFinancialReport({ accounts: [], transactions: [], period: 'THIS_MONTH', source: 'init' })
  );
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [ledgers, setLedgers] = useState<AccountLedgerSummary[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [recentTransactions, setRecentTransactions] = useState<Transaction[]>([]);
  const [setupStatus, setSetupStatus] = useState<SetupStatusPayload | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [realtimeConnected, setRealtimeConnected] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [pendingMutationCount, setPendingMutationCount] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [schemaMigrationRequired, setSchemaMigrationRequired] = useState<boolean>(false);
  const [hasHydratedCache, setHasHydratedCache] = useState<boolean>(false);
  const [hasLiveFetch, setHasLiveFetch] = useState<boolean>(false);

  const inflightRef = useRef<Promise<void> | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFetchMsRef = useRef<number>(0);

  const refreshQueueCount = useCallback(async () => {
    const count = await getPendingBrowserSyncCount();
    setPendingMutationCount(count);
  }, []);

  const hydrateFromCache = useCallback(async () => {
    try {
      const [repSnap, accSnap, ledSnap, catSnap, txSnap, setupSnap] = await Promise.all([
        loadOfflineSnapshot<FinancialReport>(CACHE_KEY_REPORT),
        loadOfflineSnapshot<Account[]>(CACHE_KEY_ACCOUNTS),
        loadOfflineSnapshot<AccountLedgerSummary[]>(CACHE_KEY_LEDGERS),
        loadOfflineSnapshot<Category[]>(CACHE_KEY_CATEGORIES),
        loadOfflineSnapshot<Transaction[]>(CACHE_KEY_RECENT_TX),
        loadOfflineSnapshot<SetupStatusPayload>(CACHE_KEY_SETUP),
      ]);

      let hydrated = false;
      if (repSnap?.data) {
        setReport(repSnap.data);
        setLastSyncedAt(repSnap.cachedAt);
        hydrated = true;
      }
      if (accSnap?.data) {
        setAccounts(accSnap.data);
        hydrated = true;
      }
      if (ledSnap?.data) setLedgers(ledSnap.data);
      if (catSnap?.data) setCategories(catSnap.data);
      if (txSnap?.data) {
        setRecentTransactions(txSnap.data);
        hydrated = true;
      }
      if (setupSnap?.data) setSetupStatus(setupSnap.data);

      if (hydrated) {
        setHasHydratedCache(true);
        setLoading(false);
      }
    } catch {
      // ignore cache errors
    }
  }, []);

  const refreshAll = useCallback(
    async (force = false) => {
      if (!user) {
        setLoading(false);
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setLoading(false);
        return;
      }
      // Coalesce concurrent refreshes unless forced
      if (inflightRef.current && !force) {
        return inflightRef.current;
      }

      const task = (async () => {
        setIsSyncing(true);
        setError(null);

        try {
          const statsUrl = new URL('/api/stats', window.location.origin);
          statsUrl.searchParams.set('period', period);
          if (period === 'CUSTOM') {
            if (customFrom) statsUrl.searchParams.set('from', customFrom);
            if (customTo) statsUrl.searchParams.set('to', customTo);
          }

          const shouldFetchMeta = force || categories.length === 0 || !setupStatus;

          const requests: Promise<Response>[] = [
            fetch(statsUrl.toString(), { cache: 'no-store' }),
            fetch('/api/accounts', { cache: 'no-store' }),
            fetch('/api/transactions?page=1&pageSize=12', { cache: 'no-store' }),
          ];
          if (shouldFetchMeta) {
            requests.push(fetch('/api/categories', { cache: 'no-store' }));
            requests.push(fetch('/api/setup-status', { cache: 'no-store' }));
          }

          const responses = await Promise.all(requests);
          const [statsRes, accRes, txRes, catRes, setupRes] = responses;

          if (statsRes.status === 401 || accRes.status === 401 || txRes.status === 401) {
            return;
          }
          if (!statsRes.ok && !accRes.ok && !txRes.ok) {
            throw new Error('Unable to synchronize financial data');
          }

          let needsMigration = false;
          const nowIso = new Date().toISOString();

          if (statsRes.ok) {
            const repData = (await statsRes.json()) as FinancialReport & {
              schema_migration_required?: boolean;
            };
            if (repData.schema_migration_required) needsMigration = true;
            setReport(repData);
            void saveOfflineSnapshot(CACHE_KEY_REPORT, repData);
          }

          if (accRes.ok) {
            const accData = await accRes.json();
            if (accData.schema_migration_required) needsMigration = true;
            const nextAccounts = (accData.accounts || []) as Account[];
            const nextLedgers = (accData.ledgers || []) as AccountLedgerSummary[];
            setAccounts(nextAccounts);
            setLedgers(nextLedgers);
            void saveOfflineSnapshot(CACHE_KEY_ACCOUNTS, nextAccounts);
            void saveOfflineSnapshot(CACHE_KEY_LEDGERS, nextLedgers);
          }

          if (txRes.ok) {
            const txData = await txRes.json();
            if (txData.schema_migration_required) needsMigration = true;
            const nextTx = (txData.transactions || []) as Transaction[];
            setRecentTransactions(nextTx);
            void saveOfflineSnapshot(CACHE_KEY_RECENT_TX, nextTx);
          }

          if (catRes && catRes.ok) {
            const catData = await catRes.json();
            const nextCats = (catData.categories || []) as Category[];
            setCategories(nextCats);
            void saveOfflineSnapshot(CACHE_KEY_CATEGORIES, nextCats);
          }

          if (setupRes && setupRes.ok) {
            const setupData = await setupRes.json();
            const payload = (setupData.status || setupData) as SetupStatusPayload;
            if (payload && typeof payload.account_created === 'boolean') {
              setSetupStatus(payload);
              void saveOfflineSnapshot(CACHE_KEY_SETUP, payload);
            }
          }

          setSchemaMigrationRequired(needsMigration);
          setHasLiveFetch(true);
          setLastSyncedAt(nowIso);
          lastFetchMsRef.current = Date.now();
          await refreshQueueCount();
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Sync failed';
          console.error('[FinanceStore] Sync error:', err);
          setError(msg);
        } finally {
          setLoading(false);
          setIsSyncing(false);
          inflightRef.current = null;
        }
      })();

      inflightRef.current = task;
      return task;
    },
    [user, period, customFrom, customTo, categories.length, setupStatus, refreshQueueCount]
  );

  const scheduleDebouncedRefresh = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      void refreshAll(true);
    }, 250);
  }, [refreshAll]);

  // Initial hydration + live sync on auth ready or period change
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLoading(false);
      return;
    }

    void (async () => {
      if (!hasHydratedCache) {
        await hydrateFromCache();
      }
      await refreshQueueCount();
      await refreshAll(true);
    })();
  }, [authLoading, user, period, customFrom, customTo]); // eslint-disable-line react-hooks/exhaustive-deps

  // Supabase Realtime postgres_changes subscription for instant cross-device sync
  useEffect(() => {
    if (!user?.id || !isBrowserSupabaseConfigured) return;

    const channel = supabase
      .channel(`monetra-realtime-${user.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'transactions', filter: `user_id=eq.${user.id}` },
        () => scheduleDebouncedRefresh()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'accounts', filter: `user_id=eq.${user.id}` },
        () => scheduleDebouncedRefresh()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'transfers', filter: `user_id=eq.${user.id}` },
        () => scheduleDebouncedRefresh()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'credit_card_payments', filter: `user_id=eq.${user.id}` },
        () => scheduleDebouncedRefresh()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'categories' },
        () => scheduleDebouncedRefresh()
      )
      .subscribe((status) => {
        setRealtimeConnected(status === 'SUBSCRIBED');
      });

    return () => {
      setRealtimeConnected(false);
      void supabase.removeChannel(channel);
    };
  }, [user?.id, supabase, scheduleDebouncedRefresh]);

  // Cross-tab BroadcastChannel + DOM events + Online/Visibility + Background retry timer
  useEffect(() => {
    if (!user?.id) return;

    const handleRefreshEvent = () => scheduleDebouncedRefresh();
    window.addEventListener('monzi:sms-synced', handleRefreshEvent);
    window.addEventListener('monzi:refresh', handleRefreshEvent);

    const unsubscribeBroadcast = subscribeSyncBroadcast((msg) => {
      if (msg.type === 'MUTATION' || msg.type === 'QUEUE_FLUSHED') {
        scheduleDebouncedRefresh();
      }
    });

    const handleOnline = () => {
      void (async () => {
        const res = await flushBrowserSyncQueue(true);
        await refreshQueueCount();
        if (res.synced > 0 || Date.now() - lastFetchMsRef.current > 5000) {
          void refreshAll(true);
        }
      })();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchMsRef.current > 15_000) {
        void refreshAll(false);
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    // Background retry & fallback sync check every 30s
    const timer = setInterval(() => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void (async () => {
        const pending = await getPendingBrowserSyncCount();
        if (pending > 0) {
          const flushed = await flushBrowserSyncQueue(false);
          await refreshQueueCount();
          if (flushed.synced > 0) {
            void refreshAll(true);
          }
        } else if (!realtimeConnected && Date.now() - lastFetchMsRef.current > 45_000) {
          void refreshAll(false);
        }
      })();
    }, 30_000);

    return () => {
      window.removeEventListener('monzi:sms-synced', handleRefreshEvent);
      window.removeEventListener('monzi:refresh', handleRefreshEvent);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribeBroadcast();
      clearInterval(timer);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [user?.id, realtimeConnected, refreshAll, refreshQueueCount, scheduleDebouncedRefresh]);

  const setPeriod = useCallback((p: StatsPeriodKey) => {
    setPeriodState(p);
  }, []);

  const setCustomRange = useCallback((from: string, to: string) => {
    setCustomFrom(from);
    setCustomTo(to);
    setPeriodState('CUSTOM');
  }, []);

  const retryPendingSync = useCallback(async () => {
    await flushBrowserSyncQueue(true);
    await refreshQueueCount();
    await refreshAll(true);
  }, [refreshAll, refreshQueueCount]);

  const notifyAfterMutation = useCallback(async () => {
    broadcastSyncMessage('MUTATION');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('monzi:refresh'));
    }
    await refreshAll(true);
  }, [refreshAll]);

  const createTransaction = useCallback(
    async (payload: Record<string, unknown>) => {
      const idempotencyKey =
        (payload.idempotency_key as string) ||
        (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `tx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      const bodyWithKey = { ...payload, idempotency_key: idempotencyKey };

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await enqueueBrowserSync(bodyWithKey, { endpoint: '/api/transactions', method: 'POST' });
        await refreshQueueCount();
        return { ok: true, queued: true };
      }

      try {
        const res = await fetch('/api/transactions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyWithKey),
        });
        const data = await res.json();
        if (res.status === 503 || data?.offline) {
          await enqueueBrowserSync(bodyWithKey, { endpoint: '/api/transactions', method: 'POST' });
          await refreshQueueCount();
          return { ok: true, queued: true };
        }
        if (!res.ok) {
          return { ok: false, error: data.error || 'Failed to save transaction' };
        }
        await notifyAfterMutation();
        return { ok: true, duplicate: Boolean(data.duplicate) };
      } catch (err) {
        const isNet = err instanceof TypeError;
        if (isNet) {
          await enqueueBrowserSync(bodyWithKey, { endpoint: '/api/transactions', method: 'POST' });
          await refreshQueueCount();
          return { ok: true, queued: true };
        }
        return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
      }
    },
    [notifyAfterMutation, refreshQueueCount]
  );

  const updateTransaction = useCallback(
    async (payload: Record<string, unknown>) => {
      try {
        const res = await fetch('/api/transactions', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) return { ok: false, error: data.error || 'Failed to update transaction' };
        await notifyAfterMutation();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Update failed' };
      }
    },
    [notifyAfterMutation]
  );

  const deleteTransaction = useCallback(
    async (id: string, deleteLinked = false) => {
      try {
        const url = `/api/transactions?id=${encodeURIComponent(id)}${deleteLinked ? '&delete_linked=true' : ''}`;
        const res = await fetch(url, { method: 'DELETE' });
        const data = await res.json();
        if (!res.ok) return { ok: false, error: data.error || 'Failed to delete transaction' };
        await notifyAfterMutation();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Delete failed' };
      }
    },
    [notifyAfterMutation]
  );

  const createAccount = useCallback(
    async (payload: Record<string, unknown>) => {
      try {
        const res = await fetch('/api/accounts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) return { ok: false, error: data.error || 'Failed to add account' };
        await notifyAfterMutation();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Account creation failed' };
      }
    },
    [notifyAfterMutation]
  );

  const updateAccount = useCallback(
    async (payload: Record<string, unknown>) => {
      try {
        const res = await fetch('/api/accounts', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) return { ok: false, error: data.error || 'Failed to update account' };
        await notifyAfterMutation();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Account update failed' };
      }
    },
    [notifyAfterMutation]
  );

  const deleteAccount = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/accounts?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        const data = await res.json();
        if (!res.ok) return { ok: false, error: data.error || 'Failed to delete account' };
        await notifyAfterMutation();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Delete failed' };
      }
    },
    [notifyAfterMutation]
  );

  const syncStatus: SyncHealthStatus = isOffline
    ? 'offline'
    : isSyncing
    ? 'syncing'
    : error && !hasLiveFetch && !hasHydratedCache
    ? 'error'
    : hasLiveFetch
    ? 'live'
    : hasHydratedCache
    ? 'cached'
    : 'syncing';

  const value: FinanceStoreContextValue = {
    report,
    accounts,
    ledgers,
    categories,
    recentTransactions,
    setupStatus,
    period,
    customFrom,
    customTo,
    setPeriod,
    setCustomRange,
    loading,
    isSyncing,
    syncStatus,
    realtimeConnected,
    lastSyncedAt,
    pendingMutationCount,
    error,
    schemaMigrationRequired,
    refreshAll,
    retryPendingSync,
    createTransaction,
    updateTransaction,
    deleteTransaction,
    createAccount,
    updateAccount,
    deleteAccount,
  };

  return (
    <FinanceStoreContext.Provider value={value}>
      {children}
    </FinanceStoreContext.Provider>
  );
}

export function useFinanceStore(): FinanceStoreContextValue {
  const ctx = useContext(FinanceStoreContext);
  if (!ctx) {
    throw new Error('useFinanceStore must be used within FinanceStoreProvider');
  }
  return ctx;
}
