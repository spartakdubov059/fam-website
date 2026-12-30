// Actual Edge handler with synthetic RPC responses. No external network.
Deno.test("worker records real outcomes and exposes partial failures", async () => {
  const keys = ["SUPABASE_URL", "SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_SECRET_KEY", "FAM_AGENT_WORKER_TOKEN"];
  const previous = new Map(keys.map(key => [key, Deno.env.get(key)]));
  const serveDescriptor = Object.getOwnPropertyDescriptor(Deno, "serve")!;
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  let handler: ((request: Request) => Promise<Response>) | undefined;
  let mode = "healthy";
  let claimedInInvocation = false;
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  try {
    Deno.env.set("SUPABASE_URL", "http://synthetic.invalid");
    Deno.env.set("SUPABASE_SECRET_KEYS", "synthetic-opaque-key");
    Deno.env.set("FAM_AGENT_WORKER_TOKEN", "synthetic-worker-token");
    console.error = (...args: unknown[]) => { logs.push(args.join(" ")); };
    Object.defineProperty(Deno, "serve", { configurable: true, writable: true,
      value: (callback: (request: Request) => Promise<Response>) => { handler = callback; } });
    globalThis.fetch = async (input, init) => {
      if (init?.redirect !== "error" || !init.signal) throw new Error("unsafe_rpc_transport");
      const url = String(input);
      if (!url.startsWith("http://synthetic.invalid/rest/v1/rpc/")) throw new Error("unexpected_network");
      const name = url.split("/").at(-1)!;
      const body = JSON.parse(String(init?.body));
      calls.push({ name, body });
      if (name === "claim_fam_agent_tasks") {
        if (mode === "duplicate") return Response.json([{ id: "00000000-0000-4000-8000-000000000001",
          agent_key: "quality", task_type: "queue_health_check", approval_required: false }]);
        if (body.p_limit !== 1 || !(init?.signal instanceof AbortSignal)) throw new Error("unsafe_claim");
        if (!["partial", "malformed", "daily"].includes(mode) || claimedInInvocation) return Response.json([]);
        claimedInInvocation = true;
        if (mode === "daily") return Response.json([{ id: "00000000-0000-4000-8000-000000000001",
          agent_key: "orchestrator", task_type: "daily_report_digest", approval_required: false }]);
        return Response.json([{ id: "00000000-0000-4000-8000-000000000001", agent_key: "quality",
          task_type: "queue_health_check", approval_required: false }]);
      }
      if (name === "claim_fam_owner_request_triage") {
        return mode === "triage_failure" ? new Response("synthetic-private-error", { status: 500 }) : Response.json([]);
      }
      if (name === "process_fam_owner_support_handoffs") {
        if (body.p_limit !== 3) throw new Error("unsafe_support_limit");
        return mode === "support_failure" ? new Response("synthetic-private-error", { status: 500 }) : Response.json(0);
      }
      if (name === "get_fam_current_staff_queue_health") return Response.json(mode === "malformed"
        ? { queued: 0 } : { queued: 0, claimed: 0, in_progress: 0, failed_last_24h: 0,
          expired_leases: 0, oldest_queued_minutes: 0 });
      if (name === "get_fam_agent_task_daily_digest" && mode === "daily") return Response.json({
        report_date: "2026-12-27", active_listings: 0, new_listings_24h: 0, pending_ideas: 0,
        queued_tasks: 0, completed_tasks_24h: 0, blocked_tasks_24h: 0, failed_tasks_24h: 0,
        staff_digest: ["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]
          .map(role => ({ role, active: 0, completed_24h: 1, failed_or_blocked_24h: 0, plans_24h: 0 })),
      });
      if (name === "finish_fam_agent_task") return Response.json(mode === "daily" || mode === "duplicate");
      if (name === "record_fam_worker_execution") {
        return mode === "heartbeat_failure" ? new Response("synthetic-private-error", { status: 500 }) : Response.json(true);
      }
      throw new Error("unexpected_rpc");
    };
    await import("../../supabase/functions/fam-agent-worker/index.ts?runtime-test");
    if (!handler) throw new Error("handler_not_registered");
    const invoke = (token = "synthetic-worker-token", origin?: string) => {
      const headers = new Headers({ "content-type": "application/json", "x-fam-agent-token": token });
      if (origin) headers.set("origin", origin);
      return handler!(new Request("http://worker.invalid", { method: "POST", headers, body: "{}" }));
    };
    const oversized = await handler!(new Request("http://worker.invalid", {
      method: "POST", headers: { "x-fam-agent-token": "synthetic-worker-token" }, body: "x".repeat(4096),
    }));
    if (oversized.status !== 413 || calls.length) throw new Error("oversized_body_processed");
    if ((await invoke("wrong")).status !== 401 || calls.length) throw new Error("auth_not_enforced");
    if ((await invoke(undefined, "https://example.invalid")).status !== 403 || calls.length) throw new Error("origin_not_rejected");
    if ((await invoke()).status !== 200 || calls.at(-1)?.body.p_outcome !== "ok") throw new Error("healthy_not_recorded");
    mode = "daily";
    claimedInInvocation = false;
    if ((await invoke()).status !== 200) throw new Error("daily_digest_not_saved");
    const daily = calls.filter(call => call.name === "finish_fam_agent_task").at(-1)?.body.p_summary;
    if (typeof daily !== "string" || !daily.includes("Босс 0/1/0/0") ||
        !daily.includes("Советник по развитию") || daily.length > 2000) throw new Error("daily_staff_missing");
    mode = "duplicate";
    const beforeDuplicate = calls.filter(call => call.name === "finish_fam_agent_task").length;
    const duplicate = await invoke();
    const duplicateBody = await duplicate.json();
    if (duplicate.status !== 503 || !duplicateBody.queue_unavailable || duplicateBody.completed !== 1 ||
        calls.filter(call => call.name === "finish_fam_agent_task").length !== beforeDuplicate + 1) {
      throw new Error("duplicate_claim_processed");
    }
    mode = "partial";
    claimedInInvocation = false;
    const partial = await invoke();
    const result = await partial.json();
    if (partial.status !== 503 || result.unsaved !== 1 || calls.at(-1)?.body.p_outcome !== "partial") throw new Error("partial_not_recorded");
    mode = "malformed";
    claimedInInvocation = false;
    const finishCalls = calls.filter(call => call.name === "finish_fam_agent_task").length;
    if ((await invoke()).status !== 503 ||
        calls.filter(call => call.name === "finish_fam_agent_task").length !== finishCalls) {
      throw new Error("malformed_aggregate_accepted");
    }
    mode = "triage_failure";
    if ((await invoke()).status !== 503 || calls.at(-1)?.body.p_outcome !== "partial") throw new Error("triage_failure_hidden");
    mode = "support_failure";
    const support = await invoke();
    if (support.status !== 503 || !(await support.json()).support_unavailable) throw new Error("support_failure_hidden");
    mode = "heartbeat_failure";
    if ((await invoke()).status !== 500) throw new Error("heartbeat_failure_hidden");
    if (logs.some(line => line.includes("synthetic-private-error") || line.includes("synthetic-worker-token"))) {
      throw new Error("private_error_logged");
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    Object.defineProperty(Deno, "serve", serveDescriptor);
    for (const [key, value] of previous) {
      if (value === undefined) Deno.env.delete(key); else Deno.env.set(key, value);
    }
  }
});
