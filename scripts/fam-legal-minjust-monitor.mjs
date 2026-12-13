import { createHash } from "node:crypto";

export const MINJUST_DOCUMENTS_URL = "https://minjust.gov.ru/ru/documents/";
export const MINJUST_DOCUMENT_SOURCE_ID = "minjust_document_catalog";
const MAX_HTML_BYTES = 1_000_000;
const MAX_ITEMS = 100;
const SCOPES = Object.freeze(["FAM_CURRENT", "FAM_RU"]);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function decodeHtml(value) {
  return value
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, value) => String.fromCodePoint(Number.parseInt(value, 16)))
    .replace(/&#([0-9]{1,7});/g, (_, value) => String.fromCodePoint(Number(value)));
}

function normalizeText(value) {
  return decodeHtml(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function safeDocumentPath(value) {
  return /^\/ru\/documents\/[0-9]{1,12}\/$/.test(value);
}

/**
 * Returns a digest and count only. Titles and page text are deliberately not returned or stored.
 * This catalog is a narrow Ministry of Justice source, not a complete legislation feed.
 */
export function parseMinjustDocumentCatalog(html, { maxItems = MAX_ITEMS } = {}) {
  if (typeof html !== "string" || Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES ||
      !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > MAX_ITEMS ||
      /<!ENTITY|<base\b|<iframe\b/i.test(html)) {
    throw new Error("minjust_catalog_invalid");
  }

  const canonical = [];
  for (const [, pathValue, anchorContent] of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    const path = decodeHtml(pathValue).trim();
    const title = normalizeText(anchorContent);
    if (!safeDocumentPath(path) || !title || title.length > 2000) continue;
    canonical.push(path + "\n" + title);
  }
  if (canonical.length < 1 || canonical.length > maxItems) throw new Error("minjust_catalog_item_limit");
  const unique = [...new Set(canonical)].sort();
  return Object.freeze({
    document_id: "snapshot-" + sha256(unique.join("\n\n")),
    document_sha256: sha256(unique.join("\n\n")),
    item_count: unique.length,
    source_url: MINJUST_DOCUMENTS_URL,
  });
}

async function readBoundedBody(response) {
  const declared = Number(response.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_HTML_BYTES) throw new Error("minjust_catalog_too_large");
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_HTML_BYTES) throw new Error("minjust_catalog_too_large");
    return buffer.toString("utf8");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_HTML_BYTES) {
        await reader.cancel();
        throw new Error("minjust_catalog_too_large");
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchMinjustDocumentCatalog({ fetchImpl = fetch } = {}) {
  const response = await fetchImpl(MINJUST_DOCUMENTS_URL, {
    headers: { accept: "text/html" },
    signal: AbortSignal.timeout(12_000),
    redirect: "error",
  });
  if (!response || response.ok !== true) throw new Error("minjust_catalog_http_error");
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("text/html")) throw new Error("minjust_catalog_content_type");
  const html = await readBoundedBody(response);
  return parseMinjustDocumentCatalog(html);
}

function observation(scope, revision, status, snapshot = null) {
  return Object.freeze({
    scope,
    revision,
    criterion_id: "official_source_review",
    source_id: MINJUST_DOCUMENT_SOURCE_ID,
    source_url: MINJUST_DOCUMENTS_URL,
    status,
    document_id: snapshot?.document_id || "",
    document_sha256: snapshot?.document_sha256 || "",
  });
}

export async function monitorMinjustDocuments({
  revision,
  fetchImpl = fetch,
  getBaseline,
  appendObservation,
} = {}) {
  if (!/^[0-9a-f]{40}$/i.test(revision || "") || typeof getBaseline !== "function" ||
      typeof appendObservation !== "function") throw new Error("minjust_monitor_invalid_input");

  let snapshot;
  try {
    snapshot = await fetchMinjustDocumentCatalog({ fetchImpl });
  } catch {
    const results = [];
    for (const scope of SCOPES) results.push(await appendObservation(observation(scope, revision, "source_unavailable")));
    return Object.freeze({ status: "source_unavailable", scopes: SCOPES, new_changes: 0, append_results: results });
  }

  const results = [];
  let newChanges = 0;
  for (const scope of SCOPES) {
    let baseline = null;
    try { baseline = await getBaseline(scope); }
    catch {
      return Object.freeze({
        status: "baseline_unavailable",
        scopes: SCOPES,
        new_changes: 0,
        item_count: snapshot.item_count,
        append_results: results,
        interpretation: "change_status_unknown",
      });
    }
    const priorHash = typeof baseline?.document_sha256 === "string" && /^[0-9a-f]{64}$/.test(baseline.document_sha256)
      ? baseline.document_sha256 : "";
    const changed = Boolean(priorHash && priorHash !== snapshot.document_sha256);
    const saved = await appendObservation(observation(scope, revision, changed ? "change_detected" : "source_checked", snapshot));
    results.push(saved);
    if (changed && saved?.inserted === true) newChanges++;
  }

  return Object.freeze({
    status: "source_checked",
    scopes: SCOPES,
    new_changes: newChanges,
    item_count: snapshot.item_count,
    append_results: results,
    interpretation: "catalog_change_requires_human_legal_review",
  });
}
