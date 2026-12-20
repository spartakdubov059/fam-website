-- Disposable minimal schema for the real manual-review migration.
create schema if not exists private;
create table public.profiles(id uuid primary key references auth.users(id), school_id text, role text);
create table public.listings(
 id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id),
 title text, description text, category text, price_text text, image_url text,
 status text, moderation_status text, photo_status text default 'none',
 is_event boolean, school_id text, event_date date, event_time time, event_type text, max_seats integer
);
