-- Disposable fixture for exercising real Edge handlers with a synthetic provider.
alter table public.profiles add column avatar_url text;
alter table public.listings add column created_at timestamptz default now();
create table public.account_suspensions(target_id uuid, status text, reason text,
  expires_at timestamptz, created_at timestamptz default now());
create table public.ideas(id uuid primary key default gen_random_uuid(), user_id uuid,
  school_id text, text text, image_paths text[], ai_status text, ai_summary text,
  ai_reason text, admin_status text);
create table public.messages(id uuid primary key default gen_random_uuid(), sender_id uuid,
  receiver_id uuid, listing_id uuid, body text, is_read boolean);
-- Quota is intentionally stubbed in this fixture; quota tests run separately.
create function public.consume_content_quota(p_user_id uuid, p_kind text)
returns boolean language sql as $$ select true $$;
grant all on public.profiles, public.listings, public.account_suspensions,
  public.ideas, public.messages to service_role;
grant execute on function public.consume_content_quota(uuid,text) to service_role;

alter table public.profiles add column created_at timestamptz default now();
create table public.council_admin_audit(school_id text, actor_id uuid, target_id uuid,
  action text, details jsonb);
grant all on public.council_admin_audit to service_role;

alter table public.listings alter column moderation_status set default 'approved';
alter table public.listings enable row level security;
alter table public.ideas enable row level security;
alter table public.messages enable row level security;
alter table public.profiles enable row level security;
grant select on public.listings, public.ideas, public.messages, public.profiles to anon, authenticated;
create policy test_profile_self on public.profiles for select to authenticated using (id=auth.uid());
create policy test_listing_visible on public.listings for select to authenticated using (
 user_id=auth.uid() or (status='active' and moderation_status='approved' and
 school_id=(select school_id from public.profiles where id=auth.uid())));
create policy test_idea_visible on public.ideas for select to authenticated using (
 user_id=auth.uid() or (ai_status='approved' and
 school_id=(select school_id from public.profiles where id=auth.uid())));
create policy test_message_visible on public.messages for select to authenticated
 using (sender_id=auth.uid() or receiver_id=auth.uid());

-- Columns selected by council-management when checking account restrictions.
alter table public.account_suspensions add column id uuid default gen_random_uuid(),
 add column school_id text, add column target_role text, add column duration_hours integer;
