begin;
-- Text-only ideas remain private until a different school administrator decides.
create function public.get_pending_text_ideas(p_actor uuid)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public as $$
declare v_school text; v_result jsonb;
begin
  select school_id into v_school from public.profiles
    where id=p_actor and role='school_admin' and nullif(btrim(school_id),'') is not null;
  if v_school is null then raise exception 'moderator_required' using errcode='42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_result from (
    select id,user_id,text,ai_reason from public.ideas
    where school_id=v_school and user_id<>p_actor and ai_status='pending'
      and coalesce(cardinality(image_paths),0)=0
    order by id limit 100
  ) x;
  return v_result;
end $$;
create function public.review_text_idea(p_actor uuid,p_idea uuid,p_decision text)
returns boolean language plpgsql security definer
set search_path = pg_catalog, public as $$
begin
  if p_actor is null or p_decision is null or p_decision not in ('approved','rejected') then return false; end if;
  update public.ideas i set ai_status=p_decision,
    ai_reason=case when p_decision='approved' then 'Одобрено модератором' else 'Отклонено модератором' end
  where i.id=p_idea and i.user_id<>p_actor and i.ai_status='pending'
    and coalesce(cardinality(i.image_paths),0)=0
    and exists(select 1 from public.profiles p where p.id=p_actor and p.role='school_admin'
      and nullif(btrim(p.school_id),'') is not null and p.school_id=i.school_id);
  return found;
end $$;
revoke all on function public.get_pending_text_ideas(uuid) from public,anon,authenticated;
revoke all on function public.review_text_idea(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.get_pending_text_ideas(uuid) to service_role;
grant execute on function public.review_text_idea(uuid,uuid,text) to service_role;
commit;
