import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/supabase/server';
import {
  isSupabaseConfigured,
  isUndefinedColumnError,
  isMissingTableError,
  SCHEMA_MIGRATION_MESSAGE,
  getErrorMessage,
} from '@/lib/supabase';
import { reconcileAccountLedger, round2 } from '@/lib/financeEngine';
import { syncAccountBalanceFromLedger } from '@/lib/serverLedger';
import type {
  Account,
  AccountBalanceAdjustment,
  AccountBalanceSnapshot,
  Transaction,
} from '@/lib/types';

export async function GET() {
  if (!isSupabaseConfigured) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 503 });
  }

  const auth = await getAuthenticatedUser();
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const [accRes, txRes, snapRes, adjRes] = await Promise.all([
      auth.supabase
        .from('accounts')
        .select('*')
        .eq('user_id', auth.user.id)
        .order('current_balance', { ascending: false }),
      auth.supabase
        .from('transactions')
        .select('id, account_id, amount, direction, transaction_type, transaction_status, duplicate_status, is_self_transfer, is_refund, parsed_available_balance, transaction_date')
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
        return NextResponse.json({
          accounts: [],
          ledgers: [],
          source: 'schema_migration_required',
          schema_migration_required: true,
          message: SCHEMA_MIGRATION_MESSAGE,
        });
      }
      throw accRes.error;
    }

    const accounts = (accRes.data || []) as Account[];
    const txns = (txRes.error ? [] : txRes.data || []) as Transaction[];
    const snapshots =
      snapRes.error && isMissingTableError(snapRes.error)
        ? []
        : ((snapRes.data || []) as AccountBalanceSnapshot[]);
    const adjustments =
      adjRes.error && isMissingTableError(adjRes.error)
        ? []
        : ((adjRes.data || []) as AccountBalanceAdjustment[]);

    const ledgers = accounts.map((acc) =>
      reconcileAccountLedger(acc, txns, snapshots, adjustments)
    );

    const enrichedAccounts = accounts.map((acc) => {
      const ledger = ledgers.find((l) => l.account_id === acc.id);
      return ledger
        ? {
            ...acc,
            current_balance: ledger.closing_balance,
            reconciliation_status: ledger.reconciliation_status,
            balance_source: ledger.balance_source,
          }
        : acc;
    });

    return NextResponse.json({
      accounts: enrichedAccounts,
      ledgers,
      source: 'supabase',
    });
  } catch (err: unknown) {
    console.error('Accounts query error:', err);
    return NextResponse.json(
      { accounts: [], ledgers: [], source: 'supabase_error', error: getErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!isSupabaseConfigured) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 503 });
  }

  const auth = await getAuthenticatedUser();
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const {
      bank_name,
      account_name,
      account_number_mask,
      account_type,
      initial_balance,
      opening_balance,
      credit_limit,
    } = body;

    if (!bank_name || !account_number_mask) {
      return NextResponse.json(
        { error: 'Bank name and account number mask are required' },
        { status: 400 }
      );
    }

    const initBal = round2(parseFloat(opening_balance ?? initial_balance ?? '0') || 0);
    const rawMask = String(account_number_mask).trim().toUpperCase();
    const cleanMask = rawMask.startsWith('XX') ? rawMask : `XX${rawMask}`;
    const cleanBank = String(bank_name).trim();
    const accType = account_type || 'SAVINGS';
    const parsedLimit =
      credit_limit !== undefined && credit_limit !== null && credit_limit !== ''
        ? round2(parseFloat(credit_limit) || 0)
        : null;

    const payload: Record<string, unknown> = {
      user_id: auth.user.id,
      bank_name: cleanBank,
      account_number_mask: cleanMask,
      account_type: accType,
      initial_balance: initBal,
      opening_balance: initBal,
      current_balance: initBal,
      balance_source: 'CALCULATED',
      updated_at: new Date().toISOString(),
    };
    if (account_name !== undefined) payload.account_name = String(account_name).trim() || null;
    if (parsedLimit !== null && parsedLimit > 0) payload.credit_limit = parsedLimit;

    const { data, error } = await auth.supabase
      .from('accounts')
      .upsert(payload, { onConflict: 'user_id,bank_name,account_number_mask' })
      .select()
      .single();

    if (error) {
      if (isUndefinedColumnError(error)) {
        // Retry without newer optional columns
        const { data: fallbackData, error: fbErr } = await auth.supabase
          .from('accounts')
          .upsert(
            {
              user_id: auth.user.id,
              bank_name: cleanBank,
              account_number_mask: cleanMask,
              account_type: accType,
              initial_balance: initBal,
              current_balance: initBal,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'user_id,bank_name,account_number_mask' }
          )
          .select()
          .single();
        if (fbErr) throw fbErr;
        return NextResponse.json({ success: true, account: fallbackData });
      }
      throw error;
    }

    const reconciled = await syncAccountBalanceFromLedger(auth.supabase, auth.user.id, data.id);
    return NextResponse.json({ success: true, account: reconciled || data });
  } catch (err: unknown) {
    console.error('Account creation error:', err);
    return NextResponse.json({ error: getErrorMessage(err) }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  if (!isSupabaseConfigured) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 503 });
  }

  const auth = await getAuthenticatedUser();
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const {
      id,
      current_balance,
      opening_balance,
      bank_name,
      account_name,
      account_number_mask,
      account_type,
      credit_limit,
    } = body;

    if (!id) {
      return NextResponse.json({ error: 'Missing account id' }, { status: 400 });
    }

    const updates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (opening_balance !== undefined) {
      const ob = round2(parseFloat(opening_balance) || 0);
      updates.opening_balance = ob;
      updates.initial_balance = ob;
    }
    if (current_balance !== undefined) {
      updates.current_balance = round2(parseFloat(current_balance) || 0);
    }
    if (bank_name !== undefined) updates.bank_name = String(bank_name).trim();
    if (account_name !== undefined) updates.account_name = String(account_name).trim() || null;
    if (account_number_mask !== undefined) {
      const rawMask = String(account_number_mask).trim().toUpperCase();
      updates.account_number_mask = rawMask.startsWith('XX') ? rawMask : `XX${rawMask}`;
    }
    if (account_type !== undefined) updates.account_type = account_type;
    if (credit_limit !== undefined) {
      updates.credit_limit = credit_limit === null || credit_limit === '' ? null : round2(parseFloat(credit_limit) || 0);
    }

    const { data, error } = await auth.supabase
      .from('accounts')
      .update(updates)
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .select()
      .single();

    if (error) {
      if (isUndefinedColumnError(error)) {
        return NextResponse.json(
          { error: SCHEMA_MIGRATION_MESSAGE, schema_migration_required: true },
          { status: 503 }
        );
      }
      throw error;
    }

    const finalAccount =
      opening_balance !== undefined
        ? await syncAccountBalanceFromLedger(auth.supabase, auth.user.id, id)
        : data;

    return NextResponse.json({ success: true, account: finalAccount || data });
  } catch (err: unknown) {
    console.error('Account update error:', err);
    return NextResponse.json({ error: getErrorMessage(err) }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isSupabaseConfigured) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 503 });
  }

  const auth = await getAuthenticatedUser();
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');

  if (!id) {
    return NextResponse.json({ error: 'Missing account id' }, { status: 400 });
  }

  try {
    const { error } = await auth.supabase
      .from('accounts')
      .delete()
      .eq('id', id)
      .eq('user_id', auth.user.id);

    if (error) {
      if (isUndefinedColumnError(error)) {
        return NextResponse.json(
          { error: SCHEMA_MIGRATION_MESSAGE, schema_migration_required: true },
          { status: 503 }
        );
      }
      throw error;
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('Account delete error:', err);
    return NextResponse.json({ error: getErrorMessage(err) }, { status: 500 });
  }
}
