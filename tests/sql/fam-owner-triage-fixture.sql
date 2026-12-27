-- Disposable auth surface for synthetic SQL replay. Never points to production.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create schema if not exists private;
create schema if not exists vault;
create schema if not exists cron;
create table if not exists auth.users (id uuid primary key);
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

-- Test-only substitutes for the hosted Vault/Cron surfaces. No production secret is used.
create table if not exists vault.test_secrets(name text primary key, decrypted_secret text not null);
insert into vault.test_secrets(name, decrypted_secret)
values ('fam_agent_worker_token', 'synthetic-only-test-token')
on conflict (name) do update set decrypted_secret = excluded.decrypted_secret;
create or replace view vault.decrypted_secrets as select name, decrypted_secret from vault.test_secrets;

create table if not exists cron.job(
  jobid bigserial primary key,
  jobname text,
  schedule text not null,
  command text not null,
  active boolean not null default true
);
create or replace function cron.unschedule(p_jobid bigint)
returns boolean language plpgsql as $$
begin
  delete from cron.job where jobid = p_jobid;
  return found;
end
$$;
create or replace function cron.schedule(p_jobname text, p_schedule text, p_command text)
returns bigint language plpgsql as $$
declare v_jobid bigint;
begin
  insert into cron.job(jobname, schedule, command)
  values (p_jobname, p_schedule, p_command)
  returning jobid into v_jobid;
  return v_jobid;
end
$$;

-- main already contains this RPC; the governance test replaces this harmless stub with the proposed migration.
create or replace function public.claim_fam_agent_coder_tasks(
  p_worker_id text, p_limit integer default 1, p_lease_seconds integer default 7200
)
returns table(id uuid,task_key text,event_code text,page_area text,occurrences integer)
language sql as $$ select null::uuid,null::text,null::text,null::text,null::integer where false $$;
