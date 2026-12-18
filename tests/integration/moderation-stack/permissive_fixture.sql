-- Disposable test fixture only. Models legacy permissive policies.
create policy "test legacy staged select" on storage.objects for select to authenticated
using (bucket_id in ('listing-images-pending','avatars-pending','idea-images')
  and (storage.foldername(name))[1] = auth.uid()::text);
create policy "test legacy staged update" on storage.objects for update to authenticated
using (bucket_id in ('listing-images-pending','avatars-pending','idea-images')
  and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id in ('listing-images-pending','avatars-pending','idea-images')
  and (storage.foldername(name))[1] = auth.uid()::text);
create policy "test legacy staged delete" on storage.objects for delete to authenticated
using (bucket_id in ('listing-images-pending','avatars-pending','idea-images')
  and (storage.foldername(name))[1] = auth.uid()::text);
