-- ============================================================================
-- Migration 095: Reconcile permission_levels workflow columns & index
-- ============================================================================
-- Safe, additive, idempotent forward migration for TrueNAS PostgreSQL and local
-- development databases. Ensures workflow_key and workflow_step exist on
-- public.permission_levels so get-permission-levels and PR workflow ordering
-- never fail with SQLSTATE 42703 (undefined column).
-- ============================================================================

BEGIN;

ALTER TABLE public.permission_levels
    ADD COLUMN IF NOT EXISTS workflow_key TEXT,
    ADD COLUMN IF NOT EXISTS workflow_step INTEGER;

CREATE INDEX IF NOT EXISTS idx_permission_levels_workflow
    ON public.permission_levels(workflow_key, workflow_step);

-- Backfill ordered Purchase Requisition workflow steps idempotently without
-- overwriting any administrator-customized approver_role, approver_user_id,
-- or is_active values on existing rows.
INSERT INTO public.permission_levels (
    feature_name,
    feature_key,
    description,
    approver_role,
    workflow_key,
    workflow_step,
    is_active
)
VALUES
    (
        'PR Store Head Approval',
        'purchase_requisition_store_head',
        'Store Head reviews and approves store-created purchase requisitions.',
        'manager',
        'purchase_requisition',
        1,
        TRUE
    ),
    (
        'PR Accounts Estimate',
        'purchase_requisition_accounts_estimate',
        'Accounts adds supplier/vendor details and approximate purchase amount.',
        'manager',
        'purchase_requisition',
        2,
        TRUE
    ),
    (
        'PR Audit Review',
        'purchase_requisition_audit_review',
        'Audit reviews supplier estimates and records justification.',
        'manager',
        'purchase_requisition',
        3,
        TRUE
    ),
    (
        'PR Director Approval',
        'purchase_requisition_director_approval',
        'Director approves or rejects requisitions after audit justification.',
        'admin',
        'purchase_requisition',
        4,
        TRUE
    ),
    (
        'PR Purchase Recording',
        'purchase_requisition_purchase_recording',
        'Purchase department records invoice, vendor, and purchase details.',
        'manager',
        'purchase_requisition',
        5,
        TRUE
    ),
    (
        'PR Goods Receipt',
        'purchase_requisition_goods_receipt',
        'Receiving team confirms purchased goods were received.',
        'manager',
        'purchase_requisition',
        6,
        TRUE
    ),
    (
        'PR Stock Completion',
        'purchase_requisition_stock_completion',
        'Inventory/store completes the requisition and posts product quantities into stock.',
        'manager',
        'purchase_requisition',
        7,
        TRUE
    )
ON CONFLICT (feature_key) DO UPDATE SET
    workflow_key  = COALESCE(public.permission_levels.workflow_key, EXCLUDED.workflow_key),
    workflow_step = COALESCE(public.permission_levels.workflow_step, EXCLUDED.workflow_step),
    updated_at    = NOW()
WHERE public.permission_levels.workflow_key IS NULL
   OR public.permission_levels.workflow_step IS NULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
