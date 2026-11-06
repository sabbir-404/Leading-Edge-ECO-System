-- Rollback for Migration 093: Inventory Decrement Idempotency
-- WARNING: Dropping inventory_decrement_operations will remove historical audit records of decrements.
-- Ensure no in-flight outbox retries are pending before executing.

DROP FUNCTION IF EXISTS public.apply_inventory_decrement(TEXT, BIGINT, INTEGER);
DROP TABLE IF EXISTS public.inventory_decrement_operations CASCADE;

NOTIFY pgrst, 'reload schema';

