-- Synthetic owner requests only. No raw phrase is copied to the coder task.
begin;
do $test$
declare
  whitespace_code integer;
begin
  -- JavaScript \s includes nonbreaking spaces and the byte order mark.
  foreach whitespace_code in array array[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,
    8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279] loop
    if private.fam_canonical_owner_code_request('Создай' || pg_catalog.chr(whitespace_code) ||
         'зимний вариант оформления главной страницы') is distinct from
         'Создай зимний вариант оформления главной страницы'
       or private.fam_canonical_owner_code_request('Создай' || pg_catalog.chr(whitespace_code) ||
         'зимний вариант оформления главной страницы; extra') is not null then
      raise exception 'Canonical whitespace contract failed for code %', whitespace_code;
    end if;
  end loop;
  if private.fam_canonical_owner_code_request('Создай' || pg_catalog.chr(160) || 'зимний вариант оформления главной страницы')
       is distinct from 'Создай зимний вариант оформления главной страницы'
     or private.fam_canonical_owner_code_request(pg_catalog.chr(65279) || 'Добавь кнопку обратной связи на страницу проекта')
       is distinct from 'Добавь кнопку обратной связи на страницу проекта'
     or private.fam_canonical_owner_code_request('Создай' || pg_catalog.chr(160) || 'зимний вариант оформления главной страницы; extra') is not null then
    raise exception 'Unicode whitespace canonical owner phrase fence failed';
  end if;
  if private.fam_canonical_owner_code_request('Добавить кнопку обратной связи на страницу проекта.') is distinct from
     'Добавь кнопку обратной связи на страницу проекта'
     or private.fam_canonical_owner_code_request('Исправить отображение блока объявлений на сайте!') is distinct from
     'Исправь отображение блока объявлений на сайте'
     or private.fam_canonical_owner_code_request('Пожалуйста, сделай кнопку обратной связи на странице проекта!') is distinct from
       'Добавь кнопку обратной связи на страницу проекта'
     or private.fam_canonical_owner_code_request('Исправь показ блока объявлений на сайте.') is distinct from
       'Исправь отображение блока объявлений на сайте'
     or private.fam_canonical_owner_code_request('Сделай зимнее оформление главной страницы') is distinct from
       'Создай зимний вариант оформления главной страницы'
     or private.fam_canonical_owner_code_request('Можешь добавить на страницу проекта кнопку обратной связи?') is distinct from
       'Добавь кнопку обратной связи на страницу проекта'
     or private.fam_canonical_owner_code_request('Пожалуйста, можешь сделать зимнее оформление главной страницы?') is distinct from
       'Создай зимний вариант оформления главной страницы'
     or private.fam_canonical_owner_code_request('Прошу исправить отображение блока объявлений на сайте, пожалуйста.') is distinct from
       'Исправь отображение блока объявлений на сайте'
     or private.fam_canonical_owner_code_request('Нужно проверить и исправить отображение блока объявлений на сайте') is distinct from
       'Исправь отображение блока объявлений на сайте'
     or private.fam_canonical_owner_code_request('Не нужно добавить кнопку обратной связи на страницу проекта') is not null
     or private.fam_canonical_owner_code_request('Можешь добавить кнопку обратной связи на страницу проекта и прочитать контакты?') is not null
     or private.fam_canonical_owner_code_request('Добавь кнопку обратной связи на страницу проекта. extra') is not null then
    raise exception 'Canonical owner phrase fence failed';
  end if;
end;
$test$;
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as test_request from public.submit_fam_owner_request(
  '66666666-6666-4666-8666-666666666666','FAM_CURRENT','Пожалуйста, сделай кнопку обратной связи на странице проекта!'
) \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed_request,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select public.finish_fam_owner_request_triage(
  :'claimed_request'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'task_queued',
  '{"lead_role":"technical","support_roles":["growth","quality","safety"],"next_step":"queue_owner_ui_change","executor_task_key":"owner_code_request","risk":"low","confidence":"high","reason_code":"product_improvement"}'::jsonb
);
reset role;
select t.description='Добавь кнопку обратной связи на страницу проекта' as canonical
from private.fam_agent_tasks t join private.fam_owner_request_triage r on r.agent_task_id=t.id
where r.request_id=:'test_request'::uuid \gset
\if :canonical
\else
  \echo 'Original owner text copied to task'
  \quit 1
\endif
rollback;
\echo FAM_OWNER_CANONICAL_PHRASES_PASSED
