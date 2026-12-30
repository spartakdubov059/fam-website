import test from "node:test";
import assert from "node:assert/strict";
import { probeLegalReference } from "../../scripts/fam-legal-reference-probe.mjs";

test("reference catalogue is diagnostic, never publication evidence", async () => {
  const result = await probeLegalReference({fetchImpl: async (url, options) => {
    assert.equal(new URL(url).origin, "https://pravo.gov.ru");
    assert.equal(options.redirect, "manual");
    assert.ok(options.signal);
    return new Response("Законодательство России", {headers: {"content-type": "text/html; charset=utf-8"}});
  }});
  assert.deepEqual(result, {source: "official_reference_catalogue", status: "catalogue_detected", publication_verified: false});
});

test("denial, timeout and unrecognized content remain unverified", async () => {
  for (const [fetchImpl, status] of [
    [async () => new Response(null, {status: 403}), "http_403"],
    [async () => { throw new DOMException("synthetic", "TimeoutError"); }, "network_timeout"],
    [async () => new Response("<html>other</html>", {headers: {"content-type": "text/html"}}), "unrecognized_content"],
    [async () => new Response("x".repeat(65536) + "Законодательство России", {headers: {"content-type": "text/html"}}), "unrecognized_content"],
  ]) {
    const result = await probeLegalReference({fetchImpl});
    assert.equal(result.status, status);
    assert.equal(result.publication_verified, false);
  }
});

test("failed publication preserves only bounded diagnostics and never approves", async () => {
  const { collectLegalDiagnostics } = await import("../../scripts/fam-legal-source-diagnostics.mjs");
  const result = await collectLegalDiagnostics({
    now: Date.parse("2026-12-27T07:00:00Z"),
    fetchImpl: async () => { throw new Error("synthetic private detail"); },
  });
  assert.equal(result.observation.state, "unavailable");
  assert.deepEqual(result.codes, ["source_network_error"]);
  assert.equal(result.attempts.length, 2);
  assert.equal(result.reference.publication_verified, false);
  assert.equal(result.origins.length, 5);
  assert.doesNotMatch(JSON.stringify(result), /synthetic private detail/);
});

test("reachability diagnostics distinguish broad failures without verifying publication", async () => {
  const { collectLegalDiagnostics, classifyLegalSourceReachability } = await import("../../scripts/fam-legal-source-diagnostics.mjs");
  const unavailable = await collectLegalDiagnostics({fetchImpl: async () => { throw new DOMException("synthetic", "TimeoutError"); }});
  assert.equal(unavailable.reachability, "multiple_origins_unreachable");
  assert.equal(unavailable.reference.publication_verified, false);
  const otherResponded = structuredClone(unavailable);
  otherResponded.origins[0].status = "http_200";
  assert.equal(classifyLegalSourceReachability(otherResponded), "source_unreachable_other_origin_responded");
  otherResponded.attempts[0].status = "http_403";
  assert.equal(classifyLegalSourceReachability(otherResponded), "source_http_response");
  assert.equal(classifyLegalSourceReachability({...unavailable, origins: []}), "unconfirmed");
});

test("CI diagnostic summary exposes only fixed categories", async () => {
  const { summarizeLegalDiagnostics } = await import("../../scripts/fam-legal-source-diagnostics.mjs");
  assert.deepEqual(summarizeLegalDiagnostics({
    observation: { state: "unavailable", date: "private" },
    codes: ["source_timeout", "private", "source_timeout"],
    reachability: "source_unreachable_other_origin_responded",
    raw: "private",
  }), {
    state: "unavailable", codes: ["source_timeout"],
    reachability: "source_unreachable_other_origin_responded",
  });
  assert.deepEqual(summarizeLegalDiagnostics({ observation: { state: "private" }, reachability: "private" }),
    { state: "unavailable", codes: [], reachability: "unconfirmed" });
});
