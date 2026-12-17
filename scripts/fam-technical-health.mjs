import { validateTechnicalHealth } from "../supabase/functions/_shared/fam-technical-health.mjs";
// Fixed aggregate only. Missing observations are never interpreted as healthy.
const REASONS = Object.freeze({
  extensions: "расширения",
  schedule: "настройки расписаний",
  cron_execution: "фактические запуски расписаний",
  rpc_permissions: "права технических процедур",
});
export function inspectTechnicalHealth(body) {
  if (body?.ok !== true) throw new Error("invalid_technical_health");
  const h = validateTechnicalHealth(body.health);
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
