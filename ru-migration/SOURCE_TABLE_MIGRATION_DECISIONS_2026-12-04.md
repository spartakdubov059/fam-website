# Решения по исходным таблицам для FAM RU

Это рабочий технический реестр по метаданным read-only каталога от 3 декабря 2026 года. Он учитывает каждую из 32 таблиц `public` и `private`. Статус `candidate` означает направление проектирования, а не разрешение переносить данные. Ни одна запись не подтверждает наличие/отсутствие строк, юридическое основание или успешный полный импорт.

| Исходная таблица | Решение | Целевая таблица или маршрут | Следующее обязательное действие |
|---|---|---|---|
| `public.listings` | candidate | `fam_listings`; изображения — отдельная сверка медиа | Завершить source export и сверить все поля, связи, фотографии и исключённые/удалённые объявления |
| `public.favorites` | candidate | `fam_favorites` | Полный экспорт; проверить ссылки на импортированные объявления и пользователей |
| `public.messages` | blocked | `fam_messages` | До переноса согласовать основание и срок хранения; затем подтвердить связи участников и полный экспорт |
| `public.profiles` | blocked | `fam_user_profiles` через подтверждённое связывание аккаунта | Юридическое решение, Yandex ID, полномочия проверки личности, массовый безопасный writer и сценарий восстановления |
| `public.school_accounts` | blocked | No direct RU target; no automatic role/account import. | Live metadata on 2026-12-16 reported `rows: 0`, which does not establish future emptiness or archival need. Do not map it into `fam_user_profiles` or grant roles. The operator must decide whether it serves a separate feature and whether a restricted archive is required. The read-only catalog lists `id`, `user_id`, `school_id`, `account_name`, `is_verified`, `created_at`; only the user FK is recorded. Saved source migrations deny client access, and a repository-wide search found no runtime reads. `is_verified`, name, school ID, and source UUID do not prove role or ownership of a replacement identity. Metadata review did not read row contents. Local migration history has no baseline `CREATE TABLE` definition, so original semantics remain incomplete. |
| `public.events` | blocked | Read-only paginated exporter с double-snapshot, digest-bound mapper, portable envelope и projection на скрытый `fam_listings` writer реализованы; тесты синтетические/mock | Не проверены реальные PostgreSQL nullability и объёмы; запрещено подключать/читать реальные строки до допуска. Остались: reviewer authority и organizer/school crosswalk, подтверждённая семантика status/participants/timezone, media-to-event binding, защищённое долговременное хранение исходных полей и запуск disposable YDB CI. Сверить ID с `public.listings`: event registrations ссылаются только на listings; отдельные `events.id` не доказывают связей registration и не переносит их автоматически |
| `public.schools` | candidate | `fam_schools` | Сверить полный каталог ID со всеми ссылками и выполнить disposable YDB import rehearsal |
| `public.message_limits` | candidate | Совместно с `private.content_rate_limits` → `fam_submission_quotas` | Согласованный source snapshot, проверенные ссылки пользователей, юридический допуск и disposable YDB rehearsal |
| `public.event_registrations` | candidate | `fam_event_registrations`; occupancy пересчитывается | Полный export и сверка каждой связи с импортированным событием/listing и пользователем |
| `public.ideas` | candidate | `fam_ideas`; вложения — `fam_idea_images` и закрытая обработка media | Полный export, хеши медиа, модерационная повторная проверка и retention решение |
| `public.feedbacks` | candidate | `fam_feedbacks` | Полный export; согласовать хранение текста и проверить сквозную выдачу без раскрытия автора |
| `public.event_occupancy` | derived | `fam_event_occupancy` из регистраций | Выгрузить в одном snapshot с регистрациями и сверить исходный count с пересчитанным |
| `private.content_rate_limits` | candidate | Совместно с `public.message_limits` → `fam_submission_quotas` | Согласованный source snapshot, проверенные ссылки пользователей, юридический допуск и disposable YDB rehearsal |
| `public.school_admin_requests` | candidate | `fam_school_role_requests` и ограниченный аудит | Подтвердить связи заявителей/reviewers, экспортировать полный snapshot и пройти YDB rehearsal без автоматической выдачи роли |
| `public.council_admin_audit` | candidate | `fam_school_admin_audit` | Установить минимально нужный состав истории, retention и полный export со сверкой акторов |
| `public.account_deletion_requests` | blocked | `fam_account_deletion_requests`; очередь удаления — только после reconciliation | Юридически установить сроки и порядок; связать пользователей и строки; не возобновлять удаление автоматически |
| `public.fam_safety_incidents` | blocked | `fam_safety_incidents` с минимизацией и ограниченным доступом | Юридическое решение о чувствительных данных, сроке, доступе и доказательствах; только затем полный export/rehearsal |
| `public.account_suspensions` | blocked | `fam_account_suspensions`; активный статус должен сохраняться | Согласовать перенос причин/истории, подтвердить actor/target/school links и проверить полный snapshot |
| `private.fam_agent_ideas` | blocked | `fam_agent_ideas` | Определить разрешённый состав и retention; санитизировать; review привязать к хешу каждой исходной строки |
| `private.fam_agent_tasks` | replace_fresh | Новые безопасные задачи в `fam_agent_tasks` | Не переносить leases, prompts, payloads и полномочия; закрыть старые задачи по утверждённому reconciliation-плану, безопасные поручения создать заново |
| `private.fam_agent_task_events` | blocked | `fam_agent_task_events` | Определить допустимые типы событий, санитизацию произвольных полей и TTL; только после этого реализовать exporter/writer |
| `private.fam_agent_daily_reports` | blocked | `fam_agent_daily_reports` | Проверить состав/retention отчётов и исключить идентификаторы, prompts и пользовательский контент |
| `private.fam_agent_school_daily_reports` | blocked | `fam_agent_school_daily_reports` через allowlist агрегатов | Проверить малые группы и юридический допуск; подтвердить полный экспорт и rehearsal |
| `public.notification_reads` | candidate | `fam_notification_reads` | Полный export; проверить соответствие notification keys целевым уведомлениям и сроки хранения |
| `private.fam_site_error_counts` | replace_fresh | Только allowlist агрегатов в `fam_site_error_counts` | Пересоздать в RU из разрешённых событий; сырые журналы и неизвестные категории не импортировать |
| `private.listing_image_moderation_queue` | blocked | Новое ручное решение в очереди RU после отдельной проверки медиа | Утвердить порядок для ожидающих/оспариваемых объектов; не переносить claims, попытки и старые AI-решения |
| `private.avatar_image_moderation_queue` | candidate | Проверенные объекты → `fam_pending_media`; новое ожидание → `fam_avatar_reviews` | Проверить строку вместе с текущим profile request, digest и owner/school; повторная ручная модерация, disposable YDB rehearsal |
| `public.fam_school_announcements` | candidate | `fam_school_announcements` | Полный export, связи авторов/школ, срок публикации и проверка, что истёкшее не публикуется снова |
| `public.fam_school_polls` | candidate | `fam_school_polls` | Полный export; сохранить закрытые состояния и проверить варианты/связи голосов |
| `public.fam_school_poll_votes` | blocked | `fam_school_poll_votes` с ограничением раскрытия личности | Согласовать основание и retention; затем проверить уникальность, допустимость выбора и связи опроса/участника |
| `private.idea_image_moderation_queue` | blocked | Только медиаданные — в закрытый RU-контур; решение модерации сбрасывается | Определить судьбу ожидающих/оспариваемых проверок; сопоставить image rows, владельца и байтовый digest; не переносить claims/решения |
| `private.fam_agent_inspector_signals` | replace_fresh | Сигналы RU пересоздаются в `fam_agent_inspector_signals` | Не переносить event/task IDs и состояние исполнения; восстановить только из разрешённого санитизированного журнала с новой дедупликацией |

## Контрольные правила

- Таблица-источник считается учтённой только при одной строке выше; новые или повторные имена блокируют проверку.
- `blocked` означает, что безопасная реализация зависит от отсутствующих решений или подтверждений. Это не разрешение импортировать после простого появления кода.
- `candidate`, `derived` и `replace_fresh` не означают, что перенос уже выполнен.
- Все операции с реальными строками и файлами остаются запрещены до полномочий, юридического допуска и отдельного разрешения на этот этап.
- Авторитетный полный перечень колонок/ключей/FK см. в [read-only каталоге источника](VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md); технические сведения о коде — в [сверке схем и функций](PARITY_AND_MAPPING_SNAPSHOT_2026-12-03.md).
