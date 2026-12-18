const AGENTS = new Set(["orchestrator", "technical", "database", "moderation", "safety", "quality", "growth"]);
const HANDOFF_ROLES = new Set(["orchestrator", "safety", "legal", "growth"]);
export function validateStaffHandoffs(rows) {
  if (!Array.isArray(rows) || rows.length !== HANDOFF_ROLES.size ||
      new Set(rows.map(row => row?.role_key)).size !== HANDOFF_ROLES.size ||
      rows.some(row => !row || Object.keys(row).length !== 2 || !HANDOFF_ROLES.has(row.role_key) ||
        (row.observed !== true && row.observed !== null))) throw new Error("invalid_staff_handoffs");
  return Object.freeze(Object.fromEntries(rows.map(row => [row.role_key, row.observed])));
}
export async function fetchStaffHandoffs({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12)
    throw new Error("staff_handoffs_unavailable");
  const response = await fetchImpl(url, { method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "staff_handoff_evidence" }), signal: AbortSignal.timeout(15_000) });
  if (!response?.ok) throw new Error("staff_handoffs_unavailable");
  const body = await response.json();
  if (body?.ok !== true) throw new Error("staff_handoffs_unavailable");
  return validateStaffHandoffs(body.rows);
}
export function validateStaffDeadlines(rows) {
  if (!Array.isArray(rows) || rows.length > AGENTS.size) throw new Error("invalid_staff_deadlines");
  const seen = new Set();
  return rows.map(row => {
    if (!row || Object.keys(row).length !== 3 || !AGENTS.has(row.agent_key) || seen.has(row.agent_key) ||
        !Number.isSafeInteger(row.overdue_queued) || row.overdue_queued < 0 || row.overdue_queued > 10_000_000 ||
        !Number.isSafeInteger(row.expired_leases) || row.expired_leases < 0 || row.expired_leases > 10_000_000) {
      throw new Error("invalid_staff_deadlines");
    }
    seen.add(row.agent_key);
    return Object.freeze({ agent_key: row.agent_key, overdue_queued: row.overdue_queued, expired_leases: row.expired_leases });
  });
}
export async function fetchStaffDeadlines({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12) {
    throw new Error("staff_deadlines_unavailable");
  }
  const response = await fetchImpl(url, {
    method: "POST", headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "staff_deadlines" }), signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("staff_deadlines_unavailable");
  const body = await response.json();
  if (body?.ok !== true) throw new Error("staff_deadlines_unavailable");
  return validateStaffDeadlines(body.rows);
}
export function formatStaffDeadlines(rows) {
  if (!Array.isArray(rows)) return "Агрегаты сроков недоступны.";
  const signals = rows.filter(row => row.overdue_queued || row.expired_leases);
  if (!signals.length) return "В доступной очереди просроченных аренд и ожидания свыше трёх часов не найдено.";
  return signals.map(row => "- " + row.agent_key + ": ожидание свыше 3 часов " + row.overdue_queued +
    ", истёкшие аренды " + row.expired_leases).join("\n") +
    "\nПорог служит сигналом для проверки. Переназначение допускается только после истечения аренды и в пределах лимита попыток.";
}
