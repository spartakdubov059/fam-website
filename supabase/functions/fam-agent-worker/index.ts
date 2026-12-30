import { readBoundedRequest } from "../_shared/fam-bounded-request.mjs";
import { analyzeCronRunHealth } from "./cron-health.mjs";
import { requireAggregateCount, requireReportDate, requireSiteErrorEvents } from "./aggregate-validation.mjs";
import { processOwnerTriage } from "./owner-triage.mjs";
import { workerOutcome, processQueueBatch, finishTechnicalWithConfirmation } from "./worker-outcome.mjs";
import { formatStaffDailyDigest } from "./staff-daily-digest.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const WORKER_TOKEN = Deno.env.get("FAM_AGENT_WORKER_TOKEN") ?? "";

function readDefaultKey(variable: string): string {
  const raw = Deno.env.get(variable) ?? "";
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.default === "string") return parsed.default;
  } catch {
    // Legacy Supabase service-role keys are plain strings.
  }
  return raw;
}

const SUPABASE_SECRET_KEY =
  readDefaultKey("SUPABASE_SECRET_KEYS") ||
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  Deno.env.get("SUPABASE_SECRET_KEY") ||
  "";
const LEGACY_SECRET_IS_JWT = SUPABASE_SECRET_KEY.startsWith("eyJ");
const WORKER_ID = "fam-agent-worker-v1";

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function sameSecret(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

function adminHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "apikey": SUPABASE_SECRET_KEY,
    "Content-Type": "application/json",
  };
  // New sb_secret keys are not JWTs; legacy service-role keys are.
  if (LEGACY_SECRET_IS_JWT) headers["Authorization"] = "Bearer " + SUPABASE_SECRET_KEY;
  return headers;
}

async function rpc(name: string, body: Record<string, unknown>): Promise<any> {
  let response: Response;
  let raw: string;
  try {
    response = await fetch(SUPABASE_URL + "/rest/v1/rpc/" + name, {
      method: "POST", redirect: "error",
      headers: adminHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    raw = await response.text();
  } catch {
    throw new Error("rpc_transport_unconfirmed");
  }
  let data: any = null;
  if (raw) {
    try { data = JSON.parse(raw); } catch { data = null; }
  }
  if (!response.ok) {
    console.error("fam_agent_worker_rpc_failed", JSON.stringify({ rpc: name, status: response.status }));
    throw new Error("rpc_failed");
  }
  return data;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  if (req.headers.get("origin")) return json({ ok: false, error: "origin_not_allowed" }, 403);

  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !WORKER_TOKEN) {
    return json({ ok: false, error: "worker_not_configured" }, 503);
  }

  const suppliedToken = req.headers.get("x-fam-agent-token") ?? "";
  if (!await sameSecret(suppliedToken, WORKER_TOKEN)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  const bounded = await readBoundedRequest(req, 2048);
  if (!bounded.ok) return json({ ok: false, error: bounded.code }, bounded.code === "request_too_large" ? 413 : 400);
  let limit = 3;
  try {
    const body = bounded.text ? JSON.parse(bounded.text) : null;
    if (body && Number.isInteger(body.limit)) limit = Math.min(5, Math.max(1, body.limit));
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  try {
    // Fence each invocation independently. A late response from an expired
    // invocation must not finish a task reclaimed by a newer invocation.
    const executionId = WORKER_ID + "-" + crypto.randomUUID();
    let triageUnavailable = false;
    let supportUnavailable = false;
    let ownerTriage = { claimed: 0, plans: 0, dispatched: 0, clarification: 0, unsaved: 0 };
    try {
      ownerTriage = await processOwnerTriage(rpc, WORKER_ID);
    } catch {
      triageUnavailable = true;
      console.error("fam_owner_triage_failed", JSON.stringify({ code: "triage_unavailable" }));
    }
    try {
      const count = await rpc("process_fam_owner_support_handoffs", { p_limit: 3 });
      if (!Number.isSafeInteger(count) || count < 0 || count > 3) throw new Error("invalid_support_result");
    } catch {
      supportUnavailable = true;
      console.error("fam_owner_support_failed", JSON.stringify({ code: "support_unavailable" }));
    }
    // Fixed codes only. Never log exception messages, task identifiers or payloads.
    const queueDiagnostics: Record<string, number> = {};
    const batch = await processQueueBatch(limit, () => rpc("claim_fam_agent_tasks", {
      p_worker_id: executionId, p_limit: 1, p_lease_seconds: 120,
    }), async (task: any) => {
      const queueHealthTask = task?.agent_key === "quality" &&
        task?.task_type === "queue_health_check" &&
        task?.approval_required === false;
      const dailyReportTask = task?.agent_key === "orchestrator" &&
        task?.task_type === "daily_report_digest" &&
        task?.approval_required === false;
      const systemHealthTask = task?.agent_key === "technical" &&
        task?.task_type === "system_health_check" &&
        task?.approval_required === false;
      const siteErrorTask = task?.agent_key === "technical" &&
        task?.task_type === "site_error_digest" &&
        task?.approval_required === false;
      const safeTask = queueHealthTask || dailyReportTask || systemHealthTask || siteErrorTask;

      let status: "completed" | "blocked" = "blocked";
      let summary = "Задача остановлена: её тип не входит в разрешённый список безопасного исполнителя.";

      let technicalEvidence: { healthy: boolean; reasons: string[] } | null = null;
      const count = requireAggregateCount;

      if (queueHealthTask) {
        // This RPC returns aggregate queue counts only; it never reads task payloads or student content.
        const health = await rpc("get_fam_current_staff_queue_health", {});
        if (!health || typeof health !== "object" || Array.isArray(health)) {
          throw new Error("invalid_queue_health_response");
        }

        const queued = count(health.queued);
        const claimed = count(health.claimed);
        const inProgress = count(health.in_progress);
        const failedLast24h = count(health.failed_last_24h);
        const expiredLeases = count(health.expired_leases);
        const oldestQueuedMinutes = count(health.oldest_queued_minutes);

        status = "completed";
        summary = "Аудит очереди завершён. " +
          "Ожидают: " + queued + "; захвачены: " + claimed + "; выполняются: " + inProgress + "; " +
          "ошибки за 24 часа: " + failedLast24h + "; просроченные аренды: " + expiredLeases + "; " +
          "возраст старейшей ожидающей задачи, минут: " + oldestQueuedMinutes + ". " +
          "Содержимое задач и личные данные не читались.";
      } else if (dailyReportTask) {
        // The RPC verifies this task is currently leased to this worker and returns an allowlisted
        // operational-only digest. Safety and account-related metrics are intentionally excluded.
        const digest = await rpc("get_fam_agent_task_daily_digest", {
          p_task_id: task.id,
          p_worker_id: executionId,
        });
        if (!digest || typeof digest !== "object" || Array.isArray(digest)) {
          throw new Error("daily_report_digest_unavailable");
        }

        const reportDate = requireReportDate(digest.report_date);
        status = "completed";
        summary = "Ежедневная операционная сводка FAM за " + reportDate + ". " +
          "Активных объявлений: " + count(digest.active_listings) + "; новых за сутки: " +
          count(digest.new_listings_24h) + "; предложений ждут решения: " + count(digest.pending_ideas) + "; " +
          "задач в очереди: " + count(digest.queued_tasks) + "; выполнено задач за сутки: " +
          count(digest.completed_tasks_24h) + "; заблокировано за сутки: " +
          count(digest.blocked_tasks_24h) + "; ошибок за сутки: " + count(digest.failed_tasks_24h) + ". " +
          "Использованы только агрегированные рабочие показатели; личные данные, сообщения, " +
          "объявления, сигналы безопасности и обращения по аккаунтам не читались. " +
          (formatStaffDailyDigest(digest.staff_digest) ?? "Разбивка по сотрудникам не подтверждена.");
      } else if (systemHealthTask) {
        // The RPC exposes fixed infrastructure metadata and aggregate counters only.
        // It verifies that this exact task is leased to the current worker.
        const health = await rpc("get_fam_agent_task_system_health", {
          p_task_id: task.id,
          p_worker_id: executionId,
        });
        if (!health || typeof health !== "object" || Array.isArray(health)) {
          throw new Error("system_health_result_unavailable");
        }

        const extensions = health.extensions && typeof health.extensions === "object"
          ? health.extensions
          : {};
        const jobs = Array.isArray(health.scheduled_jobs) ? health.scheduled_jobs : [];
        const permissions = health.rpc_permissions && typeof health.rpc_permissions === "object"
          ? health.rpc_permissions
          : {};
        // The legacy system-health RPC includes global queue counts. Reports for
        // this project must use the same scope as the staff digest.
        const queue = await rpc("get_fam_current_staff_queue_health", {});
        if (!queue || typeof queue !== "object" || Array.isArray(queue)) {
          throw new Error("invalid_queue_health_response");
        }
        const extensionChecks = [extensions.pg_cron, extensions.pg_net];
        const installedExtensions = extensionChecks.filter((item: any) => item?.installed === true).length;
        const activeSchedules = jobs.filter((item: any) =>
          item?.active === true && item?.schedule_matches === true
        ).length;
        const cronHealth = analyzeCronRunHealth(jobs, Date.now());
        const rpcChecks = Object.values(permissions).filter((value) => value === true).length;
        const rpcTotal = Object.keys(permissions).length;
        // The database RPC checks configuration; this second check verifies the latest real
        // pg_cron executions so an enabled but failing/stale schedule is never reported healthy.
        const overallOk = health.overall_ok === true && cronHealth.ok;
        const reasons = [
          ...(health.extensions_ok !== true ? ["extensions"] : []),
          ...(health.schedules_ok !== true ? ["schedule"] : []),
          ...(!cronHealth.ok ? ["cron_execution"] : []),
          ...(health.rpc_permissions_ok !== true ? ["rpc_permissions"] : []),
        ];
        // Unknown failure modes must not be stored as a healthy observation.
        if (!overallOk && reasons.length === 0) throw new Error("technical_health_reason_unavailable");
        const queued = count(queue.queued);
        const expiredLeases = count(queue.expired_leases);
        const failedLast24h = count(queue.failed_last_24h);

        technicalEvidence = { healthy: overallOk, reasons };
        const cronIssues = cronHealth.issues.slice(0, 4).map((issue) =>
          issue.job + ": " + issue.reason
        );
        const moreCronIssues = Math.max(0, cronHealth.issues.length - cronIssues.length);

        status = "completed";
        summary = "Техническая проверка FAM: " +
          (overallOk ? "критические проверки пройдены. " : "обнаружены технические замечания. ") +
          "Расширения установлены: " + installedExtensions + "/2; расписания активны и соответствуют настройкам: " +
          activeSchedules + "/" + jobs.length + "; последние запуски Cron подтверждены: " +
          cronHealth.successful + "/" + cronHealth.checked + "; проблем расписаний: " +
          cronHealth.issues.length + "; права RPC: " + rpcChecks + "/" + rpcTotal + "; " +
          "задач в очереди: " + queued + "; просроченных блокировок: " + expiredLeases +
          "; ошибок задач за сутки: " + failedLast24h + ". " +
          (cronIssues.length ? "Проблемы последних запусков: " + cronIssues.join("; ") +
            (moreCronIssues ? "; и ещё " + moreCronIssues : "") + ". " : "") +
          "Проверялись только служебные настройки и агрегаты; пользовательские данные не читались.";
      } else if (siteErrorTask) {
        // Read only fixed, aggregated event counters; no text, identifiers, URLs, or stack traces are stored.
        const digest = await rpc("get_fam_agent_task_site_error_digest", {
          p_task_id: task.id,
          p_worker_id: executionId,
        });
        if (!digest || typeof digest !== "object" || Array.isArray(digest)) {
          throw new Error("site_error_digest_unavailable");
        }

        const total24h = count(digest.total_events_24h);
        const lastHour = count(digest.events_last_hour);
        const details = requireSiteErrorEvents(digest.events).slice(0, 6).map((item: any) =>
          item.event_code + "/" + item.page_area + ": " + item.occurrences
        ).join("; ");

        status = "completed";
        summary = "Проверка клиентских ошибок FAM: за 24 часа зарегистрировано " +
          total24h + " событий, за последний час — " + lastHour + ". " +
          (details ? "Категории: " + details + ". " : "") +
          "Собраны только агрегированные коды ошибок и разделы; личные данные не собирались.";
      }
      if (systemHealthTask && !technicalEvidence) throw new Error("technical_evidence_missing");
      const saved = systemHealthTask && technicalEvidence
        ? await finishTechnicalWithConfirmation(rpc, {
          p_task_id: task.id, p_worker_id: executionId, p_healthy: technicalEvidence.healthy,
          p_reasons: technicalEvidence.reasons, p_summary: summary,
        })
        : await rpc("finish_fam_agent_task", {
          p_task_id: task.id, p_worker_id: executionId, p_status: status, p_summary: summary,
        });

      return saved === true ? status : "unsaved";
    }, (code: string) => {
      queueDiagnostics[code] = (queueDiagnostics[code] || 0) + 1;
    });

    const outcome = workerOutcome({ ...batch, ownerTriage, triageUnavailable, supportUnavailable });
    if (outcome.status !== 200) console.error("fam_worker_outcome", JSON.stringify({
      code: "worker_partial_failure", queue_diagnostics: queueDiagnostics,
    }));
    // Record only a fixed outcome. If the database cannot be reached, the
    // missing heartbeat becomes stale in the control tower.
    const recorded = await rpc("record_fam_worker_execution", { p_outcome: outcome.status === 200 ? "ok" : "partial" });
    if (recorded !== true) return json({ ok: false, error: "worker_health_not_recorded" }, 503);
    return json(outcome.body, outcome.status);
  } catch {
    return json({ ok: false, error: "worker_execution_failed" }, 500);
  }
});
