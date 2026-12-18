-- Runs against the actual migration in the disposable Supabase database.
do $$
declare
 author uuid := '10000000-0000-4000-8000-000000000001';
 moderator uuid := '10000000-0000-4000-8000-000000000002';
 other_school uuid := '10000000-0000-4000-8000-000000000003';
 result jsonb;
 listing uuid;
begin
 insert into auth.users(id) values(author),(moderator),(other_school);
 insert into public.profiles values(author,'school-a','school_admin'),
   (moderator,'school-a','school_admin'),(other_school,'school-b','school_admin');
 if has_function_privilege('authenticated',
   'public.review_listing_manual_review(uuid,uuid,text,text)','EXECUTE') then
   raise exception 'Client can call review RPC directly';
 end if;
 result := public.enqueue_listing_manual_review(author,'Учебник','Синтетическое объявление',
   'Вещи','Бесплатно','school-a',null,'openai_unavailable');
 listing := (result->>'listing_id')::uuid;
 if not exists(select 1 from public.listings where id=listing and status='hidden'
   and moderation_status='manual_review' and image_url is null) then
   raise exception 'Pending listing is not hidden';
 end if;
 if public.review_listing_manual_review(author,listing,'approved') then
   raise exception 'Self approval allowed';
 end if;
 if public.review_listing_manual_review(other_school,listing,'approved') then
   raise exception 'Cross-school approval allowed';
 end if;
 if not public.review_listing_manual_review(moderator,listing,'approved') then
   raise exception 'Authorized approval failed';
 end if;
 if not exists(select 1 from public.listings where id=listing and status='active'
   and moderation_status='approved') then raise exception 'Approval not applied'; end if;
 if public.review_listing_manual_review(moderator,listing,'rejected') then
   raise exception 'Repeated decision allowed';
 end if;
 result := public.enqueue_listing_manual_review(author,'Тетрадь','Синтетическое объявление',
   'Вещи','Бесплатно','school-a',null,'openai_unavailable');
 listing := (result->>'listing_id')::uuid;
 if not public.review_listing_manual_review(moderator,listing,'rejected') then
   raise exception 'Authorized rejection failed';
 end if;
 if not exists(select 1 from public.listings where id=listing and status='hidden'
   and moderation_status='rejected') then raise exception 'Rejection not applied'; end if;
end $$;
