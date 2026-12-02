import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/supabase/server';
import {
  isSupabaseConfigured,
  isUndefinedColumnError,
  isMissingTableError,
  SCHEMA_MIGRATION_MESSAGE,
  getErrorMessage,
} from '@/lib/supabase';
import { computeFinancialReport } from '@/lib/financeEngine';
import type {
  Account,
  AccountBalanceAdjustment,
  AccountBalanceSnapshot,
  StatsPeriodKey,
  Transaction,
} from '@/lib/types';

const VALID_PERIODS: ReadonlySet<StatsPeriodKey> = new Set([
  'TODAY',
  'YESTERDAY',
  'THIS_WEEK',
  'THIS_MONTH',
  'PREVIOUS_MONTH',
  'FINANCIAL_YEAR',
  'ALL_TIME',
  'CUSTOM',
]);

function normalizePeriod(raw: string | null): StatsPeriodKey {
  if (!raw) return 'THIS_MONTH';
  const upper = raw.toUpperCase();
  if (upper === 'TODAY') return 'TODAY';
  if (upper === 'YESTERDAY') return 'YESTERDAY';
  if (upper === 'WEEK' || upper === 'THIS_WEEK') return 'THIS_WEEK';
  if (upper === 'MONTH' || upper === 'THIS_MONTH') return 'THIS_MONTH';
  if (upper === 'PREV_MONTH' || upper === 'PREVIOUS_MONTH') return 'PREVIOUS_MONTH';
  if (upper === 'FY' || upper === 'FINANCIAL_YEAR') return 'FINANCIAL_YEAR';
  if (upper === 'ALL' || upper === 'ALL_TIME') return 'ALL_TIME';
  if (upper === 'CUSTOM') return 'CUSTOM';
  return VALID_PERIODS.has(upper as StatsPeriodKey) ? (upper as StatsPeriodKey) : 'THIS_MONTH';
}

export async function GET(req: NextRequest) {
  if (!isSupabaseConfigured) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 503 });
  }

  const auth = await getAuthenticatedUser();
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const period = normalizePeriod(searchParams.get('period'));
  const customFrom = searchParams.get('from') || undefined;
  const customTo = searchParams.get('to') || undefined;

  try {
    const [accRes, txRes, snapRes, adjRes] = await Promise.all([
      auth.supabase
        .from('accounts')
        .select('*')
        .eq('user_id', auth.user.id),
      auth.supabase
        .from('transactions')
        .select('*, categories(id, name, color, icon)')
        .eq('user_id', auth.user.id)
        .order('transaction_date', { ascending: true }),
      auth.supabase
        .from('account_balance_snapshots')
        .select('*')
        .eq('user_id', auth.user.id)
        .order('snapshot_at', { ascending: false }),
      auth.supabase
        .from('account_balance_adjustments')
        .select('*')
        .eq('user_id', auth.user.id),
    ]);

    if (accRes.error) {
      if (isUndefinedColumnError(accRes.error)) {
        const empty = computeFinancialReport({ accounts: [], transactions: [], period, source: 'schema_migration_required' });
        return NextResponse.json({
          ...empty,
          schema_migration_required: true,
          message: SCHEMA_MIGRATION_MESSAGE,
        });
      }
      throw accRes.error;
    }

    if (txRes.error) {
      if (isUndefinedColumnError(txRes.error)) {
        const empty = computeFinancialReport({ accounts: [], transactions: [], period, source: 'schema_migration_required' });
        return NextResponse.json({
          ...empty,
          schema_migration_required: true,
          message: SCHEMA_MIGRATION_MESSAGE,
        });
      }
      throw txRes.error;
    }

    const accounts = (accRes.data || []) as Account[];
    const transactions = (txRes.data || []) as Transaction[];
    const snapshots =
      snapRes.error && isMissingTableError(snapRes.error)
        ? []
        : ((snapRes.data || []) as AccountBalanceSnapshot[]);
    const adjustments =
      adjRes.error && isMissingTableError(adjRes.error)
        ? []
        : ((adjRes.data || []) as AccountBalanceAdjustment[]);

    const report = computeFinancialReport({
      accounts,
      transactions,
      snapshots,
      adjustments,
      period,
      customFrom,
      customTo,
      source: 'supabase',
    });

    return NextResponse.json(report, {
      headers: {
        'Cache-Control': 'private, no-cache, must-revalidate',
      },
    });
  } catch (err: unknown) {
    console.error('Stats query error:', err);
    const empty = computeFinancialReport({
      accounts: [],
      transactions: [],
      period,
      source: 'supabase_error',
    });
    return NextResponse.json(
      { ...empty, error: getErrorMessage(err) },
      { status: 500 }
    );
  }
}
