import { NextRequest, NextResponse } from 'next/server';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  getAuthenticatedUser,
  createBearerSupabaseClient,
} from '@/lib/supabase/server';
import {
  generateLegacyHourFingerprint,
  generateSmsFingerprint,
} from '@/lib/deduplication';
import { inspectBankSms, classifyMerchant } from '@/lib/parser';
import { round2 } from '@/lib/financeEngine';
import {
  detectAndLinkTransferPair,
  syncAccountBalanceFromLedger,
} from '@/lib/serverLedger';
import type {
  IncomingSmsPayload,
  SmsProcessingStatus,
  Transaction,
  TransactionType,
} from '@/lib/types';

async function resolveSyncContext(
  req: NextRequest,
  body: IncomingSmsPayload
): Promise<{
  supabase?: SupabaseClient;
  userId?: string;
  deviceSyncToken?: string;
  useDeviceRpc?: boolean;
  errorResponse?: NextResponse;
}> {
  const sessionAuth = await getAuthenticatedUser();
  if (sessionAuth) {
    return {
      supabase: sessionAuth.supabase as unknown as SupabaseClient,
      userId: sessionAuth.user.id,
    };
  }

  const authHeader = req.headers.get('authorization');
  const bearerJwt = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : '';

  if (bearerJwt) {
    const bearerClient = createBearerSupabaseClient(bearerJwt);
    const {
      data: { user },
      error,
    } = await bearerClient.auth.getUser(bearerJwt);

    if (!error && user) {
      return {
        supabase: bearerClient as unknown as SupabaseClient,
        userId: user.id,
      };
    }
  }

  const configuredSecret = process.env.MONZI_SYNC_SECRET || '';
  const providedSecret =
    req.headers.get('x-monzi-secret') || body.sync_secret || '';
  const syncToken = (
    req.headers.get('x-monzi-sync-token') ||
    body.device_sync_token ||
    ''
  ).trim();

  if (syncToken) {
    if (providedSecret && configuredSecret && providedSecret !== configuredSecret) {
      return {
        errorResponse: NextResponse.json(
          { error: 'Unauthorized: Invalid sync secret for device sync' },
          { status: 401 }
        ),
      };
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

    if (!supabaseUrl || (!serviceRoleKey && !anonKey)) {
      return {
        errorResponse: NextResponse.json(
          { error: 'Supabase is not configured on the server' },
          { status: 503 }
        ),
      };
    }

    const client = createClient(supabaseUrl, serviceRoleKey || anonKey);
    const { data: resolvedUserId, error: rpcError } = await client.rpc(
      'resolve_device_sync_user',
      { p_token: syncToken }
    );

    if (rpcError) {
      return {
        errorResponse: NextResponse.json(
          {
            error:
              'Device sync RPC unavailable. Run database migrations or sign in with Bearer auth.',
            migration_pending: true,
          },
          { status: 503 }
        ),
      };
    }

    if (!resolvedUserId) {
      return {
        errorResponse: NextResponse.json(
          { error: 'Unauthorized: Invalid device sync token' },
          { status: 401 }
        ),
      };
    }

    return {
      supabase: client,
      userId: String(resolvedUserId),
      deviceSyncToken: syncToken,
      useDeviceRpc: !serviceRoleKey,
    };
  }

  return {
    errorResponse: NextResponse.json(
      { error: 'Unauthorized: Authentication required for SMS sync' },
      { status: 401 }
    ),
  };
}

function inferAccountType(
  bankName: string,
  txType?: string,
  isCardTransaction?: boolean,
  rawBody?: string
): 'SAVINGS' | 'CREDIT_CARD' | 'WALLET' {
  if (/phonepe|google pay|paytm|amazon pay/i.test(bankName)) {
    return 'WALLET';
  }
  if (isCardTransaction || txType === 'CC_PURCHASE') {
    return 'CREDIT_CARD';
  }
  // Never misclassify a bank A/c debit paying a CC bill as a CREDIT_CARD account
  if (rawBody && !/\b(a\/c|acct|account)\b/i.test(rawBody) && /\bcredit card\b/i.test(rawBody)) {
    return 'CREDIT_CARD';
  }
  return 'SAVINGS';
}

export async function POST(req: NextRequest) {
  try {
    const body: IncomingSmsPayload = await req.json();

    const { supabase, userId, deviceSyncToken, useDeviceRpc, errorResponse } =
      await resolveSyncContext(req, body);
    if (errorResponse || !supabase || !userId) {
      return (
        errorResponse ||
        NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      );
    }

    if (!body.transactions || !Array.isArray(body.transactions)) {
      return NextResponse.json(
        { error: 'Bad Request: transactions array required' },
        { status: 400 }
      );
    }

    const logProcessing = async (entry: {
      sender?: string | null;
      status: SmsProcessingStatus;
      reason: string;
      extracted_type?: string | null;
      extracted_amount?: number | null;
      extracted_bank?: string | null;
      extracted_date?: string | null;
      reference_id?: string | null;
      sms_fingerprint?: string | null;
    }) => {
      try {
        await supabase.from('sms_processing_logs').insert({
          user_id: userId,
          device_id: body.device_id || null,
          sender: entry.sender || null,
          status: entry.status,
          reason: entry.reason,
          extracted_type: entry.extracted_type || null,
          extracted_amount: entry.extracted_amount ?? null,
          extracted_bank: entry.extracted_bank || null,
          extracted_date: entry.extracted_date || null,
          reference_id: entry.reference_id || null,
          sms_fingerprint: entry.sms_fingerprint || null,
        });
      } catch {
        // Best-effort audit logging
      }
    };

    let processedCount = 0;
    let duplicateCount = 0;
    let ignoredCount = 0;
    let failedCount = 0;
    let categoriesAssigned = 0;
    const errors: Array<{ index: number; message: string }> = [];
    const touchedAccountIds = new Set<string>();

    const categoryMap: Record<string, string> = {};
    const { data: cats } = await supabase.from('categories').select('id, name');
    if (cats) {
      for (const cat of cats) {
        categoryMap[cat.name.toLowerCase()] = cat.id;
      }
    }

    for (let i = 0; i < body.transactions.length; i++) {
      const item = body.transactions[i];

      let amount = item.amount;
      let direction = item.direction;
      let bankName = item.bank_name;
      let accountMask = item.account_mask;
      let merchant = item.merchant;
      let referenceId = item.reference_id;
      let paymentMode = item.payment_mode;
      let parsedBalance = item.parsed_available_balance;
      let targetCardMask = (item as { target_card_mask?: string }).target_card_mask;
      let txDateStr = item.transaction_date;
      let txTypeOverride = item.transaction_type;
      let isSelfTransfer = Boolean(item.is_self_transfer);
      let isRefund = Boolean(item.is_refund);
      let isCardTransaction = false;
      let categoryName = item.transaction_category || '';

      if (item.raw_body) {
        const inspection = inspectBankSms(
          item.raw_body,
          item.sender || item.bank_name || '',
          item.transaction_date
        );

        if (!inspection.parsed) {
          const logStatus: SmsProcessingStatus =
            inspection.status === 'FAILED' ? 'FAILED' : 'IGNORED';
          await logProcessing({
            sender: item.sender || item.bank_name || null,
            status: logStatus,
            reason: inspection.reason || 'Non-financial or invalid SMS ignored',
          });
          if (logStatus === 'FAILED') failedCount++;
          else ignoredCount++;
          continue;
        }

        const p = inspection.parsed;
        amount = amount ?? p.amount;
        direction = direction || p.direction;
        bankName = bankName || p.bank_name;
        accountMask = accountMask || p.account_mask;
        merchant = merchant || p.merchant;
        referenceId = referenceId || p.reference_id;
        paymentMode = paymentMode || p.payment_mode;
        parsedBalance = parsedBalance ?? p.parsed_available_balance;
        targetCardMask = targetCardMask || p.target_card_mask;
        txDateStr = p.transaction_date || txDateStr;
        txTypeOverride = txTypeOverride || p.transaction_type;
        isSelfTransfer = isSelfTransfer || Boolean(p.is_self_transfer);
        isRefund = isRefund || Boolean(p.is_refund);
        isCardTransaction = Boolean(p.is_card_transaction);
        categoryName = categoryName || p.transaction_category || '';
      }

      if (
        typeof amount !== 'number' ||
        Number.isNaN(amount) ||
        amount <= 0 ||
        (direction !== 'CREDIT' && direction !== 'DEBIT')
      ) {
        failedCount++;
        const msg = 'Invalid or missing transaction amount/direction';
        errors.push({ index: i, message: msg });
        await logProcessing({
          sender: item.sender || bankName || null,
          status: 'FAILED',
          reason: msg,
        });
        continue;
      }

      const normAmount = round2(amount);
      const resolvedBankName = (bankName || 'Bank').trim();
      const resolvedAccountMask = (accountMask || 'XX0000').trim();
      const parsedTxDate = txDateStr ? new Date(txDateStr) : new Date();
      const txDateIso = Number.isNaN(parsedTxDate.getTime())
        ? new Date().toISOString()
        : parsedTxDate.toISOString();

      if (!categoryName) {
        categoryName = classifyMerchant(merchant || '');
      }

      let categoryId: string | null = null;
      if (categoryName) {
        const catKey = categoryName.toLowerCase();
        if (categoryMap[catKey]) {
          categoryId = categoryMap[catKey];
          categoriesAssigned++;
        } else {
          const partialKey = Object.keys(categoryMap).find(
            (k) => k.includes(catKey) || catKey.includes(k)
          );
          if (partialKey) {
            categoryId = categoryMap[partialKey];
            categoriesAssigned++;
          }
        }
      }

      const fingerprint =
        item.sms_fingerprint ||
        generateSmsFingerprint({
          transaction_date: txDateIso,
          amount: normAmount,
          direction,
          bank_name: resolvedBankName,
          account_mask: resolvedAccountMask,
          reference_id: referenceId,
          merchant,
        });
      const legacyFingerprint = generateLegacyHourFingerprint({
        transaction_date: txDateIso,
        amount: normAmount,
        direction,
        account_mask: resolvedAccountMask,
        merchant,
      });

      const isCcPayment =
        txTypeOverride === 'CC_BILL_PAYMENT' ||
        /credit card bill|credit card payment|card payment|cc payment|paid towards.*card/i.test(
          merchant || ''
        );
      let txnType: TransactionType = 'UNCLASSIFIED';
      if (isCcPayment) txnType = 'CC_BILL_PAYMENT';
      else if (isSelfTransfer || txTypeOverride === 'TRANSFER') txnType = 'TRANSFER';
      else if (txTypeOverride === 'REVERSAL' && direction === 'CREDIT') txnType = 'REVERSAL';
      else if (
        txTypeOverride === 'REFUND' ||
        (isRefund && direction === 'CREDIT')
      )
        txnType = 'REFUND';
      else if (
        txTypeOverride &&
        txTypeOverride !== 'UNCLASSIFIED' &&
        [
          'CASHBACK',
          'LOAN_DISBURSAL',
          'LOAN_REPAYMENT',
          'INVESTMENT',
          'INTEREST',
          'BANK_CHARGES',
          'ATM_WITHDRAWAL',
          'CASH_WITHDRAWAL',
          'CASH_DEPOSIT',
          'CC_PURCHASE',
          'INCOME',
          'EXPENSE',
        ].includes(txTypeOverride)
      ) {
        txnType = txTypeOverride;
      } else if (isCardTransaction && direction === 'DEBIT') {
        txnType = 'CC_PURCHASE';
      } else if (direction === 'CREDIT') {
        txnType = 'INCOME';
      } else {
        txnType = 'EXPENSE';
      }

      const isExcluded =
        isCcPayment ||
        isSelfTransfer ||
        txnType === 'TRANSFER' ||
        txnType === 'LOAN_DISBURSAL' ||
        txnType === 'INVESTMENT' ||
        txnType === 'ATM_WITHDRAWAL' ||
        txnType === 'CASH_WITHDRAWAL' ||
        txnType === 'CASH_DEPOSIT' ||
        txnType === 'CASHBACK';

      const inferredAccType = inferAccountType(
        resolvedBankName,
        txnType,
        isCardTransaction,
        item.raw_body
      );

      const toLegacyEnum = (t: TransactionType): TransactionType => {
        if (t === 'CASHBACK') return 'INCOME';
        if (t === 'LOAN_DISBURSAL' || t === 'LOAN_REPAYMENT' || t === 'UNMATCHED_REFUND') return 'OTHER';
        return t;
      };

      // Device sync RPC path (when SUPABASE_SERVICE_ROLE_KEY is absent)
      if (useDeviceRpc && deviceSyncToken) {
        const baseRpcPayload: Record<string, unknown> = {
          p_sync_token: deviceSyncToken,
          p_device_id: body.device_id || 'android-device',
          p_sender: item.sender || resolvedBankName,
          p_amount: normAmount,
          p_direction: direction,
          p_transaction_type: txnType,
          p_bank_name: resolvedBankName,
          p_account_mask: resolvedAccountMask,
          p_account_type: inferredAccType,
          p_merchant: merchant || 'Bank Transaction',
          p_payment_mode: paymentMode || 'UPI',
          p_reference_id: referenceId || null,
          p_sms_fingerprint: fingerprint,
          p_parsed_available_balance: parsedBalance ?? null,
          p_is_excluded_from_totals: isExcluded,
          p_transaction_date: txDateIso,
          p_category_id: categoryId,
        };
        const rpcPayloadWith007 = targetCardMask
          ? { ...baseRpcPayload, p_target_card_mask: targetCardMask }
          : baseRpcPayload;

        let { data: rpcRes, error: ingestRpcErr } = await supabase.rpc(
          'device_sync_ingest_transaction',
          rpcPayloadWith007
        );

        // Graceful fallback if remote Supabase is still on pre-007 schema
        if (ingestRpcErr && (ingestRpcErr.code === 'PGRST202' || ingestRpcErr.code === '22P02' || /p_target_card_mask|invalid input value for enum/i.test(ingestRpcErr.message || ''))) {
          const fallbackRes = await supabase.rpc('device_sync_ingest_transaction', {
            ...baseRpcPayload,
            p_transaction_type: toLegacyEnum(txnType),
          });
          rpcRes = fallbackRes.data;
          ingestRpcErr = fallbackRes.error;
        }

        if (ingestRpcErr) {
          failedCount++;
          errors.push({ index: i, message: ingestRpcErr.message });
        } else if (rpcRes?.status === 'DUPLICATE') {
          duplicateCount++;
        } else if (rpcRes?.status === 'PROCESSED') {
          processedCount++;
        } else {
          failedCount++;
          errors.push({
            index: i,
            message: rpcRes?.reason || 'Device sync ingestion rejected',
          });
        }
        continue;
      }

      // 1. Duplicate check by primary or legacy hour fingerprint scoped to user_id
      const fpCandidates = fingerprint === legacyFingerprint ? [fingerprint] : [fingerprint, legacyFingerprint];
      const { data: existingByFp, error: fpErr } = await supabase
        .from('transactions')
        .select('id')
        .eq('user_id', userId)
        .in('sms_fingerprint', fpCandidates)
        .limit(1)
        .maybeSingle();

      if (fpErr && fpErr.code === '42703') {
        return NextResponse.json(
          {
            error: 'Database schema migration is required.',
            migration_pending: true,
          },
          { status: 503 }
        );
      }

      let isDuplicate = Boolean(existingByFp);

      // Secondary check scoped by reference_id + amount + direction + bank_name
      if (!isDuplicate && referenceId && referenceId.trim().length >= 6) {
        const { data: refCandidates } = await supabase
          .from('transactions')
          .select('id, accounts(bank_name)')
          .eq('user_id', userId)
          .eq('reference_id', referenceId.trim())
          .eq('amount', normAmount)
          .eq('direction', direction)
          .neq('transaction_status', 'FAILED');

        if (refCandidates && refCandidates.length > 0) {
          const sameBankMatch = (
            refCandidates as Array<{ id: string; accounts?: { bank_name?: string } | { bank_name?: string }[] | null }>
          ).some((row) => {
            const accRel = Array.isArray(row.accounts) ? row.accounts[0] : row.accounts;
            return !accRel?.bank_name || accRel.bank_name.trim().toLowerCase() === resolvedBankName.toLowerCase();
          });
          if (sameBankMatch) isDuplicate = true;
        }
      }

      if (isDuplicate) {
        duplicateCount++;
        await logProcessing({
          sender: item.sender || resolvedBankName,
          status: 'DUPLICATE',
          reason: 'Duplicate transaction detected',
          extracted_type: direction,
          extracted_amount: normAmount,
          extracted_bank: resolvedBankName,
          extracted_date: txDateIso,
          reference_id: referenceId || null,
          sms_fingerprint: fingerprint,
        });
        continue;
      }

      // 2. Find or create account with normalized bank + mask matching & XX0000 mapping flag
      let accountId: string | null = null;
      const cleanMaskUpper = resolvedAccountMask.toUpperCase();
      const last4Mask = cleanMaskUpper.replace(/[^0-9A-Z]/g, '').slice(-4);
      const { data: userAccounts } = await supabase
        .from('accounts')
        .select('id, bank_name, account_number_mask, account_type')
        .eq('user_id', userId);

      const existingAccount = (userAccounts || []).find((a) => {
        if (a.bank_name.trim().toLowerCase() !== resolvedBankName.toLowerCase()) return false;
        const dbMask = (a.account_number_mask || '').trim().toUpperCase();
        if (dbMask === cleanMaskUpper) return true;
        const dbLast4 = dbMask.replace(/[^0-9A-Z]/g, '').slice(-4);
        return last4Mask.length === 4 && last4Mask !== '0000' && dbLast4 === last4Mask;
      });

      if (existingAccount) {
        accountId = existingAccount.id;
      } else {
        const isPlaceholderMask = cleanMaskUpper === 'XX0000' || last4Mask === '0000';
        const initBalance =
          inferredAccType === 'CREDIT_CARD'
            ? direction === 'DEBIT'
              ? normAmount
              : 0
            : parsedBalance !== undefined && parsedBalance !== null
            ? round2(parsedBalance)
            : direction === 'CREDIT'
            ? normAmount
            : -normAmount;

        const baseAccountInsert = {
          user_id: userId,
          bank_name: resolvedBankName,
          account_number_mask: cleanMaskUpper,
          account_type: inferredAccType,
          initial_balance: 0,
          opening_balance: 0,
          current_balance: initBalance,
          balance_source:
            inferredAccType !== 'CREDIT_CARD' && parsedBalance !== undefined && parsedBalance !== null
              ? 'BANK_REPORTED'
              : 'CALCULATED',
          account_status: isPlaceholderMask ? 'NEEDS_ACCOUNT_MAPPING' : 'ACTIVE',
          last_synced_at: txDateIso,
        };

        let { data: newAccount, error: accInsErr } = await supabase
          .from('accounts')
          .insert({
            ...baseAccountInsert,
            mapping_status: isPlaceholderMask ? 'NEEDS_ACCOUNT_MAPPING' : 'MAPPED',
          })
          .select('id')
          .single();

        if (accInsErr && (accInsErr.code === '42703' || accInsErr.code === 'PGRST204')) {
          const fallbackAcc = await supabase
            .from('accounts')
            .insert(baseAccountInsert)
            .select('id')
            .single();
          newAccount = fallbackAcc.data;
        }

        if (newAccount) {
          accountId = newAccount.id;
        }
      }

      // 3. Insert transaction scoped to user_id (with pre-007 enum fallback)
      const baseTxInsert = {
        user_id: userId,
        account_id: accountId,
        category_id: categoryId,
        amount: normAmount,
        direction,
        transaction_type: txnType,
        merchant: merchant || 'Bank Transaction',
        payment_mode: paymentMode || 'UPI',
        reference_id: referenceId || null,
        sms_fingerprint: fingerprint,
        parsed_available_balance: parsedBalance ?? null,
        is_self_transfer: isSelfTransfer || isCcPayment,
        is_refund: isRefund,
        is_excluded_from_totals: isExcluded,
        transaction_source: item.transaction_source || 'INCOMING_SMS',
        transaction_status: item.transaction_status || 'COMPLETED',
        transaction_date: txDateIso,
      };
      let { data: insertedTx, error: insertError } = await supabase
        .from('transactions')
        .insert(baseTxInsert)
        .select('*')
        .single();

      if (insertError && insertError.code === '22P02') {
        const retryTx = await supabase
          .from('transactions')
          .insert({ ...baseTxInsert, transaction_type: toLegacyEnum(txnType) })
          .select('*')
          .single();
        insertedTx = retryTx.data;
        insertError = retryTx.error;
      }

      if (insertError) {
        if (insertError.code === '23505') {
          duplicateCount++;
          await logProcessing({
            sender: item.sender || resolvedBankName,
            status: 'DUPLICATE',
            reason: 'Duplicate transaction detected (unique constraint)',
            extracted_type: txnType,
            extracted_amount: normAmount,
            extracted_bank: resolvedBankName,
            extracted_date: txDateIso,
            reference_id: referenceId || null,
            sms_fingerprint: fingerprint,
          });
        } else {
          failedCount++;
          errors.push({ index: i, message: insertError.message });
          await logProcessing({
            sender: item.sender || resolvedBankName,
            status: 'FAILED',
            reason: insertError.message,
            extracted_type: txnType,
            extracted_amount: normAmount,
            extracted_bank: resolvedBankName,
            extracted_date: txDateIso,
            reference_id: referenceId || null,
            sms_fingerprint: fingerprint,
          });
        }
      } else {
        processedCount++;
        if (accountId) touchedAccountIds.add(accountId);

        // Record snapshot if bank reported balance is available on non-CC account
        if (
          accountId &&
          parsedBalance !== undefined &&
          parsedBalance !== null &&
          !Number.isNaN(parsedBalance) &&
          inferredAccType !== 'CREDIT_CARD'
        ) {
          try {
            await supabase.from('account_balance_snapshots').insert({
              user_id: userId,
              account_id: accountId,
              reported_balance: round2(parsedBalance),
              source_transaction_id: insertedTx.id,
              snapshot_at: txDateIso,
            });
          } catch {
            // optional snapshot table
          }
        }

        // Auto-detect and link cross-account internal transfer pairs
        if (insertedTx) {
          await detectAndLinkTransferPair(supabase, userId, insertedTx as Transaction);
        }

        await logProcessing({
          sender: item.sender || resolvedBankName,
          status: 'PROCESSED',
          reason: 'Transaction extracted and synced',
          extracted_type: txnType,
          extracted_amount: normAmount,
          extracted_bank: resolvedBankName,
          extracted_date: txDateIso,
          reference_id: referenceId || null,
          sms_fingerprint: fingerprint,
        });
      }
    }

    // Reconcile all touched accounts cleanly after batch ingestion
    if (touchedAccountIds.size > 0) {
      await Promise.all(
        Array.from(touchedAccountIds).map((accId) =>
          syncAccountBalanceFromLedger(supabase, userId, accId)
        )
      );
    }

    return NextResponse.json({
      success: true,
      processed_count: processedCount,
      duplicate_count: duplicateCount,
      ignored_count: ignoredCount,
      failed_count: failedCount,
      categories_assigned: categoriesAssigned,
      errors: errors.length > 0 ? errors : undefined,
      server_timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
