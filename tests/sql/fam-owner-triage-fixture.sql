-- Disposable auth surface for synthetic SQL replay. Never points to production.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create schema if not exists private;
create table if not exists auth.users (id uuid primary key);
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

-- main already contains this RPC; the governance test replaces this harmless stub with the proposed migration.
create or replace function public.claim_fam_agent_coder_tasks(
  p_worker_id text, p_limit integer default 1, p_lease_seconds integer default 7200
)
returns table(id uuid,task_key text,event_code text,page_area text,occurrences integer)
language sql as $$ select null::uuid,null::text,null::text,null::text,null::integer where false $$;
