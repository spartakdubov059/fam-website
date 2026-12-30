-- Disposable stand-in for the existing private daily-report table.
create table if not exists private.fam_agent_daily_reports (
  report_date date primary key,
  generated_at timestamptz not null default now(),
  summary text not null,
  metrics jsonb not null default '{}' check (jsonb_typeof(metrics)='object')
);
