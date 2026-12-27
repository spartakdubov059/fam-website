-- Normalize only fixed polite wrappers and verb forms. The remaining whole
-- sentence must still match a reviewed template before it can reach Qwen.
begin;
create or replace function private.fam_canonical_owner_code_request(p_text text)
returns text language sql immutable security invoker set search_path = ''
as $function$
  -- Match the JavaScript whitespace set explicitly. PostgreSQL POSIX
  -- character classes depend on locale and can exclude nonbreaking spaces.
  with spaced as (
    select pg_catalog.translate(p_text,
        pg_catalog.chr(9) || pg_catalog.chr(10) || pg_catalog.chr(11) || pg_catalog.chr(12) || pg_catalog.chr(13) ||
        pg_catalog.chr(32) || pg_catalog.chr(160) || pg_catalog.chr(5760) || pg_catalog.chr(8192) || pg_catalog.chr(8193) ||
        pg_catalog.chr(8194) || pg_catalog.chr(8195) || pg_catalog.chr(8196) || pg_catalog.chr(8197) || pg_catalog.chr(8198) ||
        pg_catalog.chr(8199) || pg_catalog.chr(8200) || pg_catalog.chr(8201) || pg_catalog.chr(8202) || pg_catalog.chr(8232) ||
        pg_catalog.chr(8233) || pg_catalog.chr(8239) || pg_catalog.chr(8287) || pg_catalog.chr(12288) || pg_catalog.chr(65279),
        pg_catalog.repeat(' ', 25)) as value
  ), cleaned as (
    select pg_catalog.regexp_replace(pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(value)), ' +', ' ', 'g'),
      '[.!?]$', ''), ',? пожалуйста$', '') as value from spaced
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
