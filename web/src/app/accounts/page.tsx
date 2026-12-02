'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Header } from '@/components/layout/Header';
import { GlassCard } from '@/components/ui/GlassCard';
import { AddAccountModal } from '@/components/dashboard/AddAccountModal';
import { AddTransactionModal, EntryMode } from '@/components/dashboard/AddTransactionModal';
import { useFinanceStore } from '@/components/finance/FinanceStoreProvider';
import { useToast } from '@/components/ui/Toast';
import type { Account } from '@/lib/types';
import {
  Plus,
  Trash2,
  ArrowRight,
  AlertTriangle,
  CreditCard,
  TrendingUp,
  TrendingDown,
  Wallet,
  Landmark,
  Pencil,
  ArrowLeftRight,
} from 'lucide-react';

const formatInr = (val: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Math.round(val));

export default function AccountsPage() {
  const { accounts, ledgers, report, loading, isSyncing, refreshAll, deleteAccount } =
    useFinanceStore();
  const toast = useToast();

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [entryModalMode, setEntryModalMode] = useState<EntryMode | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleDeleteAccount = async (id: string) => {
    setIsDeleting(true);
    try {
      const res = await deleteAccount(id);
      if (!res.ok) throw new Error(res.error || 'Failed to delete account');
      toast.success('Account removed');
      setConfirmDeleteId(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error deleting account');
    } finally {
      setIsDeleting(false);
    }
  };

  const { total_assets, total_liabilities, net_worth } = report.summary;

  return (
    <div className="flex flex-col min-h-screen">
      <Header
        title="Accounts & Balance Sheet"
        subtitle={`${accounts.length} linked account${accounts.length === 1 ? '' : 's'}`}
        onRefresh={() => void refreshAll(true)}
        isRefreshing={isSyncing || loading}
      />

      <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-6xl mx-auto w-full">
        {/* Balance Sheet Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <GlassCard className="p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Total Assets
              </span>
              <TrendingUp className="w-4 h-4 text-emerald-600" />
            </div>
            <p className="text-2xl font-extrabold font-mono tabular-nums text-emerald-700">
              {formatInr(total_assets)}
            </p>
            <p className="text-[11px] text-slate-500 mt-1">Savings, Current &amp; Wallets</p>
          </GlassCard>

          <GlassCard className="p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Total Liabilities
              </span>
              <TrendingDown className="w-4 h-4 text-rose-600" />
            </div>
            <p className="text-2xl font-extrabold font-mono tabular-nums text-rose-600">
              {formatInr(total_liabilities)}
            </p>
            <p className="text-[11px] text-slate-500 mt-1">Credit Card Dues &amp; Overdrafts</p>
          </GlassCard>

          <GlassCard className="p-5 bg-[#0F172A] text-white border-[#0F172A]">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Net Worth
              </span>
              <Wallet className="w-4 h-4 text-emerald-400" />
            </div>
            <p className="text-2xl font-extrabold font-mono tabular-nums">
              {formatInr(net_worth)}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">Assets − Liabilities</p>
          </GlassCard>
        </div>

        {/* Action Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">
            Account-Wise Reconciliation
          </h2>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setEntryModalMode('TRANSFER')}
              className="btn-secondary !min-h-[38px] !py-1.5 !px-3 text-xs"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-600" />
              <span>Internal Transfer</span>
            </button>
            <button
              type="button"
              onClick={() => setEntryModalMode('CC_BILL_PAYMENT')}
              className="btn-secondary !min-h-[38px] !py-1.5 !px-3 text-xs"
            >
              <CreditCard className="w-3.5 h-3.5 text-amber-600" />
              <span>Pay CC Bill</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingAccount(null);
                setIsAddModalOpen(true);
              }}
              className="btn-primary !min-h-[38px] !py-1.5 !px-3.5 text-xs"
            >
              <Plus className="w-4 h-4 text-emerald-400" />
              <span>Add Account</span>
            </button>
          </div>
        </div>

        {/* Account Cards */}
        {!loading && accounts.length === 0 ? (
          <GlassCard className="py-16 text-center space-y-4">
            <div className="w-12 h-12 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
              <Landmark className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#0B1220]">No Accounts Linked</h3>
              <p className="text-xs text-slate-500 max-w-xs mx-auto mt-1">
                Link your bank accounts or credit cards to reconcile opening and closing balances.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAddModalOpen(true)}
              className="btn-primary text-xs"
            >
              Add First Account
            </button>
          </GlassCard>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {accounts.map((acc) => {
              const ledger = ledgers.find((l) => l.account_id === acc.id);
              const isCard = acc.account_type === 'CREDIT_CARD';
              const closing = ledger?.closing_balance ?? Number(acc.current_balance);
              const opening = ledger?.opening_balance ?? Number(acc.opening_balance ?? acc.initial_balance ?? 0);
              const inflows = ledger?.total_inflows ?? 0;
              const outflows = ledger?.total_outflows ?? 0;
              const util = ledger?.utilization_pct ?? 0;

              return (
                <GlassCard key={acc.id} className="p-5 flex flex-col justify-between space-y-4">
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-slate-100 text-[#0B1220] flex items-center justify-center shrink-0">
                          {isCard ? (
                            <CreditCard className="w-5 h-5" />
                          ) : (
                            <Landmark className="w-5 h-5" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-[#0B1220] truncate">
                            {acc.account_name || acc.bank_name}
                          </h3>
                          <p className="text-[11px] text-slate-500 font-mono">
                            {acc.bank_name} • {acc.account_number_mask}
                          </p>
                        </div>
                      </div>
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 shrink-0">
                        {acc.account_type.replace('_', ' ')}
                      </span>
                    </div>

                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          {isCard ? 'Outstanding Due' : 'Closing Balance'}
                        </span>
                        <span className="text-[10px] font-semibold text-slate-500">
                          {ledger?.balance_source === 'BANK_REPORTED'
                            ? 'Bank Verified'
                            : 'Ledger Calculated'}
                        </span>
                      </div>
                      <p
                        className={`text-2xl font-extrabold font-mono tabular-nums mt-1 ${
                          isCard && closing > 0
                            ? 'text-rose-600'
                            : closing < 0
                            ? 'text-rose-600'
                            : 'text-[#0B1220]'
                        }`}
                      >
                        {formatInr(closing)}
                      </p>

                      {isCard && ledger?.credit_limit && (
                        <div className="mt-2.5 space-y-1">
                          <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                            <span>Utilized: {util}%</span>
                            <span>Avail: {formatInr(ledger.available_credit ?? 0)}</span>
                          </div>
                          <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                util > 75 ? 'bg-rose-500' : util > 40 ? 'bg-amber-500' : 'bg-emerald-600'
                              }`}
                              style={{ width: `${Math.min(100, util)}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px]">
                      <div className="p-2 rounded-lg bg-slate-50">
                        <p className="text-[10px] text-slate-400 font-medium">Opening</p>
                        <p className="font-mono tabular-nums font-bold text-slate-700 mt-0.5">
                          {formatInr(opening)}
                        </p>
                      </div>
                      <div className="p-2 rounded-lg bg-emerald-50/70">
                        <p className="text-[10px] text-emerald-700 font-medium">Credits</p>
                        <p className="font-mono tabular-nums font-bold text-emerald-700 mt-0.5">
                          +{formatInr(inflows)}
                        </p>
                      </div>
                      <div className="p-2 rounded-lg bg-rose-50/70">
                        <p className="text-[10px] text-rose-700 font-medium">Debits</p>
                        <p className="font-mono tabular-nums font-bold text-rose-700 mt-0.5">
                          -{formatInr(outflows)}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                    <Link
                      href={`/transactions?account=${acc.id}`}
                      className="flex-1 flex items-center justify-center gap-1.5 h-9 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-[#0B1220] text-xs font-semibold transition-colors"
                    >
                      <span>Ledger</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccount(acc);
                        setIsAddModalOpen(true);
                      }}
                      className="w-9 h-9 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 flex items-center justify-center transition-colors"
                      title="Edit account & opening balance"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(acc.id)}
                      className="w-9 h-9 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 flex items-center justify-center transition-colors"
                      title="Delete account"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </GlassCard>
              );
            })}
          </div>
        )}
      </div>

      {confirmDeleteId && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/50 backdrop-blur-sm p-3 sm:p-6 flex items-center justify-center min-h-screen animate-fade-in">
          <div className="fixed inset-0 -z-10" onClick={() => setConfirmDeleteId(null)} />
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 my-auto w-full max-w-sm p-6 space-y-4 animate-slide-up">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-rose-100 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5 text-rose-600" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-[#0B1220]">Delete Account?</h3>
                <p className="text-xs text-slate-500">Linked transactions will also be removed.</p>
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleDeleteAccount(confirmDeleteId)}
                disabled={isDeleting}
                className="flex-1 h-10 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 disabled:opacity-60"
              >
                {isDeleting ? 'Deleting...' : 'Delete'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="px-4 h-10 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <AddAccountModal
        isOpen={isAddModalOpen}
        editAccount={editingAccount}
        onClose={() => {
          setIsAddModalOpen(false);
          setEditingAccount(null);
        }}
      />

      <AddTransactionModal
        isOpen={entryModalMode !== null}
        initialMode={entryModalMode || 'TRANSFER'}
        onClose={() => setEntryModalMode(null)}
      />
    </div>
  );
}
