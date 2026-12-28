// Only fixed role labels and bounded numeric counters can enter the worker report.
const roles = Object.freeze([
  ["orchestrator","Босс"], ["safety","Проверяющий"], ["legal","Юрист"],
  ["technical","Техническая очередь (включая проверки без Qwen)"], ["quality","Испытатель"], ["integrator","Связной"],
  ["recruiter","Советник"], ["moderation","Надзиратель"], ["growth","Советник по развитию"],
]);
const fields = ["role","active","completed_24h","failed_or_blocked_24h","plans_24h"];
export function formatStaffDailyDigest(rows) {
  if (!Array.isArray(rows) || rows.length !== roles.length) return null;
  const byRole = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object" || Object.keys(row).length !== fields.length ||
        !fields.every(key => Object.hasOwn(row,key)) ||
        !roles.some(([key]) => key === row.role) || byRole.has(row.role) ||
        fields.slice(1).some(key => !Number.isSafeInteger(row[key]) || row[key] < 0 || row[key] > 999999999)) return null;
    byRole.set(row.role,row);
  }
  return "Штаб, активные задачи сейчас, завершённые, ошибки и планы за сутки. " +
    roles.map(([key,label]) => {
      const r=byRole.get(key);
      return label + " " + [r.active,r.completed_24h,r.failed_or_blocked_24h,r.plans_24h].join("/");
    }).join("; ") + ". Завершение задачи само по себе не подтверждает исправление сайта.";
}
