do $owner_allowlist_disabled_assert$
begin
  if (select count(*) from private.fam_owner_authorizations) <> 1
     or exists (
       select 1 from private.fam_owner_authorizations
       where user_id = '11111111-1111-4111-8111-111111111111' and enabled
     ) then
    raise exception 'Re-running the owner bootstrap re-enabled a disabled account';
  end if;
end;
$owner_allowlist_disabled_assert$;
