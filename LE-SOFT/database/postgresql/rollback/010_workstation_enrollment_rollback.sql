-- Rollback script for 010_workstation_enrollment_and_device_tokens.sql
-- Safely removes workstation enrollment RPCs and table without affecting Migrations 007-009.

BEGIN;

DROP FUNCTION IF EXISTS public.erp_revoke_workstation_enrollment(text, text, text);
DROP FUNCTION IF EXISTS public.erp_refresh_workstation_enrollment(text, text, text, text, text, timestamptz, timestamptz, text);
DROP FUNCTION IF EXISTS public.erp_lookup_workstation_enrollment(text, text);
DROP FUNCTION IF EXISTS public.erp_enroll_workstation(text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text);

DROP TABLE IF EXISTS le_portal_private.workstation_enrollments;

NOTIFY pgrst, 'reload schema';

COMMIT;
