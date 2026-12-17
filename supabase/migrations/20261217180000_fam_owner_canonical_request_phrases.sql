-- Normalize a finite set of owner phrases to fixed, reviewed templates.
-- Unknown text never becomes a model instruction.
begin;
create function private.fam_canonical_owner_code_request(p_text text)
returns text language sql immutable security invoker set search_path = ''
as $function$
  select case
    when p_text is null or pg_catalog.length(p_text)>1600 then null
    when normalized in ('создай зимний вариант оформления главной страницы')
      then 'Создай зимний вариант оформления главной страницы'
    when normalized in ('добавь кнопку обратной связи на страницу проекта',
      'добавить кнопку обратной связи на страницу проекта',
      'добавь на страницу проекта кнопку обратной связи',
      'добавить на страницу проекта кнопку обратной связи')
      then 'Добавь кнопку обратной связи на страницу проекта'
    when normalized in ('исправь отображение блока объявлений на сайте',
      'исправить отображение блока объявлений на сайте',
      'поправь отображение блока объявлений на сайте')
      then 'Исправь отображение блока объявлений на сайте'
    else null end
  from (select pg_catalog.btrim(pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(p_text)), '[[:space:]]+', ' ', 'g'),
    '[.!]$', ''
  )) as normalized) n;
$function$;
revoke all on function private.fam_canonical_owner_code_request(text) from public,anon,authenticated;
grant execute on function private.fam_canonical_owner_code_request(text) to service_role;

do $migration$
declare
  fn pg_catalog.regprocedure := pg_catalog.to_regprocedure(
    'public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)');
  definition text;
  anchor text := $anchor$  if v_task_key = 'owner_code_request' and (v_request_text is null$anchor$;
  addition text := $addition$  if v_task_key = 'owner_code_request' then
    v_request_text := private.fam_canonical_owner_code_request(v_request_text);
  end if;
$addition$;
begin
  if fn is null then raise exception 'Missing owner triage function'; end if;
  definition := pg_catalog.pg_get_functiondef(fn);
  if (pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,anchor,''))) <> pg_catalog.length(anchor) then
    raise exception 'Unexpected owner template guard';
  end if;
  execute pg_catalog.replace(definition,anchor,addition || anchor);
end;
$migration$;
commit;
