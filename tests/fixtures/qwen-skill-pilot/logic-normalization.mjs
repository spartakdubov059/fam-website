export function normalizeTopic(value) {
  return String(value ?? "").trim().toLowerCase();
}
