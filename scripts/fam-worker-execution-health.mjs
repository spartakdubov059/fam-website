export function validateWorkerExecutionHealth(body) {
  const h = body?.health;
  if (body?.ok !== true || !h || Object.keys(h).length !== 3 ||
      !["warming", "healthy", "partial", "stale", "unknown"].includes(h.state) ||
      !Number.isSafeInteger(h.consecutive_failures) || h.consecutive_failures < 0 ||
      h.consecutive_failures > 1000 || typeof h.recent_failure !== "boolean") {
    throw new Error("invalid_worker_execution_health");
  }
  return Object.freeze({ state: h.state, consecutive_failures: h.consecutive_failures, recent_failure: h.recent_failure });
}

export async function fetchWorkerExecutionHealth({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12) {
    throw new Error("worker_execution_health_unavailable");
  }
  const response = await fetchImpl(url, {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "worker_execution_health" }), signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("worker_execution_health_unavailable");
  return validateWorkerExecutionHealth(await response.json());
}

export function inspectWorkerExecutionHealth(health) {
  if (!health) return { code: "worker_execution_health_unavailable", severity: "medium", count: 1,
    message: "Подтверждение фактического запуска работника недоступно." };
  if (health.state === "stale" || (health.state === "partial" && health.consecutive_failures >= 2)) {
    return { code: "worker_execution_failure", severity: "high", count: Math.max(1, health.consecutive_failures),
      message: "Работник не подтвердил свежий запуск или повторно завершился частично." };
  }
  if (health.state !== "healthy" || health.recent_failure) {
    return { code: "worker_execution_recent", severity: "medium", count: 1,
      message: "Есть недавний частичный сбой или ещё нет подтверждённой истории работника." };
  }
  return null;
}
