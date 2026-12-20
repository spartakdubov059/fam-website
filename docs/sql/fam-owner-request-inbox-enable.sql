-- One-time operator-only bootstrap for the owner request inbox.
-- Run only after the owner has approved deployment of the inbox migrations.
-- Replace the placeholder with the UUID of the owner's existing Auth account,
-- verified by the owner in Supabase Dashboard > Authentication > Users.
-- Do not copy the UUID into a model prompt, GitHub issue, or repository file.
do $owner_allowlist$
declare
  v_owner_user_id uuid := nullif('REPLACE_WITH_OWNER_AUTH_USER_UUID', '')::uuid;
begin
  if v_owner_user_id is null or not exists (
    select 1 from auth.users as u where u.id = v_owner_user_id
  ) then
    raise exception 'verified owner Auth user was not found';
  end if;

  insert into private.fam_owner_authorizations(user_id, enabled)
  values (v_owner_user_id, true)
  on conflict (user_id) do nothing;
end;
$owner_allowlist$;
