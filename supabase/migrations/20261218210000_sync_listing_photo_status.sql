begin;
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

  return true;
end;
$function$;


revoke all on function public.finish_listing_image_moderation_task(uuid,text,text,text,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.finish_listing_image_moderation_task(uuid,text,text,text,integer,text,boolean) to service_role;
commit;
