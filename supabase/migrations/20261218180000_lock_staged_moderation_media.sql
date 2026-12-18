begin;

-- A moderation decision refers to the bytes at a storage path. Prevent clients
-- from replacing or deleting staged objects while review is pending or after
-- approval. Restrictive policies also constrain older permissive policies.
-- Service-role workers retain responsibility for cleanup.
create policy "FAM staged media cannot be changed by clients"
on storage.objects as restrictive for update to anon, authenticated
using (bucket_id not in ('listing-images-pending', 'avatars-pending', 'idea-images'))
with check (bucket_id not in ('listing-images-pending', 'avatars-pending', 'idea-images'));

create policy "FAM staged media cannot be deleted by clients"
on storage.objects as restrictive for delete to anon, authenticated
using (bucket_id not in ('listing-images-pending', 'avatars-pending', 'idea-images'));

-- A client may upload a new object under its own path through the existing
-- insert policy. An upsert of an existing object requires UPDATE and is denied.
commit;
