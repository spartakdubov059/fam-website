-- Seed one synthetic request that completed Boss triage before the retention migration.
insert into auth.users(id)
values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
on conflict do nothing;

insert into private.fam_owner_requests(
  id, owner_user_id, idempotency_key, scope, request_text, created_at, updated_at
)
values (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeee0002',
  'FAM_CURRENT',
  'Synthetic historical owner request for retention test',
  pg_catalog.clock_timestamp(),
  pg_catalog.clock_timestamp()
);

update private.fam_owner_request_triage
set status = 'plan_ready',
    result_code = 'technical_issue',
    finished_at = pg_catalog.clock_timestamp(),
    updated_at = pg_catalog.clock_timestamp()
where request_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001';

select count(*) = 1 as historical_source_text_pre_migration
from private.fam_owner_requests
where id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001'
  and request_text = 'Synthetic historical owner request for retention test';
\if :historical_source_text_pre_migration
\else
  \echo 'historical synthetic request was not seeded before retention migration'
  \quit 1
\endif
