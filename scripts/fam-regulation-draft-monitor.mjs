import { createHash } from "node:crypto";

export const REGULATION_DRAFTS_URL = "https://regulation.gov.ru/api/npalist/?limit=100&sort=desc&fields=id,projectId,date,publishDate,status,stage,kind,department";
export const REGULATION_DRAFT_SOURCE_ID = "regulation_draft_catalog";
const MAX_XML_BYTES = 512_000;
const MAX_ITEMS = 100;
const SCOPES = Object.freeze(["FAM_CURRENT", "FAM_RU"]);

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function decodeXml(value) {
  return value.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => ({
    "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'",
  })[entity]);
}

function field(xml, name) {
  const match = xml.match(new RegExp(`<${name}(?:\\s+id="([0-9]{1,8})")?>([^<]{1,256})</${name}>`));
  if (!match) return null;
  return { id: match[1] || "", value: decodeXml(match[2]).trim() };
}

function validDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

/** Hashes only fixed, non-text metadata from the official draft-rulemaking catalog. */
export function parseRegulationDraftCatalog(xml, { maxItems = MAX_ITEMS } = {}) {
  if (typeof xml !== "string" || Buffer.byteLength(xml, "utf8") > MAX_XML_BYTES ||
      !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > MAX_ITEMS ||
      /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<script\b/i.test(xml)) {
    throw new Error("regulation_draft_invalid");
  }
  const root = xml.match(/^\s*<projects\b[^>]*\btotal="([0-9]{1,12})"[^>]*>/);
  if (!root) throw new Error("regulation_draft_invalid_root");
  if (/<(?:title|responsible|problem|description|documentText)\b/i.test(xml)) {
    throw new Error("regulation_draft_unexpected_text_field");
  }
  const projects = [...xml.matchAll(/<project\b[^>]*\bid="([0-9]{1,12})"[^>]*>([\s\S]*?)<\/project\s*>/g)];
  if (projects.length < 1 || projects.length > maxItems) throw new Error("regulation_draft_item_limit");

  const records = projects.map(([, id, body]) => {
    const projectId = field(body, "projectId")?.value || "";
    const date = field(body, "date")?.value || "";
    const publishDate = field(body, "publishDate")?.value || "";
    const status = field(body, "status");
    const stage = field(body, "stage");
    const kind = field(body, "kind");
    const department = field(body, "department");
    if (!/^[0-9]{2}\/[0-9]{2}\/[0-9]{2}-[0-9]{2}\/[0-9]{8}$/.test(projectId) ||
        !validDate(date) || !validDate(publishDate) || !status?.id || !stage?.id || !kind?.id || !department?.id) {
      throw new Error("regulation_draft_record_invalid");
    }
    return [id, projectId, date, publishDate, status.id, stage.id, kind.id, department.id].join("|");
  }).sort();
  const canonical = records.join("\n");
  const hash = digest(canonical);
  return Object.freeze({
    document_id: `snapshot-${hash}`,
    document_sha256: hash,
    item_count: records.length,
    source_url: REGULATION_DRAFTS_URL,
    source_kind: "draft_rulemaking_only",
  });
}

async function boundedBody(response) {
  const declared = Number(response.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_XML_BYTES) throw new Error("regulation_draft_too_large");
  if (!response.body) {
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > MAX_XML_BYTES) throw new Error("regulation_draft_too_large");
    return body.toString("utf8");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_XML_BYTES) {
        await reader.cancel();
        throw new Error("regulation_draft_too_large");
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchRegulationDraftCatalog({ fetchImpl = fetch } = {}) {
  const response = await fetchImpl(REGULATION_DRAFTS_URL, {
    headers: { accept: "application/xml, text/xml" },
    signal: AbortSignal.timeout(12_000),
    redirect: "error",
  });
  if (!response || response.ok !== true) throw new Error("regulation_draft_http_error");
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("xml")) throw new Error("regulation_draft_content_type");
  return parseRegulationDraftCatalog(await boundedBody(response));
}

export async function monitorRegulationDrafts({ revision, fetchImpl = fetch, getBaseline, appendObservation } = {}) {
  if (!/^[0-9a-f]{40}$/i.test(revision || "") || typeof getBaseline !== "function" || typeof appendObservation !== "function") {
    throw new Error("regulation_draft_monitor_invalid_input");
  }
  let snapshot;
  try { snapshot = await fetchRegulationDraftCatalog({ fetchImpl }); }
  catch {
    try {
      for (const scope of SCOPES) await appendObservation(Object.freeze({
        scope, revision, criterion_id: "official_source_review", source_id: REGULATION_DRAFT_SOURCE_ID,
        source_url: REGULATION_DRAFTS_URL, status: "source_unavailable", document_id: "", document_sha256: "",
      }));
    } catch { /* Report source and archive failures distinctly below. */ }
    return Object.freeze({ status: "source_unavailable", new_changes: 0, interpretation: "unknown" });
  }
  const savedRows = [];
  let newChanges = 0;
  for (const scope of SCOPES) {
    let baseline;
    try { baseline = await getBaseline(scope); }
    catch {
      return Object.freeze({ status: "baseline_unavailable", scopes: SCOPES, new_changes: 0, item_count: snapshot.item_count, interpretation: "unknown" });
    }
    const oldHash = typeof baseline?.document_sha256 === "string" && /^[0-9a-f]{64}$/.test(baseline.document_sha256)
      ? baseline.document_sha256 : "";
    const changed = Boolean(oldHash && oldHash !== snapshot.document_sha256);
    const observation = Object.freeze({
      scope, revision, criterion_id: "official_source_review", source_id: REGULATION_DRAFT_SOURCE_ID,
      source_url: REGULATION_DRAFTS_URL, status: changed ? "change_detected" : "source_checked",
      document_id: snapshot.document_id, document_sha256: snapshot.document_sha256,
    });
    const saved = await appendObservation(observation);
    savedRows.push(saved);
    if (changed && saved?.inserted === true) newChanges++;
  }
  return Object.freeze({
    status: "source_checked",
    scopes: SCOPES,
    new_changes: newChanges,
    item_count: snapshot.item_count,
    append_results: savedRows,
    interpretation: "draft_rulemaking_change_requires_human_legal_review",
  });
}
