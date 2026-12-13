import test from "node:test";
import assert from "node:assert/strict";
import {
  fetchMinjustDocumentCatalog,
  MINJUST_DOCUMENTS_URL,
  MINJUST_DOCUMENT_SOURCE_ID,
  monitorMinjustDocuments,
  parseMinjustDocumentCatalog,
} from "../../scripts/fam-legal-minjust-monitor.mjs";

const HTML = `<!doctype html><html><body>
  <div class="document-link-block"><div class="document-link-block-body">
    <a href="/ru/documents/8123/">Приказ Минюста России № 123 &amp; безопасный тест</a>
  </div></div>
  <div class="document-link-block"><div class="document-link-block-body">
    <a href="/ru/documents/8124/">Синтетический документ</a>
  </div></div>
  <div class="document-link-block"><div class="document-link-block-body">
    <a href="https://evil.example/ru/documents/999/">Неофициальная запись</a>
  </div></div>
</body></html>`;

const response = (body, contentType = "text/html; charset=utf-8") => ({
  ok: true,
  headers: new Headers({ "content-type": contentType, "content-length": String(Buffer.byteLength(body)) }),
  body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } }),
});

test("catalog parser returns only a bounded digest and ignores non-document URLs", () => {
  const parsed = parseMinjustDocumentCatalog(HTML);
  assert.equal(parsed.source_url, MINJUST_DOCUMENTS_URL);
  assert.equal(parsed.item_count, 2);
  assert.match(parsed.document_id, /^snapshot-[0-9a-f]{64}$/);
  assert.match(parsed.document_sha256, /^[0-9a-f]{64}$/);
  assert.equal("title" in parsed, false);
  assert.equal(JSON.stringify(parsed).includes("Синтетический"), false);
  assert.throws(() => parseMinjustDocumentCatalog("<!ENTITY x 'unsafe'>" + HTML));
  assert.throws(() => parseMinjustDocumentCatalog("<html></html>"));
});

test("catalog fetch uses only fixed HTTPS URL, refuses redirects, and validates content type", async () => {
  let captured;
  const catalog = await fetchMinjustDocumentCatalog({ fetchImpl: async (url, options) => {
    captured = { url, options };
    return response(HTML);
  } });
  assert.equal(captured.url, MINJUST_DOCUMENTS_URL);
  assert.equal(captured.options.redirect, "error");
  assert.equal(captured.options.signal instanceof AbortSignal, true);
  assert.equal(catalog.item_count, 2);
  await assert.rejects(() => fetchMinjustDocumentCatalog({
    fetchImpl: async () => response(HTML, "application/json"),
  }), /content_type/);
  await assert.rejects(() => fetchMinjustDocumentCatalog({
    fetchImpl: async () => ({ ok: false, headers: new Headers(), body: null }),
  }), /http_error/);
});

test("initial observation establishes baseline; only a later digest change becomes a human-review candidate", async () => {
  const rows = [];
  const initial = await monitorMinjustDocuments({
    revision: "a".repeat(40),
    fetchImpl: async () => response(HTML),
    getBaseline: async () => null,
    appendObservation: async (row) => { rows.push(row); return { inserted: true }; },
  });
  assert.equal(initial.new_changes, 0);
  assert.equal(initial.status, "source_checked");
  assert.deepEqual(rows.map((row) => row.scope), ["FAM_CURRENT", "FAM_RU"]);
  assert.ok(rows.every((row) => row.source_id === MINJUST_DOCUMENT_SOURCE_ID && row.status === "source_checked"));
  assert.ok(rows.every((row) => row.document_sha256 === rows[0].document_sha256));
  assert.equal(JSON.stringify(rows).includes("Синтетический"), false);

  const changedHtml = HTML.replace("8124", "8125");
  const changed = await monitorMinjustDocuments({
    revision: "b".repeat(40),
    fetchImpl: async () => response(changedHtml),
    getBaseline: async () => ({ document_sha256: rows[0].document_sha256 }),
    appendObservation: async (row) => { rows.push(row); return { inserted: true }; },
  });
  assert.equal(changed.new_changes, 2);
  assert.ok(rows.slice(2).every((row) => row.status === "change_detected"));
  assert.equal(changed.interpretation, "catalog_change_requires_human_legal_review");
});

test("source failure and baseline failure remain distinct and never infer a legal change", async () => {
  const unavailableRows = [];
  const unavailable = await monitorMinjustDocuments({
    revision: "c".repeat(40), fetchImpl: async () => { throw new Error("private network diagnostic"); },
    getBaseline: async () => null,
    appendObservation: async (row) => { unavailableRows.push(row); return { inserted: true }; },
  });
  assert.equal(unavailable.status, "source_unavailable");
  assert.equal(unavailable.new_changes, 0);
  assert.ok(unavailableRows.every((row) => row.status === "source_unavailable"));

  const baseline = await monitorMinjustDocuments({
    revision: "d".repeat(40), fetchImpl: async () => response(HTML),
    getBaseline: async () => { throw new Error("diagnostic must not escape"); },
    appendObservation: async () => { throw new Error("no observation without trusted baseline"); },
  });
  assert.equal(baseline.status, "baseline_unavailable");
  assert.equal(baseline.new_changes, 0);
  assert.equal(baseline.interpretation, "change_status_unknown");
});
