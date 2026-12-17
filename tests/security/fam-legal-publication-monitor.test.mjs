import test from "node:test";
import assert from "node:assert/strict";
import { publicationDate, publicationIndexUrl, parsePublicationIndex, observeLegalPublications,
  recordLegalObservation } from "../../scripts/fam-legal-publication-monitor.mjs";

const now = Date.parse("2026-12-17T22:00:00Z");
const id = "0001202612160001";
const html = '<a href="/document/' + id + '?index=1">public</a>' +
  '<a href="https://evil.example/document/0001202612160002">external</a>';

test("only official public document IDs are retained", () => {
  assert.equal(publicationDate(now), "2026-12-17");
  assert.match(publicationIndexUrl("2026-12-17"), /date=17\.12\.2026/);
  assert.throws(() => publicationIndexUrl("2026-02-31"));
  assert.deepEqual(parsePublicationIndex(html + html), [id]);
  assert.deepEqual(parsePublicationIndex("<html>unavailable</html>"), []);
});

test("observation is bounded, anonymous and fails closed on source or storage errors", async () => {
  let recorded;
  const result = await observeLegalPublications({ now, fetchImpl: async (url, options) => {
    assert.equal(new URL(url).origin, "https://publication.pravo.gov.ru");
    assert.equal(options.redirect, "error");
    assert.deepEqual(options.headers, { Accept: "text/html" });
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  }, record: async row => { recorded = row; return { observed_count: 1, new_count: null }; } });
  assert.deepEqual(recorded, { date: "2026-12-17", ids: [id] });
  assert.equal(result.state, "observed");
  for (const fetchImpl of [async () => { throw Error("offline"); },
    async () => new Response("<html>blocked</html>", { headers: { "content-type": "text/html" } }),
    async () => new Response("x".repeat(2_000_001), { headers: { "content-type": "text/html" } })]) {
    assert.equal((await observeLegalPublications({ now, fetchImpl, record: async () => { throw Error(); } })).state, "unavailable");
  }
  assert.equal((await observeLegalPublications({ now, fetchImpl: async () =>
    new Response(html, { headers: { "content-type": "text/html" } }), record: async () => ({ observed_count: 2, new_count: 0 }) })).state, "unavailable");
});

test("bridge receives only fixed public IDs and rejects unbounded input", async () => {
  const request = { url: "https://bridge.example", token: "synthetic-token", date: "2026-12-17", ids: [id] };
  const result = await recordLegalObservation({ ...request, fetchImpl: async (_, options) => {
    assert.deepEqual(JSON.parse(options.body), { action: "legal_publication_observation", date: request.date, ids: [id] });
    return Response.json({ ok: true, observed_count: 1, new_count: 1 });
  } });
  assert.deepEqual(result, { observed_count: 1, new_count: 1 });
  await assert.rejects(recordLegalObservation({ ...request, ids: [id, id] }));
});
