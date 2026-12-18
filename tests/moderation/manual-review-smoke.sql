\set ON_ERROR_STOP on
\ir manual-review-fixture.sql
\ir ../../supabase/migrations/20261218170000_private_listing_manual_review.sql

insert into auth.users values
 ('11111111-1111-4111-8111-111111111111'),
 ('22222222-2222-4222-8222-222222222222'),
 ('33333333-3333-4333-8333-333333333333'),
 ('44444444-4444-4444-8444-444444444444');
insert into public.profiles values
 ('11111111-1111-4111-8111-111111111111','school-a','school_admin'),
 ('22222222-2222-4222-8222-222222222222','school-a','school_admin'),
 ('33333333-3333-4333-8333-333333333333','school-b','school_admin'),
 ('44444444-4444-4444-8444-444444444444','school-a','student');

do $$
declare q jsonb; id1 uuid; id2 uuid; path text;
begin
  if has_function_privilege('authenticated','public.review_listing_manual_review(uuid,uuid,text,text)','execute')
    or has_function_privilege('anon','public.get_listing_manual_reviews(uuid,uuid)','execute')
  then raise exception 'client may access server-only RPC'; end if;
  path := '11111111-1111-4111-8111-111111111111/listing_11111111-1111-4111-8111-111111111111_test.jpg';
  q := public.enqueue_listing_manual_review('11111111-1111-4111-8111-111111111111',
    'Рюкзак','Школьный рюкзак','Вещи','Бесплатно','school-a',path,'openai_unavailable');
  id1 := (q->>'listing_id')::uuid;
  if q->>'reused' <> 'false' then raise exception 'new photo listing was not marked new'; end if;
  q := public.get_listing_manual_review_by_image('11111111-1111-4111-8111-111111111111',path);
  if q->>'listing_id' <> id1::text or q->>'status' <> 'pending'
  then raise exception 'retry lookup did not return the existing pending listing'; end if;
  q := public.enqueue_listing_manual_review('11111111-1111-4111-8111-111111111111',
    'Рюкзак','Школьный рюкзак','Вещи','Бесплатно','school-a',path,'openai_unavailable');
  if q->>'listing_id' <> id1::text or q->>'status' <> 'pending' or q->>'reused' <> 'true'
  then raise exception 'repeated photo submission created a different listing'; end if;
  if (select count(*) from private.listing_manual_reviews where author_id='11111111-1111-4111-8111-111111111111' and image_path=path) <> 1
  then raise exception 'duplicate manual review row'; end if;
  if not exists(select 1 from public.listings where id=id1 and status='hidden'
    and moderation_status='manual_review' and image_url is null)
  then raise exception 'pending listing exposed'; end if;
  if jsonb_array_length(public.get_listing_manual_reviews('22222222-2222-4222-8222-222222222222',id1)) <> 1
    or jsonb_array_length(public.get_listing_manual_reviews('11111111-1111-4111-8111-111111111111',id1)) <> 0
    or jsonb_array_length(public.get_listing_manual_reviews('33333333-3333-4333-8333-333333333333',id1)) <> 0
  then raise exception 'queue isolation failed'; end if;
  if public.review_listing_manual_review('11111111-1111-4111-8111-111111111111',id1,'approved',null)
    or public.review_listing_manual_review('33333333-3333-4333-8333-333333333333',id1,'rejected',null)
    or public.review_listing_manual_review('44444444-4444-4444-8444-444444444444',id1,'rejected',null)
  then raise exception 'unauthorized review'; end if;
  begin
    perform public.review_listing_manual_review('22222222-2222-4222-8222-222222222222',id1,'approved',null);
    raise exception 'photo approved without published photo';
  exception when invalid_parameter_value then null; end;
  if not public.review_listing_manual_review('22222222-2222-4222-8222-222222222222',id1,'approved',
    'https://example.test/storage/v1/object/public/listings-images/listing_11111111-1111-4111-8111-111111111111_test.jpg')
  then raise exception 'approval failed'; end if;
  if public.review_listing_manual_review('22222222-2222-4222-8222-222222222222',id1,'rejected',null)
  then raise exception 'duplicate decision'; end if;
  q := public.enqueue_listing_manual_review('44444444-4444-4444-8444-444444444444',
    'Книга','Учебник','Вещи','Бесплатно','school-a',null,'openai_unavailable');
  id2 := (q->>'listing_id')::uuid;
  if not public.review_listing_manual_review('22222222-2222-4222-8222-222222222222',id2,'rejected',null)
  then raise exception 'rejection failed'; end if;
  -- Read in a separate statement after the volatile review function commits its changes.
  if not exists(select 1 from public.listings where id=id2 and status='hidden' and moderation_status='rejected')
  then raise exception 'rejection state not persisted'; end if;
end $$;
