-- Non-destructive disable path for the owner-request inbox.
-- Preserve accepted request text and its audit trail; do not drop tables.
begin;
revoke all on function public.submit_fam_owner_request(uuid, text, text)
  from public, anon, authenticated;
commit;
