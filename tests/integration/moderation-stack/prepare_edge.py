"""Prepare test-only Edge Functions in a disposable local Supabase directory."""
import pathlib
import shutil
import sys
root = pathlib.Path(sys.argv[1])
source = pathlib.Path("supabase/functions")
dest = root / "supabase/functions"
shutil.copytree(source, dest, dirs_exist_ok=True)
moderate = dest / "moderate"
for filename in ("index.ts", "dispute-reviewer.ts"):
    p = moderate / filename
    text = p.read_text()
    count = text.count('fetch("https://api.openai.com/')
    if not count:
        raise SystemExit("Expected provider calls missing: " + filename)
    text = 'import { fakeProviderFetch } from "./test-provider.ts";\n' + text.replace(
        'fetch("https://api.openai.com/', 'fakeProviderFetch("https://api.openai.com/')
    p.write_text(text)
(moderate / "test-provider.ts").write_text("""
export async function fakeProviderFetch(url: string, options: RequestInit): Promise<Response> {
  const body = String(options.body ?? "");
  if (!url.startsWith("https://api.openai.com/")) throw new Error("unexpected provider");
  if (body.includes("TEST_IMAGE_520") && body.includes("image_url")) return new Response("{}", { status: 520 });
  if (body.includes("TEST_PROVIDER_DOWN")) return new Response("{}", { status: 503 });
  if (body.includes("TEST_PROVIDER_520")) return new Response("{}", { status: 520 });
  if (body.includes("TEST_PROVIDER_LIMIT")) return new Response("{}", { status: 429 });
  if (body.includes("TEST_PROVIDER_TIMEOUT")) throw new DOMException("synthetic", "TimeoutError");
  if (url.endsWith("/chat/completions") && body.includes("idea_to_review")) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ decision: "approve", reason_code: "constructive_idea" }) } }] });
  }
  if (url.endsWith("/moderations")) return Response.json({ results: [{ flagged: false, categories: {} }] });
  return new Response("{}", { status: 503 });
}
""")
# The local Supabase runtime injects an internal HTTP API URL and does not pass
# custom env-file values to edge functions. In this disposable copy only, use
# a canonical test HTTPS origin for persisted image references; all Storage API
# traffic still targets the local SUPABASE_URL.
council = dest / "council-management" / "index.ts"
council_text = council.read_text()
needle = 'const STORAGE_PUBLIC_URL = (Deno.env.get("FAM_STORAGE_PUBLIC_URL") ?? SUPABASE_URL).replace(/\\/$/, "");'
if needle not in council_text:
    raise SystemExit("Canonical storage origin setting missing from council function")
council.write_text(council_text.replace(needle, 'const STORAGE_PUBLIC_URL = "https://test-project.supabase.co";'))
config = root / "supabase/config.toml"
with config.open("a") as out:
    out.write("\n[functions.moderate]\nverify_jwt = false\n[functions.test-config]\nverify_jwt = false\n[functions.fam-listing-image-worker]\nverify_jwt = false\n")
p = dest / "test-config"
p.mkdir(exist_ok=True)
(p / "index.ts").write_text('Deno.serve(() => Response.json({ url: Deno.env.get("SUPABASE_URL") }));')

# Reuse the actual queue SQL without running historical cron or production URLs.
old = pathlib.Path("supabase/migrations/20261110210025_add_persistent_listing_image_review_queue.sql").read_text()
new = pathlib.Path("supabase/migrations/20261112140000_fam_media_resilience_and_student_identity.sql").read_text()
listing = old[old.index("create table if not exists private.listing_image_moderation_queue"):old.index("create or replace function public.claim_listing_image_moderation_tasks")]
updated = new[new.index("create or replace function public.claim_listing_image_moderation_tasks"):new.index("revoke all on function public.enqueue_listing_image_moderation_task")]
avatar = new[new.index("-- Private queue for avatars"):new.index("-- Retryable image-provider failures")]
(root / "queue-fixture.sql").write_text(
    "alter table public.profiles add column pending_avatar_request_id uuid;\n"
    + listing + updated + avatar + """
revoke all on function public.enqueue_listing_image_moderation_task(uuid,text,text,text,text,text,text,boolean,date,time without time zone,text,integer) from public,anon,authenticated;
revoke all on function public.claim_listing_image_moderation_tasks(integer,integer) from public,anon,authenticated;
revoke all on function public.finish_listing_image_moderation_task(uuid,text,text,text,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.enqueue_listing_image_moderation_task(uuid,text,text,text,text,text,text,boolean,date,time without time zone,text,integer) to service_role;
grant execute on function public.claim_listing_image_moderation_tasks(integer,integer) to service_role;
grant execute on function public.finish_listing_image_moderation_task(uuid,text,text,text,integer,text,boolean) to service_role;
-- Test-only clock control for exercising lease reclamation without sleeping.
create function public.test_make_listing_due(p_listing uuid) returns void
language sql security definer set search_path=pg_catalog,public,private as $$
  update private.listing_image_moderation_queue set next_attempt_at=now()-interval '1 second',
    locked_until=case when status='processing' then now()-interval '1 second' else null end
  where listing_id=p_listing;
$$;
revoke all on function public.test_make_listing_due(uuid) from public,anon,authenticated;
grant execute on function public.test_make_listing_due(uuid) to service_role;
notify pgrst, 'reload schema';
""")

generated = (root / "queue-fixture.sql").read_text()
if "private as " + chr(36) * 2 not in generated or chr(36) * 2 + ";" not in generated:
    raise SystemExit("Invalid SQL quoting in isolated lease helper")
