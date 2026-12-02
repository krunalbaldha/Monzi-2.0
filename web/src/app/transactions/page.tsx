'use client';

import React, { useState, useEffect, useCallback, useMemo, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Header } from '@/components/layout/Header';
import { GlassCard } from '@/components/ui/GlassCard';
import { Badge } from '@/components/ui/Badge';
import { TransactionDetailModal } from '@/components/dashboard/TransactionDetailModal';
import { AddTransactionModal } from '@/components/dashboard/AddTransactionModal';
import { useFinanceStore } from '@/components/finance/FinanceStoreProvider';
import { loadOfflineSnapshot, saveOfflineSnapshot } from '@/lib/offlineStore';
import { useToast } from '@/components/ui/Toast';
import { usePwa } from '@/components/pwa/PwaProvider';
import { getCategoryVisual } from '@/lib/categoryVisuals';
import { IST_TZ, shiftIstDateKey, toIstDateKey } from '@/lib/financeEngine';
import type { Transaction } from '@/lib/types';
import {
  Search,
  Plus,
  ArrowLeftRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  WifiOff,
  RotateCcw,
  SlidersHorizontal,
  ArrowUpRight,
  ArrowDownLeft,
} from 'lucide-react';

const PAGE_SIZE = 35;

type SortKey = 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';
type DirectionFilter = 'ALL' | 'CREDIT' | 'DEBIT';

function getDateLabel(dateStr: string): string {
  const d = new Date(dateStr);
  const txKey = toIstDateKey(d);
  const todayKey = toIstDateKey(new Date());
  const yesterdayKey = shiftIstDateKey(todayKey, -1);
  if (txKey === todayKey) {
    return `Today — ${d.toLocaleDateString('en-IN', { timeZone: IST_TZ, month: 'short', day: 'numeric' })}`;
  }
  if (txKey === yesterdayKey) {
    return `Yesterday — ${d.toLocaleDateString('en-IN', { timeZone: IST_TZ, month: 'short', day: 'numeric' })}`;
  }
  return d.toLocaleDateString('en-IN', {
    timeZone: IST_TZ,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function groupByDate(transactions: Transaction[]): { label: string; items: Transaction[] }[] {
  const map = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    const key = toIstDateKey(new Date(tx.transaction_date));
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(tx);
  }
  return Array.from(map.entries()).map(([, items]) => ({
    label: getDateLabel(items[0].transaction_date),
    items,
  }));
}

const formatInr = (val: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(val);

const formatTime = (dateStr: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: IST_TZ, hour: '2-digit', minute: '2-digit' }).format(
    new Date(dateStr)
  );

const LedgerRow = React.memo(function LedgerRow({
  tx,
  isDateSorted,
  onSelect,
}: {
  tx: Transaction;
  isDateSorted: boolean;
  onSelect: (t: Transaction) => void;
}) {
  const isCredit = tx.direction === 'CREDIT';
  const isTransfer = tx.transaction_type === 'TRANSFER';
  const isCcPay = tx.transaction_type === 'CC_BILL_PAYMENT';
  const visual = getCategoryVisual(
    tx.categories?.name,
    tx.transaction_type,
    tx.direction,
    tx.merchant || undefined
  );
  const CatIcon = visual.icon;
  const accentColor = tx.categories?.color || visual.defaultColor;

  return (
    <button
      type="button"
      onClick={() => onSelect(tx)}
      className="w-full flex items-center gap-3 px-4 py-3.5 hover:bg-slate-50 active:bg-slate-100 cursor-pointer transition-colors text-left"
    >
      <div className="relative shrink-0">
        <div
          className="w-10 h-10 rounded-xl flex items-center justify-center"
          style={{ backgroundColor: `${accentColor}16`, color: accentColor }}
        >
          <CatIcon className="w-4 h-4" />
        </div>
        <span
          className={`absolute -bottom-1 -right-1 w-4 h-4 rounded-full border-2 border-white flex items-center justify-center text-white ${
            isTransfer
              ? 'bg-indigo-600'
              : isCcPay
              ? 'bg-amber-500'
              : isCredit
              ? 'bg-emerald-600'
              : 'bg-rose-600'
          }`}
        >
          {isTransfer ? (
            <ArrowLeftRight className="w-2.5 h-2.5" />
          ) : isCredit ? (
            <ArrowDownLeft className="w-2.5 h-2.5" />
          ) : (
            <ArrowUpRight className="w-2.5 h-2.5" />
          )}
        </span>
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <p className="text-sm font-semibold text-[#0B1220] truncate max-w-[180px] sm:max-w-[280px]">
            {tx.merchant || 'Unknown Merchant'}
          </p>
          <Badge type={tx.transaction_type} size="sm" />
          {tx.duplicate_status === 'POSSIBLE_DUPLICATE' && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
              Review Dup
            </span>
          )}
        </div>
        <p className="text-[11px] text-slate-500 font-medium truncate mt-0.5">
          {tx.payment_mode || 'UPI'}
          {tx.categories?.name && ` · ${tx.categories.name}`}
          {tx.accounts?.bank_name && ` · ${tx.accounts.bank_name} (${tx.accounts.account_number_mask})`}
        </p>
      </div>

      <div className="text-right shrink-0">
        <p
          className={`text-sm font-bold font-mono tabular-nums ${
            isTransfer
              ? 'text-indigo-700'
              : isCcPay
              ? 'text-amber-700'
              : isCredit
              ? 'text-emerald-700'
              : 'text-[#0B1220]'
          }`}
        >
          {isTransfer ? '' : isCredit ? '+' : '-'}
          {formatInr(Number(tx.amount))}
        </p>
        <p className="text-[10px] text-slate-400 font-medium mt-0.5">
          {isDateSorted
            ? formatTime(tx.transaction_date)
            : new Date(tx.transaction_date).toLocaleDateString('en-IN', {
                timeZone: IST_TZ,
                day: 'numeric',
                month: 'short',
              })}
        </p>
      </div>
    </button>
  );
});

function TransactionsContent() {
  const searchParams = useSearchParams();
  const initialAccountId = searchParams.get('account') || 'ALL';
  const { accounts, categories, refreshAll } = useFinanceStore();

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [direction, setDirection] = useState<DirectionFilter>('ALL');
  const [selectedType, setSelectedType] = useState('ALL');
  const [selectedAccountId, setSelectedAccountId] = useState(initialAccountId);
  const [selectedCategoryId, setSelectedCategoryId] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('date_desc');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  const [selectedTx, setSelectedTx] = useState<Transaction | null>(null);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isCachedView, setIsCachedView] = useState(false);

  const toast = useToast();
  const { isOffline } = usePwa();

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [
    direction,
    selectedType,
    selectedAccountId,
    selectedCategoryId,
    dateFrom,
    dateTo,
    sortBy,
    debouncedSearch,
  ]);

  const buildUrl = useCallback(
    (targetPage: number) => {
      const url = new URL('/api/transactions', window.location.origin);
      if (direction !== 'ALL') url.searchParams.set('direction', direction);
      if (selectedType !== 'ALL') url.searchParams.set('type', selectedType);
      if (selectedAccountId !== 'ALL') url.searchParams.set('account_id', selectedAccountId);
      if (selectedCategoryId !== 'ALL') url.searchParams.set('category_id', selectedCategoryId);
      if (dateFrom) url.searchParams.set('from', dateFrom);
      if (dateTo) url.searchParams.set('to', dateTo);
      if (sortBy) url.searchParams.set('sort', sortBy);
      if (debouncedSearch.trim()) url.searchParams.set('search', debouncedSearch.trim());
      url.searchParams.set('page', String(targetPage));
      url.searchParams.set('pageSize', String(PAGE_SIZE));
      return url.toString();
    },
    [
      direction,
      selectedType,
      selectedAccountId,
      selectedCategoryId,
      dateFrom,
      dateTo,
      sortBy,
      debouncedSearch,
    ]
  );

  const fetchTransactions = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      try {
        const res = await fetch(buildUrl(targetPage), { cache: 'no-store' });
        if (!res.ok) throw new Error('Failed to fetch ledger');
        const data = await res.json();
        const rows = (data.transactions || []) as Transaction[];
        setTransactions(rows);
        setTotalCount(data.totalCount ?? rows.length);
        setTotalPages(data.totalPages ?? 1);
        setIsCachedView(false);

        if (targetPage === 1 && direction === 'ALL' && selectedType === 'ALL' && !debouncedSearch) {
          void saveOfflineSnapshot('ledger_page1_v1', rows);
        }
      } catch {
        const snap = await loadOfflineSnapshot<Transaction[]>('ledger_page1_v1');
        if (snap?.data) {
          setTransactions(snap.data);
          setTotalCount(snap.data.length);
          setTotalPages(1);
          setIsCachedView(true);
        } else {
          toast.error('Unable to load transactions');
        }
      } finally {
        setLoading(false);
      }
    },
    [buildUrl, direction, selectedType, debouncedSearch, toast]
  );

  useEffect(() => {
    void fetchTransactions(page);
  }, [fetchTransactions, page]);

  useEffect(() => {
    const onSync = () => void fetchTransactions(page);
    window.addEventListener('monzi:sms-synced', onSync);
    window.addEventListener('monzi:refresh', onSync);
    return () => {
      window.removeEventListener('monzi:sms-synced', onSync);
      window.removeEventListener('monzi:refresh', onSync);
    };
  }, [fetchTransactions, page]);

  const resetAllFilters = () => {
    setSearch('');
    setDirection('ALL');
    setSelectedType('ALL');
    setSelectedAccountId('ALL');
    setSelectedCategoryId('ALL');
    setDateFrom('');
    setDateTo('');
    setSortBy('date_desc');
    setPage(1);
  };

  const hasActiveFilters =
    direction !== 'ALL' ||
    selectedType !== 'ALL' ||
    selectedAccountId !== 'ALL' ||
    selectedCategoryId !== 'ALL' ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    Boolean(search.trim()) ||
    sortBy !== 'date_desc';

  const isDateSorted = sortBy === 'date_desc' || sortBy === 'date_asc';
  const groups = useMemo(
    () => (isDateSorted ? groupByDate(transactions) : []),
    [transactions, isDateSorted]
  );

  const typeFilters = [
    { label: 'All', value: 'ALL' },
    { label: 'Income', value: 'INCOME' },
    { label: 'Expenses', value: 'EXPENSE' },
    { label: 'Transfers', value: 'TRANSFER' },
    { label: 'CC Bill Pay', value: 'CC_BILL_PAYMENT' },
    { label: 'Refunds', value: 'REFUND' },
  ];

  return (
    <div className="flex flex-col min-h-screen">
      <Header
        title="Transaction Ledger"
        subtitle={`${totalCount} verified record${totalCount === 1 ? '' : 's'}`}
        onRefresh={() => void fetchTransactions(page)}
        isRefreshing={loading}
      />

      <div className="p-4 sm:p-6 lg:p-8 space-y-4 max-w-6xl mx-auto w-full">
        {/* Top Action Strip */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-lg font-bold tracking-tight text-[#0B1220]">All Entries</h2>
            {!loading && (
              <span className="bg-slate-200/80 text-slate-800 text-xs font-bold font-mono px-2.5 py-0.5 rounded-full">
                {totalCount}
              </span>
            )}
            {(isOffline || isCachedView) && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                <WifiOff className="w-3 h-3" />
                Cached
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="btn-secondary !min-h-[38px] !py-1.5 !px-3 text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsAddOpen(true)}
              className="btn-primary !min-h-[38px] !py-1.5 !px-3.5 text-xs"
            >
              <Plus className="w-4 h-4 text-emerald-400" />
              <span>Record Entry</span>
            </button>
          </div>
        </div>

        {/* Direction + Type Pills */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="inline-flex items-center p-1 bg-white border border-slate-200 rounded-xl self-start">
            {(['ALL', 'CREDIT', 'DEBIT'] as DirectionFilter[]).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirection(dir)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  direction === dir
                    ? dir === 'CREDIT'
                      ? 'bg-emerald-600 text-white'
                      : dir === 'DEBIT'
                      ? 'bg-rose-600 text-white'
                      : 'bg-[#0F172A] text-white'
                    : 'text-slate-600 hover:text-[#0B1220]'
                }`}
              >
                {dir === 'ALL' ? 'All' : dir === 'CREDIT' ? 'Credit (+)' : 'Debit (-)'}
              </button>
            ))}
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
            {typeFilters.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => setSelectedType(f.value)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap border transition-colors ${
                  selectedType === f.value
                    ? 'bg-[#0F172A] text-white border-[#0F172A]'
                    : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {/* Search & Dropdowns */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search merchant, UTR reference, or notes..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2 rounded-xl bg-white border border-slate-200 text-sm font-medium focus:outline-none focus:border-slate-900 text-[#0B1220] min-h-[42px]"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 sm:flex-none">
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="w-full appearance-none pl-3 pr-8 py-2 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 min-h-[42px] cursor-pointer"
              >
                <option value="ALL">All Accounts</option>
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.bank_name} ({acc.account_number_mask})
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            <div className="relative flex-1 sm:flex-none">
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className="w-full appearance-none pl-3 pr-8 py-2 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 min-h-[42px] cursor-pointer"
              >
                <option value="date_desc">Newest First</option>
                <option value="date_asc">Oldest First</option>
                <option value="amount_desc">Amount: High–Low</option>
                <option value="amount_asc">Amount: Low–High</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            <button
              type="button"
              onClick={() => setShowAdvancedFilters((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border min-h-[42px] transition-colors ${
                showAdvancedFilters || selectedCategoryId !== 'ALL' || dateFrom || dateTo
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Filters</span>
            </button>
          </div>
        </div>

        {(showAdvancedFilters || selectedCategoryId !== 'ALL' || dateFrom || dateTo) && (
          <GlassCard className="p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                Category
              </label>
              <select
                value={selectedCategoryId}
                onChange={(e) => setSelectedCategoryId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 min-h-[40px]"
              >
                <option value="ALL">All Categories</option>
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                Date From
              </label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 min-h-[40px]"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                Date To
              </label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 min-h-[40px]"
              />
            </div>
          </GlassCard>
        )}

        {/* Ledger Rows */}
        {loading && transactions.length === 0 ? (
          <GlassCard className="p-10 text-center">
            <div className="w-7 h-7 border-2 border-slate-900 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-xs text-slate-500 font-medium">Loading ledger...</p>
          </GlassCard>
        ) : transactions.length === 0 ? (
          <GlassCard className="py-16 text-center space-y-3">
            <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center mx-auto">
              <ArrowLeftRight className="w-6 h-6 text-slate-400" />
            </div>
            <h3 className="text-sm font-bold text-[#0B1220]">No Matching Entries</h3>
            <p className="text-xs text-slate-500 max-w-xs mx-auto">
              Try clearing your filters or record a new transaction.
            </p>
            {hasActiveFilters && (
              <button type="button" onClick={resetAllFilters} className="btn-secondary text-xs">
                Reset Filters
              </button>
            )}
          </GlassCard>
        ) : isDateSorted ? (
          <div className="space-y-4">
            {groups.map((group) => (
              <div key={group.label}>
                <div className="py-1.5 px-1">
                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    {group.label}
                  </span>
                </div>
                <GlassCard className="overflow-hidden divide-y divide-slate-100">
                  {group.items.map((tx) => (
                    <LedgerRow
                      key={tx.id}
                      tx={tx}
                      isDateSorted={true}
                      onSelect={setSelectedTx}
                    />
                  ))}
                </GlassCard>
              </div>
            ))}
          </div>
        ) : (
          <GlassCard className="overflow-hidden divide-y divide-slate-100">
            {transactions.map((tx) => (
              <LedgerRow
                key={tx.id}
                tx={tx}
                isDateSorted={false}
                onSelect={setSelectedTx}
              />
            ))}
          </GlassCard>
        )}

        {/* Server-Side Pagination Controls */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-2">
            <p className="text-xs text-slate-500 font-medium">
              Page <span className="font-bold text-[#0B1220]">{page}</span> of{' '}
              <span className="font-bold text-[#0B1220]">{totalPages}</span> ({totalCount} total)
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="btn-secondary !min-h-[38px] !py-1.5 !px-3 text-xs disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="btn-secondary !min-h-[38px] !py-1.5 !px-3 text-xs disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      <TransactionDetailModal
        transaction={selectedTx}
        onClose={() => setSelectedTx(null)}
        onUpdate={() => {
          void fetchTransactions(page);
          void refreshAll(true);
        }}
      />

      <AddTransactionModal
        isOpen={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        onSuccess={() => void fetchTransactions(1)}
      />
    </div>
  );
}

export default function TransactionsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs text-slate-400">Loading ledger...</div>}>
      <TransactionsContent />
    </Suspense>
  );
}
