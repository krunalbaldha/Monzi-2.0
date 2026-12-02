import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { getAuthenticatedUser } from '@/lib/supabase/server';
import {
  isSupabaseConfigured,
  isUndefinedColumnError,
  SCHEMA_MIGRATION_MESSAGE,
  getErrorMessage,
} from '@/lib/supabase';
import { round2 } from '@/lib/financeEngine';
import {
  detectAndLinkTransferPair,
  syncAccountBalanceFromLedger,
} from '@/lib/serverLedger';
import type { Transaction } from '@/lib/types';

export async function GET(req: NextRequest) {
  if (!isSupabaseConfigured) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 503 });
  }

  const auth = await getAuthenticatedUser();
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const type = searchParams.get('type');
  const direction = searchParams.get('direction');
  const accountId = searchParams.get('account_id');
  const categoryId = searchParams.get('category_id');
  const from = searchParams.get('from');
  const to = searchParams.get('to');
  const sort = searchParams.get('sort') || 'date_desc';
  const search = searchParams.get('search');

  const pageParam = searchParams.get('page');
  const pageSizeParam = searchParams.get('pageSize');
  const limitParam = searchParams.get('limit');

  const usePagination = Boolean(pageParam || pageSizeParam);
  const page = Math.max(1, parseInt(pageParam || '1', 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(pageSizeParam || '50', 10) || 50));
  const parsedLimit = limitParam ? parseInt(limitParam, 10) : 200;
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 5000) : 200;

  try {
    let query = auth.supabase
      .from('transactions')
      .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)', {
        count: usePagination ? 'exact' : undefined,
      })
      .eq('user_id', auth.user.id);

    if (type && type !== 'ALL') {
      if (type === 'EXPENSE') {
        query = query.in('transaction_type', ['EXPENSE', 'CC_PURCHASE', 'BANK_CHARGES', 'ATM_WITHDRAWAL']);
      } else {
        query = query.eq('transaction_type', type);
      }
    }
    if (direction && (direction === 'CREDIT' || direction === 'DEBIT')) {
      query = query.eq('direction', direction);
    }
    if (accountId && accountId !== 'ALL') {
      query = query.eq('account_id', accountId);
    }
    if (categoryId && categoryId !== 'ALL') {
      query = query.eq('category_id', categoryId);
    }
    if (from) {
      const fromIso = from.includes('T') ? from : new Date(`${from}T00:00:00+05:30`).toISOString();
      query = query.gte('transaction_date', fromIso);
    }
    if (to) {
      const toIso = to.includes('T') ? to : new Date(`${to}T23:59:59.999+05:30`).toISOString();
      query = query.lte('transaction_date', toIso);
    }
    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      query = query.or(`merchant.ilike.${q},reference_id.ilike.${q},notes.ilike.${q}`);
    }

    if (sort === 'date_asc') {
      query = query.order('transaction_date', { ascending: true });
    } else if (sort === 'amount_desc') {
      query = query.order('amount', { ascending: false });
    } else if (sort === 'amount_asc') {
      query = query.order('amount', { ascending: true });
    } else {
      query = query.order('transaction_date', { ascending: false });
    }

    if (usePagination) {
      const rangeStart = (page - 1) * pageSize;
      const rangeEnd = rangeStart + pageSize - 1;
      query = query.range(rangeStart, rangeEnd);
    } else {
      query = query.limit(limit);
    }

    const { data, error, count } = await query;
    if (error) {
      if (isUndefinedColumnError(error)) {
        return NextResponse.json({
          transactions: [],
          totalCount: 0,
          page,
          pageSize,
          totalPages: 0,
          source: 'schema_migration_required',
          schema_migration_required: true,
          message: SCHEMA_MIGRATION_MESSAGE,
        });
      }
      throw error;
    }

    const totalCount = typeof count === 'number' ? count : (data || []).length;
    const totalPages = usePagination ? Math.max(1, Math.ceil(totalCount / pageSize)) : 1;

    return NextResponse.json({
      transactions: data || [],
      totalCount,
      page,
      pageSize,
      totalPages,
      source: 'supabase',
    });
  } catch (err: unknown) {
    console.error('Transactions query error:', err);
    return NextResponse.json(
      { transactions: [], totalCount: 0, source: 'supabase_error', error: getErrorMessage(err) },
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
      amount,
      direction,
      transaction_type,
      merchant,
      account_id,
      source_account_id,
      destination_account_id,
      category_id,
      payment_mode,
      reference_id,
      notes,
      transaction_date,
      idempotency_key,
      client_tx_id,
    } = body;

    const numAmount = round2(parseFloat(amount));
    if (!numAmount || Number.isNaN(numAmount) || numAmount <= 0) {
      return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });
    }

    const txDate = transaction_date
      ? new Date(transaction_date).toISOString()
      : new Date().toISOString();
    const reqIdempotencyKey = (idempotency_key || client_tx_id || '').trim() || null;

    // 0. Idempotency protection against retries / double-clicks
    if (reqIdempotencyKey) {
      const { data: existingByKey } = await auth.supabase
        .from('transactions')
        .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
        .eq('user_id', auth.user.id)
        .eq('idempotency_key', reqIdempotencyKey)
        .maybeSingle();

      if (existingByKey) {
        return NextResponse.json({
          success: true,
          duplicate: true,
          transaction: existingByKey,
        });
      }
    }

    const resolvedSourceId = source_account_id || account_id || null;
    const requestedType = String(transaction_type || '').toUpperCase();

    // ── CASE A: ATOMIC INTERNAL BANK TRANSFER (Source -> Destination) ──────
    if (requestedType === 'TRANSFER' && resolvedSourceId && destination_account_id) {
      if (resolvedSourceId === destination_account_id) {
        return NextResponse.json(
          { error: 'Source and destination accounts must be different' },
          { status: 400 }
        );
      }

      const { data: ownedAccs } = await auth.supabase
        .from('accounts')
        .select('id, bank_name, account_number_mask, account_type')
        .eq('user_id', auth.user.id)
        .in('id', [resolvedSourceId, destination_account_id]);

      const srcAcc = ownedAccs?.find((a) => a.id === resolvedSourceId);
      const dstAcc = ownedAccs?.find((a) => a.id === destination_account_id);
      if (!srcAcc || !dstAcc) {
        return NextResponse.json({ error: 'Selected accounts not found' }, { status: 404 });
      }

      const ref = reference_id || `TRF_${Date.now()}`;
      const groupId = crypto.randomUUID();
      const baseFp = `${auth.user.id}_${txDate}_${numAmount}_${ref}_${groupId}`;
      const fpDebit = crypto.createHash('sha256').update(`${baseFp}_DEBIT`).digest('hex');
      const fpCredit = crypto.createHash('sha256').update(`${baseFp}_CREDIT`).digest('hex');

      const isBankToCard = dstAcc.account_type === 'CREDIT_CARD';
      const entryType = isBankToCard ? 'CC_BILL_PAYMENT' : 'TRANSFER';
      const transferType = isBankToCard ? 'BANK_TO_CARD' : 'BANK_TO_BANK';
      const mode = payment_mode || 'UPI';

      const debitPayload: Record<string, unknown> = {
        user_id: auth.user.id,
        account_id: srcAcc.id,
        category_id: category_id || null,
        amount: numAmount,
        direction: 'DEBIT',
        transaction_type: entryType,
        merchant:
          merchant?.trim() ||
          (isBankToCard
            ? `CC Bill Pay → ${dstAcc.bank_name}`
            : `Transfer → ${dstAcc.bank_name}`),
        payment_mode: mode,
        reference_id: ref,
        sms_fingerprint: fpDebit,
        is_self_transfer: true,
        is_excluded_from_totals: true,
        transfer_status: 'MATCHED_TRANSFER',
        transfer_group_id: groupId,
        idempotency_key: reqIdempotencyKey ? `${reqIdempotencyKey}:DEBIT` : null,
        transaction_source: 'MANUAL',
        notes: notes || null,
        transaction_date: txDate,
      };

      const creditPayload: Record<string, unknown> = {
        user_id: auth.user.id,
        account_id: dstAcc.id,
        category_id: category_id || null,
        amount: numAmount,
        direction: 'CREDIT',
        transaction_type: entryType,
        merchant:
          merchant?.trim() ||
          (isBankToCard
            ? `Payment from ${srcAcc.bank_name}`
            : `Transfer ← ${srcAcc.bank_name}`),
        payment_mode: mode,
        reference_id: ref,
        sms_fingerprint: fpCredit,
        is_self_transfer: true,
        is_excluded_from_totals: true,
        transfer_status: 'MATCHED_TRANSFER',
        transfer_group_id: groupId,
        idempotency_key: reqIdempotencyKey ? `${reqIdempotencyKey}:CREDIT` : null,
        transaction_source: 'MANUAL',
        notes: notes || null,
        transaction_date: txDate,
      };

      const { data: debitTx, error: dErr } = await auth.supabase
        .from('transactions')
        .insert(debitPayload)
        .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
        .single();
      if (dErr) throw dErr;

      const { data: creditTx, error: cErr } = await auth.supabase
        .from('transactions')
        .insert({ ...creditPayload, linked_transaction_id: debitTx.id })
        .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
        .single();
      if (cErr) throw cErr;

      await auth.supabase
        .from('transactions')
        .update({ linked_transaction_id: creditTx.id })
        .eq('id', debitTx.id)
        .eq('user_id', auth.user.id);

      try {
        await auth.supabase.from('transfers').insert({
          user_id: auth.user.id,
          source_account_id: srcAcc.id,
          destination_account_id: dstAcc.id,
          debit_transaction_id: debitTx.id,
          credit_transaction_id: creditTx.id,
          amount: numAmount,
          transfer_type: transferType,
          status: 'MATCHED_TRANSFER',
          reference_id: ref,
          transfer_date: txDate,
        });
        if (isBankToCard) {
          await auth.supabase.from('credit_card_payments').insert({
            user_id: auth.user.id,
            card_account_id: dstAcc.id,
            source_account_id: srcAcc.id,
            transaction_id: debitTx.id,
            amount: numAmount,
            payment_date: txDate,
          });
        }
      } catch {
        // Optional audit tables on pre-004 schemas
      }

      await Promise.all([
        syncAccountBalanceFromLedger(auth.supabase, auth.user.id, srcAcc.id),
        syncAccountBalanceFromLedger(auth.supabase, auth.user.id, dstAcc.id),
      ]);

      return NextResponse.json({
        success: true,
        transaction: { ...debitTx, linked_transaction_id: creditTx.id },
        linked_transaction: creditTx,
      });
    }

    // ── CASE B: STANDARD / EXTERNAL CC BILL PAYMENT / SINGLE ENTRY ────────
    const txDirection = direction === 'CREDIT' ? 'CREDIT' : 'DEBIT';
    let txType =
      requestedType || (txDirection === 'CREDIT' ? 'INCOME' : 'EXPENSE');

    let targetAccType: string | null = null;
    if (resolvedSourceId) {
      const { data: ownedAcc, error: accCheckErr } = await auth.supabase
        .from('accounts')
        .select('id, account_type, bank_name')
        .eq('id', resolvedSourceId)
        .eq('user_id', auth.user.id)
        .single();

      if (accCheckErr && isUndefinedColumnError(accCheckErr)) {
        return NextResponse.json(
          { error: SCHEMA_MIGRATION_MESSAGE, schema_migration_required: true },
          { status: 503 }
        );
      }
      if (!ownedAcc) {
        return NextResponse.json({ error: 'Account not found' }, { status: 404 });
      }
      targetAccType = ownedAcc.account_type;
      if (targetAccType === 'CREDIT_CARD' && txType === 'EXPENSE' && txDirection === 'DEBIT') {
        txType = 'CC_PURCHASE';
      }
    }

    // If CC_BILL_PAYMENT has a destination_account_id (Credit Card), handle as linked pair above
    if (txType === 'CC_BILL_PAYMENT' && resolvedSourceId && destination_account_id) {
      const { data: dstCard } = await auth.supabase
        .from('accounts')
        .select('id, bank_name, account_type')
        .eq('id', destination_account_id)
        .eq('user_id', auth.user.id)
        .maybeSingle();

      if (dstCard) {
        const ref = reference_id || `CCPAY_${Date.now()}`;
        const groupId = crypto.randomUUID();
        const fpDebit = crypto
          .createHash('sha256')
          .update(`${auth.user.id}_${txDate}_${numAmount}_${ref}_${groupId}_D`)
          .digest('hex');
        const fpCredit = crypto
          .createHash('sha256')
          .update(`${auth.user.id}_${txDate}_${numAmount}_${ref}_${groupId}_C`)
          .digest('hex');

        const { data: debitTx, error: dErr } = await auth.supabase
          .from('transactions')
          .insert({
            user_id: auth.user.id,
            account_id: resolvedSourceId,
            category_id: category_id || null,
            amount: numAmount,
            direction: 'DEBIT',
            transaction_type: 'CC_BILL_PAYMENT',
            merchant: merchant?.trim() || `${dstCard.bank_name} Credit Card Bill`,
            payment_mode: payment_mode || 'UPI',
            reference_id: ref,
            sms_fingerprint: fpDebit,
            is_self_transfer: true,
            is_excluded_from_totals: true,
            transfer_status: 'MATCHED_TRANSFER',
            transfer_group_id: groupId,
            idempotency_key: reqIdempotencyKey ? `${reqIdempotencyKey}:DEBIT` : null,
            transaction_source: 'MANUAL',
            notes: notes || null,
            transaction_date: txDate,
          })
          .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
          .single();
        if (dErr) throw dErr;

        const { data: creditTx, error: cErr } = await auth.supabase
          .from('transactions')
          .insert({
            user_id: auth.user.id,
            account_id: dstCard.id,
            category_id: category_id || null,
            amount: numAmount,
            direction: 'CREDIT',
            transaction_type: 'CC_BILL_PAYMENT',
            merchant: merchant?.trim() || `Credit Card Bill Payment`,
            payment_mode: payment_mode || 'UPI',
            reference_id: ref,
            sms_fingerprint: fpCredit,
            is_self_transfer: true,
            is_excluded_from_totals: true,
            transfer_status: 'MATCHED_TRANSFER',
            linked_transaction_id: debitTx.id,
            transfer_group_id: groupId,
            idempotency_key: reqIdempotencyKey ? `${reqIdempotencyKey}:CREDIT` : null,
            transaction_source: 'MANUAL',
            notes: notes || null,
            transaction_date: txDate,
          })
          .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
          .single();
        if (cErr) throw cErr;

        await auth.supabase
          .from('transactions')
          .update({ linked_transaction_id: creditTx.id })
          .eq('id', debitTx.id)
          .eq('user_id', auth.user.id);

        try {
          await auth.supabase.from('credit_card_payments').insert({
            user_id: auth.user.id,
            card_account_id: dstCard.id,
            source_account_id: resolvedSourceId,
            transaction_id: debitTx.id,
            amount: numAmount,
            payment_date: txDate,
          });
        } catch {
          // optional table
        }

        await Promise.all([
          syncAccountBalanceFromLedger(auth.supabase, auth.user.id, resolvedSourceId),
          syncAccountBalanceFromLedger(auth.supabase, auth.user.id, dstCard.id),
        ]);

        return NextResponse.json({
          success: true,
          transaction: { ...debitTx, linked_transaction_id: creditTx.id },
          linked_transaction: creditTx,
        });
      }
    }

    const ref = reference_id || `MANUAL_${Date.now()}`;
    // Deterministic fingerprint when idempotency_key or explicit ref is given
    const fpSeed = reqIdempotencyKey
      ? `${auth.user.id}_IDEM_${reqIdempotencyKey}`
      : `${auth.user.id}_${txDate}_${numAmount}_${txDirection}_${ref}_${crypto.randomUUID()}`;
    const fingerprint = crypto.createHash('sha256').update(fpSeed).digest('hex');

    const isSelfTransfer = txType === 'TRANSFER' || txType === 'CC_BILL_PAYMENT';
    const isRefund = txType === 'REFUND' || txType === 'REVERSAL';
    const isExcluded =
      isSelfTransfer ||
      txType === 'LOAN_DISBURSAL' ||
      txType === 'INVESTMENT' ||
      txType === 'ATM_WITHDRAWAL' ||
      txType === 'CASH_WITHDRAWAL' ||
      txType === 'CASH_DEPOSIT' ||
      txType === 'CASHBACK';
    const defaultMerchant =
      txType === 'CC_BILL_PAYMENT'
        ? 'Credit Card Bill Payment'
        : txType === 'TRANSFER'
        ? 'Internal Bank Transfer'
        : txDirection === 'CREDIT'
        ? 'Manual Credit'
        : 'Manual Expense';

    // Duplicate check ONLY when an explicit bank reference_id is reused on same account/direction/amount
    // (Never silently drop genuine rapid manual transactions without matching ref or idempotency_key)
    if (!body.allow_duplicate && reference_id && reference_id.trim().length >= 6) {
      let refQuery = auth.supabase
        .from('transactions')
        .select('id, merchant, amount, transaction_date')
        .eq('user_id', auth.user.id)
        .eq('reference_id', reference_id.trim())
        .eq('amount', numAmount)
        .eq('direction', txDirection)
        .neq('transaction_status', 'FAILED');

      if (resolvedSourceId) refQuery = refQuery.eq('account_id', resolvedSourceId);
      const { data: possibleDup } = await refQuery.limit(1).maybeSingle();
      if (possibleDup) {
        return NextResponse.json({
          success: true,
          duplicate: true,
          reason: 'Transaction with this reference ID already exists',
          transaction: possibleDup,
        });
      }
    }

    const insertPayload: Record<string, unknown> = {
      user_id: auth.user.id,
      amount: numAmount,
      direction: txDirection,
      transaction_type: txType,
      merchant: (merchant || defaultMerchant).trim(),
      account_id: resolvedSourceId,
      category_id: category_id || null,
      payment_mode: payment_mode || 'MANUAL',
      reference_id: ref,
      sms_fingerprint: fingerprint,
      is_self_transfer: isSelfTransfer,
      is_refund: isRefund,
      is_excluded_from_totals: isExcluded,
      idempotency_key: reqIdempotencyKey,
      transaction_source: 'MANUAL',
      notes: notes || null,
      transaction_date: txDate,
    };

    let { data: newTx, error: txError } = await auth.supabase
      .from('transactions')
      .insert(insertPayload)
      .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
      .single();

    if (txError && isUndefinedColumnError(txError)) {
      // Fallback for pre-006 schema
      const legacyPayload = { ...insertPayload };
      delete legacyPayload.is_self_transfer;
      delete legacyPayload.is_refund;
      delete legacyPayload.idempotency_key;
      const retry = await auth.supabase
        .from('transactions')
        .insert(legacyPayload)
        .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
        .single();
      newTx = retry.data;
      txError = retry.error;
    }

    if (txError) {
      if (isUndefinedColumnError(txError)) {
        return NextResponse.json(
          { error: SCHEMA_MIGRATION_MESSAGE, schema_migration_required: true },
          { status: 503 }
        );
      }
      throw txError;
    }

    // Attempt automatic cross-account transfer linking if single leg matched another account
    if (newTx && resolvedSourceId && txType !== 'CC_BILL_PAYMENT') {
      await detectAndLinkTransferPair(auth.supabase, auth.user.id, newTx as Transaction);
    }

    if (resolvedSourceId) {
      await syncAccountBalanceFromLedger(auth.supabase, auth.user.id, resolvedSourceId);
    }

    return NextResponse.json({ success: true, transaction: newTx });
  } catch (err: unknown) {
    console.error('Transaction creation error:', err);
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
      category_id,
      notes,
      merchant,
      transaction_type,
      amount,
      direction,
      account_id,
      transaction_date,
    } = body;

    if (!id) {
      return NextResponse.json({ error: 'Missing transaction id' }, { status: 400 });
    }

    const { data: existingTx } = await auth.supabase
      .from('transactions')
      .select('amount, direction, account_id, linked_transaction_id, transaction_type')
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .single();

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (category_id !== undefined) updates.category_id = category_id || null;
    if (notes !== undefined) updates.notes = notes;
    if (merchant !== undefined) updates.merchant = merchant;
    if (transaction_date !== undefined) {
      const parsedDate = new Date(transaction_date);
      if (!Number.isNaN(parsedDate.getTime())) updates.transaction_date = parsedDate.toISOString();
    }
    if (transaction_type !== undefined) {
      updates.transaction_type = transaction_type;
      updates.is_excluded_from_totals =
        transaction_type === 'TRANSFER' || transaction_type === 'CC_BILL_PAYMENT';
      updates.is_self_transfer =
        transaction_type === 'TRANSFER' || transaction_type === 'CC_BILL_PAYMENT';
      updates.is_refund = transaction_type === 'REFUND' || transaction_type === 'REVERSAL';
      if (transaction_type !== 'TRANSFER' && transaction_type !== 'CC_BILL_PAYMENT') {
        updates.transfer_status = 'NOT_A_TRANSFER';
      }
    }
    const nextAmount = amount !== undefined ? round2(Number(amount)) : undefined;
    if (nextAmount !== undefined) {
      if (!nextAmount || Number.isNaN(nextAmount) || nextAmount <= 0) {
        return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });
      }
      updates.amount = nextAmount;
    }
    const nextDirection =
      direction === 'CREDIT' || direction === 'DEBIT' ? direction : undefined;
    if (nextDirection !== undefined) updates.direction = nextDirection;
    if (account_id !== undefined) updates.account_id = account_id || null;

    let { data, error } = await auth.supabase
      .from('transactions')
      .update(updates)
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
      .single();

    if (error && isUndefinedColumnError(error)) {
      const legacyUpdates = { ...updates };
      delete legacyUpdates.is_self_transfer;
      delete legacyUpdates.is_refund;
      delete legacyUpdates.transfer_status;
      const retry = await auth.supabase
        .from('transactions')
        .update(legacyUpdates)
        .eq('id', id)
        .eq('user_id', auth.user.id)
        .select('*, accounts(id, bank_name, account_number_mask, account_type), categories(id, name, color, icon)')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      if (isUndefinedColumnError(error)) {
        return NextResponse.json(
          { error: SCHEMA_MIGRATION_MESSAGE, schema_migration_required: true },
          { status: 503 }
        );
      }
      throw error;
    }

    // Recalculate impacted account ledgers accurately
    const impactedAccountIds = new Set<string>();
    if (existingTx?.account_id) impactedAccountIds.add(existingTx.account_id);
    if (account_id) impactedAccountIds.add(account_id);
    await Promise.all(
      Array.from(impactedAccountIds).map((accId) =>
        syncAccountBalanceFromLedger(auth.supabase, auth.user.id, accId)
      )
    );

    return NextResponse.json({ success: true, transaction: data });
  } catch (err: unknown) {
    console.error('Transaction update error:', err);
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
  const deleteLinked = searchParams.get('delete_linked') === 'true';

  if (!id) {
    return NextResponse.json({ error: 'Missing transaction id' }, { status: 400 });
  }

  try {
    const { data: tx, error: fetchErr } = await auth.supabase
      .from('transactions')
      .select('id, account_id, linked_transaction_id')
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .single();

    if (fetchErr && isUndefinedColumnError(fetchErr)) {
      return NextResponse.json(
        { error: SCHEMA_MIGRATION_MESSAGE, schema_migration_required: true },
        { status: 503 }
      );
    }

    const impactedAccountIds = new Set<string>();
    if (tx?.account_id) impactedAccountIds.add(tx.account_id);

    if (tx?.linked_transaction_id) {
      const { data: partner } = await auth.supabase
        .from('transactions')
        .select('id, account_id')
        .eq('id', tx.linked_transaction_id)
        .eq('user_id', auth.user.id)
        .maybeSingle();

      if (partner) {
        if (deleteLinked) {
          if (partner.account_id) impactedAccountIds.add(partner.account_id);
          await auth.supabase
            .from('transactions')
            .delete()
            .eq('id', partner.id)
            .eq('user_id', auth.user.id);
        } else {
          await auth.supabase
            .from('transactions')
            .update({ linked_transaction_id: null, transfer_status: 'UNMATCHED_TRANSFER' })
            .eq('id', partner.id)
            .eq('user_id', auth.user.id);
        }
      }
    }

    const { error } = await auth.supabase
      .from('transactions')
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

    await Promise.all(
      Array.from(impactedAccountIds).map((accId) =>
        syncAccountBalanceFromLedger(auth.supabase, auth.user.id, accId)
      )
    );

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('Transaction deletion error:', err);
    return NextResponse.json({ error: getErrorMessage(err) }, { status: 500 });
  }
}
