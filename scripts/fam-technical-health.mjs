// Fixed aggregate only. Missing observations are never interpreted as healthy.
const REASONS = Object.freeze({
  extensions: "расширения",
  schedule: "настройки расписаний",
  cron_execution: "фактические запуски расписаний",
  rpc_permissions: "права технических процедур",
});
export function inspectTechnicalHealth(body) {
  const h = body?.health;
  if (body?.ok !== true || !h || Object.keys(h).length !== 3 ||
      !["unobserved","stale","healthy","issue","repeated_issue"].includes(h.state) ||
      !Array.isArray(h.reasons) || h.reasons.length > 4 ||
      h.reasons.some(reason => typeof reason !== "string" || !Object.hasOwn(REASONS, reason)) ||
      new Set(h.reasons).size !== h.reasons.length ||
      (h.state === "healthy" && h.reasons.length !== 0) ||
      (["issue","repeated_issue"].includes(h.state) && h.reasons.length === 0) ||
      !Number.isSafeInteger(h.consecutive_issues) || h.consecutive_issues < 0 || h.consecutive_issues > 1000 ||
      (h.state === "healthy" && h.consecutive_issues !== 0) ||
      (h.state === "issue" && h.consecutive_issues !== 1) ||
      (h.state === "repeated_issue" && h.consecutive_issues < 2)) {
    throw new Error("invalid_technical_health");
  }
  const reasons = h.reasons.map(reason => REASONS[reason]).join(", ");
  if (h.state === "repeated_issue") return { code: "technical_health_repeated", severity: "high",
    count: h.consecutive_issues, message: "Повторные технические проблемы: " + reasons + "." };
  if (h.state !== "healthy") return { code: "technical_health_" + h.state, severity: "medium", count: 1,
    message: "Техническое состояние требует проверки: " + h.state + (reasons ? "; " + reasons : "") };
  return null;
}
export async function fetchTechnicalHealth({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12)
    throw new Error("technical_health_unavailable");
  const response = await fetchImpl(url, { method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "technical_health" }), signal: AbortSignal.timeout(15000) });
  if (!response?.ok) throw new Error("technical_health_unavailable");
  return inspectTechnicalHealth(await response.json());
}
