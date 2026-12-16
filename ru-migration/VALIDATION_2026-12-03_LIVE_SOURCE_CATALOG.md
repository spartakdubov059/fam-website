# Текущий каталог источника FAM — 3 декабря 2026

## Область и ограничения

Это read-only снимок метаданных подключённого Supabase-проекта FAM. Первичная сверка 3 декабря охватывала схемы public и private: таблицы, колонки, типы, первичные и внешние ключи, статусы RLS. Отдельно прочитаны журнал применённых миграций, список Edge Functions и сведения о grants трёх полей профиля. Дополнительный снимок 5 декабря уточнил объекты auth, Storage, триггеры, storage policies и расписания; см. [снимок live-метаданных](LIVE_SOURCE_METADATA_2026-12-05.md). Строки пользователей и содержимое файлов не читались и не менялись.

Снимок описывает только обнаруженные метаданные источника. Он не подтверждает юридическое основание переноса, историческую полноту схемы, содержимое записей, равенство исходников Edge Functions или готовность FAM RU.

## Таблицы

Обнаружено 32 таблицы: public — 21, private — 11. Для всех перечисленных таблиц каталог сообщает RLS enabled. Полный список ключей и колонок:

| Таблица | RLS | Первичный ключ | Колонки (имя и тип) | Внешние ключи |
|---|---|---|---|---|
| public.listings | включён | id | id uuid, user_id uuid, title text, category text, description text, price_text text, status text, created_at timestamp with time zone, image_url text, city text, school_id text, is_event boolean, max_seats integer, event_date date, event_time time without time zone, event_type text, moderation_status text, photo_status text | user_id → auth.users.id |
| public.favorites | включён | id | id uuid, user_id uuid, listing_id uuid, created_at timestamp with time zone | user_id → auth.users.id; listing_id → public.listings.id |
| public.messages | включён | id | id uuid, sender_id uuid, receiver_id uuid, listing_id uuid, body text, created_at timestamp with time zone, is_read boolean | receiver_id → auth.users.id; sender_id → auth.users.id; listing_id → public.listings.id |
| public.profiles | включён | id | id uuid, email text, avatar_url text, created_at timestamp with time zone, city text, school_id text, role text, first_name text, last_name text, class_name text, pending_avatar_request_id uuid, person_type text, staff_position text, staff_verification_status text | id → auth.users.id |
| public.school_accounts | включён | id | id uuid, user_id uuid, school_id uuid, account_name text, is_verified boolean, created_at timestamp with time zone | user_id → auth.users.id |
| public.events | включён | id | id uuid, school_id uuid, organizer_id uuid, title text, description text, image_url text, city text, participants_needed integer, status text, event_date timestamp with time zone, created_at timestamp with time zone | organizer_id → auth.users.id |
| public.schools | включён | id | id text, name text, city text | — |
| public.message_limits | включён | user_id | user_id uuid, last_sent_at timestamp with time zone, count_last_minute integer | user_id → auth.users.id |
| public.event_registrations | включён | id | id uuid, event_id uuid, user_id uuid, status text, created_at timestamp with time zone | user_id → public.profiles.id; event_id → public.listings.id |
| public.ideas | включён | id | id uuid, user_id uuid, school_id text, text text, ai_status text, ai_summary text, ai_reason text, admin_status text, created_at timestamp with time zone, image_paths ARRAY | user_id → auth.users.id |
| public.feedbacks | включён | id | id uuid, event_id uuid, user_id uuid, stars integer, text text, created_at timestamp with time zone | event_id → public.listings.id; user_id → auth.users.id |
| public.event_occupancy | включён | event_id | event_id uuid, taken integer | event_id → public.listings.id |
| private.content_rate_limits | включён | user_id, kind | user_id uuid, kind text, window_started_at timestamp with time zone, submission_count integer | — |
| public.school_admin_requests | включён | id | id uuid, user_id uuid, school_id text, applicant_note text, status text, created_at timestamp with time zone, reviewed_by uuid, reviewed_at timestamp with time zone, review_note text, review_started_by uuid, review_started_at timestamp with time zone | reviewed_by → auth.users.id; user_id → auth.users.id; review_started_by → auth.users.id; school_id → public.schools.id |
| public.council_admin_audit | включён | id | id uuid, school_id text, actor_id uuid, target_id uuid, action text, details jsonb, created_at timestamp with time zone | target_id → auth.users.id; actor_id → auth.users.id |
| public.account_deletion_requests | включён | id | id uuid, school_id text, requester_id uuid, target_id uuid, requester_email_masked text, target_email_masked text, target_role text, reason_code text, reason text, status text, reviewer_id uuid, reviewed_at timestamp with time zone, review_note text, created_at timestamp with time zone | target_id → auth.users.id; school_id → public.schools.id; requester_id → auth.users.id; reviewer_id → auth.users.id |
| public.fam_safety_incidents | включён | id | id uuid, school_id text, pair_fingerprint text, source_kind text, category text, severity text, created_at timestamp with time zone, reviewed_at timestamp with time zone, reviewed_by uuid, actor_id uuid, target_id uuid, source_origin text, evidence_excerpt text | — |
| public.account_suspensions | включён | id | id uuid, school_id text, target_id uuid, issued_by uuid, target_role text, duration_hours smallint, reason text, status text, expires_at timestamp with time zone, lifted_at timestamp with time zone, lifted_by uuid, lift_reason text, created_at timestamp with time zone | issued_by → auth.users.id; lifted_by → auth.users.id; school_id → public.schools.id; target_id → auth.users.id |
| private.fam_agent_ideas | включён | id | id uuid, title text, summary text, benefit text, complexity text, risk text, evidence_kind text, evidence_summary text, status text, proposed_by text, reviewed_by uuid, reviewed_at timestamp with time zone, decision_note text, created_at timestamp with time zone, updated_at timestamp with time zone, school_id text, report_date date, agent_rule_key text | reviewed_by → auth.users.id; school_id → public.schools.id |
| private.fam_agent_tasks | включён | id | id uuid, agent_key text, task_type text, title text, description text, priority text, status text, source text, idea_id uuid, approval_required boolean, payload jsonb, result_summary text, attempt_count integer, max_attempts integer, available_at timestamp with time zone, claimed_by text, claimed_at timestamp with time zone, lease_expires_at timestamp with time zone, started_at timestamp with time zone, finished_at timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone | idea_id → private.fam_agent_ideas.id |
| private.fam_agent_task_events | включён | id | id bigint, task_id uuid, event_type text, actor text, summary text, metadata jsonb, created_at timestamp with time zone | task_id → private.fam_agent_tasks.id |
| private.fam_agent_daily_reports | включён | report_date | report_date date, generated_at timestamp with time zone, summary text, metrics jsonb | — |
| private.fam_agent_school_daily_reports | включён | school_id, report_date | school_id text, report_date date, generated_at timestamp with time zone, summary text, metrics jsonb | school_id → public.schools.id |
| public.notification_reads | включён | user_id, notification_key | user_id uuid, notification_key text, read_at timestamp with time zone | user_id → auth.users.id |
| private.fam_site_error_counts | включён | hour_bucket, event_code, page_area | hour_bucket timestamp with time zone, event_code text, page_area text, event_count integer, created_at timestamp with time zone, updated_at timestamp with time zone | — |
| private.listing_image_moderation_queue | включён | id | id uuid, listing_id uuid, user_id uuid, image_path text, status text, attempts integer, next_attempt_at timestamp with time zone, locked_until timestamp with time zone, last_reason_code text, last_reason text, created_at timestamp with time zone, updated_at timestamp with time zone | listing_id → public.listings.id; user_id → auth.users.id |
| private.avatar_image_moderation_queue | включён | id | id uuid, user_id uuid, image_path text, status text, attempts integer, next_attempt_at timestamp with time zone, locked_until timestamp with time zone, last_reason_code text, last_reason text, created_at timestamp with time zone, updated_at timestamp with time zone | user_id → auth.users.id |
| public.fam_school_announcements | включён | id | id uuid, school_id text, author_id uuid, title text, body text, kind text, event_starts_at timestamp with time zone, published_at timestamp with time zone, expires_at timestamp with time zone, created_at timestamp with time zone | school_id → public.schools.id; author_id → auth.users.id |
| public.fam_school_polls | включён | id | id uuid, school_id text, author_id uuid, question text, options jsonb, closes_at timestamp with time zone, created_at timestamp with time zone | school_id → public.schools.id; author_id → auth.users.id |
| public.fam_school_poll_votes | включён | poll_id, voter_id | poll_id uuid, voter_id uuid, choice_index smallint, created_at timestamp with time zone | voter_id → auth.users.id; poll_id → public.fam_school_polls.id |
| private.idea_image_moderation_queue | включён | id | id uuid, idea_id uuid, user_id uuid, school_id text, image_path text, status text, attempts integer, next_attempt_at timestamp with time zone, locked_until timestamp with time zone, last_reason_code text, last_reason text, created_at timestamp with time zone, updated_at timestamp with time zone | user_id → auth.users.id; idea_id → public.ideas.id |
| private.fam_agent_inspector_signals | включён | event_id | event_id text, signal_code text, signature text, outcome text, task_id uuid, created_at timestamp with time zone | task_id → private.fam_agent_tasks.id |

## Edge Functions

Подключённый проект перечисляет 7 Edge Functions. Здесь сохранены только названия, статусы и флаг проверки JWT из каталога; исходный код этих функций не выгружался в рамках этой сверки.

| Функция | Статус | JWT-проверка платформой |
|---|---|---|
| submit-content | ACTIVE | да |
| fam-agent-coder-bridge | ACTIVE | нет |
| fam-listing-image-worker | ACTIVE | нет |
| moderate | ACTIVE | нет |
| school-admin-access | ACTIVE | да |
| fam-agent-worker | ACTIVE | нет |
| council-management | ACTIVE | да |

## Границы инвентаризации источников

Число **32** относится только к прикладным таблицам схем `public` и `private`. Это не полный счётчик всех объектов проекта и не основание считать перенос завершённым.

| Область источника | Что подтверждено этим снимком | Учёт в 32 таблицах | Безопасное решение для RU |
|---|---|---:|---|
| `public` и `private` | 21 + 11 таблиц; полный перечень и связи приведены выше | Да | Каждая прикладная таблица имеет отдельную строку в parity- и decision-реестрах; это пока решения/маршруты, не доказательство полного переноса строк |
| Supabase Edge Functions | 7 имён, статус и флаг платформенной JWT-проверки приведены выше; исходники функций в этом снимке не выгружались | Нет | Сверять каждую функцию отдельно по исходному коду, маршрутам, расписаниям и безопасным отличиям RU |
| Схема `auth` | Дополнение 5 декабря перечисляет 27 таблиц схемы `auth`; строки и значения секретов не читались | Нет | Не копировать старые пароли, токены, сессии, MFA или identity JSON; связывание — только после отдельного доказательства владельца и свежего входа |
| Supabase Storage | Дополнение 5 декабря перечисляет 10 внутренних таблиц и 7 bucket-конфигураций; список Storage objects, ключи и байты не читались | Нет | Не объявлять архив фотографий полным и не переносить объекты по одним URL. Нужен отдельный разрешённый inventory ключей/владельцев/digest после правового допуска |
| Прочие источники исполнения | Дополнение 5 декабря фиксирует 22 прикладные привязки триггеров, 8 активных cron-расписаний и 17 Storage policy expressions; тела триггерных функций и cron-команды не читались | Нет | Сверить логику и безопасные отличия RU по исходному коду до cutover; не менять расписания или правила исходного проекта |

Следовательно, автоматическая проверка ниже гарантирует согласованность только **32 строк прикладных таблиц** и их решений. Отдельный снимок фиксирует перечень таблиц auth и Storage metadata, но не состав файлов, строки auth, тела триггеров/функций или содержимое заданий. Старое упоминание «40 таблиц» не подтверждено: оно не является ни числом прикладных таблиц, ни полным счётчиком всех типов источников.

## Журнал миграций: подключённая база и локальная копия

Журнал базы содержит 92 версии (первая 20261108001537, последняя 20261124194006). Снимок worktree codex/famru-pr167-reconcile на HEAD 431db88 содержит 80 SQL-файлов в supabase/migrations.

- 22 записей журнала имеют точную версию без локального файла.
- 10 локальных файлов имеют версию, которой нет в журнале базы.
- 9 миграций с разными версиями совпадают по нормализованному имени; это не доказывает одинаковый SQL.
- По имени в журнале есть 13 миграций без локального файла и 1 локальная миграция без записи в журнале.

### Миграции из журнала без локального файла по имени

- 20261115192429 — add_private_idea_photo_moderation_queue
- 20261115193221 — support_multiple_private_idea_photo_review_jobs
- 20261115193309 — preserve_pending_until_all_idea_photos_reviewed
- 20261123001553 — fam_qwen_lease_and_lifecycle
- 20261123031859 — fam_qwen_retry_recovery
- 20261123031905 — fam_agent_task_metrics
- 20261123195217 — fam_inspector_bounded_coder_enqueue
- 20261123201531 — fam_qwen_bounded_failure_retry
- 20261123202252 — fam_qwen_retry_scope_and_stale_queue
- 20261123204308 — fam_qwen_runtime_smoke_dedupe
- 20261124193434 — make_fam_avatars_private
- 20261124193801 — guard_same_school_message_recipients
- 20261124194006 — make_fam_event_images_private

### Локальные миграции без записи в журнале по имени

- 20261118212000 — restore_own_profile_identity_field_grants (20261118212000_restore_own_profile_identity_field_grants.sql)

Локальная миграция restore_own_profile_identity_field_grants описывает grants отдельных полей профиля. Метаданные базы отдельно подтвердили действующие права authenticated: SELECT для person_type, staff_position, staff_verification_status; UPDATE — только для person_type и staff_position. Это подтверждает итоговое состояние этих прав, но не способ или дату их внесения. Миграцию нельзя автоматически применять повторно.

### Совпавшее имя при разных версиях

- Ledger 20261112043343 / enrich_fam_safety_incidents_with_actor_and_evidence; local 20261112060000 / 20261112060000_enrich_fam_safety_incidents_with_actor_and_evidence.sql
- Ledger 20261112113511 / fam_media_resilience_and_student_identity; local 20261112140000 / 20261112140000_fam_media_resilience_and_student_identity.sql
- Ledger 20261113205818 / idea_image_attachments; local 20261113090000 / 20261113090000_idea_image_attachments.sql
- Ledger 20261113215610 / fam_student_identity_chat_privacy; local 20261114090000 / 20261114090000_fam_student_identity_chat_privacy.sql
- Ledger 20261116215736 / fam_person_types_and_school_applicant_privacy; local 20261116120000 / 20261116120000_fam_person_types_and_school_applicant_privacy.sql
- Ledger 20261116215913 / harden_profile_identity_trigger; local 20261117100000 / 20261117100000_harden_profile_identity_trigger.sql
- Ledger 20261116222047 / remove_orphan_idea_image_worker_cron; local 20261117120000 / 20261117120000_remove_orphan_idea_image_worker_cron.sql
- Ledger 20261121191342 / restrict_listings_to_authenticated_same_school; local 20261121190000 / 20261121190000_restrict_listings_to_authenticated_same_school.sql
- Ledger 20261123000850 / restrict_listing_image_reads_to_school_members; local 20261122012818 / 20261122012818_restrict_listing_image_reads_to_school_members.sql

Совпадение имени не используется как основание запускать миграцию или переносить её SQL. Для каждого различия нужно сравнить содержимое файлов с достоверной историей источника и итоговым каталогом, не применяя DDL к Supabase.

## Вывод для FAM RU

## Дополнение — схема входа auth, 4 декабря 2026

Read-only каталог схемы `auth` подтвердил наличие `auth.users` и `auth.identities`, а также таблиц сессий, refresh tokens, одноразовых токенов, MFA, OAuth/SSO, WebAuthn и аудита. В `auth.users` присутствуют поля `encrypted_password`, токены подтверждения/восстановления/смены адреса, `raw_app_meta_data`, `raw_user_meta_data`, `banned_until`, `deleted_at` и `is_anonymous`. В `auth.identities` есть `provider_id`, `provider` и `identity_data`. Значения этих полей и содержимое таблиц не запрашивались.

Безопасный перенос не копирует записи `auth.*`, пароли/хеши, сессии, refresh tokens, коды подтверждения или восстановления, MFA/WebAuthn материалы и идентификационные JSON-поля. Старый UUID профиля можно сохранить только после отдельного доказательства владельца и успешного свежего входа через Яндекс ID; сама строка `public.profiles` или совпавший email не связывает аккаунты. `deleted_at`, `banned_until` и `is_anonymous` требуют отдельного fail-closed решения при проверке права на связывание. Новая RU-учётная запись должна получить свежую идентичность Яндекс ID, а не старые токены.

Эти сведения уточняют границы, но не закрывают auth-аудит: реальные статусы аккаунтов, источник старого доказательства владения, политика заблокированных/удалённых аккаунтов и полный процесс повторной авторизации не проверялись. Они остаются условием до импорта аккаунтов.

Предыдущие документы о 84 миграциях и старом main являются историческими снимками, а не актуальным описанием подключённой базы. На дату этого снимка исходный каталог содержит 32 прикладные таблицы и 7 Edge Functions. Актуальный RU каталог содержит 41 целевую таблицу. В `compat/` найдено 12 импортёров, которые затрагивают 17 целевых таблиц: 16 получают выделенную запись, а `fam_pending_media` используется только частично, как побочное состояние импортёра идей. Для 24 таблиц отдельного writer-а нет ([матрица покрытия](VALIDATION_2026-12-03_TABLE_IMPORT_COVERAGE.md)). Эти числа описывают только наличие кода назначения: часть целевых таблиц производная или операционная и должна перестраиваться/создаваться заново по disposition, а не копироваться напрямую. Полнота source-to-target mapping остаётся незавершённой.

Нужно сопоставить с локальным RU-кодом свежие миграции приватной модерации изображений, приватности медиа, ограничений same-school и изменений очередей Qwen. Наличие миграции в исходном журнале не означает, что соответствующая функция перенесена в RU. SQL Supabase нельзя автоматически применять к YDB.

До завершения сравнения схемы, кода функций и юридических решений не выполнять импорт реальных записей, изменений production, миграций Supabase или создания облачной инфраструктуры.

## Отдельные таблицы и ограничения, которым нужен явный план

| Источник | Наблюдение по текущему коду | Статус переноса |
|---|---|---|
| `public.message_limits` | В исходной SQL-политике хранит `last_sent_at` и `count_last_minute`; счётчик сбрасывается только после минуты тишины. RU раньше проверял только возраст времени первого сообщения. Исправление RU обновляет время при каждом сообщении. Офлайн-маппер принимает эти строки и объединяет с `private.content_rate_limits` без сложения двух счётчиков одного сообщения. | Синтетически покрыто; реальное извлечение и передача строк из обеих исходных таблиц в план миграции не подключены и не проверены. |
| `public.events` | В текущих приложениях RU события отображаются через `fam_listings`; event registration и occupancy также имеют отдельные целевые таблицы. В отслеживаемом коде не найден прямой runtime-запрос к исходной `public.events`. | Нельзя считать исходную таблицу пустой или ненужной без проверки строк и прежних клиентов; отдельная миграция не подтверждена. |
| `public.school_accounts` | Прямых runtime-чтений этой таблицы в отслеживаемом коде не найдено; RU применяет профиль и свои записи ролей. | Назначение, активность и допустимое соответствие ролей не установлены; не сводить автоматически к ролям профиля. |
| `public.feedbacks` | В исходной схеме есть публичный текстовый отзыв и оценка; прямых runtime-чтений/записей в текущем отслеживаемом приложении не найдено. | Сохранение либо обоснованное исключение не согласовано; отзывы нельзя считать отсутствующими без проверки данных. |

«Прямой runtime-запрос не найден» означает только отсутствие ссылок в проверенных отслеживаемых исходниках. Это не доказывает отсутствие строк, внешних клиентов, исторических сценариев или обязанностей по сохранению. До решения нужен отдельный синтетический mapper/import rehearsal и проверка источника без чтения пользовательского содержимого; для реальных данных — необходимые полномочия и юридическое согласование.

Изменение лимита сообщений проверено только модульными тестами и синтетическим mapper. Оно устраняет ранний сброс после более чем 60 секунд от первого сообщения при отсутствии минутной паузы. Проверка на disposable YDB после изменения и запуск полного исходного-to-target quota export остаются невыполненными.

## Дополнение: сверка журнала миграций, 4 декабря 2026

В повторной read-only сверке подключённого журнала Supabase FAM и текущего `origin/main` найдено 92 записи журнала и 90 файлов миграций. По совпадению имени после снятия временного префикса: 71 совпали и по версии, ещё 18 имеют совпадающее имя, но различающиеся версии; 3 записи журнала не имеют файла в текущем `origin/main`, а файлов, отсутствующих в журнале по имени, не обнаружено. Такое совпадение имён не доказывает совпадение SQL-содержимого.

Исходники трёх файлов удалось обнаружить в GitHub-ветке `codex/fam-migration-ledger-reconcile-20261130`:

- [20261115192429_add_private_idea_photo_moderation_queue.sql](https://github.com/spartakdubov059/fam-website/blob/codex/fam-migration-ledger-reconcile-20261130/supabase/migrations/20261115192429_add_private_idea_photo_moderation_queue.sql)
- [20261115193221_support_multiple_private_idea_photo_review_jobs.sql](https://github.com/spartakdubov059/fam-website/blob/codex/fam-migration-ledger-reconcile-20261130/supabase/migrations/20261115193221_support_multiple_private_idea_photo_review_jobs.sql)
- [20261115193309_preserve_pending_until_all_idea_photos_reviewed.sql](https://github.com/spartakdubov059/fam-website/blob/codex/fam-migration-ledger-reconcile-20261130/supabase/migrations/20261115193309_preserve_pending_until_all_idea_photos_reviewed.sql)

Исходники сохранены как read-only копии в `source-reference/database-ledger-only/`, отдельно от snapshot `main`, поэтому verifier миграций `main` не смешивает две истории. Git blob SHA всех трёх файлов совпали с GitHub branch `codex/fam-migration-ledger-reconcile-20261130`. Ни одна миграция не применялась к Supabase. Проверялись только имена/версии журнала и определения функций; строки пользователей и содержимое хранилища не читались.

## Read-only проверка очереди фото идей, 4 декабря 2026

Из каталога PostgreSQL прочитаны только определения трёх функций очереди и их права. Все три объявлены `SECURITY DEFINER`, фиксируют `search_path=pg_catalog, public, private`; `anon` и `authenticated` не имеют `EXECUTE`, а `service_role` имеет. Данные идей и очереди не читались.

Первоначальный вывод о сломанном regex был ошибкой проверки: в синтетический SQL-шаблон попали два обратных слеша, тогда как активная функция и исходная миграция содержат один. Повторный запрос с точным шаблоном подтвердил, что обычные синтетические пути `.jpg`, `.png` и `.webp` проходят.

Дополнительно тела `enqueue_idea_image_moderation_task` и `claim_idea_image_moderation_tasks` из второй миграции, а также `finish_idea_image_moderation_task` из третьей миграции после нормализации пробелов совпали с функциями в активном каталоге PostgreSQL. Три миграции применены в базе по журналу; этот вывод подтверждает соответствие исходников функций, но не полное равенство всей схемы/ограничений. Обнаруженный ранее regex-блокер снят; отдельное исправление источника по этой проверке не требуется. RU-копия фото всё ещё должна проходить собственную свежую модерацию, что остаётся отдельным требованием миграционного сценария.
