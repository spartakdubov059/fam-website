begin;
create or replace function public.get_listing_manual_reviews(p_actor uuid, p_listing uuid default null)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private as $$
declare v_school text; v_result jsonb;
begin
  select school_id into v_school from public.profiles
    where id = p_actor and role = 'school_admin' and nullif(btrim(school_id),'') is not null;
  if v_school is null then raise exception 'moderator_required' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_result from (
    select q.listing_id,q.author_id,q.image_path,q.reason_code,q.created_at,
      case when l.status='active' then 'Фото на проверке · ' || l.title else l.title end as title,
      l.description,l.category,l.price_text,(l.status='active') as photo_only
    from private.listing_manual_reviews q join public.listings l on l.id = q.listing_id
    where q.school_id = v_school and q.state = 'pending' and q.author_id <> p_actor
      and (p_listing is null or q.listing_id = p_listing)
    order by q.created_at limit 100
  ) x;
  return v_result;
end $$;

create or replace function public.review_listing_manual_review(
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
      where id = p_listing and (
        (status = 'hidden' and moderation_status = 'manual_review')
        or (status = 'active' and moderation_status = 'approved' and photo_status = 'manual_review' and image_url is null)
      );
  else
    update public.listings set status = 'hidden', moderation_status = 'rejected', image_url = null, photo_status = 'rejected'
      where id = p_listing and status = 'hidden' and moderation_status = 'manual_review';
    if not found then
      update public.listings set photo_status = 'rejected'
      where id = p_listing and status = 'active' and moderation_status = 'approved'
        and photo_status = 'manual_review' and image_url is null;
    end if;
  end if;
  if not found then return false; end if;
  update private.listing_manual_reviews set state = p_decision, reviewer_id = p_actor,
    reviewed_at = now() where listing_id = p_listing;
  return true;
end $$;

create or replace function public.finish_listing_image_moderation_task(
  p_queue_id uuid,
  p_state text,
  p_reason_code text default null,
  p_reason text default null,
  p_retry_seconds integer default null,
  p_image_url text default null,
  p_publish_text_only boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $function$
declare
  v_listing_id uuid;
begin
  if p_state not in ('approved','rejected','retry','manual_review','failed') then
    raise exception 'invalid_listing_image_moderation_state' using errcode='22023';
  end if;

  if p_publish_text_only and (p_state <> 'retry' or p_image_url is not null) then
    raise exception 'invalid_text_only_publish_state' using errcode='22023';
  end if;

  select q.listing_id into v_listing_id
  from private.listing_image_moderation_queue q
  where q.id=p_queue_id
  for update;

  if v_listing_id is null then return false; end if;

  if p_state='approved' then
    if p_image_url is null or length(p_image_url)>2000 then
      raise exception 'approved_image_url_required' using errcode='22023';
    end if;
    update public.listings
    set status='active',moderation_status='approved',image_url=p_image_url,photo_status='approved'
    where id=v_listing_id
      and (
        (status='hidden' and moderation_status='pending')
        or (status='active' and moderation_status='approved' and image_url is null)
      );
  elsif p_state='retry' and p_publish_text_only then
    update public.listings
    set status='active',moderation_status='approved',image_url=null,photo_status='pending'
    where id=v_listing_id and status='hidden' and moderation_status='pending';
  elsif p_state='retry' then
    update public.listings set photo_status='pending' where id=v_listing_id and image_url is null;
  elsif p_state in ('rejected','manual_review','failed') then
    -- A rejected or uncertain image must not hide text that has already passed moderation.
    update public.listings
    set status='hidden',moderation_status=p_state,image_url=null,photo_status=p_state
    where id=v_listing_id and status='hidden' and moderation_status='pending';
    update public.listings set photo_status=p_state
    where id=v_listing_id and status='active' and image_url is null;
  end if;

  update private.listing_image_moderation_queue
  set status=p_state,
      next_attempt_at=case when p_state='retry'
        then now()+make_interval(secs=>greatest(30,least(coalesce(p_retry_seconds,300),21600)))
        else next_attempt_at end,
      locked_until=null,
      last_reason_code=left(coalesce(p_reason_code,''),80),
      last_reason=left(coalesce(p_reason,''),180),
      updated_at=now()
  where id=p_queue_id;

  if p_state='manual_review' then
    insert into private.listing_manual_reviews(listing_id,author_id,school_id,image_path,reason_code)
    select l.id,q.user_id,l.school_id,q.image_path,left(coalesce(p_reason_code,'image_requires_human_review'),80)
    from private.listing_image_moderation_queue q join public.listings l on l.id=q.listing_id
    where q.id=p_queue_id and nullif(btrim(l.school_id),'') is not null
      and ((l.status='hidden' and l.moderation_status='manual_review')
        or (l.status='active' and l.moderation_status='approved' and l.photo_status='manual_review'))
    on conflict(listing_id) do nothing;
  end if;
  return true;
end;
$function$;



revoke all on function public.get_listing_manual_reviews(uuid,uuid) from public,anon,authenticated;
revoke all on function public.review_listing_manual_review(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.finish_listing_image_moderation_task(uuid,text,text,text,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.get_listing_manual_reviews(uuid,uuid) to service_role;
grant execute on function public.review_listing_manual_review(uuid,uuid,text,text) to service_role;
grant execute on function public.finish_listing_image_moderation_task(uuid,text,text,text,integer,text,boolean) to service_role;
commit;
