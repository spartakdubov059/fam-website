// Reject incomplete RPC results. Missing counts must never become healthy zeroes.
export function requireAggregateCount(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error("invalid_aggregate_count");
  return value;
}

export function requireReportDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw Error("invalid_report_date");
  }
  return value;
}

const codes = new Set(["js_runtime", "unhandled_rejection", "supabase_sdk_unavailable",
  "listings_load_failed", "notifications_load_failed", "database_request_failed", "auth_backend_failed"]);
const areas = new Set(["auth", "listings", "notifications", "database", "other"]);
export function requireSiteErrorEvents(events) {
  if (!Array.isArray(events) || events.length > 20) throw Error("invalid_site_error_events");
  const seen = new Set();
  return events.map(item => {
    if (!item || !codes.has(item.event_code) || !areas.has(item.page_area)) throw Error("invalid_site_error_events");
    const key = item.event_code + "/" + item.page_area;
    if (seen.has(key)) throw Error("invalid_site_error_events");
    seen.add(key);
    return { event_code: item.event_code, page_area: item.page_area, occurrences: requireAggregateCount(item.occurrences) };
  });
}
