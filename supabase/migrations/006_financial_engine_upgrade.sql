-- ========================================================
-- MONETRA (MONZI) MIGRATION 006: FINANCIAL LOGIC, TRANSFER ENGINE,
-- CREDIT CARD POLARITY, IDEMPOTENCY & PERFORMANCE INDEXES
-- Idempotent migration — preserves all existing user data.
-- ========================================================

-- 1. Ensure all required transaction_type enum values exist
DO $$ BEGIN
    ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'REVERSAL';
    ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'CC_PURCHASE';
    ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'INTEREST';
    ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'BANK_CHARGES';
    ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'ATM_WITHDRAWAL';
    ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'CASH_DEPOSIT';
    ALTER TYPE transaction_type ADD VALUE IF NOT EXISTS 'OTHER';
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- 2. Extend public.accounts with available_balance & backfill opening_balance
ALTER TABLE public.accounts
    ADD COLUMN IF NOT EXISTS available_balance NUMERIC(14, 2);

UPDATE public.accounts
SET opening_balance = COALESCE(NULLIF(opening_balance, 0), initial_balance, 0),
    initial_balance = COALESCE(NULLIF(initial_balance, 0), opening_balance, 0)
WHERE opening_balance IS DISTINCT FROM initial_balance
  AND (opening_balance = 0 OR initial_balance = 0);

-- 3. Extend public.transactions with flags required by analytics, transfers & idempotency
ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS is_self_transfer BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS is_refund BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS transfer_group_id UUID,
    ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(120);

-- Backfill flags cleanly from existing transaction_type values
UPDATE public.transactions
SET is_self_transfer = TRUE,
    is_excluded_from_totals = TRUE
WHERE transaction_type IN ('TRANSFER', 'CC_BILL_PAYMENT')
  AND (is_self_transfer = FALSE OR is_excluded_from_totals = FALSE);

UPDATE public.transactions
SET is_refund = TRUE
WHERE transaction_type IN ('REFUND', 'REVERSAL')
  AND is_refund = FALSE;

-- Partial unique index for manual / offline retry idempotency
CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_user_idempotency
    ON public.transactions (user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- 4. Composite performance indexes for ledger pagination & analytics
CREATE INDEX IF NOT EXISTS idx_transactions_user_account_date
    ON public.transactions (user_id, account_id, transaction_date DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_user_type_date
    ON public.transactions (user_id, transaction_type, transaction_date DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_user_status
    ON public.transactions (user_id, transaction_status, duplicate_status);

-- 5. Enable Realtime for transfers, credit_card_payments, and categories
DO $$ BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.transfers;
EXCEPTION
    WHEN duplicate_object THEN null;
    WHEN undefined_object THEN null;
END $$;

DO $$ BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.credit_card_payments;
EXCEPTION
    WHEN duplicate_object THEN null;
    WHEN undefined_object THEN null;
END $$;

DO $$ BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.categories;
EXCEPTION
    WHEN duplicate_object THEN null;
    WHEN undefined_object THEN null;
END $$;

-- 6. Upgrade device_sync_ingest_transaction RPC with:
--    - Proper CREDIT_CARD balance polarity & Avl Lmt handling
--    - Cross-account internal transfer auto-matching
--    - Balance snapshot recording
--    - Full is_self_transfer / is_refund flag persistence
DROP FUNCTION IF EXISTS public.device_sync_ingest_transaction(
    TEXT, TEXT, TEXT, NUMERIC, transaction_direction, transaction_type,
    TEXT, TEXT, account_type, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, TIMESTAMPTZ, UUID,
    VARCHAR, VARCHAR, VARCHAR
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
    p_currency VARCHAR DEFAULT 'INR'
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
    v_last_synced TIMESTAMPTZ;
    v_cur_balance NUMERIC(14, 2);
    v_dup_id UUID;
    v_new_balance NUMERIC(14, 2);
    v_balance_source VARCHAR(24);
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
    v_partner_date TIMESTAMPTZ;
    v_transfer_status VARCHAR(24);
    v_opposite_dir transaction_direction;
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
    v_final_type := COALESCE(p_transaction_type, CASE WHEN p_direction = 'CREDIT' THEN 'INCOME'::transaction_type ELSE 'EXPENSE'::transaction_type END);
    v_is_self_transfer := (v_final_type = 'TRANSFER' OR v_final_type = 'CC_BILL_PAYMENT');
    v_is_refund := (v_final_type = 'REFUND' OR v_final_type = 'REVERSAL');
    v_is_excluded := COALESCE(p_is_excluded_from_totals, FALSE) OR v_is_self_transfer;

    -- 1. Duplicate check by fingerprint
    SELECT id INTO v_dup_id
    FROM public.transactions
    WHERE user_id = v_user_id AND sms_fingerprint = p_sms_fingerprint
    LIMIT 1;

    -- 2. Secondary duplicate check by reference_id + amount + direction
    IF v_dup_id IS NULL AND p_reference_id IS NOT NULL AND length(trim(p_reference_id)) >= 6 THEN
        SELECT id INTO v_dup_id
        FROM public.transactions
        WHERE user_id = v_user_id
          AND reference_id = trim(p_reference_id)
          AND amount = p_amount
          AND direction = p_direction
          AND COALESCE(transaction_status, 'COMPLETED') <> 'FAILED'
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
            p_reference_id, p_sms_fingerprint
        );
        RETURN jsonb_build_object('status', 'DUPLICATE', 'reason', 'Duplicate transaction detected');
    END IF;

    -- 3. Upsert account safely with correct CREDIT_CARD vs Bank polarity
    SELECT id, account_type, current_balance, last_synced_at
    INTO v_account_id, v_account_type, v_cur_balance, v_last_synced
    FROM public.accounts
    WHERE user_id = v_user_id
      AND bank_name = p_bank_name
      AND account_number_mask = p_account_mask
    LIMIT 1;

    IF v_account_id IS NOT NULL THEN
        IF v_last_synced IS NULL OR p_transaction_date >= v_last_synced THEN
            IF v_account_type = 'CREDIT_CARD' THEN
                v_new_balance := CASE
                    WHEN p_direction = 'DEBIT' THEN COALESCE(v_cur_balance, 0) + p_amount
                    ELSE GREATEST(0, COALESCE(v_cur_balance, 0) - p_amount)
                END;
                UPDATE public.accounts
                SET current_balance = v_new_balance,
                    available_balance = COALESCE(p_parsed_available_balance, available_balance),
                    last_synced_at = p_transaction_date,
                    updated_at = NOW()
                WHERE id = v_account_id AND user_id = v_user_id;
            ELSE
                v_balance_source := CASE WHEN p_parsed_available_balance IS NOT NULL THEN 'BANK_REPORTED' ELSE 'CALCULATED' END;
                IF p_parsed_available_balance IS NOT NULL THEN
                    v_new_balance := p_parsed_available_balance;
                ELSIF p_direction = 'CREDIT' THEN
                    v_new_balance := COALESCE(v_cur_balance, 0) + p_amount;
                ELSE
                    v_new_balance := COALESCE(v_cur_balance, 0) - p_amount;
                END IF;

                UPDATE public.accounts
                SET current_balance = v_new_balance,
                    available_balance = v_new_balance,
                    balance_source = CASE WHEN p_parsed_available_balance IS NOT NULL THEN 'BANK_REPORTED' ELSE balance_source END,
                    last_synced_at = p_transaction_date,
                    updated_at = NOW()
                WHERE id = v_account_id AND user_id = v_user_id;
            END IF;
        END IF;
    ELSE
        IF v_account_type = 'CREDIT_CARD' THEN
            v_new_balance := CASE WHEN p_direction = 'DEBIT' THEN p_amount ELSE 0.00 END;
            INSERT INTO public.accounts (
                user_id, bank_name, account_number_mask, account_type,
                opening_balance, initial_balance, current_balance, available_balance,
                balance_source, account_status, last_synced_at
            ) VALUES (
                v_user_id, p_bank_name, p_account_mask, v_account_type,
                0.00, 0.00, v_new_balance, p_parsed_available_balance,
                'CALCULATED', 'ACTIVE', p_transaction_date
            )
            RETURNING id INTO v_account_id;
        ELSE
            v_balance_source := CASE WHEN p_parsed_available_balance IS NOT NULL THEN 'BANK_REPORTED' ELSE 'CALCULATED' END;
            v_new_balance := COALESCE(p_parsed_available_balance, CASE WHEN p_direction = 'CREDIT' THEN p_amount ELSE -p_amount END);
            INSERT INTO public.accounts (
                user_id, bank_name, account_number_mask, account_type,
                opening_balance, initial_balance, current_balance, available_balance,
                balance_source, account_status, last_synced_at
            ) VALUES (
                v_user_id, p_bank_name, p_account_mask, v_account_type,
                0.00, 0.00, v_new_balance, v_new_balance,
                v_balance_source, 'ACTIVE', p_transaction_date
            )
            RETURNING id INTO v_account_id;
        END IF;
    END IF;

    -- 4. Cross-account internal transfer detection (within 24h, same amount, opposite direction, diff account)
    v_transfer_status := CASE WHEN v_final_type IN ('TRANSFER', 'CC_BILL_PAYMENT') THEN 'UNMATCHED_TRANSFER' ELSE NULL END;
    IF NOT v_is_refund AND v_tx_status <> 'FAILED' AND v_account_id IS NOT NULL THEN
        v_opposite_dir := CASE WHEN p_direction = 'DEBIT' THEN 'CREDIT'::transaction_direction ELSE 'DEBIT'::transaction_direction END;
        SELECT t.id, t.account_id, t.transaction_date
        INTO v_partner_id, v_partner_account_id, v_partner_date
        FROM public.transactions t
        WHERE t.user_id = v_user_id
          AND t.account_id IS NOT NULL
          AND t.account_id <> v_account_id
          AND t.direction = v_opposite_dir
          AND ABS(t.amount - p_amount) <= 0.01
          AND ABS(EXTRACT(EPOCH FROM (t.transaction_date - p_transaction_date))) <= 86400
          AND COALESCE(t.transaction_status, 'COMPLETED') <> 'FAILED'
          AND COALESCE(t.duplicate_status, 'UNIQUE') <> 'EXACT_DUPLICATE'
          AND COALESCE(t.is_refund, FALSE) = FALSE
          AND t.linked_transaction_id IS NULL
        ORDER BY
          CASE WHEN p_reference_id IS NOT NULL AND t.reference_id = trim(p_reference_id) THEN 0 ELSE 1 END,
          ABS(EXTRACT(EPOCH FROM (t.transaction_date - p_transaction_date))) ASC
        LIMIT 1;

        IF v_partner_id IS NOT NULL THEN
            v_is_self_transfer := TRUE;
            v_is_excluded := TRUE;
            v_transfer_status := 'MATCHED_TRANSFER';
            IF v_final_type <> 'CC_BILL_PAYMENT' THEN
                v_final_type := 'TRANSFER';
            END IF;
        END IF;
    END IF;

    -- 5. Insert transaction (privacy-first: never stores raw SMS text)
    INSERT INTO public.transactions (
        user_id, account_id, category_id, amount, direction, transaction_type,
        merchant, payment_mode, reference_id, sms_fingerprint,
        parsed_available_balance, is_self_transfer, is_refund, is_excluded_from_totals,
        linked_transaction_id, transfer_status, transaction_date,
        currency, transaction_source, transaction_status, updated_at
    ) VALUES (
        v_user_id, v_account_id, p_category_id, p_amount, p_direction, v_final_type,
        COALESCE(NULLIF(trim(p_merchant), ''), 'Bank Transaction'),
        COALESCE(NULLIF(trim(p_payment_mode), ''), 'UPI'),
        NULLIF(trim(p_reference_id), ''),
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
            CASE WHEN p_direction = 'DEBIT' THEN v_account_id ELSE v_partner_account_id END,
            CASE WHEN p_direction = 'CREDIT' THEN v_account_id ELSE v_partner_account_id END,
            CASE WHEN p_direction = 'DEBIT' THEN v_tx_id ELSE v_partner_id END,
            CASE WHEN p_direction = 'CREDIT' THEN v_tx_id ELSE v_partner_id END,
            p_amount,
            CASE WHEN v_final_type = 'CC_BILL_PAYMENT' THEN 'BANK_TO_CARD' ELSE 'BANK_TO_BANK' END,
            'MATCHED_TRANSFER',
            NULLIF(trim(p_reference_id), ''),
            LEAST(p_transaction_date, COALESCE(v_partner_date, p_transaction_date))
        );
    END IF;

    -- 7. Record balance snapshot if bank reported balance is present on non-CC account
    IF p_parsed_available_balance IS NOT NULL AND v_account_type <> 'CREDIT_CARD' THEN
        INSERT INTO public.account_balance_snapshots (
            user_id, account_id, reported_balance, calculated_balance_at_snapshot,
            discrepancy_amount, source_transaction_id, snapshot_at
        ) VALUES (
            v_user_id, v_account_id, p_parsed_available_balance, v_new_balance,
            0.00, v_tx_id, p_transaction_date
        );
    END IF;

    -- 8. Audit & sync state updates
    INSERT INTO public.sms_processing_logs (
        user_id, device_id, sender, status, reason,
        extracted_type, extracted_amount, extracted_bank, extracted_date,
        reference_id, sms_fingerprint
    ) VALUES (
        v_user_id, v_device_key, p_sender, 'PROCESSED', 'Transaction extracted and synced',
        v_final_type::TEXT, p_amount, p_bank_name, p_transaction_date,
        p_reference_id, p_sms_fingerprint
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

    RETURN jsonb_build_object('status', 'PROCESSED', 'account_id', v_account_id, 'transaction_id', v_tx_id);
END;
$$;

REVOKE ALL ON FUNCTION public.device_sync_ingest_transaction(
    TEXT, TEXT, TEXT, NUMERIC, transaction_direction, transaction_type,
    TEXT, TEXT, account_type, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, TIMESTAMPTZ, UUID,
    VARCHAR, VARCHAR, VARCHAR
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.device_sync_ingest_transaction(
    TEXT, TEXT, TEXT, NUMERIC, transaction_direction, transaction_type,
    TEXT, TEXT, account_type, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, TIMESTAMPTZ, UUID,
    VARCHAR, VARCHAR, VARCHAR
) TO anon, authenticated, service_role;
