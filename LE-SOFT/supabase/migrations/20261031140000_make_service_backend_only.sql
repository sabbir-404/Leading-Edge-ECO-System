-- MAKE data contains confidential pricing and production attachments.
-- Desktop main-process IPC and the WordPress REST controller authenticate the
-- staff member and enforce group permissions before using server-side clients.
-- Do not expose these base tables directly to anon/authenticated PostgREST.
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

        FOR policy_row IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename = table_row.relname
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_row.policyname, table_row.relname);
        END LOOP;

        EXECUTE format(
            'CREATE POLICY make_server_backend_only ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
            table_row.relname
        );
        EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated', table_row.relname);
        EXECUTE format('GRANT ALL PRIVILEGES ON TABLE public.%I TO service_role', table_row.relname);
    END LOOP;

    FOR table_row IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'S'
          AND c.relname LIKE 'make\_%' ESCAPE '\'
    LOOP
        EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE public.%I FROM PUBLIC, anon, authenticated', table_row.relname);
        EXECUTE format('GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.%I TO service_role', table_row.relname);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
