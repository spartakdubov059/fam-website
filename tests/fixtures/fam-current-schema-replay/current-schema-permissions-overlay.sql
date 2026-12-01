-- Correct only the disposable fixture's table-level grants to match the
-- read-only current schema snapshot. This is not a production migration.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public, private FROM supabase_admin;
GRANT TRUNCATE ON ALL TABLES IN SCHEMA public TO service_role;
