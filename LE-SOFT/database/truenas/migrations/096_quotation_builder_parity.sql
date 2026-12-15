-- ============================================================================
-- Migration 096: Quotation Builder Portal <-> Desktop Schema Parity
-- ============================================================================
-- Additive, idempotent migration aligning public.quotations & public.quotation_items
-- across TrueNAS production and local dev PostgreSQL so Desktop & Portal share
-- the single authoritative Quotation Builder data model without a second DB.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.quotations (
    id BIGSERIAL PRIMARY KEY,
    quote_number TEXT NOT NULL DEFAULT '',
    quote_date DATE NOT NULL DEFAULT CURRENT_DATE,
    valid_until DATE,
    company_name TEXT,
    customer_name TEXT,
    customer_address TEXT,
    customer_mobile TEXT,
    customer_email TEXT,
    concerned_name TEXT,
    concerned_phone TEXT,
    concerned_email TEXT,
    fitting_charge NUMERIC DEFAULT 0,
    delivery_charge NUMERIC DEFAULT 0,
    discount NUMERIC DEFAULT 0,
    grand_total NUMERIC DEFAULT 0,
    prepared_by TEXT,
    prepared_by_role TEXT,
    terms_json JSONB,
    notes TEXT,
    status TEXT DEFAULT 'Draft',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Align base + Portal Quotation Builder parity columns idempotently
ALTER TABLE public.quotations
    ADD COLUMN IF NOT EXISTS company_name TEXT,
    ADD COLUMN IF NOT EXISTS customer_address TEXT,
    ADD COLUMN IF NOT EXISTS customer_mobile TEXT,
    ADD COLUMN IF NOT EXISTS customer_email TEXT,
    ADD COLUMN IF NOT EXISTS concerned_name TEXT,
    ADD COLUMN IF NOT EXISTS concerned_phone TEXT,
    ADD COLUMN IF NOT EXISTS concerned_email TEXT,
    ADD COLUMN IF NOT EXISTS fitting_charge NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS delivery_charge NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS discount NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS prepared_by TEXT,
    ADD COLUMN IF NOT EXISTS prepared_by_role TEXT,
    ADD COLUMN IF NOT EXISTS terms_json JSONB,
    ADD COLUMN IF NOT EXISTS discount_type TEXT DEFAULT 'fixed',
    ADD COLUMN IF NOT EXISTS discount_value NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS advance_type TEXT DEFAULT 'percent',
    ADD COLUMN IF NOT EXISTS advance_value NUMERIC DEFAULT 80,
    ADD COLUMN IF NOT EXISTS valid_days INTEGER DEFAULT 5,
    ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'desktop',
    ADD COLUMN IF NOT EXISTS created_by_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS updated_by_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES public.billing_customers(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS display_settings JSONB DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'quotations_discount_type_check'
          AND conrelid = 'public.quotations'::regclass
    ) THEN
        ALTER TABLE public.quotations
            ADD CONSTRAINT quotations_discount_type_check
            CHECK (discount_type IS NULL OR discount_type IN ('fixed', 'percent'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'quotations_advance_type_check'
          AND conrelid = 'public.quotations'::regclass
    ) THEN
        ALTER TABLE public.quotations
            ADD CONSTRAINT quotations_advance_type_check
            CHECK (advance_type IS NULL OR advance_type IN ('fixed', 'percent'));
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.quotation_items (
    id BIGSERIAL PRIMARY KEY,
    quotation_id BIGINT NOT NULL REFERENCES public.quotations(id) ON DELETE CASCADE,
    sl_no INTEGER NOT NULL DEFAULT 1,
    image_path TEXT,
    item_name TEXT,
    specification TEXT,
    unit TEXT DEFAULT 'pcs',
    quantity NUMERIC DEFAULT 1,
    rate NUMERIC DEFAULT 0,
    amount NUMERIC GENERATED ALWAYS AS (COALESCE(quantity, 0) * COALESCE(rate, 0)) STORED,
    product_id BIGINT,
    product_source TEXT
);

ALTER TABLE public.quotation_items
    ADD COLUMN IF NOT EXISTS sl_no INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS image_path TEXT,
    ADD COLUMN IF NOT EXISTS item_name TEXT,
    ADD COLUMN IF NOT EXISTS specification TEXT,
    ADD COLUMN IF NOT EXISTS unit TEXT DEFAULT 'pcs',
    ADD COLUMN IF NOT EXISTS rate NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS product_id BIGINT,
    ADD COLUMN IF NOT EXISTS product_source TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'quotation_items'
          AND column_name = 'amount'
    ) THEN
        ALTER TABLE public.quotation_items
            ADD COLUMN amount NUMERIC GENERATED ALWAYS AS (COALESCE(quantity, 0) * COALESCE(rate, 0)) STORED;
    END IF;
END $$;

-- Authoritative Q-YYYY-NNN auto-numbering trigger
CREATE OR REPLACE FUNCTION public.generate_quote_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
DECLARE
    yr TEXT;
    seq INT;
BEGIN
    yr := TO_CHAR(NOW(), 'YYYY');
    SELECT COALESCE(MAX(CAST(SPLIT_PART(quote_number, '-', 3) AS INT)), 0) + 1
      INTO seq
      FROM public.quotations
     WHERE quote_number LIKE 'Q-' || yr || '-%'
       AND SPLIT_PART(quote_number, '-', 3) ~ '^[0-9]+$';
    NEW.quote_number := 'Q-' || yr || '-' || LPAD(seq::TEXT, 3, '0');
    RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_quote_number ON public.quotations;
CREATE TRIGGER trg_quote_number
    BEFORE INSERT ON public.quotations
    FOR EACH ROW
    WHEN (NEW.quote_number IS NULL OR NEW.quote_number = '')
    EXECUTE FUNCTION public.generate_quote_number();

CREATE INDEX IF NOT EXISTS idx_quotations_created_by_user_id ON public.quotations(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_quotations_status ON public.quotations(status);
CREATE INDEX IF NOT EXISTS idx_quotations_quote_date ON public.quotations(quote_date DESC);
CREATE INDEX IF NOT EXISTS idx_quotation_items_quotation_id ON public.quotation_items(quotation_id, sl_no);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.quotations TO nas_authenticated;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.quotation_items TO nas_authenticated;
        GRANT USAGE, SELECT ON SEQUENCE public.quotations_id_seq TO nas_authenticated;
        GRANT USAGE, SELECT ON SEQUENCE public.quotation_items_id_seq TO nas_authenticated;
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
