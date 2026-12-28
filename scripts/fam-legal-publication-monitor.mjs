// Public, bounded observation of the official publication index. It does not
// determine legal applicability or approve a release.
const ORIGIN = "https://publication.pravo.gov.ru";
// Both hostnames are used by the official publication portal. Try the
// alternate only for transport failures or server errors, never access denial.
const PUBLICATION_ORIGINS = Object.freeze([ORIGIN, "https://www.publication.pravo.gov.ru"]);
const MAX_BYTES = 2_000_000;
const MAX_IDS = 50;
const MAX_ARCHIVE_IDS = 2000;

const LEGAL_DIAGNOSTICS = Object.freeze({
  source_timeout: "официальный источник не ответил вовремя",
  source_network_error: "сетевая ошибка официального источника",
  source_http_error: "официальный источник отклонил запрос или недоступен",
  source_format_unrecognized: "формат официального источника не распознан",
  source_index_may_be_incomplete: "дневной список достиг предела выборки; полнота не подтверждена",
  source_format_error: "ошибка чтения официального источника",
  archive_record_unavailable: "запись в архив недоступна",
  archive_record_invalid: "архив не подтвердил запись",
  archive_record_error: "ошибка записи в архив",
});

export function legalDiagnosticLabel(code) {
  return Object.hasOwn(LEGAL_DIAGNOSTICS, code)
    ? LEGAL_DIAGNOSTICS[code] : "причина недоступности не установлена";
}

export function publicationDate(now = Date.now()) {
  // Previous completed Moscow calendar day.
  return new Date(now + 3 * 3600_000 - 86400_000).toISOString().slice(0, 10);
}

export function recentPublicationDates(now = Date.now()) {
  return Array.from({ length: 7 }, (_, index) => publicationDate(now - index * 86400_000));
}

// Reconcile only a bounded window. A missing or malformed archive response must
// never be interpreted as proof that no observations exist.
export async function recoverLegalObservations({ now = Date.now(), listRecorded, observe = observeLegalPublications } = {}) {
  const dates = recentPublicationDates(now);
  try {
    const recorded = await listRecorded(dates[dates.length - 1], dates[0]);
    if (!Array.isArray(recorded) || recorded.length > dates.length || new Set(recorded).size !== recorded.length ||
        recorded.some(date => !dates.includes(date))) throw new Error("invalid_archive_dates");
    const missing = dates.filter(date => !recorded.includes(date));
    const results = [];
    const selected = missing.length > 2 ? [missing[0], missing[missing.length - 1]] : [...missing];
    // Recheck the latest recorded day when the request budget permits. The
    // official index can change after the first observation.
    if (selected.length < 2) {
      const latestRecorded = dates.find(date => recorded.includes(date));
      if (latestRecorded) selected.push(latestRecorded);
    }
    for (const date of selected) {
      const observation = await observe({ now: Date.parse(date + "T12:00:00Z") + 86400_000 });
      if (observation?.date !== date || !["observed", "unavailable"].includes(observation.state)) {
        throw new Error("invalid_observation");
      }
      results.push(observation);
    }
    return { state: "checked", results, remaining: missing.length -
      results.filter(r => r.state === "observed" && missing.includes(r.date)).length };
  } catch {
    return { state: "unavailable", results: [], remaining: null };
  }
}

export async function listLegalObservationDates({ url, token, from, to, fetchImpl = fetch }) {
  publicationIndexUrl(from);
  publicationIndexUrl(to);
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12 ||
      from > to || Date.parse(to) - Date.parse(from) > 6 * 86400_000) throw new Error("invalid_legal_range");
  const response = await fetchImpl(url, { method: "POST", redirect: "error",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "legal_publication_dates", from, to }), signal: AbortSignal.timeout(15_000) });
  if (!response?.ok) throw new Error("legal_archive_unavailable");
  const body = await response.json();
  if (body?.ok !== true || !Array.isArray(body.dates)) throw new Error("legal_archive_unavailable");
  return body.dates;
}

export function publicationIndexUrl(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date + "T00:00:00Z")) ||
      new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) {
    throw new Error("invalid_publication_date");
  }
  return ORIGIN + "/documents?date=" + date.split("-").reverse().join(".") + "&periodType=day&pageSize=50&index=1";
}

export function parsePublicationIndex(html, date, maxIds = MAX_IDS) {
  if (!Number.isSafeInteger(maxIds) || maxIds < 1 || maxIds > 200) return [];
  if (typeof html !== "string" || html.length > MAX_BYTES) return [];
  if (date !== undefined) publicationIndexUrl(date);
  const expectedDay = date?.replaceAll("-", "");
  const ids = new Set();
  for (const match of html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) {
    let url;
    try { url = new URL(match[1].replace(/&amp;/g, "&"), ORIGIN); } catch { continue; }
    if (!PUBLICATION_ORIGINS.includes(url.origin) || url.username || url.password) continue;
    const id = /^\/document\/([0-9]{16})\/?$/.exec(url.pathname)?.[1];
    // The publication number contains YYYYMMDD after its four-digit prefix.
    // Index navigation can link to other dates. Never archive those as today.
    if (id && (!expectedDay || id.slice(4, 12) === expectedDay)) ids.add(id);
    if (ids.size > maxIds) return [];
  }
  return [...ids].sort();
}

export async function boundedHtml(response) {
  if (!response?.ok || !response.body?.getReader ||
      !/^text\/html(?:;|$)/i.test(response.headers.get("content-type") || "")) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally { reader.releaseLock(); }
}

export async function readPublicationIndex(date, fetchImpl, {
  url: requestedUrl = publicationIndexUrl(date), deadline = Infinity, clock = Date.now,
} = {}) {
  const primary = new URL(requestedUrl);
  if (!PUBLICATION_ORIGINS.includes(primary.origin) || primary.username || primary.password ||
      primary.pathname !== "/documents") throw new Error("invalid_publication_source");
  publicationIndexUrl(date);
  for (let index = 0; index < PUBLICATION_ORIGINS.length; index++) {
    const remaining = deadline - clock();
    if (remaining <= 0) throw new Error("publication_time_budget");
    const url = new URL(primary);
    url.host = new URL(PUBLICATION_ORIGINS[index]).host;
    try {
      const response = await fetchImpl(url.toString(), {
        redirect: "manual", signal: AbortSignal.timeout(Math.max(1, Math.min(8000, Math.ceil(remaining)))), headers: { Accept: "text/html" },
      });
      if (response?.status >= 500 && response.status <= 599 && index + 1 < PUBLICATION_ORIGINS.length) {
        await response.body?.cancel();
        continue;
      }
      // Reading the body can fail after headers arrive. Treat that transport
      // failure like a failed connection, within the same request budget.
      const html = response?.ok ? await boundedHtml(response) : null;
      return { response, html };
    } catch (error) {
      if (index + 1 === PUBLICATION_ORIGINS.length) throw error;
    }
  }
}

export async function observeLegalPublications({ now = Date.now(), fetchImpl = fetch, record, diagnostic } = {}) {
  const date = publicationDate(now);
  // Diagnostics contain fixed codes only, never response bodies or exception messages.
  const report = code => {
    if (typeof diagnostic === "function") {
      try { diagnostic(code); } catch { /* diagnostics must not change observation */ }
    }
  };
  let stage = "source_request";
  try {
    // No credentials, project identifiers, or user content go to the source.
    const { response, html } = await readPublicationIndex(date, fetchImpl);
    if (!response?.ok) {
      report("source_http_error");
      return { state: "unavailable", date };
    }
    stage = "source_format";
    let ids = html === null ? [] : parsePublicationIndex(html, date);
    let coverage = "complete_day";
    const { parsePageRange, readLegalPages } = await import("./fam-legal-publication-pages.mjs");
    const range = parsePageRange(html);
    // The requested first page holds at most MAX_IDS links. At the limit
    // we cannot establish that the day has no further pages.
    if (ids.length && (!range || range.start !== 1 || range.end !== ids.length || range.total !== ids.length ||
        ids.length >= MAX_IDS)) {
      // Re-read with explicit page ranges and a total budget. A short page
      // alone cannot establish that the source returned the complete day.
      const pages = await readLegalPages({ date, fetchImpl });
      if (pages.state !== "complete") {
        report("source_index_may_be_incomplete");
        return { state: "unavailable", date };
      }
      ids = pages.ids;
      coverage = "complete_day";
    }
    if (!ids.length) {
      report("source_format_unrecognized");
      return { state: "unavailable", date };
    }
    stage = "archive_record";
    if (typeof record !== "function") {
      report("archive_record_unavailable");
      return { state: "unavailable", date };
    }
    const result = await record({ date, ids });
    if (!result || !Number.isSafeInteger(result.observed_count) || result.observed_count !== ids.length ||
        (result.new_count !== null && (!Number.isSafeInteger(result.new_count) || result.new_count < 0 || result.new_count > ids.length))) {
      report("archive_record_invalid");
      return { state: "unavailable", date };
    }
    report("observed");
    return { state: "observed", date, observed_count: ids.length, new_count: result.new_count, coverage };
  } catch (error) {
    report(stage === "source_request" && error?.name === "TimeoutError" ? "source_timeout" :
      stage === "source_request" ? "source_network_error" :
      stage === "source_format" ? "source_format_error" : "archive_record_error");
    return { state: "unavailable", date };
  }
}

export async function recordLegalObservation({ url, token, date, ids, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12 ||
      !Array.isArray(ids) || ids.length < 1 || ids.length > MAX_ARCHIVE_IDS ||
      ids.some(id => typeof id !== "string" || !/^[0-9]{16}$/.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error("invalid_legal_observation");
  }
  publicationIndexUrl(date);
  if (ids.some(id => id.slice(4, 12) !== date.replaceAll("-", ""))) throw new Error("invalid_legal_observation");
  const response = await fetchImpl(url, {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "legal_publication_observation", date, ids }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("legal_observation_unavailable");
  const body = await response.json();
  if (body?.ok !== true) throw new Error("legal_observation_unavailable");
  return { observed_count: body.observed_count, new_count: body.new_count };
}
