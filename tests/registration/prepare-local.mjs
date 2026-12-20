// Build a minimal isolated schema with actual application trigger functions.
import { readFileSync } from "node:fs";
const migration = readFileSync(new URL("../../supabase/migrations/20261116120000_fam_person_types_and_school_applicant_privacy.sql", import.meta.url), "utf8");
function definition(name) {
  const pattern = new RegExp("create or replace function public\\." + name + "\\(\\)[\\s\\S]*?\\$function\\$;", "i");
  const result = migration.match(pattern);
  if (!result) throw new Error("Missing function " + name);
  return result[0];
}
console.log([
"create table public.schools (id text primary key);",
"insert into public.schools values ('lyceum_3');",
"create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, school_id text references public.schools(id), role text not null default 'student', first_name text, last_name text, class_name text, person_type text, staff_position text, staff_verification_status text);",
"alter table public.profiles enable row level security;",
"grant select, update on public.profiles to authenticated;",
"create policy own_read on public.profiles for select to authenticated using (auth.uid() = id);",
"create policy own_update on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);",
definition("handle_new_user"),
"create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();",
definition("guard_profile_identity_update"),
"create trigger profiles_guard_identity_update before update on public.profiles for each row execute function public.guard_profile_identity_update();"
].join("\n"));
