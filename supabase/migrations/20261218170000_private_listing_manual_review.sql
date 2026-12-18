begin;

-- Server-only queue. Staged image paths never appear on public listings.
create table private.listing_manual_reviews (
  listing_id uuid primary key references public.listings(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  school_id text not null,
  image_path text,
  reason_code text not null,
  state text not null default 'pending' check (state in ('pending','approved','rejected')),
  reviewer_id uuid references auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
alter table private.listing_manual_reviews enable row level security;
revoke all on private.listing_manual_reviews from public, anon, authenticated, service_role;
create index listing_manual_reviews_pending_school_idx
  on private.listing_manual_reviews(school_id, created_at) where state = 'pending';
-- A staged photo is a stable idempotency key for retried listing submissions.
create unique index listing_manual_reviews_image_path_uq
  on private.listing_manual_reviews(image_path) where image_path is not null;

create function public.get_listing_manual_review_by_image(p_user_id uuid, p_image_path text)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private as $$
declare v_id uuid; v_state text;
begin
  if p_user_id is null or p_image_path is null or p_image_path !~ (
    '^' || p_user_id::text || '/listing_' || p_user_id::text || '_[a-z0-9-]{1,50}\.(jpg|png|webp)$'
  ) then return null; end if;
  select listing_id, state into v_id, v_state from private.listing_manual_reviews
    where author_id = p_user_id and image_path = p_image_path;
  if not found then return null; end if;
  return jsonb_build_object('listing_id', v_id, 'status', v_state);
end $$;
revoke all on function public.get_listing_manual_review_by_image(uuid,text) from public, anon, authenticated;
grant execute on function public.get_listing_manual_review_by_image(uuid,text) to service_role;

create function public.enqueue_listing_manual_review(
  p_user_id uuid, p_title text, p_description text, p_category text,
  p_price_text text, p_school_id text, p_image_path text, p_reason_code text,
  p_is_event boolean default false, p_event_date date default null,
  p_event_time time without time zone default null, p_event_type text default null,
  p_max_seats integer default 0
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private as $$
declare v_id uuid; v_state text;
begin
  if p_user_id is null or nullif(btrim(p_school_id),'') is null
    or p_title is null or char_length(btrim(p_title)) not between 1 and 80
    or p_description is null or char_length(btrim(p_description)) not between 1 and 1000
    or p_category is null or p_category not in ('Вещи','Услуги','Творчество','Учёба','Мероприятия')
    or coalesce(char_length(p_price_text),0) > 50
    or (p_image_path is not null and p_image_path !~ (
      '^' || p_user_id::text || '/listing_' || p_user_id::text || '_[a-z0-9-]{1,50}\.(jpg|png|webp)$'))
  then raise exception 'invalid_manual_listing' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id and school_id = p_school_id)
  then raise exception 'school_mismatch' using errcode = '42501'; end if;
  if coalesce(p_is_event,false) and (
    p_category <> 'Мероприятия' or coalesce(p_event_type,'open') not in ('open','request','limited')
    or (p_event_type = 'limited' and coalesce(p_max_seats,0) not between 1 and 500)
    or not exists (select 1 from public.profiles where id = p_user_id
      and school_id = p_school_id and role in ('school_admin','council_member'))
  ) then raise exception 'invalid_event' using errcode = '42501'; end if;
  if p_image_path is not null then
    -- Serialize concurrent retries with the same staged image; the unique
    -- index is a second guard against duplicate review rows.
    perform pg_advisory_xact_lock(hashtextextended(p_image_path, 0));
    select listing_id, state into v_id, v_state from private.listing_manual_reviews
      where author_id = p_user_id and image_path = p_image_path for update;
    if found then return jsonb_build_object('listing_id', v_id, 'status', v_state, 'reused', true); end if;
  end if;
  insert into public.listings(user_id,title,description,category,price_text,image_url,status,
    moderation_status,is_event,school_id,event_date,event_time,event_type,max_seats)
  values(p_user_id,btrim(p_title),btrim(p_description),p_category,
    coalesce(nullif(btrim(p_price_text),''),'Бесплатно'),null,'hidden','manual_review',
    coalesce(p_is_event,false),p_school_id,
    case when p_is_event then p_event_date end,case when p_is_event then p_event_time end,
    case when p_is_event then coalesce(p_event_type,'open') end,
    case when p_is_event and p_event_type = 'limited' then p_max_seats else 0 end)
  returning id into v_id;
  insert into private.listing_manual_reviews(listing_id,author_id,school_id,image_path,reason_code)
  values(v_id,p_user_id,p_school_id,p_image_path,left(coalesce(p_reason_code,'manual_review'),80));
  return jsonb_build_object('listing_id',v_id,'status','pending','reused',false);
end $$;

-- Only the server may call this function. The authenticated actor is supplied
-- by the Edge Function after token verification, never from request JSON.
create function public.get_listing_manual_reviews(p_actor uuid, p_listing uuid default null)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private as $$
declare v_school text; v_result jsonb;
begin
  select school_id into v_school from public.profiles
    where id = p_actor and role = 'school_admin' and nullif(btrim(school_id),'') is not null;
  if v_school is null then raise exception 'moderator_required' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_result from (
    select q.listing_id,q.author_id,q.image_path,q.reason_code,q.created_at,
      l.title,l.description,l.category,l.price_text
    from private.listing_manual_reviews q join public.listings l on l.id = q.listing_id
    where q.school_id = v_school and q.state = 'pending' and q.author_id <> p_actor
      and (p_listing is null or q.listing_id = p_listing)
    order by q.created_at limit 100
  ) x;
  return v_result;
end $$;

create function public.review_listing_manual_review(
  p_actor uuid, p_listing uuid, p_decision text, p_image_url text default null
) returns boolean language plpgsql security definer
set search_path = pg_catalog, public, private as $$
declare v private.listing_manual_reviews%rowtype;
begin
  if p_decision not in ('approved','rejected') then
    raise exception 'invalid_decision' using errcode = '22023'; end if;
  select * into v from private.listing_manual_reviews where listing_id = p_listing for update;
  if not found or v.state <> 'pending' or v.author_id = p_actor
    or not exists (select 1 from public.profiles where id = p_actor
      and role = 'school_admin' and school_id = v.school_id)
  then return false; end if;
  if p_decision = 'approved' then
    if (v.image_path is not null and (p_image_url is null or p_image_url !~ (
        '^https://[^/]+/storage/v1/object/public/listings-images/listing_' || v.author_id::text || '_[a-z0-9-]+\.(jpg|png|webp)$')))
      or (v.image_path is null and p_image_url is not null)
    then raise exception 'invalid_approved_image' using errcode = '22023'; end if;
    update public.listings set status = 'active', moderation_status = 'approved',
      image_url = p_image_url, photo_status = case when p_image_url is null then 'none' else 'approved' end
      where id = p_listing and status = 'hidden' and moderation_status = 'manual_review';
  else
    update public.listings set status = 'hidden', moderation_status = 'rejected', image_url = null
      where id = p_listing and status = 'hidden' and moderation_status = 'manual_review';
  end if;
  if not found then return false; end if;
  update private.listing_manual_reviews set state = p_decision, reviewer_id = p_actor,
    reviewed_at = now() where listing_id = p_listing;
  return true;
end $$;

revoke all on function public.enqueue_listing_manual_review(uuid,text,text,text,text,text,text,text,boolean,date,time, text,integer) from public, anon, authenticated;
revoke all on function public.get_listing_manual_reviews(uuid,uuid) from public, anon, authenticated;
revoke all on function public.review_listing_manual_review(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.enqueue_listing_manual_review(uuid,text,text,text,text,text,text,text,boolean,date,time,text,integer) to service_role;
grant execute on function public.get_listing_manual_reviews(uuid,uuid) to service_role;
grant execute on function public.review_listing_manual_review(uuid,uuid,text,text) to service_role;
commit;
