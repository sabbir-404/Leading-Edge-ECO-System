-- Rollback for Migration 094: Make Orders Outbox Idempotency
-- Drops unique index and outbox_operation_id column from make_orders.

DROP INDEX IF EXISTS public.idx_make_orders_outbox_operation_id;
ALTER TABLE public.make_orders DROP COLUMN IF EXISTS outbox_operation_id;

NOTIFY pgrst, 'reload schema';

