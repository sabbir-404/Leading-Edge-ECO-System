-- Follow-up to the authenticated-only MAKE access migration.
-- The prior migration has already been applied in isolated development; keep
-- its checksum immutable and remove any PUBLIC-targeted policies forward.
DO $$
DECLARE
    policy_row RECORD;
BEGIN
    FOR policy_row IN
        SELECT tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename LIKE 'make\_%' ESCAPE '\'
          AND 'public' = ANY(roles)
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_row.policyname, policy_row.tablename);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
