\set ON_ERROR_STOP on
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;

create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create table public.profiles(
  id uuid primary key,
  role text not null,
  school_id uuid,
  first_name text,
  last_name text,
  class_name text,
  person_type text,
  staff_position text
);
create table public.listings(
  id uuid primary key,
  user_id uuid not null,
  title text not null,
  is_event boolean not null,
  school_id uuid not null
);
create table public.event_registrations(
  id uuid primary key,
  event_id uuid not null,
  user_id uuid not null,
  status text not null,
  created_at timestamptz not null default now()
);

insert into public.profiles(id,role,school_id,first_name,last_name,class_name,person_type,staff_position)
values
 ('10000000-0000-4000-8000-000000000001','council_member','20000000-0000-4000-8000-000000000001','Совет','Ученик','8А','student',null),
 ('10000000-0000-4000-8000-000000000002','school_admin','20000000-0000-4000-8000-000000000001','Админ','Школы',null,'school_staff',null),
 ('10000000-0000-4000-8000-000000000003','student','20000000-0000-4000-8000-000000000001','Другой','Ученик','7Б','student',null),
 ('10000000-0000-4000-8000-000000000004','student','20000000-0000-4000-8000-000000000001','Заявитель','Один','6А','student',null),
 ('10000000-0000-4000-8000-000000000005','student','20000000-0000-4000-8000-000000000001','Заявитель','Два','6Б','student',null),
 ('10000000-0000-4000-8000-000000000006','student','20000000-0000-4000-8000-000000000002','Заявитель','Три','6В','student',null),
 ('10000000-0000-4000-8000-000000000007','student','20000000-0000-4000-8000-000000000001','Сотрудник','Школы',null,'school_staff','Учитель биологии');

insert into public.listings(id,user_id,title,is_event,school_id) values
 ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Моё мероприятие',true,'20000000-0000-4000-8000-000000000001'),
 ('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003','Чужое мероприятие школы',true,'20000000-0000-4000-8000-000000000001'),
 ('30000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003','Другая школа',true,'20000000-0000-4000-8000-000000000002');

insert into public.event_registrations(id,event_id,user_id,status,created_at) values
 ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004','pending','2026-12-03T10:00:00Z'),
 ('40000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000005','pending','2026-12-03T10:01:00Z'),
 ('40000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000006','pending','2026-12-03T10:02:00Z'),
 ('40000000-0000-4000-8000-000000000004','30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000007','pending','2026-12-03T10:00:00Z');

grant usage on schema public, auth to authenticated;
grant execute on function auth.uid() to authenticated;
