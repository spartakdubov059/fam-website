# FAM RU — актуальный снимок схемы Supabase

Дата проверки: 11 декабря 2026 года.
Источник: подключённый проект Supabase FAM; только метаданные схем `public` и `private` и журнал версий миграций.

## Границы проверки

- Запрошены названия таблиц, определения колонок, первичные и внешние ключи, RLS и версии миграций.
- Строки прикладных таблиц, учётные записи, содержимое Storage и пользовательские данные не использовались для этого снимка.
- Этот снимок описывает нынешнюю схему и не доказывает воспроизводимость исторического replay или готовность переноса.
- Текущий каталог содержит 32 прикладные таблицы; журнал миграций содержит 92 записи (20261108001537 — 20261124194006).

## Таблицы

### `public.listings`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `user_id`: uuid
  - `title`: text; check `char_length(title) >= 1 AND char_length(title) <= 80`
  - `category`: text; check `category = ANY (ARRAY['Вещи'::text, 'Услуги'::text, 'Творчество'::text, 'Учёба'::text, 'Мероприятия'::text])`
  - `description`: text; check `char_length(description) >= 1 AND char_length(description) <= 1000`
  - `price_text`: text
  - `status`: text; default `'active'::text`; check `status = ANY (ARRAY['active'::text, 'hidden'::text])`
  - `created_at`: timestamp with time zone; default `now()`
  - `image_url`: text; nullable
  - `city`: text; nullable
  - `school_id`: text; nullable
  - `is_event`: boolean; nullable; default `false`
  - `max_seats`: integer; nullable; default `0`
  - `event_date`: date; nullable
  - `event_time`: time without time zone; nullable
  - `event_type`: text; nullable; default `'open'::text`; check `event_type = ANY (ARRAY['open'::text, 'request'::text, 'limited'::text])`
  - `moderation_status`: text; default `'approved'::text`; check `moderation_status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text])`
  - `photo_status`: text; default `'none'::text`; check `photo_status = ANY (ARRAY['none'::text, 'pending'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text])`
- Внешние ключи:
  - `listings_user_id_fkey`: user_id → `auth.users` (id)
  - `favorites_listing_id_fkey`: listing_id → `public.listings` (id)
  - `messages_listing_id_fkey`: listing_id → `public.listings` (id)
  - `event_registrations_event_id_fkey`: event_id → `public.listings` (id)
  - `feedbacks_event_id_fkey`: event_id → `public.listings` (id)
  - `event_occupancy_event_id_fkey`: event_id → `public.listings` (id)
  - `listing_image_moderation_queue_listing_id_fkey`: listing_id → `public.listings` (id)

### `public.favorites`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `user_id`: uuid; nullable
  - `listing_id`: uuid; nullable
  - `created_at`: timestamp with time zone; nullable; default `now()`
- Внешние ключи:
  - `favorites_user_id_fkey`: user_id → `auth.users` (id)
  - `favorites_listing_id_fkey`: listing_id → `public.listings` (id)

### `public.messages`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `sender_id`: uuid; nullable
  - `receiver_id`: uuid; nullable
  - `listing_id`: uuid; nullable
  - `body`: text
  - `created_at`: timestamp with time zone; nullable; default `now()`
  - `is_read`: boolean; nullable; default `false`
- Внешние ключи:
  - `messages_receiver_id_fkey`: receiver_id → `auth.users` (id)
  - `messages_sender_id_fkey`: sender_id → `auth.users` (id)
  - `messages_listing_id_fkey`: listing_id → `public.listings` (id)

### `public.profiles`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid
  - `email`: text; nullable
  - `avatar_url`: text; nullable
  - `created_at`: timestamp with time zone; nullable; default `now()`
  - `city`: text; nullable
  - `school_id`: text; nullable
  - `role`: text; nullable; default `'student'::text`; check `role = ANY (ARRAY['student'::text, 'council_member'::text, 'school_admin'::text])`
  - `first_name`: text; nullable; check `first_name IS NULL OR char_length(btrim(first_name)) >= 1 AND char_length(btrim(first_name)) <= 60`
  - `last_name`: text; nullable; check `last_name IS NULL OR char_length(btrim(last_name)) >= 1 AND char_length(btrim(last_name)) <= 60`
  - `class_name`: text; nullable; check `class_name IS NULL OR class_name ~ '^(?:[5-9]|1[01])[АБВГК]$'::text`
  - `pending_avatar_request_id`: uuid; nullable
  - `person_type`: text; default `'student'::text`; check `person_type = ANY (ARRAY['student'::text, 'school_staff'::text, 'parent'::text])`
  - `staff_position`: text; nullable; check `staff_position IS NULL OR char_length(staff_position) <= 100`
  - `staff_verification_status`: text; default `'not_required'::text`; check `staff_verification_status = ANY (ARRAY['not_required'::text, 'pending'::text, 'approved'::text, 'rejected'::text])`
- Внешние ключи:
  - `event_registrations_user_id_fkey`: user_id → `public.profiles` (id)
  - `profiles_id_fkey`: id → `auth.users` (id)

### `public.school_accounts`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `user_id`: uuid
  - `school_id`: uuid
  - `account_name`: text
  - `is_verified`: boolean; default `false`
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `school_accounts_user_id_fkey`: user_id → `auth.users` (id)

### `public.events`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `school_id`: uuid
  - `organizer_id`: uuid
  - `title`: text
  - `description`: text
  - `image_url`: text; nullable
  - `city`: text
  - `participants_needed`: integer; default `0`; check `participants_needed >= 0`
  - `status`: text; default `'draft'::text`; check `status = ANY (ARRAY['draft'::text, 'active'::text, 'completed'::text, 'cancelled'::text])`
  - `event_date`: timestamp with time zone; nullable
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `events_organizer_id_fkey`: organizer_id → `auth.users` (id)

### `public.schools`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: text
  - `name`: text
  - `city`: text; nullable
- Внешние ключи:
  - `account_deletion_requests_school_id_fkey`: school_id → `public.schools` (id)
  - `account_suspensions_school_id_fkey`: school_id → `public.schools` (id)
  - `school_admin_requests_school_id_fkey`: school_id → `public.schools` (id)
  - `fam_agent_ideas_school_id_fkey`: school_id → `public.schools` (id)
  - `fam_agent_school_daily_reports_school_id_fkey`: school_id → `public.schools` (id)
  - `fam_school_announcements_school_id_fkey`: school_id → `public.schools` (id)
  - `fam_school_polls_school_id_fkey`: school_id → `public.schools` (id)

### `public.message_limits`

- RLS: включён
- Первичный ключ: `user_id`
- Колонки:
  - `user_id`: uuid
  - `last_sent_at`: timestamp with time zone; nullable; default `now()`
  - `count_last_minute`: integer; nullable; default `0`
- Внешние ключи:
  - `message_limits_user_id_fkey`: user_id → `auth.users` (id)

### `public.event_registrations`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `extensions.uuid_generate_v4()`
  - `event_id`: uuid
  - `user_id`: uuid
  - `status`: text; default `'pending'::text`; check `status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'rejected'::text])`
  - `created_at`: timestamp with time zone; nullable; default `timezone('utc'::text, now())`
- Внешние ключи:
  - `event_registrations_user_id_fkey`: user_id → `public.profiles` (id)
  - `event_registrations_event_id_fkey`: event_id → `public.listings` (id)

### `public.ideas`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `user_id`: uuid
  - `school_id`: text; nullable
  - `text`: text
  - `ai_status`: text; default `'approved'::text`; check `ai_status = ANY (ARRAY['approved'::text, 'pending'::text, 'rejected'::text])`
  - `ai_summary`: text; nullable
  - `ai_reason`: text; nullable
  - `admin_status`: text; default `'new'::text`; check `admin_status = ANY (ARRAY['new'::text, 'in_progress'::text, 'done'::text, 'rejected'::text])`
  - `created_at`: timestamp with time zone; nullable; default `now()`
  - `image_paths`: ARRAY; default `'{}'::text[]`; check `cardinality(image_paths) <= 3`
- Внешние ключи:
  - `idea_image_moderation_queue_idea_id_fkey`: idea_id → `public.ideas` (id)
  - `ideas_user_id_fkey`: user_id → `auth.users` (id)

### `public.feedbacks`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `event_id`: uuid; nullable
  - `user_id`: uuid; nullable
  - `stars`: integer
  - `text`: text; nullable
  - `created_at`: timestamp with time zone; nullable; default `now()`
- Внешние ключи:
  - `feedbacks_event_id_fkey`: event_id → `public.listings` (id)
  - `feedbacks_user_id_fkey`: user_id → `auth.users` (id)

### `public.event_occupancy`

- RLS: включён
- Первичный ключ: `event_id`
- Колонки:
  - `event_id`: uuid
  - `taken`: integer; default `0`; check `taken >= 0`
- Внешние ключи:
  - `event_occupancy_event_id_fkey`: event_id → `public.listings` (id)

### `private.content_rate_limits`

- RLS: включён
- Первичный ключ: `user_id`, `kind`
- Колонки:
  - `user_id`: uuid
  - `kind`: text; check `kind = ANY (ARRAY['listing'::text, 'idea'::text, 'message'::text])`
  - `window_started_at`: timestamp with time zone; default `now()`
  - `submission_count`: integer; default `0`; check `submission_count >= 0`
- Внешние ключи:
  - нет в метаданных

### `public.school_admin_requests`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `user_id`: uuid
  - `school_id`: text
  - `applicant_note`: text; check `char_length(applicant_note) >= 5 AND char_length(applicant_note) <= 160`
  - `status`: text; default `'pending'::text`; check `status = ANY (ARRAY['pending'::text, 'reviewing'::text, 'approved'::text, 'rejected'::text])`
  - `created_at`: timestamp with time zone; default `now()`
  - `reviewed_by`: uuid; nullable
  - `reviewed_at`: timestamp with time zone; nullable
  - `review_note`: text; nullable; check `review_note IS NULL OR char_length(review_note) <= 240`
  - `review_started_by`: uuid; nullable
  - `review_started_at`: timestamp with time zone; nullable
- Внешние ключи:
  - `school_admin_requests_reviewed_by_fkey`: reviewed_by → `auth.users` (id)
  - `school_admin_requests_user_id_fkey`: user_id → `auth.users` (id)
  - `school_admin_requests_review_started_by_fkey`: review_started_by → `auth.users` (id)
  - `school_admin_requests_school_id_fkey`: school_id → `public.schools` (id)

### `public.council_admin_audit`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `school_id`: text
  - `actor_id`: uuid; nullable
  - `target_id`: uuid; nullable
  - `action`: text
  - `details`: jsonb; default `'{}'::jsonb`
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `council_admin_audit_target_id_fkey`: target_id → `auth.users` (id)
  - `council_admin_audit_actor_id_fkey`: actor_id → `auth.users` (id)

### `public.account_deletion_requests`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `school_id`: text
  - `requester_id`: uuid; nullable
  - `target_id`: uuid; nullable
  - `requester_email_masked`: text; nullable
  - `target_email_masked`: text; nullable
  - `target_role`: text; check `target_role = ANY (ARRAY['student'::text, 'council_member'::text])`
  - `reason_code`: text; check `reason_code = ANY (ARRAY['rules_violation'::text, 'harassment'::text, 'fake_account'::text, 'spam'::text, 'other'::text])`
  - `reason`: text; check `char_length(TRIM(BOTH FROM reason)) >= 15 AND char_length(TRIM(BOTH FROM reason)) <= 500`
  - `status`: text; default `'pending'::text`; check `status = ANY (ARRAY['pending'::text, 'processing'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])`
  - `reviewer_id`: uuid; nullable
  - `reviewed_at`: timestamp with time zone; nullable
  - `review_note`: text; nullable; check `review_note IS NULL OR char_length(review_note) <= 240`
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `account_deletion_requests_target_id_fkey`: target_id → `auth.users` (id)
  - `account_deletion_requests_school_id_fkey`: school_id → `public.schools` (id)
  - `account_deletion_requests_requester_id_fkey`: requester_id → `auth.users` (id)
  - `account_deletion_requests_reviewer_id_fkey`: reviewer_id → `auth.users` (id)

### `public.fam_safety_incidents`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `school_id`: text
  - `pair_fingerprint`: text; check `pair_fingerprint ~ '^[0-9a-f]{64}$'::text`
  - `source_kind`: text; check `source_kind = ANY (ARRAY['message'::text, 'idea'::text, 'listing'::text, 'image'::text])`
  - `category`: text; check `category = ANY (ARRAY['targeted_harassment'::text, 'hate_or_discrimination'::text, 'threat_or_intimidation'::text, 'negative_personal_call'::text, 'spam_or_repeated_abuse'::text, 'unsafe_image'::text, 'personal_data_in_image'::text, 'unclear_safety_signal'::text])`
  - `severity`: text; check `severity = ANY (ARRAY['medium'::text, 'high'::text])`
  - `created_at`: timestamp with time zone; default `now()`
  - `reviewed_at`: timestamp with time zone; nullable
  - `reviewed_by`: uuid; nullable
  - `actor_id`: uuid; nullable
  - `target_id`: uuid; nullable
  - `source_origin`: text; nullable; check `source_origin IS NULL OR char_length(source_origin) >= 1 AND char_length(source_origin) <= 120 AND source_origin ~ '^[a-z0-9.-]+$'::text`
  - `evidence_excerpt`: text; nullable; check `evidence_excerpt IS NULL OR char_length(evidence_excerpt) <= 260`
- Внешние ключи:
  - нет в метаданных

### `public.account_suspensions`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `school_id`: text
  - `target_id`: uuid
  - `issued_by`: uuid; nullable
  - `target_role`: text; check `target_role = ANY (ARRAY['student'::text, 'council_member'::text])`
  - `duration_hours`: smallint; check `duration_hours = ANY (ARRAY[24, 72, 168])`
  - `reason`: text; check `char_length(TRIM(BOTH FROM reason)) >= 15 AND char_length(TRIM(BOTH FROM reason)) <= 400`
  - `status`: text; default `'active'::text`; check `status = ANY (ARRAY['active'::text, 'lifted'::text, 'expired'::text])`
  - `expires_at`: timestamp with time zone
  - `lifted_at`: timestamp with time zone; nullable
  - `lifted_by`: uuid; nullable
  - `lift_reason`: text; nullable; check `lift_reason IS NULL OR char_length(lift_reason) <= 240`
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `account_suspensions_issued_by_fkey`: issued_by → `auth.users` (id)
  - `account_suspensions_lifted_by_fkey`: lifted_by → `auth.users` (id)
  - `account_suspensions_school_id_fkey`: school_id → `public.schools` (id)
  - `account_suspensions_target_id_fkey`: target_id → `auth.users` (id)

### `private.fam_agent_ideas`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `title`: text; check `char_length(btrim(title)) >= 3 AND char_length(btrim(title)) <= 120`
  - `summary`: text; check `char_length(btrim(summary)) >= 10 AND char_length(btrim(summary)) <= 1200`
  - `benefit`: text; nullable; check `benefit IS NULL OR char_length(benefit) <= 600`
  - `complexity`: text; default `'medium'::text`; check `complexity = ANY (ARRAY['small'::text, 'medium'::text, 'large'::text])`
  - `risk`: text; default `'low'::text`; check `risk = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text])`
  - `evidence_kind`: text; default `'hypothesis'::text`; check `evidence_kind = ANY (ARRAY['observed'::text, 'hypothesis'::text])`
  - `evidence_summary`: text; nullable; check `evidence_summary IS NULL OR char_length(evidence_summary) <= 1000`
  - `status`: text; default `'pending'::text`; check `status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'queued'::text, 'in_progress'::text, 'completed'::text])`
  - `proposed_by`: text; default `'fam_growth_agent'::text`
  - `reviewed_by`: uuid; nullable
  - `reviewed_at`: timestamp with time zone; nullable
  - `decision_note`: text; nullable; check `decision_note IS NULL OR char_length(decision_note) <= 500`
  - `created_at`: timestamp with time zone; default `now()`
  - `updated_at`: timestamp with time zone; default `now()`
  - `school_id`: text; nullable
  - `report_date`: date; nullable
  - `agent_rule_key`: text; nullable
- Внешние ключи:
  - `fam_agent_tasks_idea_id_fkey`: idea_id → `private.fam_agent_ideas` (id)
  - `fam_agent_ideas_reviewed_by_fkey`: reviewed_by → `auth.users` (id)
  - `fam_agent_ideas_school_id_fkey`: school_id → `public.schools` (id)

### `private.fam_agent_tasks`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `agent_key`: text; check `agent_key = ANY (ARRAY['orchestrator'::text, 'technical'::text, 'database'::text, 'moderation'::text, 'safety'::text, 'quality'::text, 'growth'::text])`
  - `task_type`: text; check `char_length(btrim(task_type)) >= 2 AND char_length(btrim(task_type)) <= 80`
  - `title`: text; check `char_length(btrim(title)) >= 3 AND char_length(btrim(title)) <= 120`
  - `description`: text; check `char_length(btrim(description)) >= 10 AND char_length(btrim(description)) <= 2000`
  - `priority`: text; default `'normal'::text`; check `priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text, 'urgent'::text])`
  - `status`: text; default `'queued'::text`; check `status = ANY (ARRAY['queued'::text, 'claimed'::text, 'in_progress'::text, 'blocked'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])`
  - `source`: text; default `'system'::text`; check `source = ANY (ARRAY['system'::text, 'scheduled_audit'::text, 'user_approved_idea'::text, 'manual'::text])`
  - `idea_id`: uuid; nullable
  - `approval_required`: boolean; default `true`
  - `payload`: jsonb; default `'{}'::jsonb`; check `jsonb_typeof(payload) = 'object'::text`
  - `result_summary`: text; nullable; check `result_summary IS NULL OR char_length(result_summary) <= 2000`
  - `attempt_count`: integer; default `0`; check `attempt_count >= 0`
  - `max_attempts`: integer; default `3`; check `max_attempts >= 1 AND max_attempts <= 5`
  - `available_at`: timestamp with time zone; default `now()`
  - `claimed_by`: text; nullable
  - `claimed_at`: timestamp with time zone; nullable
  - `lease_expires_at`: timestamp with time zone; nullable
  - `started_at`: timestamp with time zone; nullable
  - `finished_at`: timestamp with time zone; nullable
  - `created_at`: timestamp with time zone; default `now()`
  - `updated_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `fam_agent_tasks_idea_id_fkey`: idea_id → `private.fam_agent_ideas` (id)
  - `fam_agent_inspector_signals_task_id_fkey`: task_id → `private.fam_agent_tasks` (id)
  - `fam_agent_task_events_task_id_fkey`: task_id → `private.fam_agent_tasks` (id)

### `private.fam_agent_task_events`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: bigint
  - `task_id`: uuid
  - `event_type`: text; check `event_type = ANY (ARRAY['created'::text, 'claimed'::text, 'started'::text, 'progress'::text, 'blocked'::text, 'completed'::text, 'failed'::text, 'cancelled'::text, 'retry_scheduled'::text])`
  - `actor`: text
  - `summary`: text; check `char_length(btrim(summary)) >= 1 AND char_length(btrim(summary)) <= 1000`
  - `metadata`: jsonb; default `'{}'::jsonb`; check `jsonb_typeof(metadata) = 'object'::text`
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `fam_agent_task_events_task_id_fkey`: task_id → `private.fam_agent_tasks` (id)

### `private.fam_agent_daily_reports`

- RLS: включён
- Первичный ключ: `report_date`
- Колонки:
  - `report_date`: date
  - `generated_at`: timestamp with time zone; default `now()`
  - `summary`: text
  - `metrics`: jsonb; default `'{}'::jsonb`; check `jsonb_typeof(metrics) = 'object'::text`
- Внешние ключи:
  - нет в метаданных

### `private.fam_agent_school_daily_reports`

- RLS: включён
- Первичный ключ: `school_id`, `report_date`
- Колонки:
  - `school_id`: text
  - `report_date`: date
  - `generated_at`: timestamp with time zone; default `now()`
  - `summary`: text
  - `metrics`: jsonb; default `'{}'::jsonb`; check `jsonb_typeof(metrics) = 'object'::text`
- Внешние ключи:
  - `fam_agent_school_daily_reports_school_id_fkey`: school_id → `public.schools` (id)

### `public.notification_reads`

- RLS: включён
- Первичный ключ: `user_id`, `notification_key`
- Колонки:
  - `user_id`: uuid
  - `notification_key`: text; check `char_length(notification_key) >= 1 AND char_length(notification_key) <= 220`
  - `read_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `notification_reads_user_id_fkey`: user_id → `auth.users` (id)

### `private.fam_site_error_counts`

- RLS: включён
- Первичный ключ: `hour_bucket`, `event_code`, `page_area`
- Колонки:
  - `hour_bucket`: timestamp with time zone; check `hour_bucket = date_trunc('hour'::text, hour_bucket)`
  - `event_code`: text; check `event_code = ANY (ARRAY['js_runtime'::text, 'unhandled_rejection'::text, 'supabase_sdk_unavailable'::text, 'listings_load_failed'::text, 'notifications_load_failed'::text, 'database_request_failed'::text, 'auth_backend_failed'::text])`
  - `page_area`: text; check `page_area = ANY (ARRAY['auth'::text, 'listings'::text, 'notifications'::text, 'database'::text, 'other'::text])`
  - `event_count`: integer; default `1`; check `event_count >= 1 AND event_count <= 1000`
  - `created_at`: timestamp with time zone; default `now()`
  - `updated_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - нет в метаданных

### `private.listing_image_moderation_queue`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `listing_id`: uuid
  - `user_id`: uuid
  - `image_path`: text
  - `status`: text; default `'queued'::text`; check `status = ANY (ARRAY['queued'::text, 'processing'::text, 'retry'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text])`
  - `attempts`: integer; default `0`; check `attempts >= 0`
  - `next_attempt_at`: timestamp with time zone; default `now()`
  - `locked_until`: timestamp with time zone; nullable
  - `last_reason_code`: text; nullable
  - `last_reason`: text; nullable
  - `created_at`: timestamp with time zone; default `now()`
  - `updated_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `listing_image_moderation_queue_listing_id_fkey`: listing_id → `public.listings` (id)
  - `listing_image_moderation_queue_user_id_fkey`: user_id → `auth.users` (id)

### `private.avatar_image_moderation_queue`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `user_id`: uuid
  - `image_path`: text
  - `status`: text; default `'queued'::text`; check `status = ANY (ARRAY['queued'::text, 'processing'::text, 'retry'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text, 'superseded'::text])`
  - `attempts`: integer; default `0`; check `attempts >= 0`
  - `next_attempt_at`: timestamp with time zone; default `now()`
  - `locked_until`: timestamp with time zone; nullable
  - `last_reason_code`: text; nullable
  - `last_reason`: text; nullable
  - `created_at`: timestamp with time zone; default `now()`
  - `updated_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `avatar_image_moderation_queue_user_id_fkey`: user_id → `auth.users` (id)

### `public.fam_school_announcements`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `school_id`: text
  - `author_id`: uuid; nullable
  - `title`: text; check `char_length(btrim(title)) >= 4 AND char_length(btrim(title)) <= 90`
  - `body`: text; check `char_length(btrim(body)) >= 4 AND char_length(btrim(body)) <= 450`
  - `kind`: text; default `'news'::text`; check `kind = ANY (ARRAY['news'::text, 'important'::text, 'open_event'::text])`
  - `event_starts_at`: timestamp with time zone; nullable
  - `published_at`: timestamp with time zone; default `now()`
  - `expires_at`: timestamp with time zone; default `(now() + '14 days'::interval)`
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `fam_school_announcements_school_id_fkey`: school_id → `public.schools` (id)
  - `fam_school_announcements_author_id_fkey`: author_id → `auth.users` (id)

### `public.fam_school_polls`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `school_id`: text
  - `author_id`: uuid; nullable
  - `question`: text; check `char_length(btrim(question)) >= 8 AND char_length(btrim(question)) <= 140`
  - `options`: jsonb; check `jsonb_typeof(options) = 'array'::text AND jsonb_array_length(options) >= 2 AND jsonb_array_length(options) <= 8`
  - `closes_at`: timestamp with time zone; default `(now() + '7 days'::interval)`
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `fam_school_polls_school_id_fkey`: school_id → `public.schools` (id)
  - `fam_school_polls_author_id_fkey`: author_id → `auth.users` (id)
  - `fam_school_poll_votes_poll_id_fkey`: poll_id → `public.fam_school_polls` (id)

### `public.fam_school_poll_votes`

- RLS: включён
- Первичный ключ: `poll_id`, `voter_id`
- Колонки:
  - `poll_id`: uuid
  - `voter_id`: uuid
  - `choice_index`: smallint; check `choice_index >= 0 AND choice_index <= 7`
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `fam_school_poll_votes_voter_id_fkey`: voter_id → `auth.users` (id)
  - `fam_school_poll_votes_poll_id_fkey`: poll_id → `public.fam_school_polls` (id)

### `private.idea_image_moderation_queue`

- RLS: включён
- Первичный ключ: `id`
- Колонки:
  - `id`: uuid; default `gen_random_uuid()`
  - `idea_id`: uuid
  - `user_id`: uuid
  - `school_id`: text
  - `image_path`: text
  - `status`: text; default `'queued'::text`; check `status = ANY (ARRAY['queued'::text, 'processing'::text, 'retry'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text])`
  - `attempts`: integer; default `0`; check `attempts >= 0`
  - `next_attempt_at`: timestamp with time zone; default `now()`
  - `locked_until`: timestamp with time zone; nullable
  - `last_reason_code`: text; nullable
  - `last_reason`: text; nullable
  - `created_at`: timestamp with time zone; default `now()`
  - `updated_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `idea_image_moderation_queue_user_id_fkey`: user_id → `auth.users` (id)
  - `idea_image_moderation_queue_idea_id_fkey`: idea_id → `public.ideas` (id)

### `private.fam_agent_inspector_signals`

- RLS: включён
- Первичный ключ: `event_id`
- Колонки:
  - `event_id`: text; check `event_id ~ '^[a-z0-9:_-]{3,100}$'::text`
  - `signal_code`: text; check `signal_code = ANY (ARRAY['ci_workflow_failure'::text, 'worker_queue_failure'::text, 'worker_expired_lease'::text, 'qwen_repeated_failure'::text, 'qwen_stuck_run'::text, 'synthetic_ci_workflow_failure'::text])`
  - `signature`: text
  - `outcome`: text; check `outcome = ANY (ARRAY['queued'::text, 'deduped'::text, 'active_task'::text])`
  - `task_id`: uuid; nullable
  - `created_at`: timestamp with time zone; default `now()`
- Внешние ключи:
  - `fam_agent_inspector_signals_task_id_fkey`: task_id → `private.fam_agent_tasks` (id)

## Использование

Использовать как текущий каталог для сверки source exporter-ов, mapper-ов и решений по переносу. Перед любым живым экспортом требуется отдельная проверка полномочий, правового основания и допустимого состава данных. Не превращать этот snapshot в baseline исторического replay.
