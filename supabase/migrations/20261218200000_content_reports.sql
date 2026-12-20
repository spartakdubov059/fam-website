begin;
create table private.content_reports (
 id uuid primary key default gen_random_uuid(),
 reporter_id uuid not null references auth.users(id) on delete cascade,
 target_author uuid not null references auth.users(id) on delete cascade,
 school_id text not null,
 kind text not null check (kind in ('listing','idea','message')),
 target_id uuid not null,
 reason text not null check (reason in ('harassment','contact','spam','other')),
 state text not null default 'pending' check (state in ('pending','reviewed','dismissed')),
 reviewer_id uuid references auth.users(id) on delete set null,
 created_at timestamptz not null default now(), reviewed_at timestamptz,
 unique(reporter_id,kind,target_id)
);
alter table private.content_reports enable row level security;
revoke all on private.content_reports from public,anon,authenticated;
create function public.report_content(p_kind text,p_target uuid,p_reason text)
returns uuid language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare actor uuid:=auth.uid(); school text; author uuid; result uuid;
begin
 if actor is null or p_reason is null or p_reason not in ('harassment','contact','spam','other')
 then raise exception 'invalid_report' using errcode='22023'; end if;
 select school_id into school from public.profiles where id=actor;
 if nullif(btrim(school),'') is null then raise exception 'school_required' using errcode='42501'; end if;
 perform pg_advisory_xact_lock(hashtextextended(actor::text,0));
 if (select count(*) from private.content_reports where reporter_id=actor
     and created_at > now() - interval '1 hour') >= 10 then
   raise exception 'report_rate_limited' using errcode='42900';
 end if;
 if p_kind='listing' then
   select user_id into author from public.listings where id=p_target and school_id=school
     and status='active' and moderation_status='approved';
 elsif p_kind='idea' then
   select user_id into author from public.ideas where id=p_target and school_id=school and ai_status='approved'
     and exists(select 1 from public.profiles p where p.id=actor and p.role in ('council_member','school_admin'));
 elsif p_kind='message' then
   select sender_id into author from public.messages where id=p_target and receiver_id=actor
     and exists(select 1 from public.profiles p where p.id=sender_id and p.school_id=school);
 end if;
 if author is null or author=actor then raise exception 'content_unavailable' using errcode='42501'; end if;
 insert into private.content_reports(reporter_id,target_author,school_id,kind,target_id,reason)
 values(actor,author,school,p_kind,p_target,p_reason)
 on conflict(reporter_id,kind,target_id) do nothing returning id into result;
 if result is null then select id into result from private.content_reports
   where reporter_id=actor and kind=p_kind and target_id=p_target; end if;
 return result;
end $$;
create function public.list_content_reports()
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare school text; result jsonb;
begin
 select school_id into school from public.profiles where id=auth.uid() and role='school_admin';
 if nullif(btrim(school),'') is null then raise exception 'moderator_required' using errcode='42501'; end if;
 select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into result from (
   select r.id,r.kind,r.target_id,r.reason,r.created_at,
     case r.kind
       when 'listing' then (select left(title || E'\\n' || description,1000) from public.listings where id=r.target_id and school_id=r.school_id)
       when 'idea' then (select left(text,1000) from public.ideas where id=r.target_id and school_id=r.school_id)
       when 'message' then (select left(body,1000) from public.messages where id=r.target_id)
     end as excerpt
   from private.content_reports r
   where r.school_id=school and r.state='pending' and r.reporter_id<>auth.uid() and r.target_author<>auth.uid()
   order by r.created_at limit 100
 ) x;
 return result;
end $$;
create function public.resolve_content_report(p_id uuid,p_state text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if p_state is null or p_state not in ('reviewed','dismissed') then return false; end if;
 update private.content_reports r set state=p_state,reviewer_id=auth.uid(),reviewed_at=now()
 where r.id=p_id and r.state='pending' and r.reporter_id<>auth.uid() and r.target_author<>auth.uid()
 and exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='school_admin'
   and nullif(btrim(p.school_id),'') is not null and p.school_id=r.school_id);
 return found;
end $$;
revoke all on function public.report_content(text,uuid,text) from public,anon;
revoke all on function public.list_content_reports() from public,anon;
revoke all on function public.resolve_content_report(uuid,text) from public,anon;
grant execute on function public.report_content(text,uuid,text),public.list_content_reports(),
 public.resolve_content_report(uuid,text) to authenticated;
commit;
