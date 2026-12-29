// Exercise the actual Edge handler with an in-memory RPC stub. No network or
// production credentials are available to this test.
Deno.test("coder bridge authenticates, filters claims and redacts RPC errors", async () => {
  const keys = ["SUPABASE_URL", "SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_SECRET_KEY", "FAM_AGENT_WORKER_TOKEN", "FAM_AGENT_QA_TOKEN", "FAM_AGENT_GOVERNANCE_TOKEN"];
  const previous = new Map(keys.map(key => [key, Deno.env.get(key)]));
  const serveDescriptor = Object.getOwnPropertyDescriptor(Deno, "serve")!;
  const originalFetch = globalThis.fetch;
  let handler: ((request: Request) => Promise<Response>) | undefined;
  let mode = "claim";
  const calls: string[] = [];
  try {
    Deno.env.set("SUPABASE_URL", "http://synthetic.invalid");
    Deno.env.set("SUPABASE_SECRET_KEYS", "synthetic-opaque-key");
    Deno.env.set("FAM_AGENT_WORKER_TOKEN", "synthetic-worker-token");
    Deno.env.set("FAM_AGENT_QA_TOKEN", "synthetic-qa-token");
    Deno.env.set("FAM_AGENT_GOVERNANCE_TOKEN", "synthetic-governance-token");
    Object.defineProperty(Deno, "serve", { configurable: true, writable: true,
      value: (callback: (request: Request) => Promise<Response>) => { handler = callback; } });
    globalThis.fetch = async (input, init) => {
      if (init?.redirect !== "error" || !init.signal) throw new Error("unsafe_rpc_transport");
      const url = String(input);
      if (!url.startsWith("http://synthetic.invalid/rest/v1/rpc/")) throw new Error("unexpected_network");
      const headers = new Headers(init?.headers);
      if (headers.get("apikey") !== "synthetic-opaque-key" || headers.has("authorization")) {
        throw new Error("unexpected_key_format");
      }
      const name = url.split("/").at(-1)!;
      calls.push(name);
      if (mode === "failure") return new Response("synthetic-private-error", { status: 400 });
      if (name === "record_fam_legal_publication_observation") {
        const body = JSON.parse(String(init?.body));
        if (body.p_date !== "2026-12-17" || body.p_ids?.[0] !== "0001202612170001") throw new Error("unexpected_publication");
        return Response.json([{ observed_count: body.p_ids.length, new_count: null }]);
      }
      if (name === "list_fam_legal_observation_dates") {
        const body = JSON.parse(String(init?.body));
        if (body.p_from !== "2026-12-11" || body.p_to !== "2026-12-17") throw new Error("unexpected_range");
        return Response.json([{ publication_date: mode === "bad_dates" ? "2020-01-01" : "2026-12-17" }]);
      }
      if (name === "get_fam_qwen_qa_retry_hint") return Response.json(null);
      if (name === "list_fam_owner_pr_observations") return Response.json([]);
      if (name === "schedule_fam_qwen_qa_retry") return Response.json(true);
      if (name === "advance_fam_agent_coder_task" || name === "advance_fam_qwen_verified_tree") return Response.json(true);
      if (name === "get_fam_verified_agent_memory") {
        return Response.json([{ task_key: "audit_accessibility", outcome: "qa_passed", task_count: 2 }]);
      }
      if (name !== "claim_fam_agent_coder_tasks") throw new Error("unexpected_rpc");
      return Response.json([{
        id: "00000000-0000-4000-8000-000000000001", task_key: "owner_code_request",
        event_code: "owner_request", page_area: "other", occurrences: 0,
        task_instruction: mode === "unsafe" ? "unrecognized synthetic text" : "Добавь кнопку обратной связи на страницу проекта",
      }]);
    };
    await import("../../supabase/functions/fam-agent-coder-bridge/index.ts?runtime-test");
    if (!handler) throw new Error("handler_not_registered");
    const invoke = async (body: object, token = "synthetic-worker-token", origin?: string) => {
      const headers = new Headers({ "content-type": "application/json", "x-fam-agent-token": token });
      if (origin) headers.set("origin", origin);
      return await handler!(new Request("http://bridge.invalid", { method: "POST", headers, body: JSON.stringify(body) }));
    };
    const worker_id = "fam-agent-qwen-coder-v1-1001-1";
    const observations = { action: "owner_pr_observations" };
    if ((await invoke(observations)).status !== 403 ||
        (await invoke(observations, "synthetic-qa-token")).status !== 403 || calls.length) {
      throw new Error("owner_evidence_authority_not_separated");
    }
    if (!(await (await invoke(observations, "synthetic-governance-token")).json()).ok ||
        (await invoke({ action: "claim", worker_id }, "synthetic-governance-token")).status !== 403) {
      throw new Error("governance_scope_invalid");
    }
    calls.length = 0;
    if ((await invoke({ action: "claim", worker_id }, "wrong")).status !== 401 || calls.length) {
      throw new Error("authentication_not_enforced");
    }
    if ((await invoke({ action: "claim", worker_id }, undefined, "https://example.invalid")).status !== 403 || calls.length) {
      throw new Error("origin_not_rejected");
    }
    const qa = { action: "advance", worker_id, task_id: "00000000-0000-4000-8000-000000000001", stage: "qa_passed", candidate_tree: "b".repeat(40) };
    const pr = { ...qa, stage: "pr_created", pr_number: 4242,
      pr_url: "https://github.com/spartakdubov059/fam-website/pull/4242", commit_sha: "a".repeat(40) };
    if ((await invoke(qa)).status !== 403 ||
        (await invoke(pr)).status !== 403 ||
        (await invoke({ action: "claim", worker_id }, "synthetic-qa-token")).status !== 403 || calls.length) {
      throw new Error("worker_qa_separation_failed");
    }
    const { candidate_tree: _tree, ...withoutTree } = qa;
    if ((await invoke(withoutTree, "synthetic-qa-token")).status !== 400) throw new Error("missing_tree_accepted");
    if (!(await (await invoke(qa, "synthetic-qa-token")).json()).advanced) throw new Error("qa_stage_rejected");
    if (!(await (await invoke(pr, "synthetic-qa-token")).json()).advanced) throw new Error("pr_evidence_rejected");
    const retry = { action: "retry_qa", worker_id, task_id: qa.task_id, reason: "proposed_tests" };
    const beforeRetry = calls.length;
    if ((await invoke(retry)).status !== 403 || calls.length !== beforeRetry) throw new Error("worker_scheduled_qa_retry");
    if (!(await (await invoke(retry, "synthetic-qa-token")).json()).scheduled) throw new Error("qa_retry_rejected");
    const beforeOversized = calls.length;
    const oversized = await handler!(new Request("http://bridge.invalid", {
      method: "POST", headers: { "x-fam-agent-token": "synthetic-worker-token" }, body: "x".repeat(20000),
    }));
    if (oversized.status !== 413 || calls.length !== beforeOversized) throw new Error("oversized_body_processed");
    calls.length = 0;
    const claim = await (await invoke({ action: "claim", worker_id })).json();
    if (claim.task?.owner_template !== "feedback_button" || "task_instruction" in claim.task ||
        calls.join(",") !== "claim_fam_agent_coder_tasks,get_fam_qwen_qa_retry_hint") {
      throw new Error("invalid_claim_projection");
    }
    mode = "unsafe";
    if ((await invoke({ action: "claim", worker_id })).status !== 502) throw new Error("unsafe_claim_accepted");
    mode = "failure";
    const failure = await (await invoke({ action: "claim", worker_id })).text();
    if (failure.includes("synthetic-private-error") || !failure.includes("rpc_http_error")) {
      throw new Error("rpc_error_not_redacted");
    }
    mode = "claim";
    const memory = await (await invoke({ action: "verified_memory" })).json();
    if (memory.rows?.length !== 1 || memory.rows[0].task_count !== 2) throw new Error("invalid_memory_projection");
    const publication = { action: "legal_publication_observation", date: "2026-12-17", ids: ["0001202612170001"] };
    const beforePublication = calls.length;
    if ((await invoke({ ...publication, ids: ["0001202612160001"] })).status !== 400 ||
        calls.length !== beforePublication) throw new Error("wrong_publication_day_accepted");
    const observed = await (await invoke(publication)).json();
    if (observed.observed_count !== 1 || observed.new_count !== null) throw new Error("invalid_publication_projection");
    const fullIds = Array.from({ length: 2000 }, (_, i) => "000120261217" + String(i + 1).padStart(4, "0"));
    const full = await (await invoke({ ...publication, ids: fullIds })).json();
    if (full.observed_count !== 2000) throw new Error("full_publication_rejected");
    const beforeLargePublication = calls.length;
    if ((await invoke({ ...publication, ids: [...fullIds, "0001202612172001"] })).status !== 400 ||
        (await invoke({ action: "claim", padding: "x".repeat(3000) })).status !== 413 ||
        (await invoke({ ...publication, ids: fullIds }, "synthetic-qa-token")).status !== 413 ||
        calls.length !== beforeLargePublication) throw new Error("oversized_request_scope_invalid");
    const datesRequest = { action: "legal_publication_dates", from: "2026-12-11", to: "2026-12-17" };
    const dates = await (await invoke(datesRequest)).json();
    if (dates.dates?.join(",") !== "2026-12-17") throw new Error("invalid_legal_dates_projection");
    mode = "bad_dates";
    if ((await invoke(datesRequest)).status !== 502) throw new Error("invalid_legal_dates_accepted");
    mode = "claim";
    const warnings: string[] = [];
    const originalWarn = console.warn;
    try {
      console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
      if ((await invoke({ action: "synthetic-private-value" })).status !== 400) throw new Error("invalid_action_accepted");
    } finally { console.warn = originalWarn; }
    if (warnings.some(line => line.includes("synthetic-private-value"))) throw new Error("action_logged");
    // Misconfiguration must not silently restore worker approval authority.
    Deno.env.set("FAM_AGENT_QA_TOKEN", "synthetic-worker-token");
    await import("../../supabase/functions/fam-agent-coder-bridge/index.ts?shared-token-test");
    if ((await invoke(qa)).status !== 403) throw new Error("shared_token_accepted_for_qa");
    if ((await invoke(retry)).status !== 403) throw new Error("shared_token_accepted_for_retry");
    Deno.env.set("FAM_AGENT_GOVERNANCE_TOKEN", "synthetic-worker-token");
    await import("../../supabase/functions/fam-agent-coder-bridge/index.ts?shared-governance-test");
    if ((await invoke(observations)).status !== 403) throw new Error("shared_worker_token_accepted_for_governance");
    Deno.env.set("FAM_AGENT_QA_TOKEN", "synthetic-qa-token");
    Deno.env.set("FAM_AGENT_GOVERNANCE_TOKEN", "synthetic-qa-token");
    await import("../../supabase/functions/fam-agent-coder-bridge/index.ts?shared-qa-governance-test");
    const beforeShared = calls.length;
    if ((await invoke(observations, "synthetic-qa-token")).status !== 401 ||
        (await invoke(qa, "synthetic-qa-token")).status !== 401 || calls.length !== beforeShared) {
      throw new Error("shared_qa_token_accepted");
    }
    Deno.env.delete("FAM_AGENT_QA_TOKEN");
    Deno.env.set("FAM_AGENT_GOVERNANCE_TOKEN", "synthetic-governance-token");
    await import("../../supabase/functions/fam-agent-coder-bridge/index.ts?missing-qa-test");
    const beforeMissing = calls.length;
    if ((await invoke(qa)).status !== 403 ||
        (await invoke(qa, "synthetic-qa-token")).status !== 401 || calls.length !== beforeMissing) {
      throw new Error("missing_qa_authority_not_blocked");
    }
  } finally {
    globalThis.fetch = originalFetch;
    Object.defineProperty(Deno, "serve", serveDescriptor);
    for (const [key, value] of previous) {
      if (value === undefined) Deno.env.delete(key); else Deno.env.set(key, value);
    }
  }
});
