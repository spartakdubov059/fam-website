-- Run only in a freshly created disposable database, never on a project database.
do $$ begin
  if current_database() <> 'fam_historical_profile_rehearsal'
     or current_setting('application_name') <> 'fam-historical-disposable' then
    raise exception 'disposable_database_required';
  end if;
  if to_regclass('public.profiles') is not null then
    raise exception 'fresh_database_required';
  end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') or
     not exists(select 1 from pg_roles where rolname='anon') then
    raise exception 'disposable_roles_required';
  end if;
end $$;

create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated;
create table public.profiles (
  id uuid primary key, role text not null, school_id text, person_type text not null,
  staff_position text, staff_verification_status text not null, class_name text
);
alter table public.profiles enable row level security;
create policy own_profile on public.profiles to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
grant select(id, person_type, staff_position, staff_verification_status) on public.profiles to authenticated;
grant update(person_type, staff_position) on public.profiles to authenticated;
insert into public.profiles values
 ('11111111-1111-4111-8111-111111111111','student','synthetic_school','student',null,'not_required','8А'),
 ('22222222-2222-4222-8222-222222222222','student','synthetic_school','student',null,'not_required','8Б');

-- Use the actual versioned trigger, not a reimplementation.
\ir ../../supabase/migrations/20261116215913_harden_profile_identity_trigger.sql
create trigger profiles_guard_identity_update before update on public.profiles
  for each row execute function public.guard_profile_identity_update();

create temporary table before_grants as
select r.role_name, c.column_name, p.privilege,
       has_column_privilege(r.role_name, 'public.profiles', c.column_name, p.privilege) as allowed
from (values ('anon'),('authenticated')) r(role_name)
cross join (values ('id'),('role'),('school_id'),('person_type'),('staff_position'),
                  ('staff_verification_status'),('class_name')) c(column_name)
cross join (values ('SELECT'),('UPDATE'),('INSERT'),('REFERENCES')) p(privilege);
create temporary table before_rows as select * from public.profiles;

\ir ../../supabase/migrations/20261118212000_restore_own_profile_identity_field_grants.sql
-- Repeating the grant must not change effective access or data.
\ir ../../supabase/migrations/20261118212000_restore_own_profile_identity_field_grants.sql

do $$ begin
  if exists(select 1 from before_grants b where b.allowed is distinct from
      has_column_privilege(b.role_name, 'public.profiles', b.column_name, b.privilege)) then
    raise exception 'effective_grants_changed';
  end if;
  if exists((select * from public.profiles except select * from before_rows)
      union all (select * from before_rows except select * from public.profiles)) then
    raise exception 'profile_data_changed';
  end if;
end $$;

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
update public.profiles set person_type='school_staff', staff_position='synthetic'
  where id='11111111-1111-4111-8111-111111111111';
do $$ declare affected integer; begin
  if not exists(select 1 from public.profiles where id='11111111-1111-4111-8111-111111111111'
      and staff_verification_status='pending') then raise exception 'verification_not_pending'; end if;
  update public.profiles set person_type='school_staff' where id='22222222-2222-4222-8222-222222222222';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'other_profile_modified'; end if;
  begin
    update public.profiles set staff_verification_status='approved'
      where id='11111111-1111-4111-8111-111111111111';
    raise exception 'verification_update_allowed';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
-- Even a self-update with broader SQL privileges must preserve protected fields.
update public.profiles set role='school_admin', school_id='other_school', staff_verification_status='approved'
 where id='11111111-1111-4111-8111-111111111111';
do $$ begin
  if not exists(select 1 from public.profiles where id='11111111-1111-4111-8111-111111111111'
      and role='student' and school_id='synthetic_school' and staff_verification_status='pending') then
    raise exception 'identity_guard_failed';
  end if;
end $$;
rollback;
select 'FAM_HISTORICAL_PROFILE_GRANTS_REHEARSAL_PASSED';
