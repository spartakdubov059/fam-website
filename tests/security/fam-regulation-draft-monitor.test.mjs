import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  fetchRegulationDraftCatalog,
  monitorRegulationDrafts,
  parseRegulationDraftCatalog,
  REGULATION_DRAFTS_URL,
  REGULATION_DRAFT_SOURCE_ID,
} from "../../scripts/fam-regulation-draft-monitor.mjs";

const XML = `<projects total="2" limit="2" sort="desc">
  <project id="173371"><projectId>01/01/11-26/00173371</projectId>
    <date>2026-11-30T20:29:29.24Z</date><stage id="20">Текст</stage><status id="20">Идет обсуждение</status>
    <publishDate>2026-11-30T20:31:41.715Z</publishDate><kind id="1">Проект постановления</kind><department id="3">Орган</department></project>
  <project id="173370"><projectId>04/15/11-26/00173370</projectId>
    <date>2026-11-30T20:22:59.135Z</date><stage id="20">Текст</stage><status id="20">Идет обсуждение</status>
    <publishDate>2026-11-30T20:24:32.187Z</publishDate><kind id="16">Проект ведомственного акта</kind><department id="3">Орган</department></project>
</projects>`;

const response = (body, contentType = "application/xml; charset=utf-8") => ({
  ok: true,
  headers: new Headers({ "content-type": contentType, "content-length": String(Buffer.byteLength(body)) }),
  body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } }),
});

test("XML parser emits a digest only and excludes titles and person fields", () => {
  const parsed = parseRegulationDraftCatalog(XML);
  assert.equal(parsed.source_url, REGULATION_DRAFTS_URL);
  assert.equal(parsed.source_kind, "draft_rulemaking_only");
  assert.equal(parsed.item_count, 2);
  assert.match(parsed.document_id, /^snapshot-[0-9a-f]{64}$/);
  assert.equal("title" in parsed, false);
  assert.equal(JSON.stringify(parsed).includes("173371"), false);
  assert.throws(() => parseRegulationDraftCatalog(XML.replace("<project id=", "<title>Do not read</title><project id=")), /unexpected_text_field/);
  assert.throws(() => parseRegulationDraftCatalog(XML.replace("<projects", "<!DOCTYPE x><projects")), /invalid/);
  assert.throws(() => parseRegulationDraftCatalog("<projects total=\"1\"><project id=\"1\"></project></projects>"), /record_invalid/);
});

test("fixed HTTPS request refuses redirects and non-XML responses", async () => {
  let captured;
  const result = await fetchRegulationDraftCatalog({ fetchImpl: async (url, options) => {
    captured = { url, options };
    return response(XML);
  } });
  assert.equal(captured.url, REGULATION_DRAFTS_URL);
  assert.equal(captured.options.redirect, "error");
  assert.equal(captured.options.signal instanceof AbortSignal, true);
  assert.equal(result.item_count, 2);
  await assert.rejects(() => fetchRegulationDraftCatalog({ fetchImpl: async () => response(XML, "text/html") }), /content_type/);
  await assert.rejects(() => fetchRegulationDraftCatalog({ fetchImpl: async () => ({ ok: false }) }), /http_error/);
});

test("baseline is quiet; a changed digest becomes one human-review candidate", async () => {
  const observations = [];
  const initial = await monitorRegulationDrafts({
    revision: "a".repeat(40), fetchImpl: async () => response(XML), getBaseline: async () => null,
    appendObservation: async (row) => { observations.push(row); return { inserted: true }; },
  });
  assert.equal(initial.new_changes, 0);
  assert.deepEqual(observations.map((row) => row.scope), ["FAM_CURRENT", "FAM_RU"]);
  assert.ok(observations.every((row) => row.source_id === REGULATION_DRAFT_SOURCE_ID && row.status === "source_checked"));
  assert.equal(JSON.stringify(observations).includes("173371"), false);

  const changedXml = XML.replace('status id="20"', 'status id="30"');
  const changed = await monitorRegulationDrafts({
    revision: "b".repeat(40), fetchImpl: async () => response(changedXml), getBaseline: async () => ({ document_sha256: observations[0].document_sha256 }),
    appendObservation: async (row) => { observations.push(row); return { inserted: true }; },
  });
  assert.equal(changed.new_changes, 2);
  assert.deepEqual(observations.slice(2).map((row) => row.status), ["change_detected", "change_detected"]);
  assert.equal(changed.interpretation, "draft_rulemaking_change_requires_human_legal_review");
});

test("network or baseline failures never infer legal changes", async () => {
  const sourceFailure = await monitorRegulationDrafts({
    revision: "c".repeat(40), fetchImpl: async () => { throw new Error("must not leak"); }, getBaseline: async () => null,
    appendObservation: async () => { throw new Error("archive unavailable"); },
  });
  assert.equal(sourceFailure.status, "source_unavailable");
  assert.equal(sourceFailure.new_changes, 0);
  const baselineFailure = await monitorRegulationDrafts({
    revision: "d".repeat(40), fetchImpl: async () => response(XML), getBaseline: async () => { throw new Error("must not leak"); },
    appendObservation: async () => { throw new Error("must not append"); },
  });
  assert.equal(baselineFailure.status, "baseline_unavailable");
  assert.equal(baselineFailure.new_changes, 0);
});

test("archive migration is private, append-only, fixed-source, and human-review-only", () => {
  const migration = readFileSync(new URL("../../supabase/migrations/20261201060000_fam_regulation_draft_observation_archive.sql", import.meta.url), "utf8");
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /force row level security/i);
  assert.match(migration, /revoke all on table private\.fam_legal_draft_observation_archive from public, anon, authenticated, service_role/i);
  assert.match(migration, /grant select on private\.fam_legal_draft_observation_archive to service_role/i);
  assert.match(migration, /decision text not null default 'pending_human_review' check \(decision = 'pending_human_review'\)/);
  assert.match(migration, /reject_fam_legal_draft_mutation/);
  assert.match(migration, /request\.jwt\.claim\.role/);
  assert.doesNotMatch(migration, /grant execute[^;]+to public/i);
  assert.doesNotMatch(migration.replace(/^--.*$/gm, ""), /\b(student|title|document_text)\b/i);
});
