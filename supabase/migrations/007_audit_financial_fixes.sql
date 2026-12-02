-- Monzi 2.0 - Migration 007: Financial Logic Audit Fixes (P0 & P1)
-- Idempotent migration unifying enums, schema constraints, balance recalculation,
-- duplicate prevention, strict transfer matching, and late-SMS ledger consistency.

-- 1. Extend enums safely for complete transaction & account classification
ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'CASHBACK';
ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'LOAN_DISBURSAL';
ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'LOAN_REPAYMENT';
ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'UNMATCHED_REFUND';

ALTER TYPE account_type ADD VALUE IF NOT EXISTS 'LOAN';
ALTER TYPE account_type ADD VALUE IF NOT EXISTS 'INVESTMENT';
ALTER TYPE account_type ADD VALUE IF NOT EXISTS 'CASH';

-- 2. Extend tables for opening boundary, completeness, CC card targeting, and adjustment idempotency
ALTER TABLE public.accounts
    ADD COLUMN IF NOT EXISTS opening_balance_date TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ledger_completeness VARCHAR(32) NOT NULL DEFAULT 'COMPLETE',
    ADD COLUMN IF NOT EXISTS mapping_status VARCHAR(32) NOT NULL DEFAULT 'MAPPED';

ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS target_card_mask VARCHAR(16),
    ADD COLUMN IF NOT EXISTS replaces_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS settlement_target VARCHAR(32);

ALTER TABLE public.account_balance_adjustments
    ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(120);

CREATE UNIQUE INDEX IF NOT EXISTS idx_adjustments_user_idempotency
    ON public.account_balance_adjustments(user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.credit_card_payments
    ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(120),
    ADD COLUMN IF NOT EXISTS settlement_target VARCHAR(32);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cc_payments_user_idempotency
    ON public.credit_card_payments(user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- Improve lookup performance for bank-scoped reference dedup & deterministic ordering
CREATE INDEX IF NOT EXISTS idx_transactions_user_ref_amount_dir
    ON public.transactions(user_id, reference_id, amount, direction)
    WHERE reference_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_user_acc_date_order
    ON public.transactions(user_id, account_id, transaction_date ASC, created_at ASC, id ASC);

-- 3. Deterministic ledger recalculation helper (fixes late-SMS skipping & same-timestamp anchoring)
CREATE OR REPLACE FUNCTION public.recalculate_account_balance(
    p_user_id UUID,
    p_account_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_acc RECORD;
    v_snap RECORD;
    v_tx RECORD;
    v_anchor_tx RECORD;
    v_calculated NUMERIC(14, 2) := 0;
    v_closing NUMERIC(14, 2) := 0;
    v_post_adj NUMERIC(14, 2) := 0;
    v_all_adj NUMERIC(14, 2) := 0;
    v_opening NUMERIC(14, 2) := 0;
    v_delta NUMERIC(14, 2) := 0;
    v_discrepancy NUMERIC(14, 2) := 0;
    v_latest_tx_date TIMESTAMPTZ;
    v_balance_source VARCHAR(24) := 'CALCULATED';
    v_completeness VARCHAR(32) := 'COMPLETE';
    v_is_after_anchor BOOLEAN;
BEGIN
    SELECT id, account_type, opening_balance, initial_balance, opening_balance_date, credit_limit, available_balance
    INTO v_acc
    FROM public.accounts
    WHERE id = p_account_id AND user_id = p_user_id
    LIMIT 1;

    IF v_acc.id IS NULL THEN
        RETURN jsonb_build_object('status', 'NOT_FOUND');
    END IF;

    v_opening := COALESCE(v_acc.opening_balance, v_acc.initial_balance, 0.00);
    v_calculated := v_opening;

    SELECT COALESCE(SUM(adjustment_amount), 0.00)
    INTO v_all_adj
    FROM public.account_balance_adjustments
    WHERE user_id = p_user_id AND account_id = p_account_id;

    SELECT s.id, s.reported_balance, s.snapshot_at, s.source_transaction_id, s.created_at
    INTO v_snap
    FROM public.account_balance_snapshots s
    WHERE s.user_id = p_user_id
      AND s.account_id = p_account_id
      AND s.reported_balance IS NOT NULL
    ORDER BY s.snapshot_at DESC, s.created_at DESC, s.id DESC
    LIMIT 1;

    IF v_snap.id IS NOT NULL AND v_snap.source_transaction_id IS NOT NULL THEN
        SELECT id, transaction_date, created_at
        INTO v_anchor_tx
        FROM public.transactions
        WHERE id = v_snap.source_transaction_id AND user_id = p_user_id
        LIMIT 1;
    END IF;

    FOR v_tx IN
        SELECT id, amount, direction, transaction_date, created_at, parsed_available_balance
        FROM public.transactions
        WHERE user_id = p_user_id
          AND account_id = p_account_id
          AND COALESCE(transaction_status, 'COMPLETED') NOT IN ('FAILED', 'REVERSED')
          AND COALESCE(duplicate_status, 'UNIQUE') <> 'EXACT_DUPLICATE'
          AND (v_acc.opening_balance_date IS NULL OR transaction_date >= v_acc.opening_balance_date)
        ORDER BY transaction_date ASC, created_at ASC, id ASC
    LOOP
        v_latest_tx_date := v_tx.transaction_date;
        IF v_acc.account_type = 'CREDIT_CARD' THEN
            v_delta := CASE WHEN v_tx.direction = 'DEBIT' THEN v_tx.amount ELSE -v_tx.amount END;
        ELSE
            v_delta := CASE WHEN v_tx.direction = 'CREDIT' THEN v_tx.amount ELSE -v_tx.amount END;
        END IF;
        v_calculated := v_calculated + v_delta;
    END LOOP;

    v_calculated := v_calculated + v_all_adj;

    IF v_snap.id IS NOT NULL AND v_acc.account_type <> 'CREDIT_CARD' THEN
        v_closing := v_snap.reported_balance;
        v_balance_source := 'BANK_REPORTED';

        FOR v_tx IN
            SELECT id, amount, direction, transaction_date, created_at
            FROM public.transactions
            WHERE user_id = p_user_id
              AND account_id = p_account_id
              AND COALESCE(transaction_status, 'COMPLETED') NOT IN ('FAILED', 'REVERSED')
              AND COALESCE(duplicate_status, 'UNIQUE') <> 'EXACT_DUPLICATE'
            ORDER BY transaction_date ASC, created_at ASC, id ASC
        LOOP
            IF v_snap.source_transaction_id IS NOT NULL AND v_tx.id = v_snap.source_transaction_id THEN
                CONTINUE;
            END IF;

            v_is_after_anchor := FALSE;
            IF v_tx.transaction_date > v_snap.snapshot_at THEN
                v_is_after_anchor := TRUE;
            ELSIF v_tx.transaction_date = v_snap.snapshot_at THEN
                IF v_anchor_tx.id IS NOT NULL THEN
                    IF (v_tx.created_at > v_anchor_tx.created_at)
                       OR (v_tx.created_at = v_anchor_tx.created_at AND v_tx.id::TEXT > v_anchor_tx.id::TEXT) THEN
                        v_is_after_anchor := TRUE;
                    END IF;
                ELSIF v_tx.created_at > v_snap.created_at THEN
                    v_is_after_anchor := TRUE;
                END IF;
            END IF;

            IF v_is_after_anchor THEN
                v_delta := CASE WHEN v_tx.direction = 'CREDIT' THEN v_tx.amount ELSE -v_tx.amount END;
                v_closing := v_closing + v_delta;
            END IF;
        END LOOP;

        SELECT COALESCE(SUM(adjustment_amount), 0.00)
        INTO v_post_adj
        FROM public.account_balance_adjustments
        WHERE user_id = p_user_id
          AND account_id = p_account_id
          AND adjustment_date > v_snap.snapshot_at;

        v_closing := v_closing + v_post_adj;
        v_discrepancy := v_closing - v_calculated;
        IF ABS(v_discrepancy) > 1.00 THEN
            v_completeness := 'INCOMPLETE_HISTORY';
        END IF;
    ELSE
        v_closing := v_calculated;
    END IF;

    UPDATE public.accounts
    SET current_balance = v_closing,
        available_balance = CASE
            WHEN account_type = 'CREDIT_CARD' AND credit_limit IS NOT NULL THEN GREATEST(0, credit_limit - v_closing)
            WHEN account_type = 'CREDIT_CARD' THEN available_balance
            ELSE v_closing
        END,
        balance_source = v_balance_source,
        ledger_completeness = v_completeness,
        last_synced_at = GREATEST(COALESCE(last_synced_at, v_latest_tx_date), v_latest_tx_date),
        updated_at = NOW()
    WHERE id = p_account_id AND user_id = p_user_id;

    RETURN jsonb_build_object(
        'status', 'OK',
        'calculated_balance', v_calculated,
        'closing_balance', v_closing,
        'discrepancy', v_discrepancy,
        'completeness', v_completeness
    );
END;
$$;

-- 4. Upgrade device_sync_ingest_transaction RPC
--    Fixes:
--      - Case/whitespace/last-4 normalized account matching & XX0000 placeholder status
--      - Bank-scoped reference duplicate checks (different banks don't collide on ref IDs)
--      - Strict transfer pairing (reject conflicting non-empty references; require ref or transfer evidence)
--      - Full ledger recalculation even when late/historical SMS arrives before last_synced_at
--      - Preserves failed/duplicate status checks & CC card-mask targeting
DROP FUNCTION IF EXISTS public.device_sync_ingest_transaction(
    TEXT, TEXT, TEXT, NUMERIC, transaction_direction, transaction_type,
    TEXT, TEXT, account_type, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, TIMESTAMPTZ, UUID,
    VARCHAR, VARCHAR, VARCHAR
);
DROP FUNCTION IF EXISTS public.device_sync_ingest_transaction(
    TEXT, TEXT, TEXT, NUMERIC, transaction_direction, transaction_type,
    TEXT, TEXT, account_type, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, TIMESTAMPTZ, UUID,
    VARCHAR, VARCHAR, VARCHAR, TEXT
);

CREATE OR REPLACE FUNCTION public.device_sync_ingest_transaction(
    p_sync_token TEXT,
    p_device_id TEXT,
    p_sender TEXT,
    p_amount NUMERIC,
    p_direction transaction_direction,
    p_transaction_type transaction_type,
    p_bank_name TEXT,
    p_account_mask TEXT,
    p_account_type account_type,
    p_merchant TEXT,
    p_payment_mode TEXT,
    p_reference_id TEXT,
    p_sms_fingerprint TEXT,
    p_parsed_available_balance NUMERIC,
    p_is_excluded_from_totals BOOLEAN,
    p_transaction_date TIMESTAMPTZ,
    p_category_id UUID,
    p_transaction_source VARCHAR DEFAULT 'INCOMING_SMS',
    p_transaction_status VARCHAR DEFAULT 'COMPLETED',
    p_currency VARCHAR DEFAULT 'INR',
    p_target_card_mask TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID;
    v_account_id UUID;
    v_account_type account_type;
    v_dup_id UUID;
    v_device_key VARCHAR(120);
    v_tx_source VARCHAR(30);
    v_tx_status VARCHAR(20);
    v_currency VARCHAR(10);
    v_tx_id UUID;
    v_is_self_transfer BOOLEAN;
    v_is_refund BOOLEAN;
    v_is_excluded BOOLEAN;
    v_final_type transaction_type;
    v_partner_id UUID;
    v_partner_account_id UUID;
    v_partner_acc_type account_type;
    v_partner_date TIMESTAMPTZ;
    v_transfer_status VARCHAR(24);
    v_opposite_dir transaction_direction;
    v_clean_ref TEXT;
    v_clean_mask TEXT;
    v_norm_mask TEXT;
    v_mapping_status VARCHAR(32);
    v_recalc JSONB;
    v_has_evidence BOOLEAN;
BEGIN
    SELECT id INTO v_user_id
    FROM public.user_profiles
    WHERE p_sync_token IS NOT NULL
      AND length(trim(p_sync_token)) > 0
      AND device_sync_token = trim(p_sync_token)
    LIMIT 1;

    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('status', 'UNAUTHORIZED', 'reason', 'Invalid device sync token');
    END IF;

    v_device_key := COALESCE(NULLIF(trim(p_device_id), ''), 'android-device');
    v_tx_source := COALESCE(NULLIF(trim(p_transaction_source), ''), 'INCOMING_SMS');
    v_tx_status := COALESCE(NULLIF(trim(p_transaction_status), ''), 'COMPLETED');
    v_currency := COALESCE(NULLIF(trim(p_currency), ''), 'INR');
    v_account_type := COALESCE(p_account_type, 'SAVINGS');
    v_clean_ref := NULLIF(upper(trim(COALESCE(p_reference_id, ''))), '');
    v_clean_mask := COALESCE(NULLIF(upper(trim(COALESCE(p_account_mask, ''))), ''), 'XX0000');
    v_norm_mask := right(regexp_replace(v_clean_mask, '[^0-9A-Z]', '', 'g'), 4);
    v_mapping_status := CASE WHEN v_clean_mask = 'XX0000' OR v_norm_mask = '0000' THEN 'NEEDS_ACCOUNT_MAPPING' ELSE 'MAPPED' END;

    v_final_type := COALESCE(
        p_transaction_type,
        CASE WHEN p_direction = 'CREDIT' THEN 'INCOME'::transaction_type ELSE 'EXPENSE'::transaction_type END
    );
    v_is_self_transfer := (v_final_type IN ('TRANSFER', 'CC_BILL_PAYMENT'));
    v_is_refund := (v_final_type IN ('REFUND', 'REVERSAL'));
    v_is_excluded := COALESCE(p_is_excluded_from_totals, FALSE)
        OR v_is_self_transfer
        OR v_final_type IN ('LOAN_DISBURSAL', 'INVESTMENT', 'ATM_WITHDRAWAL', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT', 'CASHBACK');

    -- 1. Primary duplicate check by fingerprint
    SELECT id INTO v_dup_id
    FROM public.transactions
    WHERE user_id = v_user_id AND sms_fingerprint = p_sms_fingerprint
    LIMIT 1;

    -- 2. Secondary duplicate check scoped by bank + direction + amount + reference
    IF v_dup_id IS NULL AND v_clean_ref IS NOT NULL AND length(v_clean_ref) >= 6 THEN
        SELECT t.id INTO v_dup_id
        FROM public.transactions t
        LEFT JOIN public.accounts a ON a.id = t.account_id
        WHERE t.user_id = v_user_id
          AND upper(trim(t.reference_id)) = v_clean_ref
          AND ABS(t.amount - p_amount) <= 0.01
          AND t.direction = p_direction
          AND (a.bank_name IS NULL OR lower(trim(a.bank_name)) = lower(trim(p_bank_name)))
          AND COALESCE(t.transaction_status, 'COMPLETED') <> 'FAILED'
        LIMIT 1;
    END IF;

    IF v_dup_id IS NOT NULL THEN
        INSERT INTO public.sms_processing_logs (
            user_id, device_id, sender, status, reason,
            extracted_type, extracted_amount, extracted_bank, extracted_date,
            reference_id, sms_fingerprint
        ) VALUES (
            v_user_id, v_device_key, p_sender, 'DUPLICATE', 'Duplicate transaction detected',
            v_final_type::TEXT, p_amount, p_bank_name, p_transaction_date,
            v_clean_ref, p_sms_fingerprint
        );
        RETURN jsonb_build_object('status', 'DUPLICATE', 'reason', 'Duplicate transaction detected');
    END IF;

    -- 3. Resolve or create account (matching bank case-insensitively and normalized mask/last4)
    SELECT id, account_type
    INTO v_account_id, v_account_type
    FROM public.accounts
    WHERE user_id = v_user_id
      AND lower(trim(bank_name)) = lower(trim(p_bank_name))
      AND (
          upper(trim(account_number_mask)) = v_clean_mask
          OR (length(v_norm_mask) = 4 AND v_norm_mask <> '0000'
              AND right(regexp_replace(upper(account_number_mask), '[^0-9A-Z]', '', 'g'), 4) = v_norm_mask)
      )
    LIMIT 1;

    IF v_account_id IS NULL THEN
        INSERT INTO public.accounts (
            user_id, bank_name, account_number_mask, account_type,
            opening_balance, initial_balance, current_balance, available_balance,
            balance_source, account_status, mapping_status, last_synced_at
        ) VALUES (
            v_user_id,
            p_bank_name,
            v_clean_mask,
            v_account_type,
            0.00, 0.00, 0.00,
            CASE WHEN v_account_type = 'CREDIT_CARD' THEN p_parsed_available_balance ELSE 0.00 END,
            CASE WHEN v_account_type <> 'CREDIT_CARD' AND p_parsed_available_balance IS NOT NULL THEN 'BANK_REPORTED' ELSE 'CALCULATED' END,
            CASE WHEN v_mapping_status = 'NEEDS_ACCOUNT_MAPPING' THEN 'NEEDS_ACCOUNT_MAPPING' ELSE 'ACTIVE' END,
            v_mapping_status,
            p_transaction_date
        )
        RETURNING id INTO v_account_id;
    END IF;

    -- 4. Strict two-leg internal transfer detection
    --    Never pair conflicting reference IDs or USER-rejected transfers; require ref match or transfer evidence
    v_transfer_status := CASE WHEN v_final_type IN ('TRANSFER', 'CC_BILL_PAYMENT') THEN 'UNMATCHED_TRANSFER' ELSE NULL END;
    v_has_evidence := v_final_type IN ('TRANSFER', 'CC_BILL_PAYMENT')
        OR lower(COALESCE(p_merchant, '')) ~ '(self|own a/c|own account|internal|transfer|cred|cc bill|card payment|imdbps|neft|rtgs)';

    IF NOT v_is_refund AND v_tx_status NOT IN ('FAILED', 'REVERSED') AND v_account_id IS NOT NULL THEN
        v_opposite_dir := CASE WHEN p_direction = 'DEBIT' THEN 'CREDIT'::transaction_direction ELSE 'DEBIT'::transaction_direction END;
        SELECT t.id, t.account_id, t.transaction_date
        INTO v_partner_id, v_partner_account_id, v_partner_date
        FROM public.transactions t
        JOIN public.accounts a ON a.id = t.account_id
        WHERE t.user_id = v_user_id
          AND t.account_id IS NOT NULL
          AND t.account_id <> v_account_id
          AND t.direction = v_opposite_dir
          AND ABS(t.amount - p_amount) <= 0.01
          AND ABS(EXTRACT(EPOCH FROM (t.transaction_date - p_transaction_date))) <= 86400
          AND COALESCE(t.transaction_status, 'COMPLETED') NOT IN ('FAILED', 'REVERSED')
          AND COALESCE(t.duplicate_status, 'UNIQUE') <> 'EXACT_DUPLICATE'
          AND COALESCE(t.is_refund, FALSE) = FALSE
          AND COALESCE(t.transfer_status, '') <> 'NOT_A_TRANSFER'
          AND t.linked_transaction_id IS NULL
          AND (
              v_clean_ref IS NULL OR t.reference_id IS NULL
              OR length(v_clean_ref) < 6 OR length(trim(t.reference_id)) < 6
              OR upper(trim(t.reference_id)) = v_clean_ref
          )
          AND (
              (v_clean_ref IS NOT NULL AND length(v_clean_ref) >= 6 AND upper(trim(t.reference_id)) = v_clean_ref)
              OR (v_has_evidence AND (
                  t.transaction_type IN ('TRANSFER', 'CC_BILL_PAYMENT')
                  OR lower(COALESCE(t.merchant, '')) ~ '(self|own a/c|own account|internal|transfer|cred|cc bill|card payment)'
                  OR a.account_type = 'CREDIT_CARD'
                  OR v_account_type = 'CREDIT_CARD'
              ))
          )
        ORDER BY
          CASE WHEN v_clean_ref IS NOT NULL AND upper(trim(t.reference_id)) = v_clean_ref THEN 0 ELSE 1 END,
          ABS(EXTRACT(EPOCH FROM (t.transaction_date - p_transaction_date))) ASC
        LIMIT 1;

        IF v_partner_id IS NOT NULL THEN
            v_is_self_transfer := TRUE;
            v_is_excluded := TRUE;
            v_transfer_status := 'MATCHED_TRANSFER';
            IF v_final_type <> 'CC_BILL_PAYMENT' THEN
                SELECT account_type INTO v_partner_acc_type FROM public.accounts WHERE id = v_partner_account_id;
                v_final_type := CASE
                    WHEN v_account_type = 'CREDIT_CARD' OR v_partner_acc_type = 'CREDIT_CARD'
                    THEN 'CC_BILL_PAYMENT'::transaction_type
                    ELSE 'TRANSFER'::transaction_type
                END;
            END IF;
        END IF;
    END IF;

    -- 5. Insert transaction (privacy-first)
    INSERT INTO public.transactions (
        user_id, account_id, category_id, amount, direction, transaction_type,
        merchant, payment_mode, reference_id, sms_fingerprint,
        parsed_available_balance, is_self_transfer, is_refund, is_excluded_from_totals,
        linked_transaction_id, transfer_status, transaction_date,
        currency, transaction_source, transaction_status, target_card_mask, updated_at
    ) VALUES (
        v_user_id, v_account_id, p_category_id, p_amount, p_direction, v_final_type,
        COALESCE(NULLIF(trim(p_merchant), ''), 'Bank Transaction'),
        COALESCE(NULLIF(trim(p_payment_mode), ''), 'UPI'),
        v_clean_ref,
        p_sms_fingerprint,
        p_parsed_available_balance,
        v_is_self_transfer,
        v_is_refund,
        v_is_excluded,
        v_partner_id,
        v_transfer_status,
        p_transaction_date,
        v_currency,
        v_tx_source,
        v_tx_status,
        NULLIF(upper(trim(COALESCE(p_target_card_mask, ''))), ''),
        NOW()
    )
    RETURNING id INTO v_tx_id;

    -- 6. Link partner leg & record transfer if matched
    IF v_partner_id IS NOT NULL THEN
        UPDATE public.transactions
        SET linked_transaction_id = v_tx_id,
            is_self_transfer = TRUE,
            is_excluded_from_totals = TRUE,
            transfer_status = 'MATCHED_TRANSFER',
            transaction_type = CASE
                WHEN transaction_type = 'CC_BILL_PAYMENT' OR v_final_type = 'CC_BILL_PAYMENT' THEN 'CC_BILL_PAYMENT'::transaction_type
                ELSE 'TRANSFER'::transaction_type
            END,
            updated_at = NOW()
        WHERE id = v_partner_id AND user_id = v_user_id;

        INSERT INTO public.transfers (
            user_id, source_account_id, destination_account_id,
            debit_transaction_id, credit_transaction_id,
            amount, transfer_type, status, reference_id, transfer_date
        ) VALUES (
            v_user_id,
            CASE WHEN p_direction = 'DEBIT' THEN v_account_id ELSE (SELECT account_id FROM public.transactions WHERE id = v_partner_id) END,
            CASE WHEN p_direction = 'CREDIT' THEN v_account_id ELSE (SELECT account_id FROM public.transactions WHERE id = v_partner_id) END,
            CASE WHEN p_direction = 'DEBIT' THEN v_tx_id ELSE v_partner_id END,
            CASE WHEN p_direction = 'CREDIT' THEN v_tx_id ELSE v_partner_id END,
            p_amount,
            CASE WHEN v_final_type = 'CC_BILL_PAYMENT' THEN 'BANK_TO_CARD' ELSE 'BANK_TO_BANK' END,
            'MATCHED_TRANSFER',
            v_clean_ref,
            LEAST(p_transaction_date, COALESCE(v_partner_date, p_transaction_date))
        );
    END IF;

    -- 7. Record bank-reported snapshot & deterministically recalculate account balance (handles late SMS)
    IF p_parsed_available_balance IS NOT NULL AND v_account_type <> 'CREDIT_CARD' AND v_tx_status NOT IN ('FAILED', 'REVERSED') THEN
        INSERT INTO public.account_balance_snapshots (
            user_id, account_id, reported_balance, calculated_balance_at_snapshot,
            discrepancy_amount, source_transaction_id, snapshot_at
        ) VALUES (
            v_user_id, v_account_id, p_parsed_available_balance, p_parsed_available_balance,
            0.00, v_tx_id, p_transaction_date
        );
    END IF;

    v_recalc := public.recalculate_account_balance(v_user_id, v_account_id);

    -- 8. Audit & sync state updates
    INSERT INTO public.sms_processing_logs (
        user_id, device_id, sender, status, reason,
        extracted_type, extracted_amount, extracted_bank, extracted_date,
        reference_id, sms_fingerprint
    ) VALUES (
        v_user_id, v_device_key, p_sender, 'PROCESSED', 'Transaction extracted and synced',
        v_final_type::TEXT, p_amount, p_bank_name, p_transaction_date,
        v_clean_ref, p_sms_fingerprint
    );

    INSERT INTO public.sms_sync_state (
        user_id, device_id, historical_scan_status, last_processed_at, monitoring_status, updated_at
    ) VALUES (
        v_user_id,
        v_device_key,
        CASE WHEN v_tx_source = 'HISTORICAL_SMS' THEN 'IN_PROGRESS' ELSE 'PENDING' END,
        NOW(),
        'ACTIVE',
        NOW()
    )
    ON CONFLICT (user_id, device_id) DO UPDATE SET
        last_processed_at = NOW(),
        monitoring_status = 'ACTIVE',
        updated_at = NOW();

    INSERT INTO public.automation_logs (
        user_id, device_id, process_type, process_status, details
    ) VALUES (
        v_user_id, v_device_key, 'SMS_INGEST', 'SUCCESS',
        format('Ingested %s %s transaction from %s', p_direction::TEXT, p_amount::TEXT, p_bank_name)
    );

    RETURN jsonb_build_object(
        'status', 'PROCESSED',
        'account_id', v_account_id,
        'transaction_id', v_tx_id,
        'recalculation', v_recalc
    );
END;
$$;

REVOKE ALL ON FUNCTION public.device_sync_ingest_transaction(
    TEXT, TEXT, TEXT, NUMERIC, transaction_direction, transaction_type,
    TEXT, TEXT, account_type, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, TIMESTAMPTZ, UUID,
    VARCHAR, VARCHAR, VARCHAR, TEXT
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.device_sync_ingest_transaction(
    TEXT, TEXT, TEXT, NUMERIC, transaction_direction, transaction_type,
    TEXT, TEXT, account_type, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, TIMESTAMPTZ, UUID,
    VARCHAR, VARCHAR, VARCHAR, TEXT
) TO anon, authenticated, service_role;
