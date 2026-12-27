// Disposable SQL -> actual Edge bridge -> governance report. No production network.
import { fetchModerationSummary } from "../../scripts/fam-governance-bridge.mjs";
import { buildModeratorRecommendations, summarizeStaffCoverage } from "../../scripts/fam-agent-governance.mjs";

Deno.test("moderator aggregate reaches staff report without source identifiers", async () => {
  if (Deno.env.get("GITHUB_ACTIONS") !== "true" || Deno.env.get("FAM_DISPOSABLE_DB_TEST") !== "1" ||
      Deno.env.get("PGHOST") !== "localhost" || Deno.env.get("PGDATABASE") !== "postgres" ||
      Deno.env.get("PGUSER") !== "postgres") throw new Error("disposable_database_required");
  const handlers: Array<(request: Request) => Promise<Response>> = [];
  const originalFetch = globalThis.fetch;
  const originalServe = Deno.serve;
  const env = ["SUPABASE_URL", "SUPABASE_SECRET_KEYS", "FAM_AGENT_WORKER_TOKEN", "FAM_AGENT_QA_TOKEN"];
  const previous = env.map(key => Deno.env.get(key));
  try {
    Deno.env.set("SUPABASE_URL", "http://synthetic.invalid");
    Deno.env.set("SUPABASE_SECRET_KEYS", "synthetic-only-key");
    Deno.env.set("FAM_AGENT_WORKER_TOKEN", "synthetic-worker-token");
    Deno.env.set("FAM_AGENT_QA_TOKEN", "synthetic-qa-token");
    Object.defineProperty(Deno, "serve", { configurable: true, writable: true,
      value: (handler: (request: Request) => Promise<Response>) => handlers.push(handler) });
    globalThis.fetch = async (input, init) => {
      if (String(input) !== "http://synthetic.invalid/rest/v1/rpc/get_fam_moderation_aggregate_summary" ||
          new Headers(init?.headers).get("apikey") !== "synthetic-only-key" ||
          String(init?.body) !== "{}") throw new Error("unexpected_network");
      const result = await new Deno.Command("psql", { args: ["-X", "-qAt", "-v", "ON_ERROR_STOP=1",
        "-c", "set role service_role; select coalesce(json_agg(t),'[]'::json) from public.get_fam_moderation_aggregate_summary() t;"] }).output();
      if (!result.success) throw new Error("synthetic_sql_failed");
      return new Response(result.stdout, { headers: { "Content-Type": "application/json" } });
    };
    await import("../../supabase/functions/fam-agent-coder-bridge/index.ts?moderator-rehearsal");
    if (handlers.length !== 1) throw new Error("bridge_handler_missing");
    const summary = await fetchModerationSummary({
      url: "https://synthetic.invalid/bridge", token: "synthetic-worker-token",
      fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) => handlers[0](new Request(input, init))) as typeof fetch,
    });
    // JavaScript helpers accept validated aggregate objects.
    const recommendations = buildModeratorRecommendations as unknown as (value: typeof summary) => unknown[];
    const staffCoverage = summarizeStaffCoverage as unknown as (value: {
      moderationLink: string; moderationSummary: typeof summary
    }) => Array<{ key: string; status: string }>;
    if (summary.total_bucket !== "5_9" || summary.categories.length !== 1 ||
        summary.categories[0].category !== "targeted_harassment" ||
        recommendations(summary).length !== 1) throw new Error("unexpected_report");
    const serialized = JSON.stringify(summary);
    if (/school_id|actor_id|target_id|fingerprint|excerpt|example\.invalid|personal_data_in_image/.test(serialized)) {
      throw new Error("source_data_exposed");
    }
    const coverage = staffCoverage({ moderationLink: "connected", moderationSummary: summary });
    if (!coverage.some((row: { key: string; status: string }) => row.key === "moderator" && row.status === "evidence_found")) {
      throw new Error("moderator_evidence_missing");
    }
  } finally {
    globalThis.fetch = originalFetch;
    Object.defineProperty(Deno, "serve", { configurable: true, writable: true, value: originalServe });
    env.forEach((key, index) => previous[index] === undefined ? Deno.env.delete(key) : Deno.env.set(key, previous[index]!));
  }
});
