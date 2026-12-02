'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  ArrowUpRight,
  ArrowDownLeft,
  ArrowLeftRight,
  CreditCard,
  CheckCircle2,
  StickyNote,
} from 'lucide-react';
import { useFinanceStore } from '@/components/finance/FinanceStoreProvider';
import { useToast } from '@/components/ui/Toast';

export type EntryMode = 'EXPENSE' | 'INCOME' | 'TRANSFER' | 'CC_BILL_PAYMENT';

interface AddTransactionModalProps {
  isOpen: boolean;
  initialMode?: EntryMode;
  onClose: () => void;
  onSuccess?: () => void;
}

const PAYMENT_MODES = [
  { label: 'UPI', value: 'UPI' },
  { label: 'Card', value: 'CARD' },
  { label: 'IMPS', value: 'IMPS' },
  { label: 'NEFT', value: 'NEFT' },
  { label: 'Cash', value: 'CASH' },
];

function getLocalNowInput(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 16);
}

export function AddTransactionModal({
  isOpen,
  initialMode = 'EXPENSE',
  onClose,
  onSuccess,
}: AddTransactionModalProps) {
  const { accounts, categories, createTransaction } = useFinanceStore();
  const toast = useToast();

  const [mode, setMode] = useState<EntryMode>(initialMode);
  const [amount, setAmount] = useState('');
  const [merchant, setMerchant] = useState('');
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [destAccountId, setDestAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [paymentMode, setPaymentMode] = useState('UPI');
  const [notes, setNotes] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [transactionDate, setTransactionDate] = useState(getLocalNowInput);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  const bankAccounts = useMemo(
    () => accounts.filter((a) => a.account_type !== 'CREDIT_CARD'),
    [accounts]
  );
  const creditCards = useMemo(
    () => accounts.filter((a) => a.account_type === 'CREDIT_CARD'),
    [accounts]
  );

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
      setMode(initialMode);
      setIsSuccess(false);
      setTransactionDate(getLocalNowInput());
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (!isOpen) return;
    if (!sourceAccountId && accounts.length > 0) {
      const firstBank = bankAccounts[0]?.id || accounts[0].id;
      setSourceAccountId(firstBank);
    }
    if (mode === 'TRANSFER') {
      const other = accounts.find((a) => a.id !== (sourceAccountId || accounts[0]?.id));
      if (other && (!destAccountId || destAccountId === sourceAccountId)) {
        setDestAccountId(other.id);
      }
    } else if (mode === 'CC_BILL_PAYMENT') {
      if (creditCards.length > 0 && !creditCards.some((c) => c.id === destAccountId)) {
        setDestAccountId(creditCards[0].id);
      }
    }
  }, [isOpen, mode, accounts, bankAccounts, creditCards, sourceAccountId, destAccountId]);

  const matchingCategories = useMemo(() => {
    if (mode === 'TRANSFER') return [];
    const wantIncome = mode === 'INCOME';
    const filtered = categories.filter((c) => Boolean(c.is_income) === wantIncome);
    return filtered.length > 0 ? filtered : categories;
  }, [categories, mode]);

  useEffect(() => {
    if (!isOpen || mode === 'TRANSFER' || mode === 'CC_BILL_PAYMENT') return;
    if (matchingCategories.length > 0 && !matchingCategories.some((c) => c.id === categoryId)) {
      setCategoryId(matchingCategories[0].id);
    }
  }, [isOpen, mode, matchingCategories, categoryId]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = parseFloat(amount);
    if (!numAmount || Number.isNaN(numAmount) || numAmount <= 0) {
      toast.error('Enter a valid positive amount');
      return;
    }

    if (mode === 'TRANSFER') {
      if (!sourceAccountId || !destAccountId) {
        toast.error('Select both source and destination accounts');
        return;
      }
      if (sourceAccountId === destAccountId) {
        toast.error('Source and destination accounts must be different');
        return;
      }
    }

    if (mode === 'CC_BILL_PAYMENT' && !sourceAccountId) {
      toast.error('Select the bank account paying the credit card bill');
      return;
    }

    setIsSubmitting(true);
    try {
      const isoDate = new Date(transactionDate).toISOString();
      let payload: Record<string, unknown>;

      if (mode === 'TRANSFER') {
        payload = {
          amount: numAmount,
          transaction_type: 'TRANSFER',
          direction: 'DEBIT',
          source_account_id: sourceAccountId,
          destination_account_id: destAccountId,
          merchant: merchant.trim() || undefined,
          payment_mode: paymentMode,
          notes: notes.trim() || null,
          transaction_date: isoDate,
        };
      } else if (mode === 'CC_BILL_PAYMENT') {
        payload = {
          amount: numAmount,
          transaction_type: 'CC_BILL_PAYMENT',
          direction: 'DEBIT',
          account_id: sourceAccountId,
          destination_account_id: destAccountId || undefined,
          merchant: merchant.trim() || 'Credit Card Bill Payment',
          payment_mode: paymentMode,
          notes: notes.trim() || null,
          transaction_date: isoDate,
        };
      } else {
        payload = {
          amount: numAmount,
          direction: mode === 'INCOME' ? 'CREDIT' : 'DEBIT',
          transaction_type: mode === 'INCOME' ? 'INCOME' : 'EXPENSE',
          merchant: merchant.trim() || (mode === 'INCOME' ? 'Income Deposit' : 'General Expense'),
          account_id: sourceAccountId || null,
          category_id: categoryId || null,
          payment_mode: paymentMode,
          notes: notes.trim() || null,
          transaction_date: isoDate,
        };
      }

      const res = await createTransaction(payload);
      if (!res.ok) {
        throw new Error(res.error || 'Failed to save entry');
      }

      setIsSuccess(true);
      if (res.queued) {
        toast.info('Offline: saved to retry queue');
      } else if (res.duplicate) {
        toast.info('Duplicate prevented — existing entry preserved');
      } else {
        toast.success(`₹${numAmount.toLocaleString('en-IN')} recorded`);
      }

      setTimeout(() => {
        onSuccess?.();
        onClose();
        setAmount('');
        setMerchant('');
        setNotes('');
        setShowNotes(false);
        setIsSuccess(false);
      }, 500);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error saving entry');
    } finally {
      setIsSubmitting(false);
    }
  };

  const inputCls =
    'w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 text-[#0B1220] font-medium min-h-[44px]';

  const modeMeta: Record<EntryMode, { title: string; accent: string; hint: string }> = {
    EXPENSE: {
      title: 'Record Expense',
      accent: 'text-rose-600',
      hint: 'Counts toward expenses & reduces account balance (or increases CC due).',
    },
    INCOME: {
      title: 'Record Income',
      accent: 'text-emerald-600',
      hint: 'Counts toward income & increases account balance.',
    },
    TRANSFER: {
      title: 'Internal Bank Transfer',
      accent: 'text-indigo-600',
      hint: 'Moves funds between your own accounts. Never counted as income or expense.',
    },
    CC_BILL_PAYMENT: {
      title: 'Credit Card Bill Payment',
      accent: 'text-amber-600',
      hint: 'Settles CC dues. Tracked card purchases are never double-counted.',
    },
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/50 backdrop-blur-sm p-3 sm:p-6 flex items-center justify-center min-h-screen animate-fade-in">
      <div className="fixed inset-0 -z-10" onClick={onClose} aria-hidden="true" />

      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 my-auto w-full max-w-lg p-5 sm:p-6 text-left animate-slide-up">
        {isSuccess ? (
          <div className="py-12 text-center space-y-3 animate-fade-in">
            <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-bold text-[#0B1220]">Ledger Updated</h3>
            <p className="text-xs text-slate-500">
              Balances and dashboard totals synchronized.
            </p>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-bold text-[#0B1220] tracking-tight">
                  {modeMeta[mode].title}
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">{modeMeta[mode].hint}</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors min-h-[40px] min-w-[40px] flex items-center justify-center"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {/* 4-Mode Selector */}
              <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 rounded-xl">
                {(
                  [
                    { id: 'EXPENSE', label: 'Expense', icon: ArrowUpRight },
                    { id: 'INCOME', label: 'Income', icon: ArrowDownLeft },
                    { id: 'TRANSFER', label: 'Transfer', icon: ArrowLeftRight },
                    { id: 'CC_BILL_PAYMENT', label: 'CC Bill', icon: CreditCard },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = mode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setMode(item.id)}
                      className={`flex items-center justify-center gap-1 py-2 px-1.5 rounded-lg text-[11px] font-bold transition-all min-h-[38px] ${
                        active
                          ? 'bg-white text-[#0B1220] shadow-sm'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Amount Input */}
              <div className="relative">
                <span
                  className={`absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-bold ${modeMeta[mode].accent}`}
                >
                  ₹
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full pl-10 pr-4 py-3.5 text-3xl font-mono font-bold tabular-nums rounded-xl bg-slate-50 border border-slate-200 outline-none focus:bg-white focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 text-[#0B1220]"
                  autoFocus
                />
              </div>

              {/* Account Selectors based on Mode */}
              {mode === 'TRANSFER' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                      From Account
                    </label>
                    <select
                      value={sourceAccountId}
                      onChange={(e) => setSourceAccountId(e.target.value)}
                      className={inputCls}
                      required
                    >
                      <option value="">Select Source</option>
                      {accounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.bank_name} ({acc.account_number_mask})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                      To Account
                    </label>
                    <select
                      value={destAccountId}
                      onChange={(e) => setDestAccountId(e.target.value)}
                      className={inputCls}
                      required
                    >
                      <option value="">Select Destination</option>
                      {accounts
                        .filter((a) => a.id !== sourceAccountId)
                        .map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.bank_name} ({acc.account_number_mask})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              ) : mode === 'CC_BILL_PAYMENT' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Pay From Bank
                    </label>
                    <select
                      value={sourceAccountId}
                      onChange={(e) => setSourceAccountId(e.target.value)}
                      className={inputCls}
                      required
                    >
                      <option value="">Select Bank Account</option>
                      {bankAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.bank_name} ({acc.account_number_mask})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Credit Card
                    </label>
                    <select
                      value={destAccountId}
                      onChange={(e) => setDestAccountId(e.target.value)}
                      className={inputCls}
                    >
                      <option value="">External / Unlinked Card</option>
                      {creditCards.map((card) => (
                        <option key={card.id} value={card.id}>
                          {card.bank_name} ({card.account_number_mask})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Category
                    </label>
                    <select
                      value={categoryId}
                      onChange={(e) => setCategoryId(e.target.value)}
                      className={inputCls}
                    >
                      <option value="">Uncategorized</option>
                      {matchingCategories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Account
                    </label>
                    <select
                      value={sourceAccountId}
                      onChange={(e) => setSourceAccountId(e.target.value)}
                      className={inputCls}
                    >
                      <option value="">Unassigned</option>
                      {accounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.bank_name} ({acc.account_number_mask})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* Merchant / Description */}
              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                  {mode === 'TRANSFER'
                    ? 'Transfer Label (Optional)'
                    : mode === 'CC_BILL_PAYMENT'
                    ? 'Card / Bill Description'
                    : mode === 'INCOME'
                    ? 'Source / Payer'
                    : 'Merchant / Description'}
                </label>
                <input
                  type="text"
                  required={mode === 'EXPENSE' || mode === 'INCOME'}
                  placeholder={
                    mode === 'TRANSFER'
                      ? 'e.g. Monthly savings transfer'
                      : mode === 'CC_BILL_PAYMENT'
                      ? 'e.g. HDFC Millennia Card Bill'
                      : mode === 'INCOME'
                      ? 'e.g. Salary, Freelance, Dividend'
                      : 'e.g. Swiggy, Amazon, Uber'
                  }
                  value={merchant}
                  onChange={(e) => setMerchant(e.target.value)}
                  className={inputCls}
                />
              </div>

              {/* Payment Mode & Date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Mode
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {PAYMENT_MODES.map((m) => (
                      <button
                        type="button"
                        key={m.value}
                        onClick={() => setPaymentMode(m.value)}
                        className={`px-2.5 py-2 rounded-lg text-[11px] font-semibold transition-colors ${
                          paymentMode === m.value
                            ? 'bg-[#0F172A] text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Date &amp; Time
                  </label>
                  <input
                    type="datetime-local"
                    value={transactionDate}
                    onChange={(e) => setTransactionDate(e.target.value)}
                    className={inputCls}
                  />
                </div>
              </div>

              {!showNotes ? (
                <button
                  type="button"
                  onClick={() => setShowNotes(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-[#0B1220]"
                >
                  <StickyNote className="w-3.5 h-3.5" />
                  <span>+ Add note</span>
                </button>
              ) : (
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Notes
                  </label>
                  <input
                    type="text"
                    placeholder="Optional memo..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className={inputCls}
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full h-12 rounded-xl text-sm font-semibold bg-[#0F172A] text-white hover:bg-slate-800 active:scale-[0.99] transition-all disabled:opacity-50"
              >
                {isSubmitting ? 'Recording...' : modeMeta[mode].title}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
