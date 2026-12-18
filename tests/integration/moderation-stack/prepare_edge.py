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
config = root / "supabase/config.toml"
with config.open("a") as out:
    out.write("\n[functions.moderate]\nverify_jwt = false\n[functions.test-config]\nverify_jwt = false\n")
p = dest / "test-config"
p.mkdir(exist_ok=True)
(p / "index.ts").write_text('Deno.serve(() => Response.json({ url: Deno.env.get("SUPABASE_URL") }));')
