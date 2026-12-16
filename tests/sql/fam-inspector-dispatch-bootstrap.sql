create role anon;
create role authenticated;
create role service_role;
create schema private;
grant usage on schema private to service_role;
create table private.fam_agent_tasks (
  id uuid primary key, agent_key text, task_type text, approval_required boolean,
  source text, status text, available_at timestamptz, attempt_count integer, max_attempts integer
);
create table private.fam_agent_inspector_signals (
  event_id text primary key, task_id uuid, outcome text, created_at timestamptz default now()
);
grant select on private.fam_agent_tasks to service_role;
grant select, update on private.fam_agent_inspector_signals to service_role;
