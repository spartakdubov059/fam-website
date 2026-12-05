-- Disposable schema derived from catalog metadata only; never use as a production baseline.
CREATE SCHEMA IF NOT EXISTS private;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE SCHEMA IF NOT EXISTS net;
CREATE SCHEMA IF NOT EXISTS cron;
SET search_path = public, private, auth, extensions;
DO $$ BEGIN CREATE ROLE "anon" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE "authenticated" NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE "service_role" NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE "authenticator" LOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE "supabase_admin" LOGIN SUPERUSER BYPASSRLS CREATEDB CREATEROLE REPLICATION; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb, created_at timestamptz, updated_at timestamptz);
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY, bucket_id text, name text, owner_id text, metadata jsonb, created_at timestamptz, updated_at timestamptz);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
CREATE OR REPLACE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array($1, '/') $$;
CREATE OR REPLACE FUNCTION extensions.digest(bytea, text) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$ SELECT decode(repeat('00', 32), 'hex') $$;
CREATE OR REPLACE FUNCTION extensions.digest(text, text) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$ SELECT decode(repeat('00', 32), 'hex') $$;
CREATE OR REPLACE FUNCTION extensions.uuid_generate_v4() RETURNS uuid LANGUAGE sql VOLATILE AS $$ SELECT gen_random_uuid() $$;
CREATE OR REPLACE FUNCTION net.http_post(text, jsonb DEFAULT '{}'::jsonb, jsonb DEFAULT '{}'::jsonb, integer DEFAULT 1000) RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint $$;
CREATE OR REPLACE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint $$;
CREATE OR REPLACE VIEW vault.decrypted_secrets AS SELECT NULL::text AS name, NULL::text AS decrypted_secret;
CREATE TABLE "private"."avatar_image_moderation_queue" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "user_id" uuid NOT NULL, "image_path" text NOT NULL, "status" text DEFAULT 'queued'::text NOT NULL, "attempts" integer DEFAULT 0 NOT NULL, "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL, "locked_until" timestamp with time zone, "last_reason_code" text, "last_reason" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "private"."content_rate_limits" ("user_id" uuid NOT NULL, "kind" text NOT NULL, "window_started_at" timestamp with time zone DEFAULT now() NOT NULL, "submission_count" integer DEFAULT 0 NOT NULL);
CREATE TABLE "private"."fam_agent_daily_reports" ("report_date" date NOT NULL, "generated_at" timestamp with time zone DEFAULT now() NOT NULL, "summary" text NOT NULL, "metrics" jsonb DEFAULT '{}'::jsonb NOT NULL);
CREATE TABLE "private"."fam_agent_ideas" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "title" text NOT NULL, "summary" text NOT NULL, "benefit" text, "complexity" text DEFAULT 'medium'::text NOT NULL, "risk" text DEFAULT 'low'::text NOT NULL, "evidence_kind" text DEFAULT 'hypothesis'::text NOT NULL, "evidence_summary" text, "status" text DEFAULT 'pending'::text NOT NULL, "proposed_by" text DEFAULT 'fam_growth_agent'::text NOT NULL, "reviewed_by" uuid, "reviewed_at" timestamp with time zone, "decision_note" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL, "school_id" text, "report_date" date, "agent_rule_key" text);
CREATE TABLE "private"."fam_agent_inspector_signals" ("event_id" text NOT NULL, "signal_code" text NOT NULL, "signature" text NOT NULL, "outcome" text NOT NULL, "task_id" uuid, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "private"."fam_agent_school_daily_reports" ("school_id" text NOT NULL, "report_date" date NOT NULL, "generated_at" timestamp with time zone DEFAULT now() NOT NULL, "summary" text NOT NULL, "metrics" jsonb DEFAULT '{}'::jsonb NOT NULL);
CREATE TABLE "private"."fam_agent_task_events" ("id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL, "task_id" uuid NOT NULL, "event_type" text NOT NULL, "actor" text NOT NULL, "summary" text NOT NULL, "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "private"."fam_agent_tasks" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "agent_key" text NOT NULL, "task_type" text NOT NULL, "title" text NOT NULL, "description" text NOT NULL, "priority" text DEFAULT 'normal'::text NOT NULL, "status" text DEFAULT 'queued'::text NOT NULL, "source" text DEFAULT 'system'::text NOT NULL, "idea_id" uuid, "approval_required" boolean DEFAULT true NOT NULL, "payload" jsonb DEFAULT '{}'::jsonb NOT NULL, "result_summary" text, "attempt_count" integer DEFAULT 0 NOT NULL, "max_attempts" integer DEFAULT 3 NOT NULL, "available_at" timestamp with time zone DEFAULT now() NOT NULL, "claimed_by" text, "claimed_at" timestamp with time zone, "lease_expires_at" timestamp with time zone, "started_at" timestamp with time zone, "finished_at" timestamp with time zone, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "private"."fam_site_error_counts" ("hour_bucket" timestamp with time zone NOT NULL, "event_code" text NOT NULL, "page_area" text NOT NULL, "event_count" integer DEFAULT 1 NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "private"."idea_image_moderation_queue" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "idea_id" uuid NOT NULL, "user_id" uuid NOT NULL, "school_id" text NOT NULL, "image_path" text NOT NULL, "status" text DEFAULT 'queued'::text NOT NULL, "attempts" integer DEFAULT 0 NOT NULL, "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL, "locked_until" timestamp with time zone, "last_reason_code" text, "last_reason" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "private"."listing_image_moderation_queue" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "listing_id" uuid NOT NULL, "user_id" uuid NOT NULL, "image_path" text NOT NULL, "status" text DEFAULT 'queued'::text NOT NULL, "attempts" integer DEFAULT 0 NOT NULL, "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL, "locked_until" timestamp with time zone, "last_reason_code" text, "last_reason" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."account_deletion_requests" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "school_id" text NOT NULL, "requester_id" uuid, "target_id" uuid, "requester_email_masked" text, "target_email_masked" text, "target_role" text NOT NULL, "reason_code" text NOT NULL, "reason" text NOT NULL, "status" text DEFAULT 'pending'::text NOT NULL, "reviewer_id" uuid, "reviewed_at" timestamp with time zone, "review_note" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."account_suspensions" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "school_id" text NOT NULL, "target_id" uuid NOT NULL, "issued_by" uuid, "target_role" text NOT NULL, "duration_hours" smallint NOT NULL, "reason" text NOT NULL, "status" text DEFAULT 'active'::text NOT NULL, "expires_at" timestamp with time zone NOT NULL, "lifted_at" timestamp with time zone, "lifted_by" uuid, "lift_reason" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."council_admin_audit" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "school_id" text NOT NULL, "actor_id" uuid, "target_id" uuid, "action" text NOT NULL, "details" jsonb DEFAULT '{}'::jsonb NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."event_occupancy" ("event_id" uuid NOT NULL, "taken" integer DEFAULT 0 NOT NULL);
CREATE TABLE "public"."event_registrations" ("id" uuid DEFAULT uuid_generate_v4() NOT NULL, "event_id" uuid NOT NULL, "user_id" uuid NOT NULL, "status" text DEFAULT 'pending'::text NOT NULL, "created_at" timestamp with time zone DEFAULT timezone('utc'::text, now()));
CREATE TABLE "public"."events" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "school_id" uuid NOT NULL, "organizer_id" uuid NOT NULL, "title" text NOT NULL, "description" text NOT NULL, "image_url" text, "city" text NOT NULL, "participants_needed" integer DEFAULT 0 NOT NULL, "status" text DEFAULT 'draft'::text NOT NULL, "event_date" timestamp with time zone, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."fam_safety_incidents" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "school_id" text NOT NULL, "pair_fingerprint" text NOT NULL, "source_kind" text NOT NULL, "category" text NOT NULL, "severity" text NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "reviewed_at" timestamp with time zone, "reviewed_by" uuid, "actor_id" uuid, "target_id" uuid, "source_origin" text, "evidence_excerpt" text);
CREATE TABLE "public"."fam_school_announcements" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "school_id" text NOT NULL, "author_id" uuid, "title" text NOT NULL, "body" text NOT NULL, "kind" text DEFAULT 'news'::text NOT NULL, "event_starts_at" timestamp with time zone, "published_at" timestamp with time zone DEFAULT now() NOT NULL, "expires_at" timestamp with time zone DEFAULT (now() + '14 days'::interval) NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."fam_school_poll_votes" ("poll_id" uuid NOT NULL, "voter_id" uuid NOT NULL, "choice_index" smallint NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."fam_school_polls" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "school_id" text NOT NULL, "author_id" uuid, "question" text NOT NULL, "options" jsonb NOT NULL, "closes_at" timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."favorites" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "user_id" uuid, "listing_id" uuid, "created_at" timestamp with time zone DEFAULT now());
CREATE TABLE "public"."feedbacks" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "event_id" uuid, "user_id" uuid, "stars" integer NOT NULL, "text" text, "created_at" timestamp with time zone DEFAULT now());
CREATE TABLE "public"."ideas" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "user_id" uuid NOT NULL, "school_id" text, "text" text NOT NULL, "ai_status" text DEFAULT 'approved'::text NOT NULL, "ai_summary" text, "ai_reason" text, "admin_status" text DEFAULT 'new'::text NOT NULL, "created_at" timestamp with time zone DEFAULT now(), "image_paths" text[] DEFAULT '{}'::text[] NOT NULL);
CREATE TABLE "public"."listings" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "user_id" uuid NOT NULL, "title" text NOT NULL, "category" text NOT NULL, "description" text NOT NULL, "price_text" text NOT NULL, "status" text DEFAULT 'active'::text NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "image_url" text, "city" text, "school_id" text, "is_event" boolean DEFAULT false, "max_seats" integer DEFAULT 0, "event_date" date, "event_time" time without time zone, "event_type" text DEFAULT 'open'::text, "moderation_status" text DEFAULT 'approved'::text NOT NULL, "photo_status" text DEFAULT 'none'::text NOT NULL);
CREATE TABLE "public"."message_limits" ("user_id" uuid NOT NULL, "last_sent_at" timestamp with time zone DEFAULT now(), "count_last_minute" integer DEFAULT 0);
CREATE TABLE "public"."messages" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "sender_id" uuid, "receiver_id" uuid, "listing_id" uuid, "body" text NOT NULL, "created_at" timestamp with time zone DEFAULT now(), "is_read" boolean DEFAULT false);
CREATE TABLE "public"."notification_reads" ("user_id" uuid NOT NULL, "notification_key" text NOT NULL, "read_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."profiles" ("id" uuid NOT NULL, "email" text, "avatar_url" text, "created_at" timestamp with time zone DEFAULT now(), "city" text, "school_id" text, "role" text DEFAULT 'student'::text, "first_name" text, "last_name" text, "class_name" text, "pending_avatar_request_id" uuid, "person_type" text DEFAULT 'student'::text NOT NULL, "staff_position" text, "staff_verification_status" text DEFAULT 'not_required'::text NOT NULL);
CREATE TABLE "public"."school_accounts" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "user_id" uuid NOT NULL, "school_id" uuid NOT NULL, "account_name" text NOT NULL, "is_verified" boolean DEFAULT false NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE "public"."school_admin_requests" ("id" uuid DEFAULT gen_random_uuid() NOT NULL, "user_id" uuid NOT NULL, "school_id" text NOT NULL, "applicant_note" text NOT NULL, "status" text DEFAULT 'pending'::text NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "reviewed_by" uuid, "reviewed_at" timestamp with time zone, "review_note" text, "review_started_by" uuid, "review_started_at" timestamp with time zone);
CREATE TABLE "public"."schools" ("id" text NOT NULL, "name" text NOT NULL, "city" text);
ALTER TABLE "private"."avatar_image_moderation_queue" ADD CONSTRAINT "avatar_image_moderation_queue_pkey" PRIMARY KEY (id);
ALTER TABLE "private"."content_rate_limits" ADD CONSTRAINT "content_rate_limits_pkey" PRIMARY KEY (user_id, kind);
ALTER TABLE "private"."fam_agent_daily_reports" ADD CONSTRAINT "fam_agent_daily_reports_pkey" PRIMARY KEY (report_date);
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_pkey" PRIMARY KEY (id);
ALTER TABLE "private"."fam_agent_inspector_signals" ADD CONSTRAINT "fam_agent_inspector_signals_pkey" PRIMARY KEY (event_id);
ALTER TABLE "private"."fam_agent_school_daily_reports" ADD CONSTRAINT "fam_agent_school_daily_reports_pkey" PRIMARY KEY (school_id, report_date);
ALTER TABLE "private"."fam_agent_task_events" ADD CONSTRAINT "fam_agent_task_events_pkey" PRIMARY KEY (id);
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_pkey" PRIMARY KEY (id);
ALTER TABLE "private"."fam_site_error_counts" ADD CONSTRAINT "fam_site_error_counts_pkey" PRIMARY KEY (hour_bucket, event_code, page_area);
ALTER TABLE "private"."idea_image_moderation_queue" ADD CONSTRAINT "idea_image_moderation_queue_pkey" PRIMARY KEY (id);
ALTER TABLE "private"."listing_image_moderation_queue" ADD CONSTRAINT "listing_image_moderation_queue_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."council_admin_audit" ADD CONSTRAINT "council_admin_audit_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."event_occupancy" ADD CONSTRAINT "event_occupancy_pkey" PRIMARY KEY (event_id);
ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."events" ADD CONSTRAINT "events_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."fam_safety_incidents" ADD CONSTRAINT "fam_safety_incidents_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."fam_school_announcements" ADD CONSTRAINT "fam_school_announcements_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."fam_school_poll_votes" ADD CONSTRAINT "fam_school_poll_votes_pkey" PRIMARY KEY (poll_id, voter_id);
ALTER TABLE "public"."fam_school_polls" ADD CONSTRAINT "fam_school_polls_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."favorites" ADD CONSTRAINT "favorites_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."feedbacks" ADD CONSTRAINT "feedbacks_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."ideas" ADD CONSTRAINT "ideas_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."message_limits" ADD CONSTRAINT "message_limits_pkey" PRIMARY KEY (user_id);
ALTER TABLE "public"."messages" ADD CONSTRAINT "messages_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."notification_reads" ADD CONSTRAINT "notification_reads_pkey" PRIMARY KEY (user_id, notification_key);
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."school_accounts" ADD CONSTRAINT "school_accounts_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."school_admin_requests" ADD CONSTRAINT "school_admin_requests_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."schools" ADD CONSTRAINT "schools_pkey" PRIMARY KEY (id);
ALTER TABLE "private"."idea_image_moderation_queue" ADD CONSTRAINT "idea_image_moderation_queue_idea_id_key" UNIQUE (idea_id);
ALTER TABLE "private"."listing_image_moderation_queue" ADD CONSTRAINT "listing_image_moderation_queue_listing_id_key" UNIQUE (listing_id);
ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_event_id_user_id_key" UNIQUE (event_id, user_id);
ALTER TABLE "public"."favorites" ADD CONSTRAINT "favorites_user_id_listing_id_key" UNIQUE (user_id, listing_id);
ALTER TABLE "public"."feedbacks" ADD CONSTRAINT "feedbacks_event_id_user_id_key" UNIQUE (event_id, user_id);
ALTER TABLE "public"."school_accounts" ADD CONSTRAINT "school_accounts_user_id_key" UNIQUE (user_id);
ALTER TABLE "private"."avatar_image_moderation_queue" ADD CONSTRAINT "avatar_image_moderation_queue_attempts_check" CHECK (attempts >= 0);
ALTER TABLE "private"."avatar_image_moderation_queue" ADD CONSTRAINT "avatar_image_moderation_queue_status_check" CHECK (status = ANY (ARRAY['queued'::text, 'processing'::text, 'retry'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text, 'superseded'::text]));
ALTER TABLE "private"."content_rate_limits" ADD CONSTRAINT "content_rate_limits_kind_check" CHECK (kind = ANY (ARRAY['listing'::text, 'idea'::text, 'message'::text]));
ALTER TABLE "private"."content_rate_limits" ADD CONSTRAINT "content_rate_limits_submission_count_check" CHECK (submission_count >= 0);
ALTER TABLE "private"."fam_agent_daily_reports" ADD CONSTRAINT "fam_agent_daily_reports_metrics_check" CHECK (jsonb_typeof(metrics) = 'object'::text);
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_benefit_check" CHECK (benefit IS NULL OR char_length(benefit) <= 600);
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_complexity_check" CHECK (complexity = ANY (ARRAY['small'::text, 'medium'::text, 'large'::text]));
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_decision_note_check" CHECK (decision_note IS NULL OR char_length(decision_note) <= 500);
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_evidence_kind_check" CHECK (evidence_kind = ANY (ARRAY['observed'::text, 'hypothesis'::text]));
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_evidence_summary_check" CHECK (evidence_summary IS NULL OR char_length(evidence_summary) <= 1000);
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_risk_check" CHECK (risk = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text]));
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'queued'::text, 'in_progress'::text, 'completed'::text]));
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_summary_check" CHECK (char_length(btrim(summary)) >= 10 AND char_length(btrim(summary)) <= 1200);
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_title_check" CHECK (char_length(btrim(title)) >= 3 AND char_length(btrim(title)) <= 120);
ALTER TABLE "private"."fam_agent_inspector_signals" ADD CONSTRAINT "fam_agent_inspector_signals_event_id_check" CHECK (event_id ~ '^[a-z0-9:_-]{3,100}$'::text);
ALTER TABLE "private"."fam_agent_inspector_signals" ADD CONSTRAINT "fam_agent_inspector_signals_outcome_check" CHECK (outcome = ANY (ARRAY['queued'::text, 'deduped'::text, 'active_task'::text]));
ALTER TABLE "private"."fam_agent_inspector_signals" ADD CONSTRAINT "fam_agent_inspector_signals_signal_code_check" CHECK (signal_code = ANY (ARRAY['ci_workflow_failure'::text, 'worker_queue_failure'::text, 'worker_expired_lease'::text, 'qwen_repeated_failure'::text, 'qwen_stuck_run'::text, 'synthetic_ci_workflow_failure'::text]));
ALTER TABLE "private"."fam_agent_school_daily_reports" ADD CONSTRAINT "fam_agent_school_daily_reports_metrics_check" CHECK (jsonb_typeof(metrics) = 'object'::text);
ALTER TABLE "private"."fam_agent_task_events" ADD CONSTRAINT "fam_agent_task_events_event_type_check" CHECK (event_type = ANY (ARRAY['created'::text, 'claimed'::text, 'started'::text, 'progress'::text, 'blocked'::text, 'completed'::text, 'failed'::text, 'cancelled'::text, 'retry_scheduled'::text]));
ALTER TABLE "private"."fam_agent_task_events" ADD CONSTRAINT "fam_agent_task_events_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "private"."fam_agent_task_events" ADD CONSTRAINT "fam_agent_task_events_summary_check" CHECK (char_length(btrim(summary)) >= 1 AND char_length(btrim(summary)) <= 1000);
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_agent_key_check" CHECK (agent_key = ANY (ARRAY['orchestrator'::text, 'technical'::text, 'database'::text, 'moderation'::text, 'safety'::text, 'quality'::text, 'growth'::text]));
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_attempt_count_check" CHECK (attempt_count >= 0);
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_description_check" CHECK (char_length(btrim(description)) >= 10 AND char_length(btrim(description)) <= 2000);
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_max_attempts_check" CHECK (max_attempts >= 1 AND max_attempts <= 5);
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_payload_check" CHECK (jsonb_typeof(payload) = 'object'::text);
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_priority_check" CHECK (priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text, 'urgent'::text]));
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_result_summary_check" CHECK (result_summary IS NULL OR char_length(result_summary) <= 2000);
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_source_check" CHECK (source = ANY (ARRAY['system'::text, 'scheduled_audit'::text, 'user_approved_idea'::text, 'manual'::text]));
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_status_check" CHECK (status = ANY (ARRAY['queued'::text, 'claimed'::text, 'in_progress'::text, 'blocked'::text, 'completed'::text, 'failed'::text, 'cancelled'::text]));
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_task_type_check" CHECK (char_length(btrim(task_type)) >= 2 AND char_length(btrim(task_type)) <= 80);
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_title_check" CHECK (char_length(btrim(title)) >= 3 AND char_length(btrim(title)) <= 120);
ALTER TABLE "private"."fam_site_error_counts" ADD CONSTRAINT "fam_site_error_counts_event_code_check" CHECK (event_code = ANY (ARRAY['js_runtime'::text, 'unhandled_rejection'::text, 'supabase_sdk_unavailable'::text, 'listings_load_failed'::text, 'notifications_load_failed'::text, 'database_request_failed'::text, 'auth_backend_failed'::text]));
ALTER TABLE "private"."fam_site_error_counts" ADD CONSTRAINT "fam_site_error_counts_event_count_check" CHECK (event_count >= 1 AND event_count <= 1000);
ALTER TABLE "private"."fam_site_error_counts" ADD CONSTRAINT "fam_site_error_counts_hour_bucket_check" CHECK (hour_bucket = date_trunc('hour'::text, hour_bucket));
ALTER TABLE "private"."fam_site_error_counts" ADD CONSTRAINT "fam_site_error_counts_page_area_check" CHECK (page_area = ANY (ARRAY['auth'::text, 'listings'::text, 'notifications'::text, 'database'::text, 'other'::text]));
ALTER TABLE "private"."idea_image_moderation_queue" ADD CONSTRAINT "idea_image_moderation_queue_attempts_check" CHECK (attempts >= 0);
ALTER TABLE "private"."idea_image_moderation_queue" ADD CONSTRAINT "idea_image_moderation_queue_status_check" CHECK (status = ANY (ARRAY['queued'::text, 'processing'::text, 'retry'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text]));
ALTER TABLE "private"."listing_image_moderation_queue" ADD CONSTRAINT "listing_image_moderation_queue_attempts_check" CHECK (attempts >= 0);
ALTER TABLE "private"."listing_image_moderation_queue" ADD CONSTRAINT "listing_image_moderation_queue_status_check" CHECK (status = ANY (ARRAY['queued'::text, 'processing'::text, 'retry'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text]));
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_reason_check" CHECK (char_length(TRIM(BOTH FROM reason)) >= 15 AND char_length(TRIM(BOTH FROM reason)) <= 500);
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_reason_code_check" CHECK (reason_code = ANY (ARRAY['rules_violation'::text, 'harassment'::text, 'fake_account'::text, 'spam'::text, 'other'::text]));
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_review_note_check" CHECK (review_note IS NULL OR char_length(review_note) <= 240);
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'processing'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text]));
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_target_role_check" CHECK (target_role = ANY (ARRAY['student'::text, 'council_member'::text]));
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_check" CHECK (status = 'active'::text AND lifted_at IS NULL AND lifted_by IS NULL OR (status = ANY (ARRAY['lifted'::text, 'expired'::text])) AND lifted_at IS NOT NULL);
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_duration_hours_check" CHECK (duration_hours = ANY (ARRAY[24, 72, 168]));
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_lift_reason_check" CHECK (lift_reason IS NULL OR char_length(lift_reason) <= 240);
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_reason_check" CHECK (char_length(TRIM(BOTH FROM reason)) >= 15 AND char_length(TRIM(BOTH FROM reason)) <= 400);
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_status_check" CHECK (status = ANY (ARRAY['active'::text, 'lifted'::text, 'expired'::text]));
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_target_role_check" CHECK (target_role = ANY (ARRAY['student'::text, 'council_member'::text]));
ALTER TABLE "public"."event_occupancy" ADD CONSTRAINT "event_occupancy_taken_check" CHECK (taken >= 0);
ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'rejected'::text]));
ALTER TABLE "public"."events" ADD CONSTRAINT "events_participants_needed_check" CHECK (participants_needed >= 0);
ALTER TABLE "public"."events" ADD CONSTRAINT "events_status_check" CHECK (status = ANY (ARRAY['draft'::text, 'active'::text, 'completed'::text, 'cancelled'::text]));
ALTER TABLE "public"."fam_safety_incidents" ADD CONSTRAINT "fam_safety_incidents_category_check" CHECK (category = ANY (ARRAY['targeted_harassment'::text, 'hate_or_discrimination'::text, 'threat_or_intimidation'::text, 'negative_personal_call'::text, 'spam_or_repeated_abuse'::text, 'unsafe_image'::text, 'personal_data_in_image'::text, 'unclear_safety_signal'::text]));
ALTER TABLE "public"."fam_safety_incidents" ADD CONSTRAINT "fam_safety_incidents_evidence_excerpt_length" CHECK (evidence_excerpt IS NULL OR char_length(evidence_excerpt) <= 260);
ALTER TABLE "public"."fam_safety_incidents" ADD CONSTRAINT "fam_safety_incidents_pair_fingerprint_check" CHECK (pair_fingerprint ~ '^[0-9a-f]{64}$'::text);
ALTER TABLE "public"."fam_safety_incidents" ADD CONSTRAINT "fam_safety_incidents_severity_check" CHECK (severity = ANY (ARRAY['medium'::text, 'high'::text]));
ALTER TABLE "public"."fam_safety_incidents" ADD CONSTRAINT "fam_safety_incidents_source_kind_check" CHECK (source_kind = ANY (ARRAY['message'::text, 'idea'::text, 'listing'::text, 'image'::text]));
ALTER TABLE "public"."fam_safety_incidents" ADD CONSTRAINT "fam_safety_incidents_source_origin_safe" CHECK (source_origin IS NULL OR char_length(source_origin) >= 1 AND char_length(source_origin) <= 120 AND source_origin ~ '^[a-z0-9.-]+$'::text);
ALTER TABLE "public"."fam_school_announcements" ADD CONSTRAINT "fam_school_announcements_body_check" CHECK (char_length(btrim(body)) >= 4 AND char_length(btrim(body)) <= 450);
ALTER TABLE "public"."fam_school_announcements" ADD CONSTRAINT "fam_school_announcements_check" CHECK (expires_at > published_at AND expires_at <= (published_at + '93 days'::interval));
ALTER TABLE "public"."fam_school_announcements" ADD CONSTRAINT "fam_school_announcements_check1" CHECK (kind = 'open_event'::text AND event_starts_at IS NOT NULL AND event_starts_at >= published_at AND event_starts_at <= (published_at + '90 days'::interval) OR kind <> 'open_event'::text AND event_starts_at IS NULL);
ALTER TABLE "public"."fam_school_announcements" ADD CONSTRAINT "fam_school_announcements_kind_check" CHECK (kind = ANY (ARRAY['news'::text, 'important'::text, 'open_event'::text]));
ALTER TABLE "public"."fam_school_announcements" ADD CONSTRAINT "fam_school_announcements_title_check" CHECK (char_length(btrim(title)) >= 4 AND char_length(btrim(title)) <= 90);
ALTER TABLE "public"."fam_school_poll_votes" ADD CONSTRAINT "fam_school_poll_votes_choice_index_check" CHECK (choice_index >= 0 AND choice_index <= 7);
ALTER TABLE "public"."fam_school_polls" ADD CONSTRAINT "fam_school_polls_check" CHECK (closes_at > created_at AND closes_at <= (created_at + '14 days'::interval));
ALTER TABLE "public"."fam_school_polls" ADD CONSTRAINT "fam_school_polls_options_check" CHECK (jsonb_typeof(options) = 'array'::text AND jsonb_array_length(options) >= 2 AND jsonb_array_length(options) <= 8);
ALTER TABLE "public"."fam_school_polls" ADD CONSTRAINT "fam_school_polls_question_check" CHECK (char_length(btrim(question)) >= 8 AND char_length(btrim(question)) <= 140);
ALTER TABLE "public"."ideas" ADD CONSTRAINT "ideas_admin_status_check" CHECK (admin_status = ANY (ARRAY['new'::text, 'in_progress'::text, 'done'::text, 'rejected'::text]));
ALTER TABLE "public"."ideas" ADD CONSTRAINT "ideas_ai_status_check" CHECK (ai_status = ANY (ARRAY['approved'::text, 'pending'::text, 'rejected'::text]));
ALTER TABLE "public"."ideas" ADD CONSTRAINT "ideas_image_paths_limit" CHECK (cardinality(image_paths) <= 3);
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_category_check" CHECK (category = ANY (ARRAY['Вещи'::text, 'Услуги'::text, 'Творчество'::text, 'Учёба'::text, 'Мероприятия'::text]));
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_description_check" CHECK (char_length(description) >= 1 AND char_length(description) <= 1000);
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_event_type_check" CHECK (event_type = ANY (ARRAY['open'::text, 'request'::text, 'limited'::text]));
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_moderation_status_check" CHECK (moderation_status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text]));
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_photo_status_check" CHECK (photo_status = ANY (ARRAY['none'::text, 'pending'::text, 'approved'::text, 'rejected'::text, 'manual_review'::text, 'failed'::text]));
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_status_check" CHECK (status = ANY (ARRAY['active'::text, 'hidden'::text]));
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_title_check" CHECK (char_length(title) >= 1 AND char_length(title) <= 80);
ALTER TABLE "public"."notification_reads" ADD CONSTRAINT "notification_reads_notification_key_check" CHECK (char_length(notification_key) >= 1 AND char_length(notification_key) <= 220);
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_class_name_format_check" CHECK (class_name IS NULL OR class_name ~ '^(?:[5-9]|1[01])[АБВГК]$'::text) NOT VALID;
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_first_name_length_check" CHECK (first_name IS NULL OR char_length(btrim(first_name)) >= 1 AND char_length(btrim(first_name)) <= 60);
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_last_name_length_check" CHECK (last_name IS NULL OR char_length(btrim(last_name)) >= 1 AND char_length(btrim(last_name)) <= 60);
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_person_type_check" CHECK (person_type = ANY (ARRAY['student'::text, 'school_staff'::text, 'parent'::text]));
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_role_check" CHECK (role = ANY (ARRAY['student'::text, 'council_member'::text, 'school_admin'::text]));
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_school_staff_position_required_check" CHECK (person_type <> 'school_staff'::text OR char_length(btrim(COALESCE(staff_position, ''::text))) >= 1 AND char_length(btrim(COALESCE(staff_position, ''::text))) <= 100);
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_staff_position_length_check" CHECK (staff_position IS NULL OR char_length(staff_position) <= 100);
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_staff_verification_status_check" CHECK (staff_verification_status = ANY (ARRAY['not_required'::text, 'pending'::text, 'approved'::text, 'rejected'::text]));
ALTER TABLE "public"."school_admin_requests" ADD CONSTRAINT "school_admin_requests_applicant_note_check" CHECK (char_length(applicant_note) >= 5 AND char_length(applicant_note) <= 160);
ALTER TABLE "public"."school_admin_requests" ADD CONSTRAINT "school_admin_requests_review_note_check" CHECK (review_note IS NULL OR char_length(review_note) <= 240);
ALTER TABLE "public"."school_admin_requests" ADD CONSTRAINT "school_admin_requests_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'reviewing'::text, 'approved'::text, 'rejected'::text]));
ALTER TABLE "private"."avatar_image_moderation_queue" ADD CONSTRAINT "avatar_image_moderation_queue_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_reviewed_by_fkey" FOREIGN KEY (reviewed_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "private"."fam_agent_ideas" ADD CONSTRAINT "fam_agent_ideas_school_id_fkey" FOREIGN KEY (school_id) REFERENCES schools(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "private"."fam_agent_inspector_signals" ADD CONSTRAINT "fam_agent_inspector_signals_task_id_fkey" FOREIGN KEY (task_id) REFERENCES private.fam_agent_tasks(id) ON DELETE SET NULL;
ALTER TABLE "private"."fam_agent_school_daily_reports" ADD CONSTRAINT "fam_agent_school_daily_reports_school_id_fkey" FOREIGN KEY (school_id) REFERENCES schools(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "private"."fam_agent_task_events" ADD CONSTRAINT "fam_agent_task_events_task_id_fkey" FOREIGN KEY (task_id) REFERENCES private.fam_agent_tasks(id) ON DELETE CASCADE;
ALTER TABLE "private"."fam_agent_tasks" ADD CONSTRAINT "fam_agent_tasks_idea_id_fkey" FOREIGN KEY (idea_id) REFERENCES private.fam_agent_ideas(id) ON DELETE SET NULL;
ALTER TABLE "private"."idea_image_moderation_queue" ADD CONSTRAINT "idea_image_moderation_queue_idea_id_fkey" FOREIGN KEY (idea_id) REFERENCES ideas(id) ON DELETE CASCADE;
ALTER TABLE "private"."idea_image_moderation_queue" ADD CONSTRAINT "idea_image_moderation_queue_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "private"."listing_image_moderation_queue" ADD CONSTRAINT "listing_image_moderation_queue_listing_id_fkey" FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE;
ALTER TABLE "private"."listing_image_moderation_queue" ADD CONSTRAINT "listing_image_moderation_queue_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_requester_id_fkey" FOREIGN KEY (requester_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_reviewer_id_fkey" FOREIGN KEY (reviewer_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_school_id_fkey" FOREIGN KEY (school_id) REFERENCES schools(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE "public"."account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_target_id_fkey" FOREIGN KEY (target_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_issued_by_fkey" FOREIGN KEY (issued_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_lifted_by_fkey" FOREIGN KEY (lifted_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_school_id_fkey" FOREIGN KEY (school_id) REFERENCES schools(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE "public"."account_suspensions" ADD CONSTRAINT "account_suspensions_target_id_fkey" FOREIGN KEY (target_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."council_admin_audit" ADD CONSTRAINT "council_admin_audit_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."council_admin_audit" ADD CONSTRAINT "council_admin_audit_target_id_fkey" FOREIGN KEY (target_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."event_occupancy" ADD CONSTRAINT "event_occupancy_event_id_fkey" FOREIGN KEY (event_id) REFERENCES listings(id) ON DELETE CASCADE;
ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_event_id_fkey" FOREIGN KEY (event_id) REFERENCES listings(id) ON DELETE CASCADE;
ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_user_id_fkey" FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE;
ALTER TABLE "public"."events" ADD CONSTRAINT "events_organizer_id_fkey" FOREIGN KEY (organizer_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."fam_school_announcements" ADD CONSTRAINT "fam_school_announcements_author_id_fkey" FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."fam_school_announcements" ADD CONSTRAINT "fam_school_announcements_school_id_fkey" FOREIGN KEY (school_id) REFERENCES schools(id);
ALTER TABLE "public"."fam_school_poll_votes" ADD CONSTRAINT "fam_school_poll_votes_poll_id_fkey" FOREIGN KEY (poll_id) REFERENCES fam_school_polls(id) ON DELETE CASCADE;
ALTER TABLE "public"."fam_school_poll_votes" ADD CONSTRAINT "fam_school_poll_votes_voter_id_fkey" FOREIGN KEY (voter_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."fam_school_polls" ADD CONSTRAINT "fam_school_polls_author_id_fkey" FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."fam_school_polls" ADD CONSTRAINT "fam_school_polls_school_id_fkey" FOREIGN KEY (school_id) REFERENCES schools(id);
ALTER TABLE "public"."favorites" ADD CONSTRAINT "favorites_listing_id_fkey" FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE;
ALTER TABLE "public"."favorites" ADD CONSTRAINT "favorites_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."feedbacks" ADD CONSTRAINT "feedbacks_event_id_fkey" FOREIGN KEY (event_id) REFERENCES listings(id) ON DELETE CASCADE;
ALTER TABLE "public"."feedbacks" ADD CONSTRAINT "feedbacks_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."ideas" ADD CONSTRAINT "ideas_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."listings" ADD CONSTRAINT "listings_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."message_limits" ADD CONSTRAINT "message_limits_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."messages" ADD CONSTRAINT "messages_listing_id_fkey" FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE SET NULL;
ALTER TABLE "public"."messages" ADD CONSTRAINT "messages_receiver_id_fkey" FOREIGN KEY (receiver_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."messages" ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY (sender_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."notification_reads" ADD CONSTRAINT "notification_reads_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."profiles" ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."school_accounts" ADD CONSTRAINT "school_accounts_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."school_admin_requests" ADD CONSTRAINT "school_admin_requests_review_started_by_fkey" FOREIGN KEY (review_started_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."school_admin_requests" ADD CONSTRAINT "school_admin_requests_reviewed_by_fkey" FOREIGN KEY (reviewed_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."school_admin_requests" ADD CONSTRAINT "school_admin_requests_school_id_fkey" FOREIGN KEY (school_id) REFERENCES schools(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE "public"."school_admin_requests" ADD CONSTRAINT "school_admin_requests_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
CREATE INDEX avatar_image_moderation_queue_due_idx ON private.avatar_image_moderation_queue USING btree (next_attempt_at, created_at) WHERE (status = ANY (ARRAY['queued'::text, 'retry'::text]));
CREATE INDEX avatar_image_moderation_queue_lease_idx ON private.avatar_image_moderation_queue USING btree (locked_until) WHERE (status = 'processing'::text);
CREATE INDEX avatar_image_moderation_queue_user_id_idx ON private.avatar_image_moderation_queue USING btree (user_id);
ALTER TABLE "private"."avatar_image_moderation_queue" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."content_rate_limits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_agent_daily_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_agent_daily_reports" FORCE ROW LEVEL SECURITY;
CREATE INDEX fam_agent_ideas_review_idx ON private.fam_agent_ideas USING btree (status, created_at DESC);
CREATE INDEX fam_agent_ideas_reviewed_by_idx ON private.fam_agent_ideas USING btree (reviewed_by);
CREATE UNIQUE INDEX fam_agent_ideas_school_daily_rule_uidx ON private.fam_agent_ideas USING btree (school_id, report_date, agent_rule_key) WHERE ((school_id IS NOT NULL) AND (report_date IS NOT NULL) AND (agent_rule_key IS NOT NULL));
CREATE INDEX fam_agent_ideas_school_status_created_idx ON private.fam_agent_ideas USING btree (school_id, status, created_at DESC);
ALTER TABLE "private"."fam_agent_ideas" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_agent_ideas" FORCE ROW LEVEL SECURITY;
CREATE INDEX fam_agent_inspector_signals_signature_idx ON private.fam_agent_inspector_signals USING btree (signature, created_at DESC);
ALTER TABLE "private"."fam_agent_inspector_signals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_agent_inspector_signals" FORCE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_agent_school_daily_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_agent_school_daily_reports" FORCE ROW LEVEL SECURITY;
CREATE INDEX fam_agent_task_events_task_idx ON private.fam_agent_task_events USING btree (task_id, created_at DESC);
ALTER TABLE "private"."fam_agent_task_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_agent_task_events" FORCE ROW LEVEL SECURITY;
CREATE INDEX fam_agent_tasks_idea_id_idx ON private.fam_agent_tasks USING btree (idea_id);
CREATE INDEX fam_agent_tasks_lease_idx ON private.fam_agent_tasks USING btree (lease_expires_at) WHERE (status = ANY (ARRAY['claimed'::text, 'in_progress'::text]));
CREATE UNIQUE INDEX fam_agent_tasks_orchestrator_daily_digest_date_uidx ON private.fam_agent_tasks USING btree (((payload ->> 'report_date'::text))) WHERE ((agent_key = 'orchestrator'::text) AND (task_type = 'daily_report_digest'::text));
CREATE INDEX fam_agent_tasks_queue_idx ON private.fam_agent_tasks USING btree (status, available_at, priority, created_at);
CREATE UNIQUE INDEX fam_agent_tasks_technical_system_health_date_uidx ON private.fam_agent_tasks USING btree (((payload ->> 'check_date'::text))) WHERE ((agent_key = 'technical'::text) AND (task_type = 'system_health_check'::text));
ALTER TABLE "private"."fam_agent_tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_agent_tasks" FORCE ROW LEVEL SECURITY;
CREATE INDEX fam_site_error_counts_hour_idx ON private.fam_site_error_counts USING btree (hour_bucket DESC, event_code, page_area);
ALTER TABLE "private"."fam_site_error_counts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."fam_site_error_counts" FORCE ROW LEVEL SECURITY;
CREATE INDEX idea_image_moderation_queue_due_idx ON private.idea_image_moderation_queue USING btree (next_attempt_at, created_at) WHERE (status = ANY (ARRAY['queued'::text, 'retry'::text]));
CREATE INDEX idea_image_moderation_queue_lease_idx ON private.idea_image_moderation_queue USING btree (locked_until) WHERE (status = 'processing'::text);
CREATE INDEX idea_image_moderation_queue_user_idx ON private.idea_image_moderation_queue USING btree (user_id);
ALTER TABLE "private"."idea_image_moderation_queue" ENABLE ROW LEVEL SECURITY;
CREATE INDEX listing_image_moderation_queue_due_idx ON private.listing_image_moderation_queue USING btree (next_attempt_at, created_at) WHERE (status = ANY (ARRAY['queued'::text, 'retry'::text]));
CREATE INDEX listing_image_moderation_queue_lease_idx ON private.listing_image_moderation_queue USING btree (locked_until) WHERE (status = 'processing'::text);
CREATE INDEX listing_image_moderation_queue_user_id_idx ON private.listing_image_moderation_queue USING btree (user_id);
ALTER TABLE "private"."listing_image_moderation_queue" ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX account_deletion_requests_one_open_per_target_idx ON public.account_deletion_requests USING btree (school_id, target_id) WHERE ((target_id IS NOT NULL) AND (status = ANY (ARRAY['pending'::text, 'processing'::text])));
CREATE INDEX account_deletion_requests_requester_id_idx ON public.account_deletion_requests USING btree (requester_id);
CREATE INDEX account_deletion_requests_reviewer_id_idx ON public.account_deletion_requests USING btree (reviewer_id);
CREATE INDEX account_deletion_requests_school_status_created_idx ON public.account_deletion_requests USING btree (school_id, status, created_at DESC);
CREATE INDEX account_deletion_requests_target_id_idx ON public.account_deletion_requests USING btree (target_id);
ALTER TABLE "public"."account_deletion_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."account_deletion_requests" FORCE ROW LEVEL SECURITY;
CREATE INDEX account_suspensions_issued_by_idx ON public.account_suspensions USING btree (issued_by);
CREATE INDEX account_suspensions_lifted_by_idx ON public.account_suspensions USING btree (lifted_by);
CREATE UNIQUE INDEX account_suspensions_one_active_per_user_idx ON public.account_suspensions USING btree (school_id, target_id) WHERE (status = 'active'::text);
CREATE INDEX account_suspensions_school_active_idx ON public.account_suspensions USING btree (school_id, status, expires_at DESC);
CREATE INDEX account_suspensions_target_id_idx ON public.account_suspensions USING btree (target_id);
ALTER TABLE "public"."account_suspensions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."account_suspensions" FORCE ROW LEVEL SECURITY;
CREATE INDEX council_admin_audit_actor_id_idx ON public.council_admin_audit USING btree (actor_id);
CREATE INDEX council_admin_audit_school_created_idx ON public.council_admin_audit USING btree (school_id, created_at DESC);
CREATE INDEX council_admin_audit_target_id_idx ON public.council_admin_audit USING btree (target_id);
ALTER TABLE "public"."council_admin_audit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."council_admin_audit" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."event_occupancy" ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX event_registrations_event_user_unique ON public.event_registrations USING btree (event_id, user_id) WHERE ((event_id IS NOT NULL) AND (user_id IS NOT NULL));
CREATE INDEX event_registrations_user_id_idx ON public.event_registrations USING btree (user_id);
ALTER TABLE "public"."event_registrations" ENABLE ROW LEVEL SECURITY;
CREATE INDEX events_organizer_id_idx ON public.events USING btree (organizer_id);
CREATE INDEX events_school_id_idx ON public.events USING btree (school_id);
CREATE INDEX events_status_idx ON public.events USING btree (status);
ALTER TABLE "public"."events" ENABLE ROW LEVEL SECURITY;
CREATE INDEX fam_safety_incidents_pair_created_idx ON public.fam_safety_incidents USING btree (pair_fingerprint, created_at DESC);
CREATE INDEX fam_safety_incidents_school_actor_created_idx ON public.fam_safety_incidents USING btree (school_id, actor_id, created_at DESC);
CREATE INDEX fam_safety_incidents_school_created_idx ON public.fam_safety_incidents USING btree (school_id, created_at DESC);
CREATE INDEX fam_safety_incidents_school_target_created_idx ON public.fam_safety_incidents USING btree (school_id, target_id, created_at DESC);
ALTER TABLE "public"."fam_safety_incidents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."fam_safety_incidents" FORCE ROW LEVEL SECURITY;
CREATE INDEX fam_school_announcements_author_id_idx ON public.fam_school_announcements USING btree (author_id);
CREATE INDEX fam_school_announcements_feed_idx ON public.fam_school_announcements USING btree (school_id, published_at DESC);
ALTER TABLE "public"."fam_school_announcements" ENABLE ROW LEVEL SECURITY;
CREATE INDEX fam_school_poll_votes_poll_idx ON public.fam_school_poll_votes USING btree (poll_id, choice_index);
CREATE INDEX fam_school_poll_votes_voter_id_idx ON public.fam_school_poll_votes USING btree (voter_id);
ALTER TABLE "public"."fam_school_poll_votes" ENABLE ROW LEVEL SECURITY;
CREATE INDEX fam_school_polls_author_id_idx ON public.fam_school_polls USING btree (author_id);
CREATE INDEX fam_school_polls_feed_idx ON public.fam_school_polls USING btree (school_id, created_at DESC);
ALTER TABLE "public"."fam_school_polls" ENABLE ROW LEVEL SECURITY;
CREATE INDEX favorites_listing_id_idx ON public.favorites USING btree (listing_id);
CREATE UNIQUE INDEX favorites_user_listing_unique ON public.favorites USING btree (user_id, listing_id) WHERE ((user_id IS NOT NULL) AND (listing_id IS NOT NULL));
ALTER TABLE "public"."favorites" ENABLE ROW LEVEL SECURITY;
CREATE INDEX feedbacks_user_id_idx ON public.feedbacks USING btree (user_id);
ALTER TABLE "public"."feedbacks" ENABLE ROW LEVEL SECURITY;
CREATE INDEX ideas_user_id_idx ON public.ideas USING btree (user_id);
ALTER TABLE "public"."ideas" ENABLE ROW LEVEL SECURITY;
CREATE INDEX listings_category_idx ON public.listings USING btree (category);
CREATE INDEX listings_city_idx ON public.listings USING btree (city);
CREATE INDEX listings_created_at_idx ON public.listings USING btree (created_at DESC);
CREATE INDEX listings_school_id_idx ON public.listings USING btree (school_id);
CREATE INDEX listings_user_id_idx ON public.listings USING btree (user_id);
ALTER TABLE "public"."listings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."message_limits" ENABLE ROW LEVEL SECURITY;
CREATE INDEX messages_listing_id_idx ON public.messages USING btree (listing_id);
CREATE INDEX messages_pair_idx ON public.messages USING btree (sender_id, receiver_id, created_at DESC);
CREATE INDEX messages_receiver_id_idx ON public.messages USING btree (receiver_id);
ALTER TABLE "public"."messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notification_reads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."school_accounts" ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX school_admin_requests_one_active_per_user_idx ON public.school_admin_requests USING btree (user_id) WHERE (status = ANY (ARRAY['pending'::text, 'reviewing'::text]));
CREATE INDEX school_admin_requests_review_started_by_idx ON public.school_admin_requests USING btree (review_started_by);
CREATE INDEX school_admin_requests_reviewed_by_idx ON public.school_admin_requests USING btree (reviewed_by);
CREATE INDEX school_admin_requests_school_status_created_idx ON public.school_admin_requests USING btree (school_id, status, created_at DESC);
CREATE INDEX school_admin_requests_user_created_idx ON public.school_admin_requests USING btree (user_id, created_at DESC);
ALTER TABLE "public"."school_admin_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."school_admin_requests" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."schools" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Deny client access to content rate limits" ON "private"."content_rate_limits" FOR ALL TO PUBLIC USING (false) WITH CHECK (false);
CREATE POLICY "deny_client_access_to_fam_agent_daily_reports" ON "private"."fam_agent_daily_reports" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "deny_client_access_to_fam_agent_ideas" ON "private"."fam_agent_ideas" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "deny_client_access_to_fam_agent_school_daily_reports" ON "private"."fam_agent_school_daily_reports" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "deny_client_access_to_fam_agent_task_events" ON "private"."fam_agent_task_events" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "deny_client_access_to_fam_agent_tasks" ON "private"."fam_agent_tasks" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Deny client access to FAM site error counters" ON "private"."fam_site_error_counts" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Deny client access to listing image moderation queue" ON "private"."listing_image_moderation_queue" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Deny client access to account deletion requests" ON "public"."account_deletion_requests" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Deny client access to account suspensions" ON "public"."account_suspensions" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Deny client access to council admin audit" ON "public"."council_admin_audit" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Read occupancy for active events" ON "public"."event_occupancy" FOR SELECT TO "anon", "authenticated" USING ((EXISTS ( SELECT 1
   FROM listings l
  WHERE ((l.id = event_occupancy.event_id) AND (l.is_event IS TRUE) AND (l.status = 'active'::text)))));
CREATE POLICY "Event owners update registrations" ON "public"."event_registrations" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM listings l
  WHERE ((l.id = event_registrations.event_id) AND (l.user_id = ( SELECT auth.uid() AS uid)) AND (l.is_event = true))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM listings l
  WHERE ((l.id = event_registrations.event_id) AND (l.user_id = ( SELECT auth.uid() AS uid)) AND (l.is_event = true)))));
CREATE POLICY "Users can cancel own active event registrations" ON "public"."event_registrations" FOR DELETE TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) AND (status = ANY (ARRAY['pending'::text, 'confirmed'::text]))));
CREATE POLICY "Users create own registrations" ON "public"."event_registrations" FOR INSERT TO "authenticated" WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM listings l
  WHERE ((l.id = event_registrations.event_id) AND (l.is_event = true) AND (l.status = 'active'::text) AND (l.user_id <> ( SELECT auth.uid() AS uid)) AND (((l.event_type = 'request'::text) AND (event_registrations.status = 'pending'::text)) OR ((COALESCE(l.event_type, 'open'::text) = ANY (ARRAY['open'::text, 'limited'::text])) AND (event_registrations.status = 'confirmed'::text))))))));
CREATE POLICY "Users read own registrations or event owners read" ON "public"."event_registrations" FOR SELECT TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM listings l
  WHERE ((l.id = event_registrations.event_id) AND (l.user_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY "Deny client access to internal events" ON "public"."events" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Deny client access to FAM safety incidents" ON "public"."fam_safety_incidents" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Users manage only their own favorites" ON "public"."favorites" FOR ALL TO "authenticated" USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "Authenticated users submit own feedback" ON "public"."feedbacks" FOR INSERT TO "authenticated" WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "Public can read feedback without author identity" ON "public"."feedbacks" FOR SELECT TO "anon", "authenticated" USING (true);
CREATE POLICY "Authors and same-school admins read ideas; council reads approv" ON "public"."ideas" FOR SELECT TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.school_id = ideas.school_id) AND ((p.role = 'school_admin'::text) OR ((p.role = 'council_member'::text) AND (ideas.ai_status = 'approved'::text))))))));
CREATE POLICY "Same-school admins and council update approved ideas" ON "public"."ideas" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.school_id = ideas.school_id) AND ((p.role = 'school_admin'::text) OR ((p.role = 'council_member'::text) AND (ideas.ai_status = 'approved'::text))))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.school_id = ideas.school_id) AND ((p.role = 'school_admin'::text) OR ((p.role = 'council_member'::text) AND (ideas.ai_status = 'approved'::text)))))));
CREATE POLICY "Users or same-school admins delete ideas" ON "public"."ideas" FOR DELETE TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.role = 'school_admin'::text) AND (p.school_id = ideas.school_id))))));
CREATE POLICY "Ordinary users delete only their own listings" ON "public"."listings" FOR DELETE TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.role = 'student'::text))))));
CREATE POLICY "Read active listings or own listings" ON "public"."listings" FOR SELECT TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) OR ((status = 'active'::text) AND (school_id IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM profiles viewer
  WHERE ((viewer.id = ( SELECT auth.uid() AS uid)) AND (viewer.school_id = listings.school_id)))))));
CREATE POLICY "Users update own listings" ON "public"."listings" FOR UPDATE TO "authenticated" USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "Deny client access to message counters" ON "public"."message_limits" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Conversation participants read messages" ON "public"."messages" FOR SELECT TO "authenticated" USING (((sender_id = ( SELECT auth.uid() AS uid)) OR (receiver_id = ( SELECT auth.uid() AS uid))));
CREATE POLICY "Recipients mark messages read" ON "public"."messages" FOR UPDATE TO "authenticated" USING ((receiver_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((receiver_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "Users can insert their own FAM notification states" ON "public"."notification_reads" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "Users can read their own FAM notification states" ON "public"."notification_reads" FOR SELECT TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "Users can update their own FAM notification states" ON "public"."notification_reads" FOR UPDATE TO "authenticated" USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));
CREATE POLICY "Users can read own profile" ON "public"."profiles" FOR SELECT TO "authenticated" USING ((id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "Users can update own avatar" ON "public"."profiles" FOR UPDATE TO "authenticated" USING ((id = ( SELECT auth.uid() AS uid))) WITH CHECK ((id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "Deny client access to school accounts" ON "public"."school_accounts" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "Deny all client access to school admin requests" ON "public"."school_admin_requests" FOR ALL TO "anon", "authenticated" USING (false) WITH CHECK (false);
CREATE POLICY "public read schools" ON "public"."schools" FOR SELECT TO PUBLIC USING (true);
CREATE OR REPLACE FUNCTION private.can_send_message()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
declare
  current_count integer;
  current_user_id uuid := auth.uid();
begin
  if current_user_id is null then
    return false;
  end if;

  insert into public.message_limits (user_id, last_sent_at, count_last_minute)
  values (current_user_id, now(), 1)
  on conflict (user_id) do update
  set count_last_minute = case
        when public.message_limits.last_sent_at > now() - interval '1 minute'
          then public.message_limits.count_last_minute + 1
        else 1
      end,
      last_sent_at = now()
  returning count_last_minute into current_count;

  return current_count <= 8;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.enqueue_fam_agent_coder_task()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_event record;
  v_task_key text;
  v_task_id uuid;
begin
  select c.event_code,c.page_area,sum(c.event_count)::integer as occurrences
  into v_event
  from private.fam_site_error_counts as c
  where c.hour_bucket >= pg_catalog.now() - interval '24 hours'
    and c.event_code in ('js_runtime','unhandled_rejection','listings_load_failed')
  group by c.event_code,c.page_area
  having sum(c.event_count) >= 3
  order by sum(c.event_count) desc,c.event_code,c.page_area
  limit 1;

  if not found then
    return jsonb_build_object('ok',true,'task_created',false,'reason','no_threshold_event');
  end if;

  v_task_key := case
    when v_event.event_code in ('js_runtime','unhandled_rejection') then 'audit_frontend_runtime'
    when v_event.event_code = 'listings_load_failed' then 'audit_client_resilience'
    else 'audit_accessibility'
  end;

  if exists (
    select 1 from private.fam_agent_tasks as t
    where t.agent_key='technical'
      and t.task_type='coder_patch_request'
      and t.status in ('queued','claimed','in_progress')
  ) then
    return jsonb_build_object('ok',true,'task_created',false,'reason','coder_task_already_active');
  end if;

  insert into private.fam_agent_tasks(
    agent_key,task_type,title,description,priority,status,source,
    approval_required,payload,max_attempts
  ) values (
    'technical',
    'coder_patch_request',
    'Безопасный анализ технического события FAM',
    'Провести только локальный анализ публичного клиентского кода по заранее разрешённой теме. Не читать пользовательские данные и не менять production.',
    'normal',
    'queued',
    'scheduled_audit',
    false,
    pg_catalog.jsonb_build_object(
      'task_key',v_task_key,
      'event_code',v_event.event_code,
      'page_area',v_event.page_area,
      'occurrences',least(greatest(v_event.occurrences,0),1000)
    ),
    2
  ) returning id into v_task_id;

  return jsonb_build_object('ok',true,'task_created',true,'task_id',v_task_id);
end;
$function$
;
CREATE OR REPLACE FUNCTION private.enqueue_fam_agent_site_error_digest()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_task_id uuid;
begin
  delete from private.fam_site_error_counts
  where hour_bucket < pg_catalog.now() - interval '30 days';

  if exists (
    select 1 from private.fam_agent_tasks as t
    where t.agent_key='technical'
      and t.task_type='site_error_digest'
      and t.status in ('queued','claimed','in_progress')
  ) then
    return jsonb_build_object('ok',true,'task_created',false);
  end if;

  insert into private.fam_agent_tasks (
    agent_key,task_type,title,description,priority,status,source,
    approval_required,payload,max_attempts
  ) values (
    'technical',
    'site_error_digest',
    'Проверка ошибок сайта FAM',
    'Проверить только агрегированные коды клиентских ошибок за последние 24 часа. Не читать содержимое сайта, личные данные, объявления, сообщения или данные аккаунтов; не выполнять изменения.',
    'normal',
    'queued',
    'scheduled_audit',
    false,
    '{}'::jsonb,
    3
  ) returning id into v_task_id;

  return jsonb_build_object('ok',true,'task_created',true,'task_id',v_task_id);
end;
$function$
;
CREATE OR REPLACE FUNCTION private.enqueue_fam_agent_system_health_check()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_check_date date := (pg_catalog.now() at time zone 'UTC')::date;
  v_inserted integer := 0;
begin
  insert into private.fam_agent_tasks (
    agent_key,
    task_type,
    title,
    description,
    priority,
    status,
    source,
    approval_required,
    payload,
    max_attempts
  )
  values (
    'technical',
    'system_health_check',
    'Ежедневная техническая проверка FAM',
    'Проверить только служебное состояние расширений базы, расписаний, RPC-разрешений и агрегированную очередь. Не читать пользовательские данные и не вносить изменения.',
    'normal',
    'queued',
    'scheduled_audit',
    false,
    pg_catalog.jsonb_build_object('check_date', pg_catalog.to_char(v_check_date, 'YYYY-MM-DD')),
    3
  )
  on conflict do nothing;

  get diagnostics v_inserted = row_count;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'check_date', v_check_date,
    'task_created', (v_inserted = 1)
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION private.fam_guard_message_school()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sender_school text;
  recipient_school text;
begin
  select p.school_id into sender_school
  from public.profiles p where p.id = new.sender_id;
  select p.school_id into recipient_school
  from public.profiles p where p.id = new.receiver_id;

  if sender_school is null or recipient_school is null
     or sender_school is distinct from recipient_school
     or new.sender_id = new.receiver_id then
    raise exception 'message_school_mismatch' using errcode = '23514';
  end if;

  if new.listing_id is not null and not exists (
    select 1 from public.listings l
    where l.id = new.listing_id
      and l.school_id = sender_school
      and l.user_id in (new.sender_id, new.receiver_id)
  ) then
    raise exception 'message_listing_mismatch' using errcode = '23514';
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.guard_last_school_admin()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_school_id text;
  v_leaving_admin boolean := false;
  v_other_admins integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_leaving_admin := OLD.role = 'school_admin';
    v_school_id := OLD.school_id;
  ELSE
    v_leaving_admin := OLD.role = 'school_admin'
      AND (NEW.role <> 'school_admin' OR NEW.school_id IS DISTINCT FROM OLD.school_id);
    v_school_id := OLD.school_id;
  END IF;

  IF NOT v_leaving_admin THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  IF v_school_id IS NULL THEN
    RAISE EXCEPTION 'Нельзя удалить или снять полномочия с последнего администратора школы'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_school_id)::bigint);

  SELECT count(*) INTO v_other_admins
  FROM public.profiles p
  WHERE p.school_id = v_school_id
    AND p.role = 'school_admin'
    AND p.id <> OLD.id;

  IF v_other_admins = 0 THEN
    RAISE EXCEPTION 'Нельзя удалить или снять полномочия с последнего администратора школы'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$function$
;
CREATE OR REPLACE FUNCTION private.is_current_user_suspended()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.account_suspensions s
    WHERE s.target_id = auth.uid()
      AND s.status = 'active'
      AND s.expires_at > now()
  );
$function$
;
CREATE OR REPLACE FUNCTION private.refresh_and_enqueue_fam_agent_daily_digest()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_report_date date := (pg_catalog.now() at time zone 'UTC')::date;
  v_inserted integer := 0;
begin
  perform private.refresh_fam_agent_daily_report();

  insert into private.fam_agent_tasks (
    agent_key,
    task_type,
    title,
    description,
    priority,
    status,
    source,
    approval_required,
    payload,
    max_attempts
  )
  values (
    'orchestrator',
    'daily_report_digest',
    'Ежедневная операционная сводка FAM',
    'Обработать агрегированные рабочие показатели за дату из payload. Не читать и не передавать личные данные, сообщения или содержимое объявлений.',
    'normal',
    'queued',
    'scheduled_audit',
    false,
    pg_catalog.jsonb_build_object('report_date', pg_catalog.to_char(v_report_date, 'YYYY-MM-DD')),
    3
  )
  on conflict do nothing;

  get diagnostics v_inserted = row_count;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'report_date', v_report_date,
    'task_created', (v_inserted = 1)
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION private.refresh_fam_agent_daily_report()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_report_date date := (pg_catalog.now() at time zone 'UTC')::date;
  v_generated_at timestamptz := pg_catalog.now();
  v_metrics jsonb;
  v_summary text;
begin
  select pg_catalog.jsonb_build_object(
    'listings', pg_catalog.jsonb_build_object(
      'active', (select count(*)::integer from public.listings where status = 'active'),
      'new_24h', (select count(*)::integer from public.listings where created_at >= pg_catalog.now() - interval '24 hours')
    ),
    'safety', pg_catalog.jsonb_build_object(
      'unreviewed', (select count(*)::integer from public.fam_safety_incidents where reviewed_at is null),
      'high_unreviewed', (select count(*)::integer from public.fam_safety_incidents where reviewed_at is null and severity = 'high')
    ),
    'account_requests', pg_catalog.jsonb_build_object(
      'deletion_pending', (select count(*)::integer from public.account_deletion_requests where status in ('pending', 'processing')),
      'active_suspensions', (select count(*)::integer from public.account_suspensions where status = 'active')
    ),
    'ideas', pg_catalog.jsonb_build_object(
      'pending', (select count(*)::integer from private.fam_agent_ideas where status = 'pending'),
      'approved', (select count(*)::integer from private.fam_agent_ideas where status = 'approved'),
      'rejected', (select count(*)::integer from private.fam_agent_ideas where status = 'rejected')
    ),
    'tasks', pg_catalog.jsonb_build_object(
      'queued', (select count(*)::integer from private.fam_agent_tasks where status = 'queued'),
      'completed_24h', (select count(*)::integer from private.fam_agent_tasks where status = 'completed' and finished_at >= pg_catalog.now() - interval '24 hours'),
      'blocked_24h', (select count(*)::integer from private.fam_agent_tasks where status = 'blocked' and updated_at >= pg_catalog.now() - interval '24 hours'),
      'failed_24h', (select count(*)::integer from private.fam_agent_tasks where status = 'failed' and updated_at >= pg_catalog.now() - interval '24 hours')
    )
  ) into v_metrics;

  v_summary := pg_catalog.format(
    'FAM — сводка за %s: активных объявлений %s, новых за сутки %s; непроверенных сигналов безопасности %s, из них высокого уровня %s; запросов на удаление %s; идей ждут решения %s; задач в очереди %s; задач выполнено за сутки %s.',
    pg_catalog.to_char(v_report_date, 'DD.MM.YYYY'),
    v_metrics #>> '{listings,active}',
    v_metrics #>> '{listings,new_24h}',
    v_metrics #>> '{safety,unreviewed}',
    v_metrics #>> '{safety,high_unreviewed}',
    v_metrics #>> '{account_requests,deletion_pending}',
    v_metrics #>> '{ideas,pending}',
    v_metrics #>> '{tasks,queued}',
    v_metrics #>> '{tasks,completed_24h}'
  );

  insert into private.fam_agent_daily_reports (report_date, generated_at, summary, metrics)
  values (v_report_date, v_generated_at, v_summary, v_metrics)
  on conflict (report_date) do update
    set generated_at = excluded.generated_at,
        summary = excluded.summary,
        metrics = excluded.metrics;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'report_date', v_report_date,
    'generated_at', v_generated_at,
    'summary', v_summary,
    'metrics', v_metrics
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION private.refresh_fam_agent_school_daily_reports()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_school record;
  v_school_id text;
  v_report_date date := (pg_catalog.now() at time zone 'UTC')::date;
  v_generated_at timestamptz;
  v_metrics jsonb;
  v_summary text;
  v_count integer := 0;
begin
  for v_school in
    select s.id
    from public.schools as s
    order by s.id
  loop
    v_school_id := v_school.id;
    v_generated_at := pg_catalog.now();

    select pg_catalog.jsonb_build_object(
      'listings', pg_catalog.jsonb_build_object(
        'active', (
          select pg_catalog.count(*)::integer
          from public.listings as l
          left join public.profiles as p on p.id = l.user_id
          where coalesce(l.school_id, p.school_id) = v_school_id
            and l.status = 'active'
        ),
        'new_24h', (
          select pg_catalog.count(*)::integer
          from public.listings as l
          left join public.profiles as p on p.id = l.user_id
          where coalesce(l.school_id, p.school_id) = v_school_id
            and l.created_at >= pg_catalog.now() - interval '24 hours'
        )
      ),
      'safety', pg_catalog.jsonb_build_object(
        'unreviewed', (
          select pg_catalog.count(*)::integer
          from public.fam_safety_incidents as i
          where i.school_id = v_school_id and i.reviewed_at is null
        ),
        'high_unreviewed', (
          select pg_catalog.count(*)::integer
          from public.fam_safety_incidents as i
          where i.school_id = v_school_id
            and i.reviewed_at is null
            and i.severity = 'high'
        )
      ),
      'account_requests', pg_catalog.jsonb_build_object(
        'deletion_pending', (
          select pg_catalog.count(*)::integer
          from public.account_deletion_requests as r
          where r.school_id = v_school_id
            and r.status in ('pending', 'processing')
        ),
        'active_suspensions', (
          select pg_catalog.count(*)::integer
          from public.account_suspensions as s
          where s.school_id = v_school_id
            and s.status = 'active'
            and s.expires_at > pg_catalog.now()
        )
      ),
      'ideas', pg_catalog.jsonb_build_object(
        'awaiting_council', (
          select pg_catalog.count(*)::integer
          from public.ideas as i
          where i.school_id = v_school_id and i.admin_status = 'new'
        )
      ),
      'agent_proposals', pg_catalog.jsonb_build_object(
        'pending', (
          select pg_catalog.count(*)::integer
          from private.fam_agent_ideas as i
          where i.school_id = v_school_id and i.status = 'pending'
        )
      )
    ) into v_metrics;

    v_summary := pg_catalog.format(
      'FAM — сводка за %s: активных объявлений %s, новых за сутки %s; непроверенных сигналов безопасности %s, из них высокого уровня %s; запросов на удаление %s; идей ожидают Совет %s; предложений ИИ ждут решения %s; активных временных ограничений %s.',
      pg_catalog.to_char(v_report_date, 'DD.MM.YYYY'),
      v_metrics #>> '{listings,active}',
      v_metrics #>> '{listings,new_24h}',
      v_metrics #>> '{safety,unreviewed}',
      v_metrics #>> '{safety,high_unreviewed}',
      v_metrics #>> '{account_requests,deletion_pending}',
      v_metrics #>> '{ideas,awaiting_council}',
      v_metrics #>> '{agent_proposals,pending}',
      v_metrics #>> '{account_requests,active_suspensions}'
    );

    insert into private.fam_agent_school_daily_reports (
      school_id, report_date, generated_at, summary, metrics
    )
    values (
      v_school_id, v_report_date, v_generated_at, v_summary, v_metrics
    )
    on conflict (school_id, report_date) do update
      set generated_at = excluded.generated_at,
          summary = excluded.summary,
          metrics = excluded.metrics;

    -- Rule-based analyst agents create evidence-backed suggestions at zero LLM/API cost.
    -- They use only aggregate school metrics; no message text, emails, or participant identifiers.
    insert into private.fam_agent_ideas (
      school_id, report_date, agent_rule_key, title, summary, benefit,
      complexity, risk, evidence_kind, evidence_summary, status, proposed_by
    )
    select
      v_school_id,
      v_report_date,
      'safety_review',
      'Проверить сигналы безопасности',
      pg_catalog.format(
        'Есть %s непроверенных обезличенных сигналов безопасности, из них %s высокого уровня. Просмотрите категории в отчёте и при серьёзных случаях подключите ответственного взрослого. Сигнал ИИ не доказывает нарушение.',
        v_metrics #>> '{safety,unreviewed}',
        v_metrics #>> '{safety,high_unreviewed}'
      ),
      'Помогает вовремя заметить повторные сигналы и передать серьёзные ситуации ответственному взрослому.',
      'small',
      'low',
      'observed',
      pg_catalog.format(
        'Агрегированная сводка школы: непроверенных сигналов %s, высокого уровня %s.',
        v_metrics #>> '{safety,unreviewed}',
        v_metrics #>> '{safety,high_unreviewed}'
      ),
      'pending',
      'fam_safety_analyst'
    where (v_metrics #>> '{safety,unreviewed}')::integer > 0
    on conflict do nothing;

    insert into private.fam_agent_ideas (
      school_id, report_date, agent_rule_key, title, summary, benefit,
      complexity, risk, evidence_kind, evidence_summary, status, proposed_by
    )
    select
      v_school_id,
      v_report_date,
      'council_ideas_review',
      'Разобрать идеи учеников',
      pg_catalog.format(
        'В почте идей ожидают рассмотрения %s предложений. Просмотрите их в панели Ученического совета и отметьте дальнейший статус.',
        v_metrics #>> '{ideas,awaiting_council}'
      ),
      'Обратная связь не теряется, а участники видят, что их предложения рассматриваются.',
      'small',
      'low',
      'observed',
      pg_catalog.format(
        'В очереди Совета находится %s новых идей.',
        v_metrics #>> '{ideas,awaiting_council}'
      ),
      'pending',
      'fam_council_analyst'
    where (v_metrics #>> '{ideas,awaiting_council}')::integer > 0
    on conflict do nothing;

    insert into private.fam_agent_ideas (
      school_id, report_date, agent_rule_key, title, summary, benefit,
      complexity, risk, evidence_kind, evidence_summary, status, proposed_by
    )
    select
      v_school_id,
      v_report_date,
      'deletion_requests_review',
      'Проверить обращения участников',
      pg_catalog.format(
        'Есть %s открытых запросов на рассмотрение аккаунтов. Проверьте их по школьной процедуре; сам запрос не означает, что нарушение подтверждено.',
        v_metrics #>> '{account_requests,deletion_pending}'
      ),
      'Помогает не оставлять обращения без ответа и сохраняет решение за администратором.',
      'small',
      'low',
      'observed',
      pg_catalog.format(
        'Открытых обращений на рассмотрение: %s.',
        v_metrics #>> '{account_requests,deletion_pending}'
      ),
      'pending',
      'fam_operations_analyst'
    where (v_metrics #>> '{account_requests,deletion_pending}')::integer > 0
    on conflict do nothing;

    insert into private.fam_agent_ideas (
      school_id, report_date, agent_rule_key, title, summary, benefit,
      complexity, risk, evidence_kind, evidence_summary, status, proposed_by
    )
    select
      v_school_id,
      v_report_date,
      'board_empty',
      'Проверить наполнение доски FAM',
      'Сейчас в школе нет активных объявлений. Проверьте, правильно ли настроены категории и правила публикации, и расскажите ученикам о возможностях доски без давления на них.',
      'Помогает понять, удобно ли ученикам пользоваться доской и знают ли они о ней.',
      'medium',
      'low',
      'observed',
      'В агрегированной сводке школы число активных объявлений равно нулю.',
      'pending',
      'fam_growth_analyst'
    where (v_metrics #>> '{listings,active}')::integer = 0
    on conflict do nothing;

    -- Refresh the pending-proposal metric after this run's analyst agents finish.
    v_metrics := pg_catalog.jsonb_set(
      v_metrics,
      '{agent_proposals,pending}',
      pg_catalog.to_jsonb((
        select pg_catalog.count(*)::integer
        from private.fam_agent_ideas as i
        where i.school_id = v_school_id and i.status = 'pending'
      )),
      true
    );

    v_summary := pg_catalog.format(
      'FAM — сводка за %s: активных объявлений %s, новых за сутки %s; непроверенных сигналов безопасности %s, из них высокого уровня %s; запросов на удаление %s; идей ожидают Совет %s; предложений ИИ ждут решения %s; активных временных ограничений %s.',
      pg_catalog.to_char(v_report_date, 'DD.MM.YYYY'),
      v_metrics #>> '{listings,active}',
      v_metrics #>> '{listings,new_24h}',
      v_metrics #>> '{safety,unreviewed}',
      v_metrics #>> '{safety,high_unreviewed}',
      v_metrics #>> '{account_requests,deletion_pending}',
      v_metrics #>> '{ideas,awaiting_council}',
      v_metrics #>> '{agent_proposals,pending}',
      v_metrics #>> '{account_requests,active_suspensions}'
    );

    update private.fam_agent_school_daily_reports
    set summary = v_summary, metrics = v_metrics, generated_at = pg_catalog.now()
    where school_id = v_school_id and report_date = v_report_date;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.reject_writes_from_suspended_accounts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_user_id uuid;
  v_until timestamptz;
  v_reason text;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  SELECT s.expires_at, s.reason
    INTO v_until, v_reason
  FROM public.account_suspensions s
  WHERE s.target_id = v_user_id
    AND s.status = 'active'
    AND s.expires_at > now()
  ORDER BY s.created_at DESC
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Действия аккаунта временно ограничены до %. Причина: %',
      to_char(v_until AT TIME ZONE 'UTC', 'DD.MM.YYYY HH24:MI UTC'),
      left(v_reason, 240)
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$function$
;
CREATE OR REPLACE FUNCTION private.release_event_seat()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
begin
  if tg_op = 'DELETE' then
    if old.status in ('pending', 'confirmed') then
      update public.event_occupancy
        set taken = greatest(taken - 1, 0)
      where event_id = old.event_id;
    end if;
    return old;
  end if;

  if old.status in ('pending', 'confirmed')
     and new.status not in ('pending', 'confirmed') then
    update public.event_occupancy
      set taken = greatest(taken - 1, 0)
    where event_id = old.event_id;
  end if;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.reserve_event_seat()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
DECLARE
  v_is_event boolean;
  v_listing_status text;
  v_event_type text;
  v_max_seats integer;
  v_limit integer;
  v_taken integer;
  v_old_reserved boolean := false;
  v_new_reserved boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF new.event_id IS DISTINCT FROM old.event_id
       OR new.user_id IS DISTINCT FROM old.user_id THEN
      RAISE EXCEPTION 'Registration identity cannot be changed';
    END IF;

    IF old.status <> 'pending'
       OR new.status NOT IN ('pending', 'confirmed', 'rejected') THEN
      IF new.status IS DISTINCT FROM old.status THEN
        RAISE EXCEPTION 'Only pending registrations can be processed';
      END IF;
    END IF;

    v_old_reserved := old.status IN ('pending', 'confirmed');
  END IF;

  IF new.status NOT IN ('pending', 'confirmed') THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'New registrations must reserve a seat';
    END IF;
  END IF;

  v_new_reserved := new.status IN ('pending', 'confirmed');

  SELECT l.is_event, l.status, l.event_type, COALESCE(l.max_seats, 0)
    INTO v_is_event, v_listing_status, v_event_type, v_max_seats
  FROM public.listings l
  WHERE l.id = new.event_id
  FOR UPDATE;

  IF NOT FOUND OR v_is_event IS NOT TRUE OR v_listing_status <> 'active' THEN
    RAISE EXCEPTION 'Event is not available for registration';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_event_type = 'request' AND new.status <> 'pending' THEN
      RAISE EXCEPTION 'This event requires organizer approval';
    END IF;
    IF COALESCE(v_event_type, 'open') IN ('open', 'limited') AND new.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Invalid registration status for this event';
    END IF;
  END IF;

  -- Zero means unlimited, matching the existing FAM interface.
  v_limit := CASE WHEN v_event_type = 'limited' THEN v_max_seats ELSE 0 END;

  IF v_new_reserved AND NOT v_old_reserved THEN
    INSERT INTO public.event_occupancy (event_id, taken)
    VALUES (new.event_id, 1)
    ON CONFLICT (event_id) DO UPDATE
      SET taken = public.event_occupancy.taken + 1
      WHERE v_limit <= 0 OR public.event_occupancy.taken < v_limit
    RETURNING taken INTO v_taken;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NO_SEATS_AVAILABLE';
    END IF;
  END IF;

  RETURN new;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.advance_fam_agent_coder_task(p_task_id uuid, p_worker_id text, p_stage text, p_pr_number integer DEFAULT NULL::integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_expected text;
  v_summary text;
  v_event text := 'progress';
  v_status text := 'in_progress';
  v_updated uuid;
begin
  if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then
    raise exception 'invalid coder worker';
  end if;
  case p_stage
    when 'model_generated' then
      v_expected := 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.';
      v_summary := 'Модель подготовила предложение; независимая QA ещё не подтверждена.';
    when 'qa_passed' then
      v_expected := 'Модель подготовила предложение; независимая QA ещё не подтверждена.';
      v_summary := 'Независимая QA прошла; PR ещё не создан.';
    when 'pr_created' then
      v_expected := 'Независимая QA прошла; PR ещё не создан.';
      v_summary := 'PR создан после независимой QA; ожидает решения владельца.';
    when 'qa_failed' then
      v_expected := 'Независимая QA прошла; PR ещё не создан.';
      v_summary := 'Независимая QA не прошла; изменение не считается выполненным.';
      v_status := 'blocked';
      v_event := 'blocked';
    when 'model_no_patch' then
      v_expected := 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.';
      v_summary := 'Локальная модель не предложила подтверждённое исправление.';
      v_status := 'completed';
      v_event := 'completed';
    when 'model_failed' then
      v_expected := 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.';
      v_summary := 'Локальный анализатор завершился с ошибкой.';
      v_status := 'failed';
      v_event := 'failed';
    when 'model_blocked' then
      v_expected := 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.';
      v_summary := 'Задание остановлено защитными ограничениями.';
      v_status := 'blocked';
      v_event := 'blocked';
    else
      raise exception 'invalid coder lifecycle stage';
  end case;
  if p_stage = 'pr_created' and
      (p_pr_number is null or p_pr_number < 1 or p_pr_number > 99999999) then
    raise exception 'invalid pull request number';
  end if;

  update private.fam_agent_tasks as t
  set status = v_status,
      result_summary = v_summary,
      finished_at = case when v_status = 'completed' then pg_catalog.now() else null end,
      lease_expires_at = case
        when v_status in ('completed','failed','blocked') or p_stage = 'pr_created' then null
        when p_stage in ('model_generated','qa_passed') then
          pg_catalog.now() + pg_catalog.make_interval(secs => 7200)
        else t.lease_expires_at
      end,
      updated_at = pg_catalog.now()
  where t.id = p_task_id and t.agent_key = 'technical'
    and t.task_type = 'coder_patch_request' and t.approval_required = false
    and t.source in ('system','scheduled_audit') and t.claimed_by = p_worker_id
    and t.status = 'in_progress' and t.result_summary = v_expected
    and t.lease_expires_at > pg_catalog.now()
  returning t.id into v_updated;
  if v_updated is null then return false; end if;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values (v_updated,v_event,p_worker_id,v_summary,
    case when p_pr_number is null then pg_catalog.jsonb_build_object('stage',p_stage)
      else pg_catalog.jsonb_build_object('stage',p_stage,'pr_number',p_pr_number) end);
  if v_status in ('completed','failed','blocked') or p_stage = 'pr_created' then
    update private.fam_agent_tasks set claimed_by = null, claimed_at = null
    where id = v_updated;
  end if;
  return true;
end;
$function$
;
REVOKE ALL ON FUNCTION public.advance_fam_agent_coder_task(uuid,text,text,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_fam_agent_coder_task(uuid,text,text,integer)
  TO service_role;
CREATE OR REPLACE FUNCTION public.cancel_own_event_registration(p_registration_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid;
  v_registration_id uuid;
BEGIN
  v_user_id := auth.uid();

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Войдите в аккаунт, чтобы отменить запись.'
      USING ERRCODE = '42501';
  END IF;

  IF p_registration_id IS NULL THEN
    RAISE EXCEPTION 'Не указана запись для отмены.'
      USING ERRCODE = '22004';
  END IF;

  DELETE FROM public.event_registrations
   WHERE id = p_registration_id
     AND user_id = v_user_id
     AND status IN ('pending', 'confirmed')
  RETURNING id INTO v_registration_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error_code', 'registration_not_cancellable'
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'registration_id', v_registration_id,
    'status', 'cancelled'
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.claim_admin_role(secret_code text)
 RETURNS json
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select json_build_object('success', false, 'error', 'Самостоятельное назначение администратора отключено');
$function$
;
CREATE OR REPLACE FUNCTION public.claim_avatar_image_moderation_tasks(p_limit integer DEFAULT 2, p_lease_seconds integer DEFAULT 120)
 RETURNS TABLE(queue_id uuid, user_id uuid, image_path text, attempts integer, school_id text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
begin
  return query
  with picked as (
    select q.id
    from private.avatar_image_moderation_queue q
    join public.profiles p on p.id=q.user_id and p.pending_avatar_request_id=q.id
    where (
      q.status in ('queued','retry') and q.next_attempt_at <= now()
    ) or (
      q.status='processing' and q.locked_until < now()
    )
    order by q.next_attempt_at,q.created_at
    for update of q skip locked
    limit greatest(1,least(coalesce(p_limit,2),4))
  ),
  claimed as (
    update private.avatar_image_moderation_queue q
    set status='processing',
        attempts=q.attempts+1,
        locked_until=now()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,120),300))),
        updated_at=now()
    from picked
    where q.id=picked.id
    returning q.*
  )
  select c.id,c.user_id,c.image_path,c.attempts,p.school_id
  from claimed c
  join public.profiles p on p.id=c.user_id and p.pending_avatar_request_id=c.id;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.claim_fam_agent_coder_tasks(p_worker_id text, p_limit integer DEFAULT 1, p_lease_seconds integer DEFAULT 7200)
 RETURNS TABLE(id uuid, task_key text, event_code text, page_area text, occurrences integer)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then raise exception 'invalid coder worker'; end if;
  with stale_queued as (
    update private.fam_agent_tasks t
    set status='failed', claimed_by=null, claimed_at=null, lease_expires_at=null,
      finished_at=pg_catalog.now(),
      result_summary='Задача закрыта: техническое задание устарело в очереди.',
      updated_at=pg_catalog.now()
    where t.agent_key='technical' and t.task_type='coder_patch_request'
      and t.approval_required=false and t.source in ('system','scheduled_audit')
      and t.status='queued' and t.created_at < pg_catalog.now()-interval '7 days'
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select s.id,'failed',p_worker_id,'Задача закрыта без запуска модели: возраст очереди превысил семь дней.'
  from stale_queued s;

  with retryable_failures as (
    update private.fam_agent_tasks t
    set status='queued', claimed_by=null, claimed_at=null, lease_expires_at=null,
      started_at=null, finished_at=null, available_at=pg_catalog.now(),
      result_summary='Повторная попытка поставлена в очередь после ограниченной ошибки запуска.',
      updated_at=pg_catalog.now()
    where t.agent_key='technical' and t.task_type='coder_patch_request'
      and t.approval_required=false and t.source in ('system','scheduled_audit')
      and t.status='failed'
      and t.payload->>'task_key'='audit_agent_infrastructure'
      and t.payload->>'event_code' in ('ci_workflow_failure','worker_queue_failure','worker_expired_lease','qwen_repeated_failure','qwen_stuck_run','synthetic_ci_workflow_failure')
      and t.created_at >= pg_catalog.now()-interval '7 days'
      and t.result_summary='Локальный анализатор завершился с ошибкой.'
      and t.attempt_count<t.max_attempts
      and not exists (
        select 1 from private.fam_agent_tasks active
        where active.id<>t.id and active.agent_key='technical'
          and active.task_type='coder_patch_request'
          and active.status in ('queued','claimed','in_progress')
      )
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select r.id,'retry_scheduled',p_worker_id,
    'Временный сбой запуска будет повторён в пределах разрешённого лимита.'
  from retryable_failures r;

  with exhausted as (
    update private.fam_agent_tasks t set status='failed',
      result_summary='Локальный анализатор исчерпал число попыток после истечения аренды.',
      claimed_by=null,claimed_at=null,lease_expires_at=null,finished_at=pg_catalog.now(),updated_at=pg_catalog.now()
    where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and t.source in ('system','scheduled_audit') and t.claimed_by=p_worker_id
      and t.status in ('claimed','in_progress') and t.lease_expires_at<=pg_catalog.now()
      and t.attempt_count>=t.max_attempts returning t.id
  ) insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    select e.id,'failed',p_worker_id,'Задача закрыта: аренда последней разрешённой попытки истекла.' from exhausted e;
  with recovered as (
    update private.fam_agent_tasks t set status='queued',claimed_by=null,claimed_at=null,lease_expires_at=null,
      started_at=null,finished_at=null,result_summary='Повторная попытка поставлена в очередь после истечения аренды.',updated_at=pg_catalog.now()
    where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and t.source in ('system','scheduled_audit') and t.claimed_by=p_worker_id
      and t.status in ('claimed','in_progress') and t.lease_expires_at<=pg_catalog.now()
      and t.attempt_count<t.max_attempts returning t.id
  ) insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    select r.id,'retry_scheduled',p_worker_id,'Истёк lease; задача возвращена в очередь для ограниченного повтора.' from recovered r;
  return query
  with candidates as (
    select t.id from private.fam_agent_tasks t
    where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and t.source in ('system','scheduled_audit') and t.available_at<=pg_catalog.now()
      and t.attempt_count<t.max_attempts and t.status='queued'
      and t.created_at >= pg_catalog.now()-interval '7 days'
      and pg_catalog.jsonb_typeof(t.payload)='object'
      and t.payload ?& array['task_key','event_code','page_area','occurrences']
      and (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(t.payload))=4
      and t.payload->>'task_key' in ('audit_frontend_runtime','audit_client_resilience','audit_accessibility','audit_agent_infrastructure')
      and t.payload->>'event_code' in (
        'js_runtime','unhandled_rejection','supabase_sdk_unavailable','listings_load_failed',
        'notifications_load_failed','database_request_failed','auth_backend_failed',
        'ci_workflow_failure','worker_queue_failure','worker_expired_lease','qwen_repeated_failure','qwen_stuck_run','synthetic_ci_workflow_failure'
      )
      and t.payload->>'page_area' in ('auth','listings','notifications','database','other','agent_infrastructure')
      and pg_catalog.jsonb_typeof(t.payload->'occurrences')='number'
      and (t.payload->>'occurrences') ~ '^[0-9]{1,4}$'
      and (t.payload->>'occurrences')::integer between 1 and 1000
      and ((t.payload->>'task_key')='audit_agent_infrastructure') = ((t.payload->>'page_area')='agent_infrastructure')
    order by case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,t.created_at
    for update skip locked limit least(greatest(coalesce(p_limit,1),1),1)
  ), claimed as (
    update private.fam_agent_tasks t set status='claimed',claimed_by=p_worker_id,claimed_at=pg_catalog.now(),
      lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(secs=>least(greatest(coalesce(p_lease_seconds,7200),300),7200)),
      attempt_count=t.attempt_count+1,started_at=null,
      result_summary='Ограниченное техническое задание принято локальным анализатором.',updated_at=pg_catalog.now()
    from candidates c where t.id=c.id returning t.id,t.payload
  ), logged as (
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    select c.id,'claimed',p_worker_id,'Ограниченное техническое задание передано локальному анализатору.' from claimed c returning task_id
  ) select c.id,c.payload->>'task_key',c.payload->>'event_code',c.payload->>'page_area',
      (c.payload->>'occurrences')::integer from claimed c join logged l on l.task_id=c.id;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.claim_fam_agent_tasks(p_worker_id text, p_limit integer DEFAULT 3, p_lease_seconds integer DEFAULT 120)
 RETURNS TABLE(id uuid, agent_key text, task_type text, approval_required boolean)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if p_worker_id is null
     or pg_catalog.char_length(pg_catalog.btrim(p_worker_id)) not between 1 and 80 then
    raise exception 'invalid worker id';
  end if;

  with exhausted as (
    update private.fam_agent_tasks as t
    set status='failed',
        result_summary='Задача остановлена после исчерпания попыток.',
        claimed_by=null,
        lease_expires_at=null,
        finished_at=pg_catalog.now(),
        updated_at=pg_catalog.now()
    where t.status in ('claimed','in_progress')
      and t.lease_expires_at < pg_catalog.now()
      and t.attempt_count >= t.max_attempts
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select e.id,'failed',p_worker_id,'Задача остановлена после исчерпания попыток.'
  from exhausted as e;

  return query
  with candidates as (
    select t.id
    from private.fam_agent_tasks as t
    where t.approval_required=false
      and (
        (t.agent_key='quality' and t.task_type='queue_health_check')
        or (t.agent_key='orchestrator' and t.task_type='daily_report_digest')
        or (t.agent_key='technical' and t.task_type='system_health_check')
        or (t.agent_key='technical' and t.task_type='site_error_digest')
      )
      and t.available_at <= pg_catalog.now()
      and t.attempt_count < t.max_attempts
      and (
        t.status='queued'
        or (t.status in ('claimed','in_progress') and t.lease_expires_at < pg_catalog.now())
      )
    order by
      case t.priority
        when 'urgent' then 0
        when 'high' then 1
        when 'normal' then 2
        else 3
      end,
      t.created_at
    for update skip locked
    limit least(greatest(coalesce(p_limit,1),1),5)
  ), claimed as (
    update private.fam_agent_tasks as t
    set status='claimed',
        claimed_by=p_worker_id,
        claimed_at=pg_catalog.now(),
        lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(
          secs => least(greatest(coalesce(p_lease_seconds,120),30),300)
        ),
        attempt_count=t.attempt_count+1,
        updated_at=pg_catalog.now()
    from candidates as c
    where t.id=c.id
    returning t.id,t.agent_key,t.task_type,t.approval_required
  ), logged as (
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    select c.id,'claimed',p_worker_id,'Задание передано безопасному исполнителю.'
    from claimed as c
    returning task_id
  )
  select c.id,c.agent_key,c.task_type,c.approval_required
  from claimed as c
  join logged as l on l.task_id=c.id;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.claim_idea_image_moderation_tasks(p_limit integer DEFAULT 1, p_lease_seconds integer DEFAULT 120)
 RETURNS TABLE(queue_id uuid, idea_id uuid, user_id uuid, school_id text, image_path text, attempts integer, idea_text text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
begin
 return query with picked as (
   select q.id from private.idea_image_moderation_queue q
   join public.ideas i on i.id=q.idea_id and i.ai_status='pending'
   where ((q.status in('queued','retry') and q.next_attempt_at<=now()) or(q.status='processing' and q.locked_until<now()))
   order by q.next_attempt_at,q.created_at for update of q skip locked
   limit greatest(1,least(coalesce(p_limit,1),4))
 ), claimed as (
   update private.idea_image_moderation_queue q set status='processing',attempts=q.attempts+1,
     locked_until=now()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,120),300))),updated_at=now()
   from picked where q.id=picked.id returning q.*
 )
 select c.id,c.idea_id,c.user_id,c.school_id,c.image_path,c.attempts,i.text from claimed c
 join public.ideas i on i.id=c.idea_id and i.ai_status='pending';
end;$function$
;
CREATE OR REPLACE FUNCTION public.claim_listing_image_moderation_tasks(p_limit integer DEFAULT 2, p_lease_seconds integer DEFAULT 90)
 RETURNS TABLE(queue_id uuid, listing_id uuid, user_id uuid, image_path text, attempts integer, title text, description text, category text, price_text text, school_id text, is_event boolean, event_date date, event_time time without time zone, event_type text, max_seats integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
begin
  return query
  with picked as (
    select q.id
    from private.listing_image_moderation_queue q
    join public.listings l on l.id=q.listing_id
    where (
      q.status in ('queued','retry') and q.next_attempt_at <= now()
    ) or (
      q.status='processing' and q.locked_until < now()
    )
    order by q.next_attempt_at,q.created_at
    for update of q skip locked
    limit greatest(1,least(coalesce(p_limit,2),4))
  ),
  claimed as (
    update private.listing_image_moderation_queue q
    set status='processing',
        attempts=q.attempts+1,
        locked_until=now()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
        updated_at=now()
    from picked
    where q.id=picked.id
    returning q.*
  )
  select c.id,l.id,c.user_id,c.image_path,c.attempts,l.title,l.description,l.category,l.price_text,l.school_id,
         coalesce(l.is_event,false),l.event_date,l.event_time,l.event_type,coalesce(l.max_seats,0)
  from claimed c
  join public.listings l on l.id=c.listing_id
  where (
    l.status='hidden' and l.moderation_status='pending'
  ) or (
    l.status='active' and l.moderation_status='approved'
    and l.image_url is null
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.consume_content_quota(p_user_id uuid, p_kind text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_window interval;
  v_limit integer;
  v_count integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;

  if p_user_id is null then
    raise exception 'invalid_user';
  end if;

  case p_kind
    when 'message' then
      v_window := interval '1 minute';
      v_limit := 8;
    when 'listing' then
      v_window := interval '1 hour';
      v_limit := 5;
    when 'idea' then
      v_window := interval '1 hour';
      v_limit := 5;
    else
      raise exception 'invalid_content_kind';
  end case;

  insert into private.content_rate_limits (
    user_id, kind, window_started_at, submission_count
  )
  values (p_user_id, p_kind, now(), 1)
  on conflict (user_id, kind) do update
  set
    submission_count = case
      when private.content_rate_limits.window_started_at + v_window > now()
        then private.content_rate_limits.submission_count + 1
      else 1
    end,
    window_started_at = case
      when private.content_rate_limits.window_started_at + v_window > now()
        then private.content_rate_limits.window_started_at
      else now()
    end
  returning submission_count into v_count;

  return v_count <= v_limit;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.enqueue_avatar_image_moderation_task(p_user_id uuid, p_image_path text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
declare
  v_queue_id uuid;
begin
  if p_user_id is null
     or p_image_path is null
     or p_image_path !~ ('^' || p_user_id::text || '/avatar_' || p_user_id::text || '_[a-z0-9-]{1,50}\.(jpg|png|webp)$')
     or not exists (select 1 from public.profiles p where p.id = p_user_id)
  then
    raise exception 'invalid_avatar_moderation_payload' using errcode = '22023';
  end if;

  insert into private.avatar_image_moderation_queue(user_id,image_path)
  values (p_user_id,p_image_path)
  returning id into v_queue_id;

  update public.profiles
  set pending_avatar_request_id = v_queue_id
  where id = p_user_id;

  update private.avatar_image_moderation_queue
  set status = 'superseded',
      locked_until = null,
      last_reason_code = 'newer_avatar_uploaded',
      last_reason = 'A newer avatar upload replaced this request.',
      updated_at = now()
  where user_id = p_user_id
    and id <> v_queue_id
    and status in ('queued','retry','processing','manual_review');

  return jsonb_build_object('queue_id',v_queue_id,'status','queued');
end;
$function$
;
CREATE OR REPLACE FUNCTION public.enqueue_fam_agent_inspector_task(p_signal_code text, p_event_id text, p_occurrences integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_signature text;
  v_task_id uuid;
begin
  if p_signal_code is null or p_signal_code not in (
    'ci_workflow_failure','worker_queue_failure','worker_expired_lease','qwen_repeated_failure','qwen_stuck_run','synthetic_ci_workflow_failure'
  ) or p_event_id is null or p_event_id !~ '^[a-z0-9:_-]{3,100}$'
    or p_occurrences is null or p_occurrences not between 1 and 1000 then
    raise exception 'invalid inspector signal';
  end if;

  v_signature := p_signal_code;
  if p_signal_code='synthetic_ci_workflow_failure' and p_event_id like 'runtime_smoke:%' then
    v_signature := p_signal_code || ':runtime_smoke';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_signature));
  insert into private.fam_agent_inspector_signals(event_id,signal_code,signature,outcome)
  values (p_event_id,p_signal_code,v_signature,'active_task')
  on conflict (event_id) do nothing;
  if not found then
    return pg_catalog.jsonb_build_object('ok',true,'task_created',false,'reason','duplicate_event');
  end if;

  if exists (
    select 1 from private.fam_agent_inspector_signals s
    where s.signature=v_signature and s.outcome='queued'
      and s.created_at > pg_catalog.now() - interval '7 days'
  ) then
    update private.fam_agent_inspector_signals set outcome='deduped' where event_id=p_event_id;
    return pg_catalog.jsonb_build_object('ok',true,'task_created',false,'reason','signal_cooldown');
  end if;

  if exists (
    select 1 from private.fam_agent_tasks t
    where t.agent_key='technical' and t.task_type='coder_patch_request'
      and t.status in ('queued','claimed','in_progress')
  ) then
    return pg_catalog.jsonb_build_object('ok',true,'task_created',false,'reason','coder_task_already_active');
  end if;

  insert into private.fam_agent_tasks(
    agent_key,task_type,title,description,priority,status,source,approval_required,payload,max_attempts
  ) values (
    'technical','coder_patch_request','Проверка подтверждённого сигнала инфраструктуры агентов',
    'Проверить узкую область управляющей инфраструктуры по коду сигнала. Не читать журналы, пользовательские данные или секреты.',
    case when p_signal_code in ('worker_queue_failure','worker_expired_lease') then 'high' else 'normal' end,
    'queued','scheduled_audit',false,
    pg_catalog.jsonb_build_object(
      'task_key','audit_agent_infrastructure',
      'event_code',p_signal_code,
      'page_area','agent_infrastructure',
      'occurrences',p_occurrences
    ),
    2
  ) returning id into v_task_id;

  update private.fam_agent_inspector_signals
  set outcome='queued',task_id=v_task_id where event_id=p_event_id;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values (v_task_id,'created','fam-agent-inspector','INSPECTOR поставил ограниченную техническую проверку в очередь.',
    pg_catalog.jsonb_build_object('stage','queued','signal_code',p_signal_code));
  return pg_catalog.jsonb_build_object('ok',true,'task_created',true,'task_id',v_task_id,'reason','queued');
end;
$function$
;
CREATE OR REPLACE FUNCTION public.enqueue_idea_image_moderation_task(p_idea_id uuid, p_user_id uuid, p_school_id text, p_image_path text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
begin
  if p_idea_id is null or p_user_id is null or nullif(btrim(p_school_id),'') is null
    or p_image_path is null
    or p_image_path !~ ('^'||p_user_id::text||'/idea_[a-z0-9-]{1,50}\.(jpg|png|webp)$') then
    raise exception 'invalid_idea_image_queue_payload' using errcode='22023';
  end if;
  if not exists(select 1 from public.ideas i where i.id=p_idea_id and i.user_id=p_user_id
    and i.school_id=p_school_id and i.ai_status='pending' and i.image_paths @> array[p_image_path]) then
    raise exception 'idea_image_queue_owner_mismatch' using errcode='42501';
  end if;
  insert into private.idea_image_moderation_queue(idea_id,user_id,school_id,image_path)
  values(p_idea_id,p_user_id,p_school_id,p_image_path);
  return true;
end;$function$
;
CREATE OR REPLACE FUNCTION public.enqueue_listing_image_moderation_task(p_user_id uuid, p_title text, p_description text, p_category text, p_price_text text, p_school_id text, p_image_path text, p_is_event boolean DEFAULT false, p_event_date date DEFAULT NULL::date, p_event_time time without time zone DEFAULT NULL::time without time zone, p_event_type text DEFAULT NULL::text, p_max_seats integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
declare
  v_listing public.listings%rowtype;
begin
  if p_user_id is null
    or p_title is null or char_length(btrim(p_title)) not between 1 and 80
    or p_description is null or char_length(btrim(p_description)) not between 1 and 1000
    or p_category not in ('Вещи','Услуги','Творчество','Учёба','Мероприятия')
    or coalesce(char_length(p_price_text), 0) > 50
    or p_image_path is null
    or p_image_path !~ ('^' || p_user_id::text || '/listing_' || p_user_id::text || '_[a-z0-9-]{1,50}\.(jpg|png|webp)$')
  then
    raise exception 'invalid_listing_image_moderation_payload' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = p_user_id
      and p.school_id is not distinct from p_school_id
  ) then
    raise exception 'listing_owner_profile_mismatch' using errcode = '42501';
  end if;

  if coalesce(p_is_event, false) then
    if p_category <> 'Мероприятия'
      or coalesce(p_event_type, 'open') not in ('open','request','limited')
      or (p_event_type = 'limited' and (coalesce(p_max_seats, 0) < 1 or p_max_seats > 500))
    then
      raise exception 'invalid_event_payload' using errcode = '22023';
    end if;
  end if;

  insert into public.listings (
    user_id, title, description, category, price_text, image_url, status,
    moderation_status, is_event, school_id, event_date, event_time, event_type, max_seats,
    photo_status
  ) values (
    p_user_id, btrim(p_title), btrim(p_description), p_category,
    coalesce(nullif(btrim(p_price_text), ''), 'Бесплатно'),
    null, 'hidden', 'pending',
    coalesce(p_is_event, false), p_school_id,
    case when coalesce(p_is_event, false) then p_event_date else null end,
    case when coalesce(p_is_event, false) then p_event_time else null end,
    case when coalesce(p_is_event, false) then coalesce(p_event_type, 'open') else null end,
    case when coalesce(p_is_event, false) and p_event_type = 'limited' then p_max_seats else 0 end,
    'pending'
  )
  returning * into v_listing;

  insert into private.listing_image_moderation_queue (listing_id, user_id, image_path)
  values (v_listing.id, p_user_id, p_image_path);

  return jsonb_build_object('listing_id', v_listing.id, 'status', 'pending');
end;
$function$
;
CREATE OR REPLACE FUNCTION public.fam_publish_school_announcement(p_title text, p_body text, p_kind text DEFAULT 'news'::text, p_event_starts_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  who uuid := auth.uid();
  school text;
  new_id uuid;
begin
  select school_id into school from public.profiles where id=who and role in ('school_admin','council_member') and school_id is not null;
  if school is null then raise exception 'trusted_school_role_only';end if;
  p_title:=btrim(coalesce(p_title,''));p_body:=btrim(coalesce(p_body,''));
  if char_length(p_title) not between 4 and 90 or char_length(p_body) not between 4 and 450
    or p_kind not in ('news','important','open_event')
    or (p_kind='open_event' and (p_event_starts_at is null
        or p_event_starts_at < now()+interval '10 minutes'
        or p_event_starts_at > now()+interval '90 days'))
    or (p_kind<>'open_event' and p_event_starts_at is not null)
    or not public.fam_pulse_text_safe(p_title) or not public.fam_pulse_text_safe(p_body) then
    raise exception 'invalid_announcement';end if;
  if (select count(*) from public.fam_school_announcements
    where school_id=school and published_at>=now()-interval '1 day')>=4 then
    raise exception 'daily_announcement_limit';end if;
  insert into public.fam_school_announcements(school_id,author_id,title,body,kind,event_starts_at,expires_at)
  values (school,who,p_title,p_body,p_kind,p_event_starts_at,
    case when p_kind='open_event' then p_event_starts_at + interval '12 hours'
         else now()+interval '14 days' end)
  returning id into new_id;
  return new_id;
end $function$
;
CREATE OR REPLACE FUNCTION public.fam_publish_school_poll(p_question text, p_options jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  who uuid := auth.uid();
  school text;
  new_id uuid;
  num integer;
begin
  select school_id into school from public.profiles where id=who and role in ('school_admin','council_member') and school_id is not null;
  if school is null then raise exception 'trusted_school_role_only';end if;
  p_question:=btrim(coalesce(p_question,''));
  if p_options is null or jsonb_typeof(p_options)<>'array' then raise exception 'invalid_options';end if;
  num:=jsonb_array_length(p_options);
  if char_length(p_question) not between 8 and 140 or num not between 2 and 8
    or not public.fam_pulse_text_safe(p_question) then raise exception 'invalid_poll';end if;
  if exists(select 1 from jsonb_array_elements(p_options) as opt(value)
      where jsonb_typeof(opt.value)<>'string'
        or char_length(btrim(trim(both '"' from opt.value::text))) not between 2 and 70
        or not public.fam_pulse_text_safe(opt.value #>> '{}')) then
    raise exception 'invalid_option_text';end if;
  if (select count(*) from (
       select lower(btrim(opt.value #>> '{}')) item from jsonb_array_elements(p_options) as opt(value)
       group by lower(btrim(opt.value #>> '{}'))
     ) distinct_items)<>num then
    raise exception 'duplicate_options';end if;
  if (select count(*) from public.fam_school_polls where school_id=school
      and created_at>=now()-interval '1 day')>=2 then raise exception 'daily_poll_limit';end if;
  insert into public.fam_school_polls(school_id,author_id,question,options)
  values (school,who,p_question,p_options) returning id into new_id;
  return new_id;
end $function$
;
CREATE OR REPLACE FUNCTION public.fam_pulse_feed()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  who uuid := auth.uid();
  school text;
  news jsonb;
  polls jsonb;
begin
  if who is null then return jsonb_build_object('announcements','[]'::jsonb,'polls','[]'::jsonb);end if;
  select p.school_id into school from public.profiles p where p.id=who and p.school_id is not null;
  if school is null then return jsonb_build_object('announcements','[]'::jsonb,'polls','[]'::jsonb);end if;
  -- Mix official announcements with existing open-entry events, without adding
  -- registrations, attendee limits, or exposing author identifiers.
  select coalesce(jsonb_agg(to_jsonb(n) order by n.published_at desc),'[]'::jsonb) into news
  from (
    select feed.id,feed.title,feed.body,feed.kind,feed.published_at,
           feed.event_starts_at,feed.event_date,feed.event_time
    from (
      select a.id,a.title,a.body,a.kind,a.published_at,a.event_starts_at,
             null::date as event_date,null::time as event_time
      from public.fam_school_announcements a
      where a.school_id=school and a.published_at<=now() and a.expires_at>now()
      union all
      select l.id,l.title,left(l.description,450),'open_event'::text as kind,
             l.created_at as published_at,null::timestamptz as event_starts_at,
             l.event_date,l.event_time
      from public.listings l
      where l.school_id=school and l.status='active' and l.is_event=true
        and coalesce(l.max_seats,0)=0
        and (l.event_date is null or l.event_date>=current_date)
    ) feed
    order by case when feed.kind='open_event' then 0 else 1 end,
             feed.published_at desc limit 6
  ) n;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,
    'question',p.question,
    'options',p.options,
    'closes_at',p.closes_at,
    'total_votes',(select count(*) from public.fam_school_poll_votes v where v.poll_id=p.id),
    'my_vote',(select v.choice_index from public.fam_school_poll_votes v
      where v.poll_id=p.id and v.voter_id=who),
    -- Return aggregates only if at least five students have voted.
    'counts',case when (select count(*) from public.fam_school_poll_votes v where v.poll_id=p.id)>=5
      then (select coalesce(jsonb_agg((
        select count(*) from public.fam_school_poll_votes v
        where v.poll_id=p.id and v.choice_index=(i-1)
      ) order by i),'[]'::jsonb)
        from generate_series(1,jsonb_array_length(p.options)) i)
      else null end
  ) order by p.created_at desc),'[]'::jsonb) into polls
  from (
    select p.id,p.question,p.options,p.closes_at,p.created_at
    from public.fam_school_polls p
    where p.school_id=school and p.closes_at>now()-interval '7 days'
    order by p.created_at desc limit 3
  ) p;
  return jsonb_build_object('announcements',news,'polls',polls);
end $function$
;
CREATE OR REPLACE FUNCTION public.fam_pulse_text_safe(p_value text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select p_value is not null and
     p_value !~* '(https?://|www[.]|[[:alnum:]_+-]+@[[:alnum:].-]+[.][a-z]{2,})'
     and p_value !~ '[0-9][0-9 +()\-]{6,}[0-9]'
     and p_value !~ '[[:cntrl:]]'
$function$
;
CREATE OR REPLACE FUNCTION public.fam_vote_school_poll(p_poll_id uuid, p_choice_index integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  who uuid := auth.uid();
  school text;
  p public.fam_school_polls%rowtype;
  inserted uuid;
begin
  if who is null or p_poll_id is null then raise exception 'login_required';end if;
  select school_id into school from public.profiles where id=who and school_id is not null;
  if school is null then raise exception 'school_required';end if;
  select * into p from public.fam_school_polls where id=p_poll_id and school_id=school for share;
  if not found then raise exception 'poll_not_found';end if;
  if p.closes_at<=now() then raise exception 'poll_closed';end if;
  if p_choice_index is null or p_choice_index<0 or p_choice_index>=jsonb_array_length(p.options) then
    raise exception 'invalid_choice';end if;
  insert into public.fam_school_poll_votes(poll_id,voter_id,choice_index)
  values (p_poll_id,who,p_choice_index)
  on conflict (poll_id,voter_id) do nothing returning poll_id into inserted;
  return inserted is not null;
end $function$
;
CREATE OR REPLACE FUNCTION public.finish_avatar_image_moderation_task(p_queue_id uuid, p_state text, p_reason_code text DEFAULT NULL::text, p_reason text DEFAULT NULL::text, p_retry_seconds integer DEFAULT NULL::integer, p_avatar_url text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
declare
  v_user_id uuid;
  v_pointer uuid;
  v_updated integer;
begin
  if p_state not in ('approved','rejected','retry','manual_review','failed') then
    raise exception 'invalid_avatar_moderation_state' using errcode='22023';
  end if;

  select q.user_id into v_user_id
  from private.avatar_image_moderation_queue q
  where q.id=p_queue_id
  for update;

  if v_user_id is null then return false; end if;

  select p.pending_avatar_request_id into v_pointer
  from public.profiles p where p.id=v_user_id for update;

  if p_state='approved' then
    if p_avatar_url is null or length(p_avatar_url)>2000 then
      raise exception 'approved_avatar_url_required' using errcode='22023';
    end if;
    if v_pointer is distinct from p_queue_id then
      update private.avatar_image_moderation_queue
      set status='superseded',locked_until=null,last_reason_code='newer_avatar_uploaded',
          last_reason='A newer avatar upload replaced this request.',updated_at=now()
      where id=p_queue_id;
      return false;
    end if;
    update public.profiles
    set avatar_url=p_avatar_url,pending_avatar_request_id=null
    where id=v_user_id and pending_avatar_request_id=p_queue_id;
    get diagnostics v_updated = row_count;
    if v_updated <> 1 then return false; end if;
  elsif p_state in ('rejected','manual_review','failed') then
    update public.profiles
    set pending_avatar_request_id=null
    where id=v_user_id and pending_avatar_request_id=p_queue_id;
  end if;

  update private.avatar_image_moderation_queue
  set status=p_state,
      next_attempt_at=case when p_state='retry'
        then now()+make_interval(secs=>greatest(30,least(coalesce(p_retry_seconds,3600),21600)))
        else next_attempt_at end,
      locked_until=null,
      last_reason_code=left(coalesce(p_reason_code,''),80),
      last_reason=left(coalesce(p_reason,''),180),
      updated_at=now()
  where id=p_queue_id;

  return true;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.finish_fam_agent_coder_task(p_task_id uuid, p_worker_id text, p_result_code text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_status text;
  v_summary text;
  v_updated uuid;
begin
  if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then
    raise exception 'invalid coder worker';
  end if;
  case p_result_code
    when 'model_no_patch' then
      v_status := 'completed';
      v_summary := 'Локальная модель не предложила подтверждённое исправление.';
    when 'model_failed' then
      v_status := 'failed';
      v_summary := 'Локальный анализатор завершился с ошибкой.';
    when 'model_blocked' then
      v_status := 'blocked';
      v_summary := 'Задание остановлено защитными ограничениями.';
    else
      raise exception 'invalid coder result code';
  end case;
  update private.fam_agent_tasks as t
  set status = v_status, result_summary = v_summary,
      claimed_by = null, claimed_at = null, lease_expires_at = null,
      finished_at = case when v_status in ('completed','failed') then pg_catalog.now() else null end,
      updated_at = pg_catalog.now()
  where t.id = p_task_id and t.agent_key = 'technical'
    and t.task_type = 'coder_patch_request' and t.approval_required = false
    and t.source in ('system','scheduled_audit') and t.claimed_by = p_worker_id
    and t.status in ('claimed','in_progress') and t.lease_expires_at > pg_catalog.now()
  returning t.id into v_updated;
  if v_updated is null then return false; end if;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  values (v_updated,v_status,p_worker_id,v_summary);
  return true;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.finish_fam_agent_task(p_task_id uuid, p_worker_id text, p_status text, p_summary text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_task_id uuid;
  v_summary text;
begin
  if p_worker_id is null
     or pg_catalog.char_length(pg_catalog.btrim(p_worker_id)) not between 1 and 80 then
    raise exception 'invalid worker id';
  end if;

  if p_status is null or p_status not in ('completed', 'blocked', 'failed') then
    raise exception 'invalid task status';
  end if;

  v_summary := pg_catalog.left(
    coalesce(nullif(pg_catalog.btrim(p_summary), ''), 'Задача обработана.'),
    1000
  );

  update private.fam_agent_tasks as t
  set status = p_status,
      result_summary = v_summary,
      claimed_by = null,
      lease_expires_at = null,
      finished_at = case when p_status in ('completed', 'failed') then pg_catalog.now() else null end,
      updated_at = pg_catalog.now()
  where t.id = p_task_id
    and t.claimed_by = p_worker_id
    and t.status = 'claimed'
    and t.lease_expires_at > pg_catalog.now()
  returning t.id into v_task_id;

  if v_task_id is null then
    return false;
  end if;

  insert into private.fam_agent_task_events (task_id, event_type, actor, summary)
  values (v_task_id, p_status, p_worker_id, v_summary);

  return true;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.finish_idea_image_moderation_task(p_queue_id uuid, p_state text, p_reason_code text DEFAULT NULL::text, p_reason text DEFAULT NULL::text, p_retry_seconds integer DEFAULT NULL::integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
declare v_idea_id uuid;v_image_path text;v_remaining integer;v_pending integer;
begin
 if p_state not in('approved','rejected','retry','manual_review','failed') then raise exception 'invalid_idea_image_moderation_state' using errcode='22023'; end if;
 select q.idea_id,q.image_path into v_idea_id,v_image_path from private.idea_image_moderation_queue q where q.id=p_queue_id for update;
 if v_idea_id is null then return false; end if;
 if p_state='rejected' then
   update public.ideas set image_paths=array_remove(image_paths,v_image_path),ai_reason=coalesce(nullif(p_reason,''),'Фото не прошло проверку безопасности.')
   where id=v_idea_id and ai_status='pending';
 elsif p_state='manual_review' then
   update public.ideas set ai_reason='Фото ожидает ручной проверки Совета.' where id=v_idea_id and ai_status='pending';
 elsif p_state='failed' then
   update public.ideas set image_paths=array_remove(image_paths,v_image_path),ai_reason='Не удалось проверить фото; оно удалено из предложения.'
   where id=v_idea_id and ai_status='pending';
 elsif p_state='retry' then
   update public.ideas set ai_reason='Фото сохранено приватно; проверка будет повторена автоматически.' where id=v_idea_id and ai_status='pending';
 else
   update public.ideas set ai_reason='Фото прошло автоматическую проверку.' where id=v_idea_id and ai_status='pending';
 end if;
 select cardinality(image_paths) into v_remaining from public.ideas where id=v_idea_id;
 select count(*) into v_pending from private.idea_image_moderation_queue
 where idea_id=v_idea_id and id<>p_queue_id and status in('queued','processing','retry','manual_review');
 if coalesce(v_remaining,0)=0 or (p_state='approved' and coalesce(v_pending,0)=0) then
   update public.ideas set ai_status='approved' where id=v_idea_id and ai_status='pending';
 end if;
 update private.idea_image_moderation_queue set status=p_state,
 next_attempt_at=case when p_state='retry' then now()+make_interval(secs=>greatest(300,least(coalesce(p_retry_seconds,3600),604800))) else next_attempt_at end,
 locked_until=null,last_reason_code=left(coalesce(p_reason_code,''),80),last_reason=left(coalesce(p_reason,''),180),updated_at=now()
 where id=p_queue_id;
 return true;
end;$function$
;
CREATE OR REPLACE FUNCTION public.finish_listing_image_moderation_task(p_queue_id uuid, p_state text, p_reason_code text DEFAULT NULL::text, p_reason text DEFAULT NULL::text, p_retry_seconds integer DEFAULT NULL::integer, p_image_url text DEFAULT NULL::text, p_publish_text_only boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
declare
  v_listing_id uuid;
begin
  if p_state not in ('approved','rejected','retry','manual_review','failed') then
    raise exception 'invalid_listing_image_moderation_state' using errcode='22023';
  end if;

  if p_publish_text_only and (p_state <> 'retry' or p_image_url is not null) then
    raise exception 'invalid_text_only_publish_state' using errcode='22023';
  end if;

  select q.listing_id into v_listing_id
  from private.listing_image_moderation_queue q
  where q.id=p_queue_id
  for update;

  if v_listing_id is null then return false; end if;

  if p_state='approved' then
    if p_image_url is null or length(p_image_url)>2000 then
      raise exception 'approved_image_url_required' using errcode='22023';
    end if;
    update public.listings
    set status='active',
        moderation_status='approved',
        image_url=p_image_url,
        photo_status='approved'
    where id=v_listing_id
      and (
        (status='hidden' and moderation_status='pending')
        or (status='active' and moderation_status='approved' and image_url is null)
      );
  elsif p_state='retry' and p_publish_text_only then
    update public.listings
    set status='active',
        moderation_status='approved',
        image_url=null,
        photo_status='pending'
    where id=v_listing_id and status='hidden' and moderation_status='pending';
  elsif p_state='retry' then
    update public.listings
    set photo_status='pending'
    where id=v_listing_id and image_url is null;
  elsif p_state in ('rejected','manual_review','failed') then
    -- If text has already been approved, keep the listing visible without its photo.
    -- A hidden listing remains hidden when its own moderation has not completed.
    update public.listings
    set photo_status=p_state,
        image_url=null,
        status=case
          when status='hidden' and moderation_status='pending' then 'hidden'
          else status
        end,
        moderation_status=case
          when status='hidden' and moderation_status='pending' then p_state
          else moderation_status
        end
    where id=v_listing_id;
  end if;

  update private.listing_image_moderation_queue
  set status=p_state,
      next_attempt_at=case when p_state='retry'
        then now()+make_interval(secs=>greatest(30,least(coalesce(p_retry_seconds,300),21600)))
        else next_attempt_at end,
      locked_until=null,
      last_reason_code=left(coalesce(p_reason_code,''),80),
      last_reason=left(coalesce(p_reason,''),180),
      updated_at=now()
  where id=p_queue_id;

  return true;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.get_fam_admin_technical_alerts()
 RETURNS TABLE(notification_key text, event_code text, page_area text, event_count integer, hour_bucket timestamp with time zone, severity text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    'system:technical-alert:' ||
      pg_catalog.to_char(c.hour_bucket at time zone 'UTC','YYYYMMDDHH24') ||
      ':' || c.event_code || ':' || c.page_area as notification_key,
    c.event_code,
    c.page_area,
    c.event_count,
    c.hour_bucket,
    case
      when c.event_code in (
        'database_request_failed',
        'supabase_sdk_unavailable',
        'auth_backend_failed'
      ) then 'critical'
      else 'warning'
    end as severity
  from private.fam_site_error_counts as c
  where (select auth.uid()) is not null
    and exists (
      select 1
      from public.profiles as p
      where p.id = (select auth.uid())
        and p.role = 'school_admin'
    )
    and c.hour_bucket >= pg_catalog.date_trunc('hour',pg_catalog.now() - interval '24 hours')
    and c.event_count >= case c.event_code
      when 'database_request_failed' then 3
      when 'supabase_sdk_unavailable' then 3
      when 'auth_backend_failed' then 5
      when 'js_runtime' then 10
      when 'listings_load_failed' then 8
      when 'notifications_load_failed' then 8
      else 1001
    end
  order by c.hour_bucket desc,c.event_count desc
  limit 20;
$function$
;
CREATE OR REPLACE FUNCTION public.get_fam_agent_admin_dashboard(p_school_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_report jsonb;
  v_ideas jsonb;
begin
  if p_school_id is null
     or pg_catalog.length(pg_catalog.btrim(p_school_id)) = 0
     or not exists (select 1 from public.schools as s where s.id = p_school_id) then
    raise exception 'Недопустимая школа для отчёта.'
      using errcode = '22023';
  end if;

  select pg_catalog.jsonb_build_object(
    'school_id', r.school_id,
    'report_date', r.report_date,
    'generated_at', r.generated_at,
    'summary', r.summary,
    'metrics', r.metrics
  )
  into v_report
  from private.fam_agent_school_daily_reports as r
  where r.school_id = p_school_id
  order by r.report_date desc
  limit 1;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', pending.id,
        'title', pending.title,
        'summary', pending.summary,
        'benefit', pending.benefit,
        'complexity', pending.complexity,
        'risk', pending.risk,
        'evidence_kind', pending.evidence_kind,
        'evidence_summary', pending.evidence_summary,
        'proposed_by', pending.proposed_by,
        'created_at', pending.created_at
      )
      order by pending.created_at desc
    ),
    '[]'::jsonb
  )
  into v_ideas
  from (
    select i.id, i.title, i.summary, i.benefit, i.complexity, i.risk,
           i.evidence_kind, i.evidence_summary, i.proposed_by, i.created_at
    from private.fam_agent_ideas as i
    where i.school_id = p_school_id
      and i.status = 'pending'
    order by i.created_at desc
    limit 20
  ) as pending;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'report', v_report,
    'agent_ideas', v_ideas
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.get_fam_agent_queue_health()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with stats as (
    select
      pg_catalog.count(*) filter (where t.status = 'queued') as queued,
      pg_catalog.count(*) filter (where t.status = 'claimed') as claimed,
      pg_catalog.count(*) filter (where t.status = 'in_progress') as in_progress,
      pg_catalog.count(*) filter (
        where t.status = 'failed'
          and t.updated_at >= pg_catalog.now() - interval '24 hours'
      ) as failed_last_24h,
      pg_catalog.count(*) filter (
        where t.status in ('claimed', 'in_progress')
          and t.lease_expires_at < pg_catalog.now()
      ) as expired_leases,
      pg_catalog.min(t.created_at) filter (where t.status = 'queued') as oldest_queued_at
    from private.fam_agent_tasks as t
  )
  select pg_catalog.jsonb_build_object(
    'queued', stats.queued,
    'claimed', stats.claimed,
    'in_progress', stats.in_progress,
    'failed_last_24h', stats.failed_last_24h,
    'expired_leases', stats.expired_leases,
    'oldest_queued_minutes',
      coalesce(
        pg_catalog.floor(extract(epoch from (pg_catalog.now() - stats.oldest_queued_at)) / 60)::integer,
        0
      )
  )
  from stats;
$function$
;
CREATE OR REPLACE FUNCTION public.get_fam_agent_task_daily_digest(p_task_id uuid, p_worker_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_report_date date;
  v_digest jsonb;
begin
  if p_task_id is null
     or p_worker_id is null
     or pg_catalog.char_length(pg_catalog.btrim(p_worker_id)) not between 1 and 80 then
    return null;
  end if;

  select
    case
      when t.payload ->> 'report_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        then (t.payload ->> 'report_date')::date
      else null
    end
  into v_report_date
  from private.fam_agent_tasks as t
  where t.id = p_task_id
    and t.agent_key = 'orchestrator'
    and t.task_type = 'daily_report_digest'
    and t.approval_required = false
    and t.claimed_by = p_worker_id
    and t.status = 'claimed'
    and t.lease_expires_at > pg_catalog.now();

  if v_report_date is null then
    return null;
  end if;

  select pg_catalog.jsonb_build_object(
    'report_date', r.report_date,
    'generated_at', r.generated_at,
    'active_listings',
      coalesce(nullif(r.metrics #>> '{listings,active}', '')::integer, 0),
    'new_listings_24h',
      coalesce(nullif(r.metrics #>> '{listings,new_24h}', '')::integer, 0),
    'pending_ideas',
      coalesce(nullif(r.metrics #>> '{ideas,pending}', '')::integer, 0),
    'queued_tasks',
      coalesce(nullif(r.metrics #>> '{tasks,queued}', '')::integer, 0),
    'completed_tasks_24h',
      coalesce(nullif(r.metrics #>> '{tasks,completed_24h}', '')::integer, 0),
    'blocked_tasks_24h',
      coalesce(nullif(r.metrics #>> '{tasks,blocked_24h}', '')::integer, 0),
    'failed_tasks_24h',
      coalesce(nullif(r.metrics #>> '{tasks,failed_24h}', '')::integer, 0)
  )
  into v_digest
  from private.fam_agent_daily_reports as r
  where r.report_date = v_report_date;

  return v_digest;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.get_fam_agent_task_metrics()
 RETURNS TABLE(agent_key text, status text, count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select t.agent_key, t.status, pg_catalog.count(*)
  from private.fam_agent_tasks as t
  group by t.agent_key, t.status
  order by t.agent_key, t.status;
$function$
;
CREATE OR REPLACE FUNCTION public.get_fam_agent_task_site_error_digest(p_task_id uuid, p_worker_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_authorized boolean;
  v_total bigint;
  v_last_hour bigint;
  v_events jsonb;
begin
  if p_task_id is null or p_worker_id is null
     or pg_catalog.char_length(pg_catalog.btrim(p_worker_id)) not between 1 and 80 then
    return null;
  end if;

  select exists (
    select 1 from private.fam_agent_tasks as t
    where t.id=p_task_id
      and t.agent_key='technical'
      and t.task_type='site_error_digest'
      and t.approval_required=false
      and t.claimed_by=p_worker_id
      and t.status='claimed'
      and t.lease_expires_at > pg_catalog.now()
  ) into v_authorized;

  if not v_authorized then return null; end if;

  select
    coalesce(sum(c.event_count),0),
    coalesce(sum(c.event_count) filter (
      where c.hour_bucket >= pg_catalog.now() - interval '1 hour'
    ),0)
  into v_total,v_last_hour
  from private.fam_site_error_counts as c
  where c.hour_bucket >= pg_catalog.now() - interval '24 hours';

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'event_code',g.event_code,
        'page_area',g.page_area,
        'occurrences',g.occurrences
      ) order by g.occurrences desc,g.event_code,g.page_area
    ),
    '[]'::jsonb
  ) into v_events
  from (
    select c.event_code,c.page_area,sum(c.event_count)::bigint as occurrences
    from private.fam_site_error_counts as c
    where c.hour_bucket >= pg_catalog.now() - interval '24 hours'
    group by c.event_code,c.page_area
    order by sum(c.event_count) desc,c.event_code,c.page_area
    limit 20
  ) as g;

  return jsonb_build_object(
    'generated_at',pg_catalog.now(),
    'total_events_24h',v_total,
    'events_last_hour',v_last_hour,
    'events',v_events,
    'overall_ok',(v_last_hour=0)
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.get_fam_agent_task_system_health(p_task_id uuid, p_worker_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_authorized boolean;
  v_extensions jsonb;
  v_jobs jsonb;
  v_all_extensions_ok boolean;
  v_all_schedules_ok boolean;
  v_rpcs jsonb;
  v_all_rpcs_ok boolean;
  v_queue jsonb;
begin
  if p_task_id is null or p_worker_id is null
     or pg_catalog.char_length(pg_catalog.btrim(p_worker_id)) not between 1 and 80 then
    return null;
  end if;

  select exists (
    select 1 from private.fam_agent_tasks as t
    where t.id=p_task_id
      and t.agent_key='technical'
      and t.task_type='system_health_check'
      and t.approval_required=false
      and t.claimed_by=p_worker_id
      and t.status='claimed'
      and t.lease_expires_at > pg_catalog.now()
  ) into v_authorized;
  if not v_authorized then return null; end if;

  select
    jsonb_build_object(
      'pg_cron',jsonb_build_object('installed',e_cron.extname is not null,'version',e_cron.extversion,'schema',n_cron.nspname),
      'pg_net',jsonb_build_object('installed',e_net.extname is not null,'version',e_net.extversion,'schema',n_net.nspname)
    ),
    (e_cron.extname is not null and e_net.extname is not null)
  into v_extensions,v_all_extensions_ok
  from (select 1) as seed
  left join pg_catalog.pg_extension as e_cron on e_cron.extname='pg_cron'
  left join pg_catalog.pg_namespace as n_cron on n_cron.oid=e_cron.extnamespace
  left join pg_catalog.pg_extension as e_net on e_net.extname='pg_net'
  left join pg_catalog.pg_namespace as n_net on n_net.oid=e_net.extnamespace;

  with expected(jobname,expected_schedule) as (
    values
      ('fam-agent-worker-every-5-minutes','*/5 * * * *'),
      ('fam-agent-school-daily-report','30 3 * * *'),
      ('fam-agent-orchestrator-daily-digest','0 4 * * *'),
      ('fam-agent-technical-system-health','40 3 * * *'),
      ('fam-agent-site-error-audit','30 * * * *'),
      ('fam-agent-coder-task-producer','10 3 * * *')
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'job',e.jobname,
          'active',coalesce(j.active,false),
          'schedule_matches',coalesce(j.schedule=e.expected_schedule,false),
          'last_run_status',latest.status,
          'last_run_at',latest.start_time
        ) order by e.jobname
      ),
      '[]'::jsonb
    ),
    coalesce(bool_and(coalesce(j.active,false) and coalesce(j.schedule=e.expected_schedule,false)),false)
  into v_jobs,v_all_schedules_ok
  from expected as e
  left join cron.job as j on j.jobname=e.jobname
  left join lateral (
    select d.status,d.start_time
    from cron.job_run_details as d
    where d.jobid=j.jobid
    order by d.start_time desc
    limit 1
  ) as latest on true;

  select
    jsonb_build_object(
      'claim_rpc',to_regprocedure('public.claim_fam_agent_tasks(text,integer,integer)') is not null
        and has_function_privilege('service_role','public.claim_fam_agent_tasks(text,integer,integer)','EXECUTE'),
      'finish_rpc',to_regprocedure('public.finish_fam_agent_task(uuid,text,text,text)') is not null
        and has_function_privilege('service_role','public.finish_fam_agent_task(uuid,text,text,text)','EXECUTE'),
      'daily_digest_rpc',to_regprocedure('public.get_fam_agent_task_daily_digest(uuid,text)') is not null
        and has_function_privilege('service_role','public.get_fam_agent_task_daily_digest(uuid,text)','EXECUTE'),
      'site_error_digest_rpc',to_regprocedure('public.get_fam_agent_task_site_error_digest(uuid,text)') is not null
        and has_function_privilege('service_role','public.get_fam_agent_task_site_error_digest(uuid,text)','EXECUTE')
    ),
    (
      to_regprocedure('public.claim_fam_agent_tasks(text,integer,integer)') is not null
      and has_function_privilege('service_role','public.claim_fam_agent_tasks(text,integer,integer)','EXECUTE')
      and to_regprocedure('public.finish_fam_agent_task(uuid,text,text,text)') is not null
      and has_function_privilege('service_role','public.finish_fam_agent_task(uuid,text,text,text)','EXECUTE')
      and to_regprocedure('public.get_fam_agent_task_daily_digest(uuid,text)') is not null
      and has_function_privilege('service_role','public.get_fam_agent_task_daily_digest(uuid,text)','EXECUTE')
      and to_regprocedure('public.get_fam_agent_task_site_error_digest(uuid,text)') is not null
      and has_function_privilege('service_role','public.get_fam_agent_task_site_error_digest(uuid,text)','EXECUTE')
    )
  into v_rpcs,v_all_rpcs_ok;

  select jsonb_build_object(
    'queued',count(*) filter (where t.status='queued'),
    'claimed',count(*) filter (where t.status='claimed'),
    'in_progress',count(*) filter (where t.status='in_progress'),
    'failed_last_24h',count(*) filter (where t.status='failed' and t.updated_at >= pg_catalog.now()-interval '24 hours'),
    'expired_leases',count(*) filter (where t.status in ('claimed','in_progress') and t.lease_expires_at < pg_catalog.now())
  )
  into v_queue
  from private.fam_agent_tasks as t;

  return jsonb_build_object(
    'generated_at',pg_catalog.now(),
    'extensions',v_extensions,
    'extensions_ok',v_all_extensions_ok,
    'scheduled_jobs',v_jobs,
    'schedules_ok',v_all_schedules_ok,
    'rpc_permissions',v_rpcs,
    'rpc_permissions_ok',v_all_rpcs_ok,
    'queue',v_queue,
    'overall_ok',v_all_extensions_ok and v_all_schedules_ok and v_all_rpcs_ok
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.guard_profile_identity_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
begin
  if auth.uid() = old.id then
    -- A profile category is descriptive only: users cannot self-assign an app role or school.
    new.role := old.role;
    new.school_id := old.school_id;
    if new.person_type = 'school_staff' then
      if old.person_type is distinct from new.person_type
         or old.staff_position is distinct from new.staff_position then
        new.staff_verification_status := 'pending';
      else
        new.staff_verification_status := old.staff_verification_status;
      end if;
    else
      new.staff_verification_status := 'not_required';
      new.staff_position := null;
    end if;
    if new.person_type <> 'student' then
      new.class_name := null;
    end if;
  end if;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_school_id text;
  v_first_name text;
  v_last_name text;
  v_class_name text;
  v_person_type text;
  v_staff_position text;
begin
  v_school_id := nullif(left(coalesce(new.raw_user_meta_data->>'school_id', ''), 120), '');
  if v_school_id in ('Третий лицей', '3 лицей') then v_school_id := 'lyceum_3'; end if;
  if v_school_id is not null and not exists (select 1 from public.schools where id = v_school_id) then
    v_school_id := null;
  end if;

  v_first_name := nullif(left(btrim(coalesce(new.raw_user_meta_data->>'first_name','')),60),'');
  v_last_name := nullif(left(btrim(coalesce(new.raw_user_meta_data->>'last_name','')),60),'');
  v_person_type := coalesce(nullif(new.raw_user_meta_data->>'person_type',''), 'student');
  v_staff_position := nullif(left(btrim(coalesce(new.raw_user_meta_data->>'staff_position','')),100),'');
  v_class_name := nullif(upper(regexp_replace(btrim(coalesce(new.raw_user_meta_data->>'class_name','')), '[[:space:]]+', '', 'g')),'');

  if v_person_type not in ('student', 'school_staff', 'parent') then
    raise exception 'Выберите тип участника.' using errcode = '22023';
  end if;
  if v_first_name is null or v_last_name is null then
    raise exception 'Укажите имя и фамилию.' using errcode = '22023';
  end if;
  if v_person_type = 'student' and
     (v_class_name is null or v_class_name !~ '^(?:[5-9]|1[01])[АБВГК]$') then
    raise exception 'Для ученика выберите класс с 5-го по 11-й.' using errcode = '22023';
  end if;
  if v_person_type = 'school_staff' and v_staff_position is null then
    raise exception 'Для подтверждения укажите должность в школе.' using errcode = '22023';
  end if;
  if v_person_type <> 'student' then v_class_name := null; end if;

  insert into public.profiles (
    id, school_id, role, first_name, last_name, class_name,
    person_type, staff_position, staff_verification_status
  )
  values (
    new.id, v_school_id, 'student', v_first_name, v_last_name, v_class_name,
    v_person_type, v_staff_position,
    case when v_person_type = 'school_staff' then 'pending' else 'not_required' end
  )
  on conflict (id) do update set
    school_id = coalesce(profiles.school_id, excluded.school_id),
    first_name = coalesce(profiles.first_name, excluded.first_name),
    last_name = coalesce(profiles.last_name, excluded.last_name),
    class_name = coalesce(profiles.class_name, excluded.class_name),
    person_type = coalesce(profiles.person_type, excluded.person_type),
    staff_position = coalesce(profiles.staff_position, excluded.staff_position),
    staff_verification_status = coalesce(profiles.staff_verification_status, excluded.staff_verification_status);

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.heartbeat_fam_agent_coder_task(p_task_id uuid, p_worker_id text, p_lease_seconds integer DEFAULT 1800)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_updated uuid;
begin
  if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then
    raise exception 'invalid coder worker';
  end if;
  update private.fam_agent_tasks as t
  set lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(
        secs => least(greatest(coalesce(p_lease_seconds,1800),300),1800)),
      updated_at = pg_catalog.now()
  where t.id = p_task_id and t.agent_key = 'technical'
    and t.task_type = 'coder_patch_request' and t.approval_required = false
    and t.source in ('system','scheduled_audit') and t.claimed_by = p_worker_id
    and t.status = 'in_progress'
    and t.result_summary in (
      'Задание принято локальным анализатором; независимая QA ещё не подтверждена.',
      'Модель подготовила предложение; независимая QA ещё не подтверждена.',
      'Независимая QA прошла; PR ещё не создан.'
    )
    and t.lease_expires_at > pg_catalog.now()
  returning t.id into v_updated;
  if v_updated is null then return false; end if;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  values (v_updated,'progress',p_worker_id,'Активный локальный анализ подтвердил lease heartbeat.');
  return true;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.list_account_storage_objects(p_user_id uuid)
 RETURNS TABLE(bucket_id text, object_name text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'storage'
AS $function$
  select o.bucket_id,o.name
  from storage.objects o
  where p_user_id is not null and (
    o.owner_id=p_user_id::text
    or (o.bucket_id in ('avatars','event-images','listing-images') and o.name like (p_user_id::text || '/%'))
    or (o.bucket_id='listings-images' and o.name like ('listing_' || p_user_id::text || '_%'))
    or (o.bucket_id='idea-images' and o.name like (p_user_id::text || '/%'))
  );
$function$
;
CREATE OR REPLACE FUNCTION public.list_pending_school_staff_verifications()
 RETURNS TABLE(user_id uuid, first_name text, last_name text, staff_position text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
declare
  v_admin public.profiles%rowtype;
begin
  select * into v_admin from public.profiles where id = auth.uid();
  if not found or v_admin.role <> 'school_admin' or v_admin.school_id is null then
    raise exception 'Проверять должности может только администратор школы.' using errcode = '42501';
  end if;
  return query
  select p.id, p.first_name, p.last_name, p.staff_position, p.created_at
  from public.profiles p
  where p.school_id = v_admin.school_id
    and p.person_type = 'school_staff'
    and p.staff_verification_status = 'pending'
  order by p.created_at asc
  limit 100;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.list_school_admin_requests(p_reviewer_id uuid)
 RETURNS TABLE(request_id uuid, user_id uuid, applicant_first_name text, applicant_last_name text, applicant_class text, applicant_note text, status text, created_at timestamp with time zone, review_started_at timestamp with time zone, review_started_by uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
declare
  v_reviewer public.profiles%rowtype;
begin
  select * into v_reviewer
  from public.profiles
  where id = p_reviewer_id
  for share;

  if not found or v_reviewer.role <> 'school_admin' or v_reviewer.school_id is null then
    raise exception 'Нет прав для просмотра заявок' using errcode = '42501';
  end if;

  return query
  select r.id, r.user_id, p.first_name, p.last_name, p.class_name,
         r.applicant_note, r.status, r.created_at, r.review_started_at, r.review_started_by
  from public.school_admin_requests r
  join public.profiles p on p.id = r.user_id and p.school_id = v_reviewer.school_id
  where r.school_id = v_reviewer.school_id
    and r.status in ('pending', 'reviewing')
  order by r.created_at asc
  limit 50;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.list_school_event_applicants()
 RETURNS TABLE(registration_id uuid, event_id uuid, event_title text, applicant_first_name text, applicant_last_name text, applicant_class text, applicant_person_type text, applicant_staff_position text, status text, created_at timestamp with time zone, is_my_event boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
declare
  v_viewer public.profiles%rowtype;
begin
  select * into v_viewer from public.profiles where id = auth.uid();
  if not found then
    raise exception 'Профиль не найден.' using errcode = '42501';
  end if;

  if v_viewer.role not in ('school_admin', 'council_member')
     or v_viewer.school_id is null then
    raise exception 'Нет прав для просмотра заявок.' using errcode = '42501';
  end if;

  return query
  select r.id, e.id, e.title, p.first_name, p.last_name, p.class_name,
         p.person_type, p.staff_position, r.status, r.created_at,
         e.user_id = auth.uid()
  from public.event_registrations r
  join public.listings e on e.id = r.event_id and e.is_event
  join public.profiles p on p.id = r.user_id
  where r.status = 'pending'
    and e.school_id = v_viewer.school_id
    and p.school_id = v_viewer.school_id
  order by r.created_at desc
  limit 200;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.prepare_admin_self_deletion(p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_admin_count integer;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Аккаунт администратора не указан' USING ERRCODE = '22004';
  END IF;

  SELECT * INTO v_actor
  FROM public.profiles
  WHERE id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND OR v_actor.role <> 'school_admin' OR v_actor.school_id IS NULL THEN
    RAISE EXCEPTION 'Аккаунт не является администратором школы' USING ERRCODE = '42501';
  END IF;

  -- Use the same school-level lock as role revocation to prevent concurrent
  -- operations from removing the last administrator.
  PERFORM pg_advisory_xact_lock(hashtext(v_actor.school_id)::bigint);

  SELECT count(*) INTO v_admin_count
  FROM public.profiles
  WHERE school_id = v_actor.school_id
    AND role = 'school_admin';

  IF v_admin_count <= 1 THEN
    RAISE EXCEPTION 'Вы последний администратор школы. Сначала назначьте другого администратора.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.profiles
  SET role = 'student'
  WHERE id = p_actor_id
    AND school_id = v_actor.school_id
    AND role = 'school_admin';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Не удалось подготовить аккаунт к удалению' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.council_admin_audit (
    school_id, actor_id, target_id, action, details
  ) VALUES (
    v_actor.school_id, p_actor_id, p_actor_id,
    'admin_self_deletion_started',
    jsonb_build_object('previous_role', 'school_admin')
  );

  RETURN jsonb_build_object(
    'ok', true,
    'school_id', v_actor.school_id,
    'previous_role', 'school_admin',
    'role', 'student'
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.report_fam_site_error(p_event_code text, p_page_area text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_event_code is null or p_event_code not in (
    'js_runtime','unhandled_rejection','supabase_sdk_unavailable',
    'listings_load_failed','notifications_load_failed',
    'database_request_failed','auth_backend_failed'
  ) then
    return false;
  end if;
  if p_page_area is null or p_page_area not in (
    'auth','listings','notifications','database','other'
  ) then
    return false;
  end if;

  insert into private.fam_site_error_counts (hour_bucket,event_code,page_area,event_count)
  values (pg_catalog.date_trunc('hour',pg_catalog.now()),p_event_code,p_page_area,1)
  on conflict (hour_bucket,event_code,page_area)
  do update set
    event_count = least(fam_site_error_counts.event_count + 1,1000),
    updated_at = pg_catalog.now();
  return true;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.restore_admin_after_failed_self_deletion(p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_actor public.profiles%ROWTYPE;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Аккаунт администратора не указан' USING ERRCODE = '22004';
  END IF;

  SELECT * INTO v_actor
  FROM public.profiles
  WHERE id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND OR v_actor.role <> 'student' OR v_actor.school_id IS NULL THEN
    RAISE EXCEPTION 'Не удалось найти аккаунт для восстановления прав' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_actor.school_id)::bigint);

  UPDATE public.profiles
  SET role = 'school_admin'
  WHERE id = p_actor_id
    AND school_id = v_actor.school_id
    AND role = 'student';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Не удалось восстановить права администратора' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.council_admin_audit (
    school_id, actor_id, target_id, action, details
  ) VALUES (
    v_actor.school_id, p_actor_id, p_actor_id,
    'admin_self_deletion_failed_role_restored',
    jsonb_build_object('restored_role', 'school_admin')
  );

  RETURN jsonb_build_object('ok', true, 'role', 'school_admin');
END;
$function$
;
CREATE OR REPLACE FUNCTION public.review_fam_agent_idea(p_idea_id uuid, p_reviewer_id uuid, p_decision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_status text;
  v_reviewer_school_id text;
begin
  if p_idea_id is null or p_reviewer_id is null or p_decision is null
     or p_decision not in ('approved', 'rejected') then
    raise exception 'Некорректное решение по предложению.'
      using errcode = '22023';
  end if;

  select p.school_id into v_reviewer_school_id
  from public.profiles as p
  where p.id = p_reviewer_id
    and p.role = 'school_admin';

  if v_reviewer_school_id is null then
    raise exception 'Решение доступно только администратору школы.'
      using errcode = '42501';
  end if;

  update private.fam_agent_ideas as i
  set status = p_decision,
      reviewed_by = p_reviewer_id,
      reviewed_at = pg_catalog.now(),
      decision_note = case
        when p_decision = 'approved' then 'Одобрено администратором FAM'
        else 'Отклонено администратором FAM'
      end,
      updated_at = pg_catalog.now()
  where i.id = p_idea_id
    and i.school_id = v_reviewer_school_id
    and i.status = 'pending'
  returning i.status into v_status;

  if v_status is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'error_code', 'idea_not_pending'
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'status', v_status
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.review_school_admin_request(p_request_id uuid, p_reviewer_id uuid, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_request public.school_admin_requests%ROWTYPE;
  v_reviewer public.profiles%ROWTYPE;
  v_applicant public.profiles%ROWTYPE;
  v_note text;
  v_target_role text;
BEGIN
  IF p_request_id IS NULL OR p_reviewer_id IS NULL OR p_approve IS NULL THEN
    RAISE EXCEPTION 'Недостаточно данных для решения по заявке'
      USING ERRCODE = '22004';
  END IF;

  SELECT * INTO v_reviewer
  FROM public.profiles
  WHERE id = p_reviewer_id
  FOR UPDATE;

  IF NOT FOUND OR v_reviewer.role <> 'school_admin' OR v_reviewer.school_id IS NULL THEN
    RAISE EXCEPTION 'Нет прав для рассмотрения заявок'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_request
  FROM public.school_admin_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Заявка не найдена'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status <> 'reviewing' THEN
    RAISE EXCEPTION 'Сначала возьмите заявку на рассмотрение'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_request.review_started_by IS DISTINCT FROM p_reviewer_id THEN
    RAISE EXCEPTION 'Заявку может завершить только тот администратор, который начал рассмотрение'
      USING ERRCODE = '42501';
  END IF;

  IF v_request.school_id <> v_reviewer.school_id THEN
    RAISE EXCEPTION 'Можно рассматривать заявки только своей школы'
      USING ERRCODE = '42501';
  END IF;

  IF v_request.user_id = p_reviewer_id THEN
    RAISE EXCEPTION 'Нельзя подтверждать собственную заявку'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_applicant
  FROM public.profiles
  WHERE id = v_request.user_id
  FOR UPDATE;

  IF NOT FOUND OR v_applicant.role <> 'student'
     OR v_applicant.school_id <> v_request.school_id THEN
    RAISE EXCEPTION 'Данные заявителя больше не соответствуют условиям'
      USING ERRCODE = '23514';
  END IF;

  IF v_request.applicant_note = 'Администратор' THEN
    v_target_role := 'school_admin';
  ELSIF v_request.applicant_note IN (
    'Участник Ученического совета',
    'Член Ученического совета'
  ) THEN
    v_target_role := 'council_member';
  ELSE
    RAISE EXCEPTION 'В заявке указана неизвестная роль'
      USING ERRCODE = '23514';
  END IF;

  v_note := NULLIF(left(trim(coalesce(p_note, '')), 240), '');

  IF p_approve THEN
    UPDATE public.profiles
    SET role = v_target_role
    WHERE id = v_request.user_id
      AND school_id = v_request.school_id
      AND role = 'student';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Не удалось назначить роль'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  UPDATE public.school_admin_requests
  SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
      reviewed_by = p_reviewer_id,
      reviewed_at = now(),
      review_note = v_note
  WHERE id = p_request_id;

  INSERT INTO public.council_admin_audit (
    school_id, actor_id, target_id, action, details
  ) VALUES (
    v_request.school_id,
    p_reviewer_id,
    v_request.user_id,
    CASE WHEN p_approve THEN 'role_granted' ELSE 'application_rejected' END,
    jsonb_build_object(
      'assigned_role', CASE WHEN p_approve THEN v_target_role ELSE NULL END,
      'requested_role', v_request.applicant_note,
      'request_id', p_request_id
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    'assigned_role', CASE WHEN p_approve THEN v_target_role ELSE NULL END,
    'user_id', v_request.user_id,
    'school_id', v_request.school_id
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.review_school_staff_verification(p_user_id uuid, p_decision text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
declare
  v_admin public.profiles%rowtype;
  v_status text;
begin
  select * into v_admin from public.profiles where id = auth.uid();
  if not found or v_admin.role <> 'school_admin' or v_admin.school_id is null then
    raise exception 'Проверять должности может только администратор школы.' using errcode = '42501';
  end if;
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Неизвестное решение.' using errcode = '22023';
  end if;

  update public.profiles
  set staff_verification_status = p_decision
  where id = p_user_id
    and school_id = v_admin.school_id
    and person_type = 'school_staff'
    and staff_verification_status = 'pending'
  returning staff_verification_status into v_status;

  if not found then
    raise exception 'Заявка не найдена или уже рассмотрена.' using errcode = 'P0002';
  end if;
  return v_status;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.revoke_council_role(p_actor_id uuid, p_target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_target public.profiles%ROWTYPE;
  v_admin_count integer;
BEGIN
  IF p_actor_id IS NULL OR p_target_id IS NULL THEN
    RAISE EXCEPTION 'Не указаны участники операции'
      USING ERRCODE = '22004';
  END IF;

  IF p_actor_id = p_target_id THEN
    RAISE EXCEPTION 'Нельзя снимать права с собственного аккаунта'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_actor
  FROM public.profiles
  WHERE id = p_actor_id
  FOR UPDATE;

  IF NOT FOUND OR v_actor.role <> 'school_admin' OR v_actor.school_id IS NULL THEN
    RAISE EXCEPTION 'Только администратор может снимать полномочия'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_actor.school_id)::bigint);

  SELECT * INTO v_target
  FROM public.profiles
  WHERE id = p_target_id
  FOR UPDATE;

  IF NOT FOUND OR v_target.school_id IS DISTINCT FROM v_actor.school_id THEN
    RAISE EXCEPTION 'Пользователь не найден в вашей школе'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role NOT IN ('council_member', 'school_admin') THEN
    RAISE EXCEPTION 'У пользователя нет полномочий Ученического совета'
      USING ERRCODE = '22023';
  END IF;

  IF v_target.role = 'school_admin' THEN
    SELECT count(*) INTO v_admin_count
    FROM public.profiles
    WHERE school_id = v_actor.school_id
      AND role = 'school_admin';

    IF v_admin_count <= 1 THEN
      RAISE EXCEPTION 'Нельзя снять права с последнего администратора школы'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.profiles
  SET role = 'student'
  WHERE id = p_target_id
    AND school_id = v_actor.school_id
    AND role = v_target.role;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Не удалось снять полномочия'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.council_admin_audit (
    school_id, actor_id, target_id, action, details
  ) VALUES (
    v_actor.school_id,
    p_actor_id,
    p_target_id,
    'role_revoked',
    jsonb_build_object('previous_role', v_target.role)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'target_id', p_target_id,
    'previous_role', v_target.role,
    'role', 'student'
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.start_fam_agent_coder_task(p_task_id uuid, p_worker_id text, p_lease_seconds integer DEFAULT 1800)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_updated uuid;
begin
  if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then
    raise exception 'invalid coder worker';
  end if;
  update private.fam_agent_tasks as t
  set status = 'in_progress',
      started_at = coalesce(t.started_at, pg_catalog.now()),
      lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(
        secs => least(greatest(coalesce(p_lease_seconds,1800),300),1800)),
      result_summary = 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.',
      updated_at = pg_catalog.now()
  where t.id = p_task_id and t.agent_key = 'technical'
    and t.task_type = 'coder_patch_request' and t.approval_required = false
    and t.source in ('system','scheduled_audit') and t.claimed_by = p_worker_id
    and t.status = 'claimed' and t.lease_expires_at > pg_catalog.now()
  returning t.id into v_updated;
  if v_updated is null then return false; end if;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  values (v_updated,'started',p_worker_id,'Локальный анализ начат с ограниченной арендой.');
  return true;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.start_school_admin_request_review(p_request_id uuid, p_reviewer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_request public.school_admin_requests%ROWTYPE;
  v_reviewer public.profiles%ROWTYPE;
BEGIN
  IF p_request_id IS NULL OR p_reviewer_id IS NULL THEN
    RAISE EXCEPTION 'Недостаточно данных для начала рассмотрения'
      USING ERRCODE = '22004';
  END IF;

  SELECT * INTO v_reviewer
  FROM public.profiles
  WHERE id = p_reviewer_id
  FOR UPDATE;

  IF NOT FOUND OR v_reviewer.role <> 'school_admin' OR v_reviewer.school_id IS NULL THEN
    RAISE EXCEPTION 'Нет прав для рассмотрения заявок'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_request
  FROM public.school_admin_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Заявка не найдена'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Заявка уже взята на рассмотрение или закрыта'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_request.school_id <> v_reviewer.school_id THEN
    RAISE EXCEPTION 'Можно рассматривать заявки только своего лицея'
      USING ERRCODE = '42501';
  END IF;

  IF v_request.user_id = p_reviewer_id THEN
    RAISE EXCEPTION 'Нельзя рассматривать собственную заявку'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.school_admin_requests
  SET status = 'reviewing',
      review_started_by = p_reviewer_id,
      review_started_at = now()
  WHERE id = p_request_id
    AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Заявка уже взята на рассмотрение'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', 'reviewing',
    'review_started_at', now()
  );
END;
$function$
;
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON account_deletion_requests FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON account_suspensions FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON council_admin_audit FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON event_occupancy FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON event_registrations FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER release_event_seat_after_write AFTER DELETE OR UPDATE OF status ON event_registrations FOR EACH ROW EXECUTE FUNCTION private.release_event_seat();
CREATE TRIGGER reserve_event_seat_before_write BEFORE INSERT OR UPDATE OF event_id, status, user_id ON event_registrations FOR EACH ROW EXECUTE FUNCTION private.reserve_event_seat();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON events FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON fam_safety_incidents FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON favorites FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON feedbacks FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON ideas FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON listings FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON message_limits FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_guard_message_school_before_insert BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION private.fam_guard_message_school();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER guard_last_school_admin BEFORE DELETE OR UPDATE OF role, school_id ON profiles FOR EACH ROW EXECUTE FUNCTION private.guard_last_school_admin();
CREATE TRIGGER profiles_guard_identity_update BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION guard_profile_identity_update();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON school_accounts FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON school_admin_requests FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
CREATE TRIGGER fam_suspension_write_guard BEFORE INSERT OR DELETE OR UPDATE ON schools FOR EACH ROW EXECUTE FUNCTION private.reject_writes_from_suspended_accounts();
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."avatar_image_moderation_queue" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."content_rate_limits" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE ON TABLE "private"."fam_agent_daily_reports" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."fam_agent_daily_reports" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "private"."fam_agent_ideas" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."fam_agent_ideas" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE ON TABLE "private"."fam_agent_inspector_signals" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."fam_agent_inspector_signals" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE ON TABLE "private"."fam_agent_school_daily_reports" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."fam_agent_school_daily_reports" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "private"."fam_agent_task_events" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."fam_agent_task_events" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "private"."fam_agent_tasks" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."fam_agent_tasks" TO "supabase_admin";
GRANT SELECT ON TABLE "private"."fam_site_error_counts" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."fam_site_error_counts" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."idea_image_moderation_queue" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "private"."listing_image_moderation_queue" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."account_deletion_requests" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."account_deletion_requests" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."account_suspensions" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."account_suspensions" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."council_admin_audit" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."council_admin_audit" TO "supabase_admin";
GRANT SELECT ON TABLE "public"."event_occupancy" TO "anon";
GRANT SELECT ON TABLE "public"."event_occupancy" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."event_occupancy" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."event_occupancy" TO "supabase_admin";
GRANT SELECT, INSERT, DELETE ON TABLE "public"."event_registrations" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."event_registrations" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."event_registrations" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."events" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."events" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."fam_safety_incidents" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."fam_safety_incidents" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."fam_school_announcements" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."fam_school_announcements" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."fam_school_poll_votes" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."fam_school_poll_votes" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."fam_school_polls" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."fam_school_polls" TO "supabase_admin";
GRANT SELECT, INSERT, DELETE ON TABLE "public"."favorites" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."favorites" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."favorites" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."feedbacks" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."feedbacks" TO "supabase_admin";
GRANT SELECT ON TABLE "public"."ideas" TO "anon";
GRANT SELECT, DELETE ON TABLE "public"."ideas" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."ideas" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."ideas" TO "supabase_admin";
GRANT SELECT ON TABLE "public"."listings" TO "anon";
GRANT SELECT, DELETE ON TABLE "public"."listings" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."listings" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."listings" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."message_limits" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."message_limits" TO "supabase_admin";
GRANT SELECT ON TABLE "public"."messages" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."messages" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."messages" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE ON TABLE "public"."notification_reads" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."notification_reads" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."notification_reads" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."profiles" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."profiles" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."school_accounts" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."school_accounts" TO "supabase_admin";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."school_admin_requests" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."school_admin_requests" TO "supabase_admin";
GRANT SELECT ON TABLE "public"."schools" TO "anon";
GRANT SELECT ON TABLE "public"."schools" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."schools" TO "service_role";
GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE "public"."schools" TO "supabase_admin";
