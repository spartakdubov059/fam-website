-- Add a bounded cursor-based RPC for applicant lists. The existing zero-argument
-- function remains as a compatibility endpoint for older clients.
begin;

create or replace function public.list_school_event_applicants_page(
  p_after_created_at timestamptz,
  p_after_registration_id uuid,
  p_limit integer
)
returns table(
  registration_id uuid,
  event_id uuid,
  event_title text,
  applicant_first_name text,
  applicant_last_name text,
  applicant_class text,
  applicant_person_type text,
  applicant_staff_position text,
  status text,
  created_at timestamptz,
  is_my_event boolean
)
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $function$
declare
  v_viewer public.profiles%rowtype;
begin
  select * into v_viewer from public.profiles where id = auth.uid();
  if not found then
    raise exception 'Профиль не найден.' using errcode = '42501';
  end if;

  if v_viewer.role not in ('school_admin', 'council_member')
     or v_viewer.school_id is null then
    raise exception 'Нет прав для просмотра заявок.' using errcode = '42501';
  end if;

  if (p_after_created_at is null) <> (p_after_registration_id is null)
     or p_limit is null or p_limit not between 1 and 50 then
    raise exception 'Параметры страницы заявок неверны.' using errcode = '22023';
  end if;

  return query
  select r.id, e.id, e.title, p.first_name, p.last_name, p.class_name,
         p.person_type,
         case when v_viewer.role = 'school_admin' then p.staff_position else null end,
         r.status, r.created_at,
         e.user_id = auth.uid()
  from public.event_registrations as r
  join public.listings as e on e.id = r.event_id and e.is_event
  join public.profiles as p on p.id = r.user_id
  where r.status = 'pending'
    and e.school_id = v_viewer.school_id
    and p.school_id = v_viewer.school_id
    and (v_viewer.role = 'school_admin' or e.user_id = auth.uid())
    and (p_after_created_at is null or
      (r.created_at, r.id) < (p_after_created_at, p_after_registration_id))
  order by r.created_at desc, r.id desc
  limit p_limit;
end;
$function$;

revoke all on function public.list_school_event_applicants_page(timestamptz,uuid,integer) from public, anon, authenticated;
grant execute on function public.list_school_event_applicants_page(timestamptz,uuid,integer) to authenticated;

comment on function public.list_school_event_applicants_page(timestamptz,uuid,integer) is
  'Returns at most 50 same-school pending event applications in stable descending keyset order; council members see only their own event applications and no staff-position detail.';

commit;
