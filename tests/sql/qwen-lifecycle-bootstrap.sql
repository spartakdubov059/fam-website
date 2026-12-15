-- Disposable PostgreSQL fixture for the production Qwen lifecycle RPC.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema private;

create table private.fam_agent_tasks (
  id uuid primary key,
  agent_key text not null,
  task_type text not null,
  title text not null,
  description text not null,
  approval_required boolean not null,
  source text not null,
  status text not null check (status in ('queued','claimed','in_progress','blocked','completed','failed','cancelled')),
  result_summary text,
  pr_url text,
  commit_sha text,
  claimed_by text,
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);

create table private.fam_agent_task_events (
  id bigint generated always as identity primary key,
  task_id uuid not null references private.fam_agent_tasks(id),
  event_type text not null,
  actor text not null,
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table private.fam_agent_tasks enable row level security;
alter table private.fam_agent_task_events enable row level security;
grant usage on schema private to service_role;
grant select, insert, update, delete on private.fam_agent_tasks, private.fam_agent_task_events to service_role;
grant usage, select on sequence private.fam_agent_task_events_id_seq to service_role;
