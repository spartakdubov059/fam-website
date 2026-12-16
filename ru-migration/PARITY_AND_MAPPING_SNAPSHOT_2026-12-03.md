# FAM RU: сверка схем и функций — 4 декабря 2026

> **Примечание о давности:** строки матрицы ниже и приведённые в них кодовые счётчики отражают более ранний снимок репозитория и не должны использоваться как текущий статус реализации. Текущая проверенная ревизия, актуальные 32/42 таблицы, состояние PR/CI, тесты, инфраструктурные и юридические блокеры собраны в [едином реестре готовности на 4 декабря](FAM_RU_CURRENT_READINESS_2026-12-04.md). В частности, для `public.events` с тех пор добавлены synthetic exporter, mapper, шифрованный архив и локальный loopback путь изображения; облачная интеграция остаётся непроверенной.

Это рабочая матрица по текущим исходникам и отчёту read-only каталога Supabase. «Кандидат в цель» означает только возможное соответствие по смыслу: это не разрешение на перенос и не доказательство отсутствия строк. Все статусы переноса ниже требуют синтетического полного импорта и независимой сверки.

Отдельное решение по каждой из 32 исходных таблиц и следующий обязательный шаг зафиксированы в [реестре решений](SOURCE_TABLE_MIGRATION_DECISIONS_2026-12-04.md). Автотест сверяет реестр с каталогом и блокирует пропуски/дубликаты.

## Исходная схема → целевая схема

Каталог источника фиксирует 32 таблицы (21 `public`, 11 `private`). Обновлённый каталог RU содержит 42 таблицы миграции. На локальном HEAD `6ec3aada` индекс показывает 20 mapper-backed import-модулей: 24 прямые и 4 производные целевые таблицы; у 14 таблиц отдельного row-writer-а нет. Из этих 14: одна требует содержательной проверки, три — отдельного решения до возможного импорта, восемь должны начинаться с нового состояния RU, две требуют новой проверки личности вместо переноса старых доказательств. `fam_feedbacks` сохраняет автора только для серверной обработки; публичная выдача без проверки доступа не реализована. Наличие writer-а не означает, что источник выгружен или полный перенос проверен. Перечень формируется [текущим отчётом покрытия](compat/report-migration-coverage.mjs); исторические проверки и ограничения — в [аудите таблиц](VALIDATION_2026-12-03_TABLE_IMPORT_COVERAGE.md).

| Источник | Кандидат в целевую таблицу / правило | Состояние кода | Что не доказано |
|---|---|---|---|
| `public.listings` | `fam_listings`; медиа → `fam_pending_media` | Writer объявлений существует | Полная связь исходных путей фото, объектная копия и вся исходная выборка |
| `public.favorites` | `fam_favorites` | Writer есть; синтетический YDB сценарий | Полный экспорт, все orphan/удалённые объявления |
| `public.feedbacks` | `fam_feedbacks` | Mapper, транзакционный writer и disposable YDB rehearsal прошли; авторство хранится только на сервере | Полный source export, согласование срока хранения и сквозной отзыв без раскрытия автора |
| `public.messages` | `fam_messages` | Writer есть; синтетический YDB сценарий | Юридическое основание/срок хранения и полный экспорт истории |
| `public.profiles` | `fam_user_profiles`; временный legacy-stage не является импортом основной таблицы | Bounded read-only exporter сохраняет разрешённые source profile fields для обычных и role-bearing профилей; отдельный stage автоматически ставит роли/person types на проверку и делает их `link_eligible=false` | Это только staging-подготовка, не импорт аккаунтов: role-bearing строки остаются неготовы к входу; нужны полномочия reviewer-а, массовый writer, реальные proof-сессии, Yandex ID и юридическое решение; непустые аватары блокируют экспорт |
| `public.school_accounts` | Автоматическое соответствие профилю или роли не установлено | Нет writer-а; исходная миграция закрывает таблицу от клиентского доступа как внутреннюю/неиспользуемую | Содержимое и обязанности хранения не проверялись; не восстанавливать роли из неё без отдельного подтверждения |
| `public.events` | Кандидат — `fam_listings` с `is_event=true`; автоматическое соответствие не установлено | Нет source-event mapper/writer; требования к сопоставлению полей и review записаны в [сверке событий](EVENT_SOURCE_FIELD_CROSSWALK_2026-12-04.md) | Содержимое и обязанности хранения не проверялись; нужны решения по UUID школы, организатору, значениям статуса, смыслу `participants_needed`, timezone, изображениям и пересечению ID с `public.listings` |
| `public.schools` | `fam_schools` сохраняет `id`, `name` и nullable `city`; каталог не назначает membership или роли | Добавлен bounded exporter с узкой проекцией, keyset-пагинацией и повторной сверкой SHA-256; запускается только по явной передаче source-клиента и не импортирует автоматически | Exporter не запускался на live source; нужно сравнить полный набор ID со ссылками `school_id` и пройти synthetic YDB integration |
| `public.message_limits` | Объединение с `private.content_rate_limits` → `fam_submission_quotas` | Добавлен bounded read-only exporter двух счётчиков и минимальных профилей; snapshot сверяется, активные окна объединяются, истёкшие отбрасываются | Нужны подтверждённые ссылки аккаунтов, полный live export, юридическое решение и disposable YDB rehearsal |
| `public.event_registrations` | `fam_event_registrations`; occupancy пересчитывается в `fam_event_occupancy` | На локальном HEAD есть bounded read-only exporter для регистраций, счётчиков, связанных event-listings и минимальных полей профилей; повторный снимок сверяется по digest, связи/занятость проверяются mapper-ом. Writer и synthetic YDB сценарий также есть. | Live Supabase export, полный облачный прогон YDB, все реальные внешние связи и юридическое разрешение не проверены. См. тесты `event-registration-source-export.test.mjs` и `event-registration-ydb-import.test.mjs`. |
| `public.ideas` | `fam_ideas`; изображения → `fam_idea_images` и частичное состояние `fam_pending_media` | Есть mapper и транзакционный writer текста, статуса, истории и приватных изображений; синтетически проверены точный повтор и откат | Полный source export, медиа-инвентаризация и юридически допустимая история модерации |
| `public.event_occupancy` | `fam_event_occupancy` через атомарный import регистраций | Полный доменный writer; source counts сверяются с pending/confirmed registrations, вместимостью и target count; synthetic YDB retry проходит | Подключённый экспорт обеих исходных таблиц из одного согласованного snapshot и полная сверка строк |
| `private.content_rate_limits` | Вместе с `public.message_limits` → `fam_submission_quotas` | Добавлен bounded read-only exporter двух счётчиков и минимальных профилей; snapshot сверяется, активные окна объединяются, истёкшие отбрасываются | Нужны подтверждённые ссылки аккаунтов, полный live export, юридическое решение и disposable YDB rehearsal |
| `public.school_admin_requests` | `fam_school_role_requests` и аудит решений | Добавлен bounded read-only repeatable-read exporter: читает минимальные request и `profiles.id/school_id` поля, принимает только известные названия ролей и исключает произвольные review notes; mapping передаётся существующему writer-у без изменения роли | Нужны подтверждённые ссылки старых reviewer/applicant UUID на RU identity, полнота live source export, юридическое решение и disposable YDB rehearsal |
| `public.council_admin_audit` | `fam_school_admin_audit` | Mapper-backed writer есть | Полнота исходного экспорта, допустимость и полнота деталей |
| `public.account_deletion_requests` | `fam_account_deletion_requests`; открытый индекс строится отдельно | Добавлен bounded read-only exporter с digest-проверкой каждой заявки, связей профилей и обязательной row-review ведомостью; statuses `processing` блокируют весь пакет | Нужны правовое решение о сроках/хранении, live-source reconciliation, подтверждённые ссылки аккаунтов и disposable YDB rehearsal; удаление аккаунтов и jobs не запускаются |
| `public.fam_safety_incidents` | `fam_safety_incidents` | Минимизирующий mapper-backed writer есть | Юридическое решение, сроки, доказательства, ограничение доступа и полный экспорт |
| `public.account_suspensions` | `fam_account_suspensions`; открытый индекс строится отдельно | Добавлен bounded read-only exporter с проверкой school links, стабильности снимка и row-level аудит-решений; пустой источник даёт no-op | Нужны подтверждённые identity links, юридическое решение о переносе причин/истории, полный live export и disposable YDB rehearsal; активные ограничения нельзя терять |
| `private.fam_agent_ideas` | `fam_agent_ideas` | Writer есть; каждое решение требует проверки SHA исходного снимка | Разрешённый состав истории, обезличивание и полный экспорт |
| `private.fam_agent_tasks` | `fam_agent_tasks` и управляемое повторное создание задач | Нет writer-а; автоматический перенос активных leases запрещён политикой | Решение для незавершённых задач и проверка прав |
| `private.fam_agent_task_events` | `fam_agent_task_events` | Writer отсутствует | Допустимое содержимое, очистка произвольных summary/метаданных и TTL событий |
| `private.fam_agent_daily_reports` | `fam_agent_daily_reports` | Writer есть; synthetic YDB сценарий | Полный экспорт и retention review |
| `private.fam_agent_school_daily_reports` | `fam_agent_school_daily_reports` | Есть ограниченный source exporter с повторным чтением и digest, mapper с построчным review, YDB writer и CI сценарий; в перенос попадают только allowlist счётчиков, исходный текст сводки не копируется | Источник и YDB ещё не запускались на облаке; до реальных данных нужны малогрупповая проверка и отдельное юридическое разрешение |
| `public.notification_reads` | `fam_notification_reads` | Writer есть; synthetic YDB сценарий | Полный экспорт и соответствие ключей уведомлений |
| `private.fam_site_error_counts` | `fam_site_error_counts` или новые allowlisted агрегаты | Нет writer-а; политика требует безопасной регенерации | Удаление raw logs и сверка TTL |
| `private.listing_image_moderation_queue` | Медиа → `fam_pending_media`; решение модерации отдельно | Нет writer-а исторической очереди | Судьба незавершённых/оспариваемых проверок и claims |
| `private.avatar_image_moderation_queue` | Текущая заявка после связи аккаунта → приватная копия в `fam_pending_media` и новое `pending` review в `fam_avatar_reviews` | Добавлены mapper, media reconciliation и YDB writer; CI-сценарий добавлен, ещё не запускался на облаке | Только строка, совпадающая с `profiles.pending_avatar_request_id`; все статусы повторно отправляются на ручную проверку, claims/AI-решения сбрасываются; stale/terminal строки требуют поштучного exclude |

## Дополнение — текущий перенос ожидающих аватаров, 4 декабря 2026

Подготовлен отдельный offline importer из `avatars-pending`: он проверяет точный owner-scoped путь из исходной функции, digest исходной очереди, активную связь старого request ID с профилем, независимого school-admin/council reviewer и SHA-256 исходных/целевых байтов. Только текущая `queued`/`retry`/`processing`/`manual_review` заявка копируется в закрытое хранилище и заново ставится в ручную очередь. Автоматическое одобрение и старые claims не переносятся. Статусы `approved`/`rejected`/`failed`/`superseded` нельзя оживить; они исключаются по явному решению. Реальный источник и изображения не подключались.
| `public.fam_school_announcements` | `fam_school_announcements` | Writer `school-pulse`; synthetic YDB сценарий | Полный экспорт и истечение публикаций |
| `public.fam_school_polls` | `fam_school_polls` | Writer `school-pulse`; synthetic YDB сценарий | Полный экспорт и закрытие опросов |
| `public.fam_school_poll_votes` | `fam_school_poll_votes` | Writer `school-pulse`; synthetic YDB сценарий | Сверка выбора, уникальности и retention |
| `private.idea_image_moderation_queue` | Объекты → `fam_pending_media`; image rows → `fam_idea_images` | Есть writer копии изображения, не очередь | Состояние moderation job, retries и спорные решения |
| `private.fam_agent_inspector_signals` | `fam_agent_inspector_signals`, сигнализацию безопасно пересоздавать | Нет writer-а | Повторная дедупликация/cooldown без двойного исполнения |

**Аутентификация отдельно от таблиц:** в указанном каталоге нет Supabase `auth.users` как одной из этих 32 таблиц. Сохранение UUID не переносит пароль или активную сессию. Совместимость с паролями, безопасное владение аккаунтом и повторное связывание остаются отдельным незавершённым потоком.

### Решение по сохранению входа и паролей

- В текущем FAM вход реализован через Supabase Auth email/password. В FAM RU доступны Yandex ID и OIDC, но собственного пароля/восстановления пароля в RU backend не найдено. Legacy-link требует независимого доказательства владения старым аккаунтом и Yandex-личностью, то есть Yandex ID фактически обязателен для уже реализованного пути связывания.
- Пока не доказаны экспорт полного набора auth-полей, проверка Supabase bcrypt-хеша в RU runtime, безопасная смена/сброс пароля, ограничение попыток, восстановление аккаунта и сохранение действующих сессий. Поэтому обещать сохранение старого входа или пароля нельзя. UUID и профиль можно рассматривать только как данные, а не как доказательство владения аккаунтом.
- Практический вариант без обязательного Yandex ID: реализовать парольный RU-вход и отдельное безопасное подтверждение владения старым аккаунтом (например, одноразовая ссылка/код, отправленный по подтверждённому каналу) с последующим привязыванием стабильного UUID. Yandex ID оставить дополнительным способом. До такой реализации Yandex ID остаётся обязательным для имеющегося legacy-link.
- Перенос password hash допустимо исследовать только на искусственном bcrypt-хеше и локальном RU runtime, отдельно от реальных пользовательских хешей. До этого нужно подтвердить формат/параметры, библиотеку проверки, защиту от перебора и сброса паролей, и план отзыва сессий. Сессии разумно отзывать и требовать повторный вход; их сохранение потребовало бы переноса ключей подписи и отдельного аудита.
- Источники: Supabase описывает bcrypt и хранение хеша в `auth.users.encrypted_password` ([Password security](https://supabase.com/docs/guides/auth/password-security)); их инструкция миграции описывает перенос между Supabase-проектами и предупреждает, что сохранение сессий связано с повторным использованием signing keys ([Migrating auth users between projects](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects)). Это не подтверждает совместимость хешей с текущей собственной YDB-аутентификацией FAM RU.

## Функциональное соответствие FAM ↔ FAM RU

Статус «частично» означает наличие кода и/или компонентных синтетических тестов. Ниже нет ни одного полностью подтверждённого сквозного сценария на работающем российском backend с входом, YDB и Object Storage; поэтому измеренное end-to-end соответствие сейчас **0 из 17 функций (0% доказано сквозным запуском)**. Это показатель доказательств, а не утверждение, что исходники пусты.

| Функция | Статус | Наблюдаемое доказательство / следующий пробел |
|---|---|---|
| Регистрация и вход | Частично | Код Yandex ID/OIDC и синтетическая проверка legacy-link; нет активного auth runtime и живой регистрации |
| Профиль и настройки | Частично | UI/API и synthetic profile stage; нет полного import/link сценария |
| Объявления | Частично | Формы/API/repository и synthetic YDB import; нет полной паритетной пользовательской сессии |
| Фото и аватары | Частично | Private media/review модули и synthetic import; российское object storage не подключено |
| Поиск и фильтры | Частично | Клиентская лента/категории присутствуют; нет сквозной проверки на целевой базе |
| Переписки | Частично | UI, API и synthetic history import; реальная авторизация и полный пользовательский сценарий не проверены |
| Уведомления | Частично | UI и read-marker importer; доставка уведомлений не проверена |
| Мероприятия и анонсы | Частично | Event registration/occupancy и school-pulse сценарии; source events и весь UX не закрыты |
| Опросы | Частично | API/UI и YDB import синтетических polls/votes; полный пользовательский цикл не проверен |
| Почта идей | Частично | Форма/история/image pipeline и транзакционный writer идеи есть; полный сквозной пользовательский сценарий и полный экспорт не подтверждены |
| Ученический совет | Частично | Public board и school-pulse UI есть; роли/полномочия и весь рабочий цикл не проверены |
| Администрирование | Частично | Существуют admin access и audit modules; полный набор административных сценариев не пройден |
| Модерация | Частично | Human review/fail-closed политики и тесты есть; production-подобная модельная классификация не установлена |
| Удаление аккаунтов | Частично | Workflow/API и recovery code есть; перенос исходных запросов и end-to-end удаление не подтверждены |
| Мобильный интерфейс | Частично | Responsive CSS совпадает по проверенным правилам; браузерная проверка экранов и интеракций не выполнена |
| Новогоднее оформление | Источник не найден | Отдельный сезонный компонент не обнаружен в текущих FAM/FAM RU HTML, CSS или JS и во всех локально доступных Git refs; без исходного примера нельзя доказать, что это часть оригинала, или безопасно копировать точную анимацию |
| Автономный штаб ИИ-агентов | Частично | Очередь, полномочия, отчётность и governance tests есть; полная цепочка «задача → модель → независимая QA → принятие» в RU не доказана |

Отдельный результат интерфейса: 13 локальных проверок CSS-правил, responsive/reduced-motion правил, keyframes и шести оригинальных hero-баннеров прошли. Это не заменяет визуальные скриншоты всех экранов.

## Стоимость и инфраструктура

На дату проверки свободные объёмы Yandex Cloud — квоты с тарифом сверх лимита, а budget — уведомление, не жёсткая остановка. По заданному критерию нельзя называть размещение гарантированно бесплатным. Функции, YDB, S3 и Yandex ID не подключены к рабочему RU backend. Публичный staging под эти условия не создавался.

## Доказательства этой итерации

- Ревизия `e1357c865d15be4ef04a40879335339f8aa64334`: все четыре GitHub Actions завершились успехом, включая `FAM RU local YDB integration` [run 698](https://github.com/spartakdubov059/fam-website/actions/runs/47089213108), `FAM RU SDK compatibility` [run 726](https://github.com/spartakdubov059/fam-website/actions/runs/47089213076), agent governance [run 90](https://github.com/spartakdubov059/fam-website/actions/runs/47089213030) и moderation regression [run 1744](https://github.com/spartakdubov059/fam-website/actions/runs/47089213082).
- Disposable YDB feedback rehearsal подтвердил транзакционную запись, точное повторное воспроизведение, проверку конфликтов с откатом и отсутствие публичной выдачи автора; CI step 32 завершился успехом.

- Исторический прогон PR #167 на ревизии `a8dc28c06d290482ca5e7f06196b4151a47a9717`: все четыре GitHub Actions завершились успехом, включая `FAM RU local YDB integration` и импорт событий с occupancy.
- Изменение изолировало квотные фикстуры от ранее существовавших synthetic YDB записей с другим предназначением; проверки не ослаблялись.
- Реальная схема и строки Supabase не менялись; импорта персональных данных не было.
- Свежая read-only проверка GitHub от 4 декабря: PR #167 открыт, его HEAD `7d0b28fd0713631892a490db0f60bfbcdb13368d`, 151 коммит и 221 файл; текущие четыре workflow завершились успехом — [governance run 106](https://github.com/spartakdubov059/fam-website/actions/runs/47134246543), [moderation run 1813](https://github.com/spartakdubov059/fam-website/actions/runs/47134246544), [SDK run 742](https://github.com/spartakdubov059/fam-website/actions/runs/47134246580), [local YDB run 714](https://github.com/spartakdubov059/fam-website/actions/runs/47134246638). Локальная ветка `codex/fam-ru-legal-preflight-20261203` является потомком этого HEAD; на ревизии `6ec3aada` в ней было 86 ещё не отправленных коммитов. Эти изменения не покрыты указанными hosted CI запусками.
- Источники каталогизации и существующего подсчёта: [`VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md`](VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md), [`VALIDATION_2026-12-03_TABLE_IMPORT_COVERAGE.md`](VALIDATION_2026-12-03_TABLE_IMPORT_COVERAGE.md), [`fam-table-migration-policy.mjs`](compat/fam-table-migration-policy.mjs), [`synthetic-batch-migration.mjs`](compat/synthetic-batch-migration.mjs).
