-- Correct only the disposable fixture's table-level grants to match the
-- read-only current schema snapshot. This is not a production migration.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public, private FROM supabase_admin;
GRANT TRUNCATE ON ALL TABLES IN SCHEMA public TO service_role;

-- Preserve the observed selective column ACLs from the current catalog.
-- These are fixture grants only and must never be applied to production.
GRANT UPDATE (status) ON TABLE public.event_registrations TO authenticated;
GRANT SELECT (id, event_id, stars, text, created_at) ON TABLE public.feedbacks TO anon;
GRANT INSERT (event_id, stars, text, user_id), SELECT (id, event_id, stars, text, created_at) ON TABLE public.feedbacks TO authenticated;
GRANT UPDATE (admin_status) ON TABLE public.ideas TO authenticated;
GRANT SELECT (image_paths) ON TABLE public.ideas TO authenticated;
GRANT SELECT (photo_status) ON TABLE public.listings TO anon, authenticated;
GRANT UPDATE (is_read) ON TABLE public.messages TO authenticated;
GRANT SELECT (id, avatar_url, created_at, city, school_id, role, first_name, last_name, class_name, person_type, staff_position, staff_verification_status) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (first_name, last_name, class_name, person_type, staff_position) ON TABLE public.profiles TO authenticated;

-- Reproduce observed defaults for objects created by the two current schema
-- owners. Supabase-managed role credentials are intentionally not included.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT, UPDATE, USAGE ON SEQUENCES TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT INSERT, MAINTAIN, SELECT, UPDATE ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT DELETE, INSERT, MAINTAIN, SELECT, UPDATE ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLES TO postgres, service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT SELECT, UPDATE, USAGE ON SEQUENCES TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLES TO anon, authenticated, postgres, service_role;

-- Keep API-role inheritance needed by the local fixture. Platform-managed
-- memberships outside these roles remain explicitly out of scope.
GRANT anon, authenticated, service_role TO authenticator;
GRANT anon, authenticated, authenticator, service_role TO postgres WITH ADMIN OPTION;
