do $owner_allowlist_assert$
begin
  if (select count(*) from private.fam_owner_authorizations) <> 1
     or not exists (
       select 1 from private.fam_owner_authorizations
       where user_id = '11111111-1111-4111-8111-111111111111' and enabled
     ) then
    raise exception 'Owner bootstrap did not enable only the synthetic owner';
  end if;
end;
$owner_allowlist_assert$;

update private.fam_owner_authorizations
set enabled = false
where user_id = '11111111-1111-4111-8111-111111111111';
