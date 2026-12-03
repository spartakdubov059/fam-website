# FAM RU — фактическое покрытие импортёрами таблиц, 3 декабря 2026

## Краткий вывод

Утверждение «перенос всех 40 таблиц готов» не подтверждается кодом. Число 40 относится к каталогу целевых YDB-таблиц и юридической классификации, а не к проверенному экспорту 40 таблиц Supabase.
Свежая read-only сверка подключённой исходной базы уточнила схему: 32 таблицы public/private и 92 версии миграций. Локальная миграционная папка содержит 80 SQL-файлов и имеет точечные расхождения с журналом базы; см. [снимок каталога источника от 3 декабря](VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md). Это обновляет историческую формулировку ниже о шести базовых таблицах: она относилась к более узкой предыдущей выборке.

В `ru-migration/compat/*ydb-import.mjs` обнаружено 11 отдельных mapper-backed writer-ов, которые записывают доменные строки в целевые таблицы. Они принимают подготовленные строки, но не читают Supabase и не разрешают живой импорт. Ещё три таблицы затрагиваются только как staging или побочное/производное состояние. Для остальных 26 нет отдельного writer-а миграции.

## Как проверено

- Сверены `RU_MIGRATION_TABLES`, фактические `CREATE TABLE` в `app/backend/schema/` и политика 40 таблиц.
- Проверен список `compat/*ydb-import.mjs` и их `INSERT`, `UPDATE` и `UPSERT` назначения.
- Получен read-only каталог проекта Supabase `FAM`: только сведения PostgreSQL о существовании семи базовых таблиц, колонках, ограничениях, индексах, RLS-политиках и триггерах. Запрос не читал строки пользователей и не менял схему или данные.
- `node --test ru-migration/compat/fam-table-migration-policy.test.mjs`: **3/3 passed**. Это подтверждает точность целевого каталога и наличие юридического disposition для каждой целевой таблицы. Тест не проверяет миграцию строк.
- Сфокусированные тесты мапперов профиля, объявлений/фото, идей/фото, переписки, избранного, регистраций, опросов, визуального паритета и политики таблиц: **90/90 passed** на Node `v24.22.3`. Полный backend suite и реальный YDB сценарий в этой итерации не запускались.
- Все writers остаются с `live_import_authorized:false`; источника реальных данных они не подключают.

## Сверка актуальной исходной схемы

В проверенном каталоге существуют `profiles`, `listings`, `ideas`, `messages`, `favorites` и `event_registrations`; у всех включён RLS. Таблицы `public.pending_messages` нет. Это подтверждает, что `fam_pending_messages` — новая целевая очередь проверки, а не таблица, которую можно скопировать один-к-одному. Нельзя придумывать исторические pending-строки из `messages` без подтверждённого правила.

Каталог также подтвердил важные исходные типы и nullable-поля: у `profiles` есть `email`, `avatar_url` и `pending_avatar_request_id`; у `listings` `school_id` и `city` nullable, а фото задано ссылкой `image_url`; у `ideas` массив `image_paths`; у `messages` nullable участники, объявление и `created_at`; у `favorites` nullable владелец, объявление и дата; у регистраций `created_at` nullable и есть исходный UUID `id`. Writer-ы обязаны сохранять доступные значения, проверять ссылки и явно отказывать на неоднозначных/осиротевших строках.

Среди активных исходных триггеров каталога видны защита последнего школьного администратора, same-school проверка сообщения, блокировка записей для ограниченных аккаунтов и резервирование/освобождение мест мероприятия. Полные тела функций не читались. Сверка подтверждает текущую форму схемы, но не полный каталог всех исходных таблиц, storage-объектов, auth-идентичностей и историческое состояние строк.

## Статус по таблицам

**Есть отдельный mapper-backed writer (11):**

| Целевая таблица | Writer |
|---|---|
| `fam_agent_daily_reports` | `agent-daily-report-ydb-import.mjs` |
| `fam_event_registrations` | `event-registration-ydb-import.mjs` |
| `fam_favorites` | `favorite-ydb-import.mjs` |
| `fam_idea_images` | `idea-image-ydb-import.mjs` |
| `fam_listings` | `listing-ydb-import.mjs` |
| `fam_messages` | `message-ydb-import.mjs` |
| `fam_notification_reads` | `notification-read-ydb-import.mjs` |
| `fam_school_announcements` | `school-pulse-ydb-import.mjs` |
| `fam_school_poll_votes` | `school-pulse-ydb-import.mjs` |
| `fam_school_polls` | `school-pulse-ydb-import.mjs` |
| `fam_submission_quotas` | `submission-quota-ydb-import.mjs` |

**Есть только часть или служебный эффект (3):**

- `fam_pending_media` — staging для переноса медиа, а не перенос исторической таблицы источника.
- `fam_ideas` — writer изображений меняет поля состояния фото идеи; полного writer-а содержимого, модерации и истории идей нет.
- `fam_event_occupancy` — состояние обновляется при импорте регистраций; отдельное полное восстановление таблицы и сверка всей исходной occupancy не доказаны.

**Нет отдельного writer-а переноса (26):**

`fam_account_deletion_jobs`, `fam_account_deletion_open`, `fam_account_deletion_requests`, `fam_account_suspension_audit`, `fam_account_suspension_open`, `fam_account_suspensions`, `fam_agent_daily_digest_tasks`, `fam_agent_ideas`, `fam_agent_inspector_signals`, `fam_agent_school_daily_reports`, `fam_agent_task_events`, `fam_agent_tasks`, `fam_avatar_reviews`, `fam_initial_school_admin_bootstrap`, `fam_pending_messages`, `fam_profile_requests`, `fam_role_email_verifications`, `fam_safety_incidents`, `fam_school_admin_audit`, `fam_school_content_audit`, `fam_school_role_request_audit`, `fam_school_role_requests`, `fam_site_error_counts`, `fam_site_error_digest_tasks`, `fam_step_up_email_challenges`, `fam_user_profiles`.

Отдельные функции регистрации/удаления аккаунта и безопасная репетиция связывания профиля не являются writer-ами переноса этих таблиц. Секреты и старые подтверждения входа должны быть перевыпущены, а очереди, блокировки и юридически значимые журналы требуют отдельной сверки по текущей политике.

## Что остаётся до реального импорта

1. Расширить read-only сверку на auth identity-метаданные и object-storage buckets; public/private каталог зафиксирован, но архив миграций и расхождения с локальными версиями требуют полного сравнения.
2. Разобрать unresolved field/retention gaps, включая nullable/deleted actors, отменённые регистрации, TTL и историю модерации. Не менять их ради прохождения тестов.
3. Согласовать с LEGAL и уполномоченным владельцем dispositions, полномочия проверки и доказательства по каждому домену.
4. Реализовать и проверить недостающие mapper-backed writers, производные rebuild-процедуры, контроль внешних ключей и полное восстановление после остановки.
5. Только затем выполнить end-to-end source export → target import → независимая сверка → restore rehearsal на разрешённых синтетических данных.

Полнота, резервное восстановление и откат всех 40 таблиц не подтверждены. В Supabase читались только метаданные схемы; строки, схема, основная ветка и облачные ресурсы не изменялись.
