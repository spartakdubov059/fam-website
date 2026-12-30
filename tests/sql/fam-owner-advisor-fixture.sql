-- Disposable synthetic aggregate sources for the owner-worker integration test.
create table private.fam_agent_daily_reports (
  report_date date primary key, generated_at timestamptz not null, summary text not null, metrics jsonb not null
);
create table private.fam_agent_school_daily_reports (
  school_id text not null, report_date date not null, metrics jsonb not null,
  primary key (school_id, report_date)
);
alter table private.fam_agent_daily_reports enable row level security;
alter table private.fam_agent_school_daily_reports enable row level security;
revoke all on private.fam_agent_daily_reports, private.fam_agent_school_daily_reports from public, anon, authenticated;
grant select on private.fam_agent_daily_reports, private.fam_agent_school_daily_reports to service_role;
insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics)
select (now() at time zone 'UTC')::date - day_offset,
  now() - day_offset * interval '24 hours', 'synthetic aggregate',
  jsonb_build_object('listings',jsonb_build_object(
    'active',case when day_offset < 3 then 7 else 40 end,
    'new_24h',case when day_offset < 3 then 1 else 12 end))
from generate_series(0,5) as days(day_offset);
insert into private.fam_agent_school_daily_reports(school_id,report_date,metrics)
select 'synthetic-school-' || school_no, (now() at time zone 'UTC')::date - day_offset,
  jsonb_build_object('ideas',jsonb_build_object('awaiting_council',case when day_offset < 3 then 3 else 1 end))
from generate_series(0,5) as days(day_offset) cross join generate_series(1,5) as schools(school_no);
