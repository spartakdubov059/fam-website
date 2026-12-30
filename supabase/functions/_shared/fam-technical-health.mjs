// The bridge and control tower share the same bounded, non-personal contract.
export const TECHNICAL_HEALTH_REASONS = Object.freeze(["extensions","schedule","cron_execution","rpc_permissions"]);
export function validateTechnicalHealth(h) {
  if (!h || Object.keys(h).length !== 3 ||
      !["unobserved","stale","healthy","issue","repeated_issue"].includes(h.state) ||
      !Array.isArray(h.reasons) || h.reasons.length > 4 ||
      h.reasons.some(reason => typeof reason !== "string" || !TECHNICAL_HEALTH_REASONS.includes(reason)) ||
      new Set(h.reasons).size !== h.reasons.length ||
      (h.state === "healthy" && h.reasons.length !== 0) ||
      (["issue","repeated_issue"].includes(h.state) && h.reasons.length === 0) ||
      !Number.isSafeInteger(h.consecutive_issues) || h.consecutive_issues < 0 || h.consecutive_issues > 1000 ||
      (["healthy","unobserved"].includes(h.state) && (h.consecutive_issues !== 0 || h.reasons.length !== 0)) ||
      (h.state === "issue" && h.consecutive_issues !== 1) ||
      (h.state === "repeated_issue" && h.consecutive_issues < 2)) {
    throw new Error("invalid_technical_health");
  }
  return Object.freeze({ state: h.state, consecutive_issues: h.consecutive_issues, reasons: Object.freeze([...h.reasons]) });
}
