-- Keep the database gate independent of the worker. Only enumerated phrases
-- can become canonical instructions; unrecognized text remains rejected.
create or replace function private.fam_canonical_owner_code_request(p_text text)
returns text language sql immutable security invoker set search_path = ''
as $function$
  select case
    when p_text is null or pg_catalog.length(p_text)>1600 then null
    when normalized in (
      'создай зимний вариант оформления главной страницы',
      'сделай зимнее оформление главной страницы',
      'сделать зимнее оформление главной страницы')
      then 'Создай зимний вариант оформления главной страницы'
    when normalized in (
      'добавь кнопку обратной связи на страницу проекта',
      'добавить кнопку обратной связи на страницу проекта',
      'добавь на страницу проекта кнопку обратной связи',
      'добавить на страницу проекта кнопку обратной связи',
      'сделай кнопку обратной связи на странице проекта',
      'добавь кнопку обратной связи на страницу сайта')
      then 'Добавь кнопку обратной связи на страницу проекта'
    when normalized in (
      'исправь отображение блока объявлений на сайте',
      'исправить отображение блока объявлений на сайте',
      'поправь отображение блока объявлений на сайте',
      'исправь показ блока объявлений на сайте',
      'исправить показ блока объявлений на сайте',
      'проверь и исправь отображение блока объявлений на сайте')
      then 'Исправь отображение блока объявлений на сайте'
    else null end
  from (select pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(pg_catalog.btrim(pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.btrim(p_text)), '[[:space:]]+', ' ', 'g')), '[.!]$', ''),
    '^пожалуйста,? ', '') as normalized) n;
$function$;
revoke all on function private.fam_canonical_owner_code_request(text) from public,anon,authenticated;
grant execute on function private.fam_canonical_owner_code_request(text) to service_role;
