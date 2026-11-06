-- Keep the public Supabase key from reading or changing MAKE business data.
-- LE-SOFT and the portal authenticate staff before querying these tables;
-- the portal's privileged access stays server-side in the WordPress plugin.
-- This supersedes the broad anon policy in the earlier schema reconciliation.

DO $$
DECLARE
    table_row RECORD;
    policy_row RECORD;
BEGIN
    FOR table_row IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND c.relname LIKE 'make\_%' ESCAPE '\'
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_row.relname);

        -- Remove every existing anon policy, regardless of its historical name.
        FOR policy_row IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename = table_row.relname
              AND ('anon' = ANY(roles) OR 'public' = ANY(roles))
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_row.policyname, table_row.relname);
        END LOOP;

        EXECUTE format('DROP POLICY IF EXISTS lesoft_app_access ON public.%I', table_row.relname);
        EXECUTE format('DROP POLICY IF EXISTS lesoft_authenticated_access ON public.%I', table_row.relname);
        EXECUTE format(
            'CREATE POLICY lesoft_authenticated_access ON public.%I FOR ALL TO authenticated USING (true) WITH CHECK (true)',
            table_row.relname
        );
        EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM anon', table_row.relname);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated, service_role', table_row.relname);
    END LOOP;

    FOR table_row IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'S'
          AND c.relname LIKE 'make\_%' ESCAPE '\'
    LOOP
        EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE public.%I FROM anon', table_row.relname);
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO authenticated, service_role', table_row.relname);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
