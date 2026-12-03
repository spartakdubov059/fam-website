-- Council members may review only applications for events they created.
-- School administrators retain the existing same-school view.
create or replace function public.list_school_event_applicants()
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

  return query
  select r.id, e.id, e.title, p.first_name, p.last_name, p.class_name,
         p.person_type, case when v_viewer.role = 'school_admin' then p.staff_position else null end,
         r.status, r.created_at,
         e.user_id = auth.uid()
  from public.event_registrations r
  join public.listings e on e.id = r.event_id and e.is_event
  join public.profiles p on p.id = r.user_id
  where r.status = 'pending'
    and e.school_id = v_viewer.school_id
    and p.school_id = v_viewer.school_id
    and (v_viewer.role = 'school_admin' or e.user_id = auth.uid())
  order by r.created_at desc
  limit 200;
end;
$function$;

revoke all on function public.list_school_event_applicants() from public, anon, authenticated;
grant execute on function public.list_school_event_applicants() to authenticated;
