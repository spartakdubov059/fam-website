# FAM RU: сверка схем и функций — 3 декабря 2026

Это рабочая матрица по текущим исходникам и отчёту read-only каталога Supabase. «Кандидат в цель» означает только возможное соответствие по смыслу: это не разрешение на перенос и не доказательство отсутствия строк. Все статусы переноса ниже требуют синтетического полного импорта и независимой сверки.

## Исходная схема → целевая схема

Каталог источника фиксирует 32 таблицы (21 `public`, 11 `private`). Каталог RU содержит 41 целевую таблицу после добавления изолированного `fam_feedbacks`. По актуальной матрице в `compat/` есть 12 доменных import-модулей, которые записывают в 16 целевых таблиц; ещё одна (`fam_pending_media`) используется частично, как побочное состояние импортёра идей. Для 24 целевых таблиц отдельного writer-а переноса нет. `fam_feedbacks` сохраняет автора только для серверной обработки; публичная выдача без проверки доступа не реализована. Наличие таблицы или writer-а в плане само по себе не означает, что исходная таблица выгружается. Матрица и доказательства: [аудит writer-ов от 3 декабря](VALIDATION_2026-12-03_TABLE_IMPORT_COVERAGE.md).

| Источник | Кандидат в целевую таблицу / правило | Состояние кода | Что не доказано |
|---|---|---|---|
| `public.listings` | `fam_listings`; медиа → `fam_pending_media` | Writer объявлений существует | Полная связь исходных путей фото, объектная копия и вся исходная выборка |
| `public.favorites` | `fam_favorites` | Writer есть; синтетический YDB сценарий | Полный экспорт, все orphan/удалённые объявления |
| `public.feedbacks` | `fam_feedbacks` | Mapper, транзакционный writer и disposable YDB rehearsal прошли; авторство хранится только на сервере | Полный source export, согласование срока хранения и сквозной отзыв без раскрытия автора |
| `public.messages` | `fam_messages` | Writer есть; синтетический YDB сценарий | Юридическое основание/срок хранения и полный экспорт истории |
| `public.profiles` | `fam_user_profiles`; временный legacy-stage не является импортом основной таблицы | Безопасная репетиция связывания профиля | Writer основной таблицы, auth identity и все роли/поля |
| `public.school_accounts` | Автоматическое соответствие профилю или роли не установлено | Нет writer-а; исходная миграция закрывает таблицу от клиентского доступа как внутреннюю/неиспользуемую | Содержимое и обязанности хранения не проверялись; не восстанавливать роли из неё без отдельного подтверждения |
| `public.events` | Автоматическое соответствие `fam_listings` не установлено; активные пользовательские события в текущей модели представлены объявлениями с `is_event=true` | Нет source-event mapper/writer; исходная миграция закрывает таблицу от клиентского доступа как внутреннюю/неиспользуемую | Содержимое и обязанности хранения не проверялись; различия school UUID, статусов, `participants_needed` и временных полей не дают безопасно копировать их в объявления |
| `public.schools` | Отдельный target не подтверждён; `school_id` хранится в доменных строках | Нет writer-а | Полный справочник/соответствие идентификаторов школ |
| `public.message_limits` | Объединение с `private.content_rate_limits` → `fam_submission_quotas` | Mapper и writer есть | Извлечение обеих таблиц и end-to-end объединение на полном наборе |
| `public.event_registrations` | `fam_event_registrations`; occupancy пересчитывается в `fam_event_occupancy` | Writer и synthetic YDB сценарий есть | Полный source export и все реальные внешние связи |
| `public.ideas` | `fam_ideas`; изображения → `fam_idea_images` и частичное состояние `fam_pending_media` | Есть mapper и транзакционный writer текста, статуса, истории и приватных изображений; синтетически проверены точный повтор и откат | Полный source export, медиа-инвентаризация и юридически допустимая история модерации |
| `public.event_occupancy` | `fam_event_occupancy` через атомарный import регистраций | Полный доменный writer; source counts сверяются с pending/confirmed registrations, вместимостью и target count; synthetic YDB retry проходит | Подключённый экспорт обеих исходных таблиц из одного согласованного snapshot и полная сверка строк |
| `private.content_rate_limits` | Вместе с `public.message_limits` → `fam_submission_quotas` | Mapper и writer есть | Экспорт двух источников одним согласованным snapshot |
| `public.school_admin_requests` | Кандидат `fam_school_role_requests` и audit | Нет writer-а | Сопоставление состояний/аудита и подтверждение полномочий |
| `public.council_admin_audit` | Кандидат `fam_school_admin_audit` / role-request audit | Нет writer-а | Разделение типов событий, допустимость и полнота деталей |
| `public.account_deletion_requests` | `fam_account_deletion_requests`; `open/jobs` производные | Нет writer-а | Сверка процесса удаления и сроков исполнения |
| `public.fam_safety_incidents` | `fam_safety_incidents` | Нет writer-а | Минимизация, сроки, доказательства и ограничение доступа |
| `public.account_suspensions` | `fam_account_suspensions`; `open/audit` производные | Нет writer-а | Сохранение активных ограничений и истории без реактивации |
| `private.fam_agent_ideas` | `fam_agent_ideas` | Нет writer-а | Разрешённый состав истории и обезличивание |
| `private.fam_agent_tasks` | `fam_agent_tasks` и управляемое повторное создание задач | Нет writer-а; автоматический перенос активных leases запрещён политикой | Решение для незавершённых задач и проверка прав |
| `private.fam_agent_task_events` | `fam_agent_task_events` | Нет writer-а | Допустимое содержимое и TTL событий |
| `private.fam_agent_daily_reports` | `fam_agent_daily_reports` | Writer есть; synthetic YDB сценарий | Полный экспорт и retention review |
| `private.fam_agent_school_daily_reports` | `fam_agent_school_daily_reports` | Нет writer-а | Проверка малых групп/раскрытия школьных данных |
| `public.notification_reads` | `fam_notification_reads` | Writer есть; synthetic YDB сценарий | Полный экспорт и соответствие ключей уведомлений |
| `private.fam_site_error_counts` | `fam_site_error_counts` или новые allowlisted агрегаты | Нет writer-а; политика требует безопасной регенерации | Удаление raw logs и сверка TTL |
| `private.listing_image_moderation_queue` | Медиа → `fam_pending_media`; решение модерации отдельно | Нет writer-а исторической очереди | Судьба незавершённых/оспариваемых проверок и claims |
| `private.avatar_image_moderation_queue` | Медиа → `fam_pending_media`, review → `fam_avatar_reviews` | Нет writer-а исторической очереди | Состояние review, владелец, повторная проверка и claims |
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
| Новогоднее оформление | Не найдено | В текущей RU web-копии соответствующий отдельный компонент/сценарий не обнаружен; сравнение с оригиналом ещё требуется |
| Автономный штаб ИИ-агентов | Частично | Очередь, полномочия, отчётность и governance tests есть; полная цепочка «задача → модель → независимая QA → принятие» в RU не доказана |

Отдельный результат интерфейса: 13 локальных проверок CSS-правил, responsive/reduced-motion правил, keyframes и шести оригинальных hero-баннеров прошли. Это не заменяет визуальные скриншоты всех экранов.

## Стоимость и инфраструктура

На дату проверки свободные объёмы Yandex Cloud — квоты с тарифом сверх лимита, а budget — уведомление, не жёсткая остановка. По заданному критерию нельзя называть размещение гарантированно бесплатным. Функции, YDB, S3 и Yandex ID не подключены к рабочему RU backend. Публичный staging под эти условия не создавался.

## Доказательства этой итерации

- Ревизия `e1357c865d15be4ef04a40879335339f8aa64334`: все четыре GitHub Actions завершились успехом, включая `FAM RU local YDB integration` [run 698](https://github.com/spartakdubov059/fam-website/actions/runs/47089213108), `FAM RU SDK compatibility` [run 726](https://github.com/spartakdubov059/fam-website/actions/runs/47089213076), agent governance [run 90](https://github.com/spartakdubov059/fam-website/actions/runs/47089213030) и moderation regression [run 1744](https://github.com/spartakdubov059/fam-website/actions/runs/47089213082).
- Disposable YDB feedback rehearsal подтвердил транзакционную запись, точное повторное воспроизведение, проверку конфликтов с откатом и отсутствие публичной выдачи автора; CI step 32 завершился успехом.

- PR #167, branch `codex/fam-ru-synthetic-account-rehearsal-20261124`, ревизия `a8dc28c06d290482ca5e7f06196b4151a47a9717`: все четыре GitHub Actions завершились успехом, включая `FAM RU local YDB integration` и импорт событий с occupancy.
- Изменение изолировало квотные фикстуры от ранее существовавших synthetic YDB записей с другим предназначением; проверки не ослаблялись.
- Реальная схема и строки Supabase не менялись; импорта персональных данных не было.
- Источники каталогизации и существующего подсчёта: [`VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md`](VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md), [`VALIDATION_2026-12-03_TABLE_IMPORT_COVERAGE.md`](VALIDATION_2026-12-03_TABLE_IMPORT_COVERAGE.md), [`fam-table-migration-policy.mjs`](compat/fam-table-migration-policy.mjs), [`synthetic-batch-migration.mjs`](compat/synthetic-batch-migration.mjs).
