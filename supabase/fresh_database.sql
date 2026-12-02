-- ============================================================================
-- MONETRA (MONZI 2.0 / 2.1): COMPLETE FRESH DATABASE SCHEMA (SUPABASE / POSTGRES)
-- ============================================================================
-- Consolidated, self-contained setup script for a brand-new Supabase project.
-- Combines base schema, auth profile trigger & backfill, Monzi 2.1 ledger
-- extensions, CRUD/enum additions, Financial Engine 006 upgrade (credit card
-- polarity, transfer auto-matching, balance snapshots, idempotency), Realtime
-- publication, strict per-user RLS policies, and default category seed data.
--
-- Usage:
--   1. Open Supabase Dashboard -> SQL Editor -> New Query
--   2. Paste this entire file and click Run
-- ============================================================================

-- 1. EXTENSIONS
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. ENUMS FOR STRICT DATA CONSISTENCY
DO $$ BEGIN
    CREATE TYPE transaction_direction AS ENUM ('CREDIT', 'DEBIT');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE transaction_type AS ENUM (
        'EXPENSE',
        'INCOME',
        'TRANSFER',
        'REFUND',
        'REVERSAL',
        'INVESTMENT',
        'CC_BILL_PAYMENT',
        'CC_PURCHASE',
        'INTEREST',
        'BANK_CHARGES',
        'ATM_WITHDRAWAL',
        'CASH_DEPOSIT',
        'CASH_WITHDRAWAL',
        'OTHER',
        'UNCLASSIFIED'
    );
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE account_type AS ENUM ('SAVINGS', 'CURRENT', 'CREDIT_CARD', 'WALLET');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- ============================================================================
-- 3. CORE TABLES
-- ============================================================================

-- 3.1 User Profiles (Per-user metadata & Android device sync token)
CREATE TABLE IF NOT EXISTS public.user_profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name VARCHAR(120),
    email VARCHAR(255),
    currency VARCHAR(10) DEFAULT 'INR',
    sms_permission VARCHAR(20) DEFAULT 'prompt',
    biometric_enabled BOOLEAN DEFAULT FALSE,
    device_sync_token VARCHAR(64) UNIQUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3.2 WebAuthn Credentials (Biometric Fingerprint / Face ID)
CREATE TABLE IF NOT EXISTS public.webauthn_credentials (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    credential_id TEXT UNIQUE NOT NULL,
    public_key_spki TEXT NOT NULL,
    algorithm INTEGER NOT NULL DEFAULT -7,
    device_name VARCHAR(120),
    counter BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    last_used_at TIMESTAMPTZ
);

-- 3.3 Accounts (Savings, Current, Credit Cards, Wallets)
CREATE TABLE IF NOT EXISTS public.accounts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid(),
    bank_name VARCHAR(50) NOT NULL,
    account_name VARCHAR(80),
    account_number_mask VARCHAR(10) NOT NULL,
    account_type account_type NOT NULL DEFAULT 'SAVINGS',
    initial_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    available_balance NUMERIC(14, 2),
    balance_source VARCHAR(24) NOT NULL DEFAULT 'CALCULATED',
    reconciliation_status VARCHAR(32) NOT NULL DEFAULT 'CALCULATED_ONLY',
    credit_limit NUMERIC(14, 2),
    statement_day INTEGER,
    due_day INTEGER,
    billing_cycle VARCHAR(32),
    account_status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    last_synced_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_accounts_user_bank_mask UNIQUE (user_id, bank_name, account_number_mask)
);

-- 3.4 Categories (Shared taxonomy + user-extensible categories)
CREATE TABLE IF NOT EXISTS public.categories (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(50) UNIQUE NOT NULL,
    icon VARCHAR(30),
    color VARCHAR(20) DEFAULT '#2563EB',
    is_income BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3.5 Transactions Ledger
CREATE TABLE IF NOT EXISTS public.transactions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid(),
    account_id UUID REFERENCES public.accounts(id) ON DELETE CASCADE,
    category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
    amount NUMERIC(14, 2) NOT NULL,
    direction transaction_direction NOT NULL,
    transaction_type transaction_type NOT NULL DEFAULT 'UNCLASSIFIED',
    merchant VARCHAR(100),
    payment_mode VARCHAR(20) DEFAULT 'UPI',
    reference_id VARCHAR(100),
    sms_fingerprint VARCHAR(64) NOT NULL,
    idempotency_key VARCHAR(120),
    parsed_available_balance NUMERIC(14, 2),
    confidence_score NUMERIC(4, 3) NOT NULL DEFAULT 1.000,
    duplicate_status VARCHAR(24) NOT NULL DEFAULT 'UNIQUE',
    transfer_status VARCHAR(24),
    refund_status VARCHAR(24),
    is_self_transfer BOOLEAN NOT NULL DEFAULT FALSE,
    is_refund BOOLEAN NOT NULL DEFAULT FALSE,
    is_excluded_from_totals BOOLEAN NOT NULL DEFAULT FALSE,
    linked_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
    transfer_group_id UUID,
    notes TEXT,
    currency VARCHAR(10) NOT NULL DEFAULT 'INR',
    transaction_source VARCHAR(30) NOT NULL DEFAULT 'INCOMING_SMS',
    transaction_status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED',
    transaction_date TIMESTAMPTZ NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reconciled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_transactions_user_fingerprint UNIQUE (user_id, sms_fingerprint)
);

-- ============================================================================
-- 4. RECONCILIATION, TRANSFERS, REFUNDS, CREDIT CARDS & BUDGETS
-- ============================================================================

-- 4.1 Account Balance Snapshots
CREATE TABLE IF NOT EXISTS public.account_balance_snapshots (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    reported_balance NUMERIC(14, 2) NOT NULL,
    calculated_balance_at_snapshot NUMERIC(14, 2),
    discrepancy_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    source_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
    snapshot_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4.2 Account Balance Adjustments
CREATE TABLE IF NOT EXISTS public.account_balance_adjustments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    adjustment_amount NUMERIC(14, 2) NOT NULL,
    reason TEXT NOT NULL,
    approved BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4.3 Internal Transfers (Bank-to-Bank & Bank-to-Card)
CREATE TABLE IF NOT EXISTS public.transfers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    source_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
    destination_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
    debit_transaction_id UUID REFERENCES public.transactions(id) ON DELETE CASCADE,
    credit_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
    amount NUMERIC(14, 2) NOT NULL,
    transfer_type VARCHAR(32) NOT NULL DEFAULT 'BANK_TO_BANK',
    status VARCHAR(24) NOT NULL DEFAULT 'MATCHED',
    reference_id VARCHAR(100),
    transfer_date TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4.4 Refunds
CREATE TABLE IF NOT EXISTS public.refunds (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    refund_transaction_id UUID NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
    original_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
    refund_type VARCHAR(24) NOT NULL DEFAULT 'UNMATCHED',
    refund_amount NUMERIC(14, 2) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'REFUND_DETECTED',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4.5 Credit Card Statements
CREATE TABLE IF NOT EXISTS public.credit_card_statements (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    statement_period VARCHAR(32) NOT NULL,
    statement_date DATE NOT NULL,
    total_due NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    minimum_due NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    due_date DATE,
    paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    payment_status VARCHAR(24) NOT NULL DEFAULT 'UPCOMING',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_cc_stmt_account_period UNIQUE (account_id, statement_period)
);

-- 4.6 Credit Card Payments
CREATE TABLE IF NOT EXISTS public.credit_card_payments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    card_account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    source_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
    statement_id UUID REFERENCES public.credit_card_statements(id) ON DELETE SET NULL,
    transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
    amount NUMERIC(14, 2) NOT NULL,
    payment_date TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4.7 Budgets
CREATE TABLE IF NOT EXISTS public.budgets (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name VARCHAR(80) NOT NULL,
    category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
    monthly_limit NUMERIC(14, 2) NOT NULL,
    start_month VARCHAR(7) NOT NULL,
    alert_threshold INTEGER NOT NULL DEFAULT 80,
    carry_forward BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4.8 Budget Alerts
CREATE TABLE IF NOT EXISTS public.budget_alerts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    budget_id UUID NOT NULL REFERENCES public.budgets(id) ON DELETE CASCADE,
    month_key VARCHAR(7) NOT NULL,
    threshold_pct INTEGER NOT NULL,
    usage_pct NUMERIC(6, 2) NOT NULL,
    spent_amount NUMERIC(14, 2) NOT NULL,
    message TEXT NOT NULL,
    acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
    triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(budget_id, month_key, threshold_pct)
);

-- ============================================================================
-- 5. SMS AUTOMATION, SYNC QUEUE, DEVICES, RULES & SYSTEM SETTINGS
-- ============================================================================

-- 5.1 SMS Processing Logs (Privacy-first: NO raw SMS body stored)
CREATE TABLE IF NOT EXISTS public.sms_processing_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id VARCHAR(80),
    sender VARCHAR(60),
    status VARCHAR(24) NOT NULL,
    reason TEXT,
    extracted_type VARCHAR(16),
    extracted_amount NUMERIC(14, 2),
    extracted_bank VARCHAR(60),
    extracted_date TIMESTAMPTZ,
    reference_id VARCHAR(100),
    sms_fingerprint VARCHAR(64),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5.2 SMS Import Runs
CREATE TABLE IF NOT EXISTS public.sms_import_runs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id VARCHAR(120) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'NOT_STARTED',
    total_examined INTEGER NOT NULL DEFAULT 0,
    financial_detected INTEGER NOT NULL DEFAULT 0,
    imported_count INTEGER NOT NULL DEFAULT 0,
    duplicate_skipped INTEGER NOT NULL DEFAULT 0,
    ignored_count INTEGER NOT NULL DEFAULT 0,
    review_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    checkpoint_ts BIGINT NOT NULL DEFAULT 0,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

-- 5.3 SMS Parser Failures (Privacy-safe: NO raw SMS text)
CREATE TABLE IF NOT EXISTS public.sms_parser_failures (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id VARCHAR(120),
    sender VARCHAR(60),
    error_reason TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5.4 Transaction Rules (User-defined auto-categorization)
CREATE TABLE IF NOT EXISTS public.transaction_rules (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    matching_rule VARCHAR(160) NOT NULL,
    category_id UUID REFERENCES public.categories(id) ON DELETE CASCADE,
    priority INTEGER NOT NULL DEFAULT 10,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5.5 Registered Devices
CREATE TABLE IF NOT EXISTS public.devices (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_identifier VARCHAR(120) NOT NULL,
    platform VARCHAR(30) NOT NULL,
    app_version VARCHAR(30),
    last_seen_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, device_identifier)
);

-- 5.6 SMS Sync State
CREATE TABLE IF NOT EXISTS public.sms_sync_state (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id VARCHAR(120) NOT NULL,
    historical_scan_status VARCHAR(24) DEFAULT 'PENDING',
    last_processed_message TEXT,
    last_processed_at TIMESTAMPTZ,
    monitoring_status VARCHAR(24) DEFAULT 'INACTIVE',
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, device_id)
);

-- 5.7 Sync Queue (Offline retry audit queue)
CREATE TABLE IF NOT EXISTS public.sync_queue (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    local_transaction_id VARCHAR(120) NOT NULL,
    transaction_payload JSONB NOT NULL,
    sync_status VARCHAR(24) DEFAULT 'SYNCED',
    retry_count INTEGER DEFAULT 0,
    last_attempt_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5.8 Automation Logs
CREATE TABLE IF NOT EXISTS public.automation_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id VARCHAR(120),
    process_type VARCHAR(40) NOT NULL,
    process_status VARCHAR(24) NOT NULL,
    error_code VARCHAR(40),
    details TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5.9 App Settings
CREATE TABLE IF NOT EXISTS public.app_settings (
    key VARCHAR(50) PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 6. PERFORMANCE & UNIQUE INDEXES
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_accounts_user ON public.accounts (user_id);

CREATE INDEX IF NOT EXISTS idx_transactions_date ON public.transactions (transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON public.transactions (user_id, transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_user_ref ON public.transactions (user_id, reference_id);
CREATE INDEX IF NOT EXISTS idx_transactions_account ON public.transactions (account_id);
CREATE INDEX IF NOT EXISTS idx_transactions_user_account_date ON public.transactions (user_id, account_id, transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_type ON public.transactions (transaction_type);
CREATE INDEX IF NOT EXISTS idx_transactions_user_type_date ON public.transactions (user_id, transaction_type, transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_user_status ON public.transactions (user_id, transaction_status, duplicate_status);
CREATE INDEX IF NOT EXISTS idx_transactions_category ON public.transactions (category_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_user_idempotency
    ON public.transactions (user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_balance_snapshots_user_acc ON public.account_balance_snapshots (user_id, account_id, snapshot_at DESC);
CREATE INDEX IF NOT EXISTS idx_balance_adjustments_user_acc ON public.account_balance_adjustments (user_id, account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_user_date ON public.transfers (user_id, transfer_date DESC);
CREATE INDEX IF NOT EXISTS idx_refunds_user_tx ON public.refunds (user_id, refund_transaction_id);
CREATE INDEX IF NOT EXISTS idx_cc_statements_user_acc ON public.credit_card_statements (user_id, account_id, statement_date DESC);
CREATE INDEX IF NOT EXISTS idx_cc_payments_user_card ON public.credit_card_payments (user_id, card_account_id, payment_date DESC);
CREATE INDEX IF NOT EXISTS idx_budgets_user_status ON public.budgets (user_id, status);
CREATE INDEX IF NOT EXISTS idx_budget_alerts_user_date ON public.budget_alerts (user_id, triggered_at DESC);

CREATE INDEX IF NOT EXISTS idx_webauthn_user ON public.webauthn_credentials (user_id);
CREATE INDEX IF NOT EXISTS idx_sms_logs_user_date ON public.sms_processing_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sms_import_runs_user_date ON public.sms_import_runs (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sms_parser_failures_user_date ON public.sms_parser_failures (user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_transaction_rules_user_priority ON public.transaction_rules (user_id, enabled, priority ASC);
CREATE INDEX IF NOT EXISTS idx_devices_user_last_seen ON public.devices (user_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_sms_sync_state_user_updated ON public.sms_sync_state (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_queue_user_status ON public.sync_queue (user_id, sync_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_logs_user_date ON public.automation_logs (user_id, created_at DESC);

-- ============================================================================
-- 7. SECURITY DEFINER RPCs (ANDROID SYNC WORKER)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.resolve_device_sync_user(p_token TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT id
    FROM public.user_profiles
    WHERE p_token IS NOT NULL
      AND length(trim(p_token)) > 0
      AND device_sync_token = trim(p_token)
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_device_sync_user(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_device_sync_user(TEXT) TO anon, authenticated, service_role;

DROP FUNCTION IF EXISTS public.device_sync_ingest_transaction(
    TEXT, TEXT, TEXT, NUMERIC, transaction_direction, transaction_type,
    TEXT, TEXT, account_type, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, TIMESTAMPTZ, UUID
);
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

    -- 4. Cross-account internal transfer detection (within 24h, same amount, opposite direction, different account)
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

-- ============================================================================
-- 8. AUTH USER PROFILE TRIGGER & EXISTING USER BACKFILL
-- ============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.user_profiles (
        id,
        full_name,
        email,
        currency,
        sms_permission,
        biometric_enabled,
        device_sync_token
    )
    VALUES (
        NEW.id,
        COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', split_part(COALESCE(NEW.email, ''), '@', 1)),
        NEW.email,
        COALESCE(NEW.raw_user_meta_data->>'currency', 'INR'),
        COALESCE(NEW.raw_user_meta_data->>'sms_permission', 'prompt'),
        COALESCE((NEW.raw_user_meta_data->>'biometric_enabled')::BOOLEAN, FALSE),
        substr(replace(gen_random_uuid()::TEXT || gen_random_uuid()::TEXT, '-', ''), 1, 48)
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

INSERT INTO public.user_profiles (
    id,
    full_name,
    email,
    currency,
    sms_permission,
    biometric_enabled,
    device_sync_token
)
SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', split_part(COALESCE(u.email, ''), '@', 1)),
    u.email,
    COALESCE(u.raw_user_meta_data->>'currency', 'INR'),
    COALESCE(u.raw_user_meta_data->>'sms_permission', 'prompt'),
    COALESCE((u.raw_user_meta_data->>'biometric_enabled')::BOOLEAN, FALSE),
    substr(replace(gen_random_uuid()::TEXT || gen_random_uuid()::TEXT, '-', ''), 1, 48)
FROM auth.users u
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 9. SUPABASE REALTIME PUBLICATION
-- ============================================================================

DO $$
DECLARE
    rt_tbl TEXT;
BEGIN
    FOREACH rt_tbl IN ARRAY ARRAY[
        'transactions',
        'accounts',
        'transfers',
        'credit_card_payments',
        'categories'
    ]
    LOOP
        BEGIN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', rt_tbl);
        EXCEPTION
            WHEN duplicate_object THEN null;
            WHEN undefined_object THEN null;
        END;
    END LOOP;
END $$;

-- ============================================================================
-- 10. ROW LEVEL SECURITY (STRICT PER-USER ISOLATION ACROSS ALL 22 TABLES)
-- ============================================================================

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webauthn_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_balance_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_balance_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_card_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_card_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_processing_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_parser_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automation_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

-- User Profiles (scoped by id = auth.uid())
DROP POLICY IF EXISTS "Users can select own profile" ON public.user_profiles;
DROP POLICY IF EXISTS "Users can insert own profile" ON public.user_profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON public.user_profiles;

CREATE POLICY "Users can select own profile" ON public.user_profiles
    FOR SELECT TO authenticated USING (auth.uid() = id);
CREATE POLICY "Users can insert own profile" ON public.user_profiles
    FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);
CREATE POLICY "Users can update own profile" ON public.user_profiles
    FOR UPDATE TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- Categories (shared taxonomy, authenticated read/insert/update/delete)
DROP POLICY IF EXISTS "Authenticated users can read categories" ON public.categories;
DROP POLICY IF EXISTS "Authenticated users can insert categories" ON public.categories;
DROP POLICY IF EXISTS "Authenticated users can update categories" ON public.categories;
DROP POLICY IF EXISTS "Authenticated users can delete categories" ON public.categories;

CREATE POLICY "Authenticated users can read categories" ON public.categories
    FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
CREATE POLICY "Authenticated users can insert categories" ON public.categories
    FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);
CREATE POLICY "Authenticated users can update categories" ON public.categories
    FOR UPDATE TO authenticated USING (auth.uid() IS NOT NULL) WITH CHECK (auth.uid() IS NOT NULL);
CREATE POLICY "Authenticated users can delete categories" ON public.categories
    FOR DELETE TO authenticated USING (auth.uid() IS NOT NULL);

-- App Settings (authenticated read only)
DROP POLICY IF EXISTS "Authenticated users can read app_settings" ON public.app_settings;
CREATE POLICY "Authenticated users can read app_settings" ON public.app_settings
    FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

-- All 19 user_id-scoped tables
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'webauthn_credentials',
        'accounts',
        'transactions',
        'account_balance_snapshots',
        'account_balance_adjustments',
        'transfers',
        'refunds',
        'credit_card_statements',
        'credit_card_payments',
        'budgets',
        'budget_alerts',
        'sms_processing_logs',
        'sms_import_runs',
        'sms_parser_failures',
        'transaction_rules',
        'devices',
        'sms_sync_state',
        'sync_queue',
        'automation_logs'
    ]
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS "Users select own %1$s" ON public.%1$s', tbl);
        EXECUTE format('DROP POLICY IF EXISTS "Users insert own %1$s" ON public.%1$s', tbl);
        EXECUTE format('DROP POLICY IF EXISTS "Users update own %1$s" ON public.%1$s', tbl);
        EXECUTE format('DROP POLICY IF EXISTS "Users delete own %1$s" ON public.%1$s', tbl);

        EXECUTE format('CREATE POLICY "Users select own %1$s" ON public.%1$s FOR SELECT TO authenticated USING (auth.uid() = user_id)', tbl);
        EXECUTE format('CREATE POLICY "Users insert own %1$s" ON public.%1$s FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id)', tbl);
        EXECUTE format('CREATE POLICY "Users update own %1$s" ON public.%1$s FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)', tbl);
        EXECUTE format('CREATE POLICY "Users delete own %1$s" ON public.%1$s FOR DELETE TO authenticated USING (auth.uid() = user_id)', tbl);
    END LOOP;
END $$;

-- ============================================================================
-- 11. DEFAULT SEED CATEGORIES (19 FRD CATEGORIES)
-- ============================================================================

INSERT INTO public.categories (name, icon, color, is_income) VALUES
-- Income Categories
('Salary', 'Briefcase', '#16A34A', TRUE),
('Business Income', 'Building2', '#10B981', TRUE),
('Interest', 'Percent', '#84CC16', TRUE),
('Cashback', 'Gift', '#06B6D4', TRUE),
('Refund', 'RotateCcw', '#6366F1', TRUE),
('Other Income', 'Wallet', '#059669', TRUE),

-- Expense Categories
('Food & Dining', 'Utensils', '#F59E0B', FALSE),
('Shopping', 'ShoppingCart', '#EC4899', FALSE),
('Travel & Transport', 'Car', '#3B82F6', FALSE),
('Bills & Utilities', 'Zap', '#8B5CF6', FALSE),
('Entertainment', 'Film', '#6366F1', FALSE),
('Healthcare', 'HeartPulse', '#EF4444', FALSE),
('Education', 'GraduationCap', '#0EA5E9', FALSE),
('EMI & Loan Payments', 'Landmark', '#F97316', FALSE),
('Subscriptions', 'Repeat', '#A855F7', FALSE),
('Lifestyle', 'Sparkles', '#EC4899', FALSE),
('Investments', 'TrendingUp', '#06B6D4', FALSE),
('Groceries', 'ShoppingBag', '#10B981', FALSE),
('Other Expenses', 'CreditCard', '#94A3B8', FALSE)
ON CONFLICT (name) DO NOTHING;
