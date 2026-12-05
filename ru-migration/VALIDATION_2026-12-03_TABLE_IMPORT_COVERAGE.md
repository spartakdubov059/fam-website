# FAM RU — фактическое покрытие импортёрами таблиц, 3 декабря 2026

## Краткий вывод

Утверждение «перенос всех таблиц готов» не подтверждается кодом. Число 41 относится к текущему каталогу целевых YDB-таблиц после добавления `fam_feedbacks`, а не к проверенному экспорту 32 исходных таблиц Supabase.
Свежая read-only сверка подключённой исходной базы уточнила схему: 32 таблицы public/private и 92 версии миграций. Локальная миграционная папка содержит 80 SQL-файлов и имеет точечные расхождения с журналом базы; см. [снимок каталога источника от 3 декабря](VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md). Это обновляет историческую формулировку ниже о шести базовых таблицах: она относилась к более узкой предыдущей выборке.

В `ru-migration/compat/` есть 12 доменных YDB import-модулей, которые вместе пишут в 16 целевых таблиц. Они принимают подготовленные строки, но не читают Supabase и не разрешают живой импорт. Одна таблица затрагивается только как staging или побочное состояние. Для остальных 24 нет отдельного writer-а миграции.

## Как проверено

- Сверены `RU_MIGRATION_TABLES`, фактические `CREATE TABLE` в `app/backend/schema/` и политика 41 таблицы.
- Проверен список `compat/*ydb-import.mjs` и их `INSERT`, `UPDATE` и `UPSERT` назначения.
- Получен read-only каталог проекта Supabase `FAM`: только сведения PostgreSQL о существовании семи базовых таблиц, колонках, ограничениях, индексах, RLS-политиках и триггерах. Запрос не читал строки пользователей и не менял схему или данные.
- `node --test ru-migration/compat/fam-table-migration-policy.test.mjs`: **3/3 passed**. Это подтверждает точность целевого каталога и наличие юридического disposition для каждой целевой таблицы. Тест не проверяет миграцию строк.
- Сфокусированные тесты мапперов профиля, объявлений/фото, идей/фото, переписки, избранного, регистраций, опросов, визуального паритета и политики таблиц: **90/90 passed** на Node `v24.22.3`. Полный backend suite и реальный YDB сценарий в этой итерации не запускались.
- Добавление `public.feedbacks` → `fam_feedbacks`: полный offline compatibility suite **244/244 passed**. Disposable YDB интеграционный сценарий прошёл в [CI run 698](https://github.com/spartakdubov059/fam-website/actions/runs/47089213108), шаг 32: транзакция, идемпотентность, точные поля и откат при конфликте. Самостоятельно локально повторить YDB не удалось: Docker не установлен.
- `public.ideas` → `fam_ideas`, `fam_idea_images` и `fam_pending_media`: офлайн mapper и единый YDB writer связывают текст, историю статусов и приватные изображения одной транзакцией. Синтетический прогон подтвердил exact retry, сохранение отклонённого статуса и откат при конфликте в [CI run](https://github.com/spartakdubov059/fam-website/actions/runs/47115974179) для коммита `19f50e5`. Это не проверяет экспорт реальных строк или bucket.
- `public.account_suspensions` → `fam_account_suspensions` и производный `fam_account_suspension_open`: добавлены nullable `issued_by`, поле `lift_reason`, mapper и транзакционный importer. Шесть offline-тестов проходят; YDB CI должен проверить исходные статусы, удалённых авторов, историю до активного ограничения, восстановление active lock, конфликт и атомарный rollback. Журнал `fam_account_suspension_audit` не заполняется искусственными событиями: в исходной таблице хранится текущее состояние, а не журнал событий.
- Позднее synthetic YDB интеграция регистраций подтвердила атомарную запись целевых регистраций и occupancy, exact retry и отказ при расхождении исходного счётчика; это снимает ранее записанное сомнение о покрытии `fam_event_occupancy`, но не доказывает полный source export.
- Все writers остаются с `live_import_authorized:false`; источника реальных данных они не подключают.

## Сверка актуальной исходной схемы

В проверенном каталоге существуют `profiles`, `listings`, `ideas`, `messages`, `favorites` и `event_registrations`; у всех включён RLS. Таблицы `public.pending_messages` нет. Это подтверждает, что `fam_pending_messages` — новая целевая очередь проверки, а не таблица, которую можно скопировать один-к-одному. Нельзя придумывать исторические pending-строки из `messages` без подтверждённого правила.

Каталог также подтвердил важные исходные типы и nullable-поля: у `profiles` есть `email`, `avatar_url` и `pending_avatar_request_id`; у `listings` `school_id` и `city` nullable, а фото задано ссылкой `image_url`; у `ideas` массив `image_paths`; у `messages` nullable участники, объявление и `created_at`; у `favorites` nullable владелец, объявление и дата; у регистраций `created_at` nullable и есть исходный UUID `id`. Writer-ы обязаны сохранять доступные значения, проверять ссылки и явно отказывать на неоднозначных/осиротевших строках.

Среди активных исходных триггеров каталога видны защита последнего школьного администратора, same-school проверка сообщения, блокировка записей для ограниченных аккаунтов и резервирование/освобождение мест мероприятия. Полные тела функций не читались. Сверка подтверждает текущую форму схемы, но не полный каталог всех исходных таблиц, storage-объектов, auth-идентичностей и историческое состояние строк.

## Статус по таблицам

**Есть mapper-backed writer (16 целевых таблиц через 12 import-модулей):**

| Целевая таблица | Writer |
|---|---|
| `fam_account_suspensions` | `suspension-ydb-import.mjs` (nullable actor, lift reason, source states) |
| `fam_account_suspension_open` | `suspension-ydb-import.mjs` (derived only for active rows not expired at the bound snapshot time) |
| `fam_agent_daily_reports` | `agent-daily-report-ydb-import.mjs` |
| `fam_event_registrations` | `event-registration-ydb-import.mjs` |
| `fam_event_occupancy` | `event-registration-ydb-import.mjs` (derived count, source parity, atomic write) |
| `fam_feedbacks` | `feedback-ydb-import.mjs` (preserves author linkage privately; no public read API) |
| `fam_favorites` | `favorite-ydb-import.mjs` |
| `fam_idea_images` | `idea-image-ydb-import.mjs` |
| `fam_ideas` | `idea-ydb-import.mjs` (content, preserved status, photos/media in one target transaction) |
| `fam_listings` | `listing-ydb-import.mjs` |
| `fam_messages` | `message-ydb-import.mjs` |
| `fam_notification_reads` | `notification-read-ydb-import.mjs` |
| `fam_school_announcements` | `school-pulse-ydb-import.mjs` |
| `fam_school_poll_votes` | `school-pulse-ydb-import.mjs` |
| `fam_school_polls` | `school-pulse-ydb-import.mjs` |
| `fam_submission_quotas` | `submission-quota-ydb-import.mjs` |

**Есть только часть или служебный эффект (1):**

- `fam_pending_media` — writer идеи использует эту таблицу только для приватных медиа-файлов идей; общая медиа-история других типов объектов не считается перенесённой.

**Нет отдельного writer-а переноса (24):**

`fam_account_deletion_jobs`, `fam_account_deletion_open`, `fam_account_deletion_requests`, `fam_account_suspension_audit`, `fam_agent_daily_digest_tasks`, `fam_agent_ideas`, `fam_agent_inspector_signals`, `fam_agent_school_daily_reports`, `fam_agent_task_events`, `fam_agent_tasks`, `fam_avatar_reviews`, `fam_initial_school_admin_bootstrap`, `fam_pending_messages`, `fam_profile_requests`, `fam_role_email_verifications`, `fam_safety_incidents`, `fam_school_admin_audit`, `fam_school_content_audit`, `fam_school_role_request_audit`, `fam_school_role_requests`, `fam_site_error_counts`, `fam_site_error_digest_tasks`, `fam_step_up_email_challenges`, `fam_user_profiles`.

Отдельные функции регистрации/удаления аккаунта и безопасная репетиция связывания профиля не являются writer-ами переноса этих таблиц. Секреты и старые подтверждения входа должны быть перевыпущены, а очереди, блокировки и юридически значимые журналы требуют отдельной сверки по текущей политике.

## Что остаётся до реального импорта

1. Расширить read-only сверку на auth identity-метаданные и object-storage buckets; public/private каталог зафиксирован, но архив миграций и расхождения с локальными версиями требуют полного сравнения.
2. Разобрать unresolved field/retention gaps, включая nullable/deleted actors, отменённые регистрации, TTL и историю модерации. Не менять их ради прохождения тестов.
3. Согласовать с LEGAL и уполномоченным владельцем dispositions, полномочия проверки и доказательства по каждому домену.
4. Реализовать и проверить недостающие mapper-backed writers и производные rebuild-процедуры, закрыть контроль внешних ключей и полное восстановление после остановки.
5. Только затем выполнить end-to-end source export → target import → независимая сверка → restore rehearsal на разрешённых синтетических данных.

Полнота, резервное восстановление и откат всех 41 целевой таблицы не подтверждены. В Supabase читались только метаданные схемы; строки, схема, основная ветка и облачные ресурсы не изменялись.
