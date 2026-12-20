-- Disposable schema for exercising the recovered profile RPC migration.
-- Synthetic identities only; this is not a historical or production schema baseline.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;

create table public.schools(id text primary key);
create table public.profiles(
  id uuid primary key,
  school_id text references public.schools(id),
  role text not null,
  first_name text not null,
  last_name text not null,
  class_name text,
  created_at timestamptz not null default pg_catalog.now()
);
create table public.listings(
  id uuid primary key,
  title text not null,
  is_event boolean not null,
  user_id uuid not null references public.profiles(id),
  school_id text not null references public.schools(id)
);
create table public.event_registrations(
  id uuid primary key,
  event_id uuid not null references public.listings(id),
  user_id uuid not null references public.profiles(id),
  status text not null,
  created_at timestamptz not null default pg_catalog.now()
);

insert into public.schools(id) values ('synthetic-school-a'), ('synthetic-school-b');
insert into public.profiles(id,school_id,role,first_name,last_name,class_name) values
  ('10000000-0000-4000-8000-000000000001','synthetic-school-a','school_admin','Synthetic','Admin A',null),
  ('10000000-0000-4000-8000-000000000002','synthetic-school-a','council_member','Synthetic','Council A',null),
  ('10000000-0000-4000-8000-000000000003','synthetic-school-a','student','Synthetic','Student A','8А'),
  ('10000000-0000-4000-8000-000000000004','synthetic-school-a','school_staff','Synthetic','Staff A',null),
  ('10000000-0000-4000-8000-000000000005','synthetic-school-b','school_admin','Synthetic','Admin B',null),
  ('10000000-0000-4000-8000-000000000006','synthetic-school-b','student','Synthetic','Student B','8Б'),
  ('10000000-0000-4000-8000-000000000007','synthetic-school-b','school_staff','Synthetic','Staff B',null),
  ('10000000-0000-4000-8000-000000000008','synthetic-school-a','student','Synthetic','Other A','9А');
insert into public.listings(id,title,is_event,user_id,school_id) values
  ('20000000-0000-4000-8000-000000000001','Synthetic event A',true,'10000000-0000-4000-8000-000000000001','synthetic-school-a'),
  ('20000000-0000-4000-8000-000000000002','Synthetic event B',true,'10000000-0000-4000-8000-000000000005','synthetic-school-b');
insert into public.event_registrations(id,event_id,user_id,status) values
  ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','pending'),
  ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000006','pending'),
  ('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000008','approved'),
  ('30000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000006','pending');
