// Focus only when the task names one allowed file and one function in it.
// The model still decides whether an issue exists and which files to select.
export function findFocusedFunction(task, sources) {
  if (typeof task !== "string" || !Array.isArray(sources) || sources.length !== 1) return null;
  const { path, source } = sources[0] ?? {};
  if (typeof path !== "string" || typeof source !== "string") return null;
  const names = [...new Set([...source.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1]))];
  const named = names.filter((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(^|[^\\w$])" + escaped + "([^\\w$]|$)").test(task);
  });
  return named.length === 1 ? { path, name: named[0] } : null;
}

export function modelFailureCategory(error) {
  const message = error instanceof Error ? error.message : "";
  if (/timed out/i.test(message)) return "timeout";
  const status = message.match(/Local inference failed with HTTP (\d{3})\b/i)?.[1];
  if (status === "429") return "http_429";
  if (status?.startsWith("4")) return "http_4xx";
  if (status?.startsWith("5")) return "http_5xx";
  if (status) return "http_other";
  if (/missing required fields|must be a JSON object/i.test(message)) return "invalid_schema";
  if (/valid JSON object|non-text response|invalid JSON/i.test(message)) return "invalid_json";
  if (/interrupted|ECONN|EPIPE|ENOTFOUND|socket hang up/i.test(message)) return "transport";
  if (/8 MiB limit/i.test(message)) return "response_too_large";
  return "request_failed";
}
