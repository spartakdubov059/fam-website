-- Normalize only fixed polite wrappers and verb forms. The remaining whole
-- sentence must still match a reviewed template before it can reach Qwen.
begin;
create or replace function private.fam_canonical_owner_code_request(p_text text)
returns text language sql immutable security invoker set search_path = ''
as $function$
  with cleaned as (
    select pg_catalog.regexp_replace(pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(p_text)), '[[:space:]]+', ' ', 'g'),
      '[.!?]$', ''), ',? пожалуйста$', '') as value
  ), unwrapped as (
    select pg_catalog.regexp_replace(pg_catalog.regexp_replace(value,
      '^пожалуйста,? ', ''), '^(ты можешь|можешь|можете|прошу|нужно|надо|попробуй) ', '') as value from cleaned
  ), verb as (
    select case pg_catalog.split_part(value,' ',1)
      when 'создать' then 'создай' when 'сделать' then 'сделай' when 'добавить' then 'добавь'
      when 'исправить' then 'исправь' when 'поправить' then 'поправь' when 'проверить' then 'проверь'
      else pg_catalog.split_part(value,' ',1) end || pg_catalog.substr(value,pg_catalog.length(pg_catalog.split_part(value,' ',1))+1) as value
    from unwrapped
  ), normalized as (
    select pg_catalog.btrim(pg_catalog.regexp_replace(value,'^проверь и исправить ','проверь и исправь ')) as value from verb
  )
  select case
    when p_text is null or pg_catalog.length(p_text)>1600 then null
    when value in ('создай зимний вариант оформления главной страницы',
      'сделай зимнее оформление главной страницы', 'сделать зимнее оформление главной страницы')
      then 'Создай зимний вариант оформления главной страницы'
    when value in ('добавь кнопку обратной связи на страницу проекта',
      'добавь на страницу проекта кнопку обратной связи',
      'сделай кнопку обратной связи на странице проекта', 'добавь кнопку обратной связи на страницу сайта')
      then 'Добавь кнопку обратной связи на страницу проекта'
    when value in ('исправь отображение блока объявлений на сайте',
      'поправь отображение блока объявлений на сайте', 'исправь показ блока объявлений на сайте',
      'проверь и исправь отображение блока объявлений на сайте')
      then 'Исправь отображение блока объявлений на сайте'
    else null end from normalized;
$function$;
revoke all on function private.fam_canonical_owner_code_request(text) from public,anon,authenticated;
grant execute on function private.fam_canonical_owner_code_request(text) to service_role;
commit;
