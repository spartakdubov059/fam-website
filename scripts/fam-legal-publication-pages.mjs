// Bounded public index reader. Never returns partial days or grants legal approval.
import { boundedHtml, parsePublicationIndex, publicationIndexUrl } from "./fam-legal-publication-monitor.mjs";

const PAGE_SIZE = 200;
const MAX_DOCUMENTS = 2000;
const MAX_PAGES = 10;
const TOTAL_BUDGET_MS = 30_000;

export function parsePageRange(html) {
  if (typeof html !== "string") return null;
  const text = html.replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;|&#x0*a0;/gi, " ")
    .replace(/\s+/g, " ");
  const match = /с\s+(\d+)\s+по\s+(\d+)\s+из\s+(\d+)/iu.exec(text);
  if (!match) return null;
  const [start, end, total] = match.slice(1).map(Number);
  if (![start, end, total].every(Number.isSafeInteger) || start < 1 ||
      end < start || total < end || total > MAX_DOCUMENTS) return null;
  return { start, end, total };
}

// The complete result is returned only after every page agrees on its range,
// total and unique dated IDs. Partial results are never returned.
export async function readLegalPages({ date, fetchImpl = fetch, clock = Date.now } = {}) {
  const base = publicationIndexUrl(date);
  const deadline = clock() + TOTAL_BUDGET_MS;
  const ids = new Set();
  let total = null, pages = 0;
  const fail = reason => ({ state: "unavailable", reason, pages });
  for (let page = 1; page <= MAX_PAGES; page++) {
    const remaining = deadline - clock();
    if (remaining <= 0) return fail("time_budget");
    const url = new URL(base);
    url.searchParams.set("pageSize", String(PAGE_SIZE));
    url.searchParams.set("index", String(page));
    let html;
    try {
      const response = await fetchImpl(url.toString(), { redirect: "manual",
        headers: { Accept: "text/html" }, signal: AbortSignal.timeout(Math.min(8000, Math.ceil(remaining))) });
      html = await boundedHtml(response);
    } catch { return fail("source_unavailable"); }
    pages++;
    if (clock() > deadline) return fail("time_budget");
    const range = parsePageRange(html);
    if (!range) return fail("unconfirmed_range");
    if (total === null) total = range.total;
    if (range.total !== total || range.start !== (page - 1) * PAGE_SIZE + 1 ||
        range.end !== Math.min(page * PAGE_SIZE, total)) return fail("inconsistent_range");
    const found = parsePublicationIndex(html, date, PAGE_SIZE);
    if (found.length !== range.end - range.start + 1) return fail("incomplete_page");
    for (const id of found) {
      if (ids.has(id)) return fail("duplicate_document");
      ids.add(id);
    }
    if (range.end === total) {
      if (ids.size !== total) return fail("incomplete_day");
      return { state: "complete", pages, total, ids: [...ids].sort() };
    }
  }
  return fail("page_budget");
}
