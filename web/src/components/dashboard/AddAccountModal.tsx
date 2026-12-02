'use client';

import React, { useState, useEffect } from 'react';
import { X, Landmark, CheckCircle2 } from 'lucide-react';
import { useToast } from '@/components/ui/Toast';
import { useFinanceStore } from '@/components/finance/FinanceStoreProvider';
import { Account, AccountType } from '@/lib/types';

interface AddAccountModalProps {
  isOpen: boolean;
  editAccount?: Account | null;
  onClose: () => void;
  onSuccess?: () => void;
}

const POPULAR_BANKS = ['HDFC Bank', 'Kotak Bank', 'ICICI Bank', 'SBI', 'Axis Bank'];

const ACCOUNT_TYPES: { label: string; value: AccountType }[] = [
  { label: 'Savings', value: 'SAVINGS' },
  { label: 'Current', value: 'CURRENT' },
  { label: 'Credit Card', value: 'CREDIT_CARD' },
  { label: 'Wallet', value: 'WALLET' },
];

export function AddAccountModal({
  isOpen,
  editAccount = null,
  onClose,
  onSuccess,
}: AddAccountModalProps) {
  const { createAccount, updateAccount } = useFinanceStore();
  const [bankName, setBankName] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountMask, setAccountMask] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('SAVINGS');
  const [openingBalance, setOpeningBalance] = useState('');
  const [creditLimit, setCreditLimit] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
      setIsSuccess(false);
      if (editAccount) {
        setBankName(editAccount.bank_name || '');
        setAccountName(editAccount.account_name || '');
        setAccountMask(editAccount.account_number_mask.replace(/[^0-9]/g, '').slice(-4));
        setAccountType(editAccount.account_type);
        setOpeningBalance(String(editAccount.opening_balance ?? editAccount.initial_balance ?? 0));
        setCreditLimit(editAccount.credit_limit ? String(editAccount.credit_limit) : '');
      } else {
        setBankName('');
        setAccountName('');
        setAccountMask('');
        setAccountType('SAVINGS');
        setOpeningBalance('');
        setCreditLimit('');
      }
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen, editAccount]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bankName.trim()) {
      toast.error('Please enter bank name');
      return;
    }
    const digits = accountMask.replace(/[^0-9]/g, '').slice(-4);
    if (digits.length < 3) {
      toast.error('Enter the last 3-4 digits');
      return;
    }

    setIsSubmitting(true);
    try {
      const cleanMask = `XX${digits}`;
      const ob = parseFloat(openingBalance) || 0;
      const limit = creditLimit ? parseFloat(creditLimit) || null : null;

      const res = editAccount
        ? await updateAccount({
            id: editAccount.id,
            bank_name: bankName.trim(),
            account_name: accountName.trim() || null,
            account_number_mask: cleanMask,
            account_type: accountType,
            opening_balance: ob,
            credit_limit: accountType === 'CREDIT_CARD' ? limit : null,
          })
        : await createAccount({
            bank_name: bankName.trim(),
            account_name: accountName.trim() || null,
            account_number_mask: cleanMask,
            account_type: accountType,
            opening_balance: ob,
            initial_balance: ob,
            credit_limit: accountType === 'CREDIT_CARD' ? limit : null,
          });

      if (!res.ok) {
        throw new Error(res.error || 'Failed to save account');
      }

      setIsSuccess(true);
      toast.success(
        editAccount
          ? `${bankName.trim()} (${cleanMask}) updated`
          : `${bankName.trim()} (${cleanMask}) linked`
      );
      setTimeout(() => {
        onSuccess?.();
        onClose();
        setIsSuccess(false);
      }, 450);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error saving account');
    } finally {
      setIsSubmitting(false);
    }
  };

  const inputCls =
    'w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 text-[#0B1220] font-medium min-h-[44px]';

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/50 backdrop-blur-sm p-3 sm:p-6 flex items-center justify-center min-h-screen animate-fade-in">
      <div className="fixed inset-0 -z-10" onClick={onClose} aria-hidden="true" />

      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 my-auto w-full max-w-md p-6 text-left animate-slide-up">
        {isSuccess ? (
          <div className="py-12 text-center space-y-3 animate-fade-in">
            <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-bold text-[#0B1220]">
              {editAccount ? 'Account Updated' : 'Account Linked'}
            </h3>
            <p className="text-xs text-slate-500">Ledger balance reconciled cleanly.</p>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-[#0B1220] flex items-center justify-center">
                  <Landmark className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-[#0B1220] tracking-tight">
                    {editAccount ? 'Edit Account & Opening Balance' : 'Add Account'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Link a bank account, credit card, or wallet
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 min-h-[40px] min-w-[40px] flex items-center justify-center"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                  Bank / Institution
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. HDFC Bank, Kotak Bank"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  className={inputCls}
                  autoFocus
                />
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {POPULAR_BANKS.map((bank) => (
                    <button
                      type="button"
                      key={bank}
                      onClick={() => setBankName(bank)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                        bankName === bank
                          ? 'bg-[#0F172A] text-white border-[#0F172A]'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      {bank}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                  Account Type
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {ACCOUNT_TYPES.map((t) => (
                    <button
                      type="button"
                      key={t.value}
                      onClick={() => setAccountType(t.value)}
                      className={`py-2 px-2 rounded-xl text-xs font-semibold border transition-all min-h-[40px] ${
                        accountType === t.value
                          ? 'bg-[#0F172A] text-white border-[#0F172A]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Last 4 Digits
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    placeholder="4821"
                    value={accountMask}
                    onChange={(e) =>
                      setAccountMask(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))
                    }
                    maxLength={4}
                    className={`${inputCls} font-mono tracking-widest`}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    Nickname (Opt.)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Salary A/c"
                    value={accountName}
                    onChange={(e) => setAccountName(e.target.value)}
                    className={inputCls}
                  />
                </div>
              </div>

              <div className={accountType === 'CREDIT_CARD' ? 'grid grid-cols-2 gap-3' : ''}>
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                    {accountType === 'CREDIT_CARD' ? 'Opening Due (₹)' : 'Opening Balance (₹)'}
                  </label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                      ₹
                    </span>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="0.00"
                      value={openingBalance}
                      onChange={(e) => setOpeningBalance(e.target.value)}
                      className={`${inputCls} pl-8 font-mono font-bold tabular-nums`}
                    />
                  </div>
                </div>

                {accountType === 'CREDIT_CARD' && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                      Credit Limit (₹)
                    </label>
                    <div className="relative">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                        ₹
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="100000"
                        value={creditLimit}
                        onChange={(e) => setCreditLimit(e.target.value)}
                        className={`${inputCls} pl-8 font-mono font-bold tabular-nums`}
                      />
                    </div>
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full h-12 rounded-xl text-sm font-semibold bg-[#0F172A] text-white hover:bg-slate-800 active:scale-[0.99] transition-all disabled:opacity-50"
              >
                {isSubmitting
                  ? 'Saving...'
                  : editAccount
                  ? 'Save Account Changes'
                  : 'Link Account'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
