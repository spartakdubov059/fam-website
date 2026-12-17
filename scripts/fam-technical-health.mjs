// Fixed aggregate only. Missing observations are never interpreted as healthy.
export function inspectTechnicalHealth(body) {
  const h = body?.health;
  if (body?.ok !== true || !h || Object.keys(h).length !== 2 ||
      !["unobserved","stale","healthy","issue","repeated_issue"].includes(h.state) ||
      !Number.isSafeInteger(h.consecutive_issues) || h.consecutive_issues < 0 || h.consecutive_issues > 1000 ||
      (h.state === "healthy" && h.consecutive_issues !== 0) ||
      (h.state === "issue" && h.consecutive_issues !== 1) ||
      (h.state === "repeated_issue" && h.consecutive_issues < 2)) {
    throw new Error("invalid_technical_health");
  }
  if (h.state === "repeated_issue") return { code: "technical_health_repeated", severity: "high",
    count: h.consecutive_issues, message: "Техническая проверка повторно обнаружила проблемы инфраструктуры или расписаний." };
  if (h.state !== "healthy") return { code: "technical_health_" + h.state, severity: "medium", count: 1,
    message: "Техническое состояние требует проверки: " + h.state };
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
