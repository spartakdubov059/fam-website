-- Isolated PostgreSQL fixture. Never run against a production database.
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create schema private;
create table auth.users(id uuid primary key);
create table public.profiles(id uuid primary key references auth.users, school_id text, role text);
create table public.listings(
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users, title text, description text, category text,
  price_text text, image_url text, status text, photo_status text default 'none',
  moderation_status text, is_event boolean, school_id text, event_date date,
  event_time time, event_type text, max_seats integer
);
