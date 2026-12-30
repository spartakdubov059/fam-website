import test from "node:test";
import assert from "node:assert/strict";
import { publicationDate, publicationIndexUrl, parsePublicationIndex, observeLegalPublications,
  recordLegalObservation, recentPublicationDates, recoverLegalObservations, listLegalObservationDates, legalDiagnosticLabel } from "../../scripts/fam-legal-publication-monitor.mjs";

const now = Date.parse("2026-12-17T22:00:00Z");
const id = "0001202612170001";
const html = '<p>с 1 по 1 из 1</p><a href="/document/' + id + '?index=1">public</a>' +
  '<a href="https://evil.example/document/0001202612160002">external</a>';

test("legal report exposes only fixed diagnostic labels", () => {
  assert.match(legalDiagnosticLabel("source_timeout"), /не ответил вовремя/);
  assert.match(legalDiagnosticLabel("archive_record_error"), /ошибка записи/);
  for (const code of [undefined, "private response", "__proto__", "observed"]) {
    assert.equal(legalDiagnosticLabel(code), "причина недоступности не установлена");
  }
});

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
    assert.equal(options.redirect, "manual");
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

test("official hostname fallback is bounded and never follows access denials or redirects", async () => {
  const calls = [];
  const result = await observeLegalPublications({ now, fetchImpl: async (url, options) => {
    calls.push(new URL(url).origin);
    assert.equal(options.redirect, "manual");
    if (calls.length === 1) throw Error("offline");
    return new Response(html, { headers: { "content-type": "text/html" } });
  }, record: async () => ({ observed_count: 1, new_count: null }) });
  assert.equal(result.state, "observed");
  assert.deepEqual(calls, ["https://publication.pravo.gov.ru", "https://www.publication.pravo.gov.ru"]);
  for (const status of [301, 403, 429]) {
    let attempts = 0;
    const denied = await observeLegalPublications({ now, fetchImpl: async () => {
      attempts++;
      return new Response(null, { status });
    } });
    assert.equal(denied.state, "unavailable");
    assert.equal(attempts, 1);
  }
  assert.deepEqual(parsePublicationIndex('<a href="https://www.publication.pravo.gov.ru/document/' + id + '">doc</a>'), [id]);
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

test("source diagnostics distinguish failures without exposing errors or response bodies", async () => {
  const cases = [
    [async () => { throw Object.assign(Error("private detail"), { name: "TimeoutError" }); }, undefined, "source_timeout"],
    [async () => { throw Error("private detail"); }, undefined, "source_network_error"],
    [async () => new Response("private detail", { status: 503 }), undefined, "source_http_error"],
    [async () => new Response("private detail", { headers: { "content-type": "text/html" } }), undefined, "source_format_unrecognized"],
    [async () => new Response(html, { headers: { "content-type": "text/html" } }),
      async () => { throw Error("private detail"); }, "archive_record_error"],
    [async () => new Response(html, { headers: { "content-type": "text/html" } }),
      async () => ({ observed_count: 2, new_count: 0 }), "archive_record_invalid"],
  ];
  for (const [fetchImpl, record, expected] of cases) {
    const codes = [];
    assert.equal((await observeLegalPublications({ now, fetchImpl, record, diagnostic: code => codes.push(code) })).state, "unavailable");
    assert.deepEqual(codes, [expected]);
  }
  assert.equal((await observeLegalPublications({ now, fetchImpl: async () =>
    new Response(html, { headers: { "content-type": "text/html" } }),
    record: async () => ({ observed_count: 1, new_count: null }), diagnostic: () => { throw Error(); } })).state, "observed");
});

test("recovery covers only missing dates with a two-request budget and fails closed", async () => {
  const dates = recentPublicationDates(now);
  assert.equal(dates.length, 7);
  assert.deepEqual(dates.slice(0, 2), ["2026-12-17", "2026-12-16"]);
  const calls = [];
  const result = await recoverLegalObservations({ now, listRecorded: async (from, to) => {
    assert.equal(from, dates[6]); assert.equal(to, dates[0]); return [dates[1], dates[2]];
  }, observe: async ({ now: instant }) => {
    const date = publicationDate(instant); calls.push(date);
    return { date, state: date === dates[0] ? "unavailable" : "observed" };
  } });
  assert.deepEqual(calls, [dates[0], dates[6]]);
  assert.equal(result.remaining, 4);
  for (const recorded of [null, [dates[0], dates[0]], ["2020-01-01"]]) {
    const failure = await recoverLegalObservations({ now, listRecorded: async () => recorded,
      observe: async () => { throw Error("must not run"); } });
    assert.equal(failure.state, "unavailable");
  }
  const rechecked = [];
  const complete = await recoverLegalObservations({ now, listRecorded: async () => dates,
    observe: async ({ now: instant }) => {
      const date = publicationDate(instant); rechecked.push(date);
      return { date, state: "observed", observed_count: 2, new_count: 1 };
    } });
  assert.deepEqual(rechecked, [dates[0]]);
  assert.equal(complete.remaining, 0);
  assert.equal(complete.results[0].new_count, 1);
  const oneMissing = [];
  const partial = await recoverLegalObservations({ now, listRecorded: async () => dates.slice(1),
    observe: async ({ now: instant }) => {
      const date = publicationDate(instant); oneMissing.push(date); return { date, state: "observed" };
    } });
  assert.deepEqual(oneMissing, [dates[0], dates[1]]);
  assert.equal(partial.remaining, 0);
});

test("archive date lookup is authenticated, bounded and rejects bad responses", async () => {
  const input = { url: "https://bridge.example", token: "synthetic-token", from: "2026-12-11", to: "2026-12-17" };
  assert.deepEqual(await listLegalObservationDates({ ...input, fetchImpl: async (_, options) => {
    assert.deepEqual(JSON.parse(options.body), { action: "legal_publication_dates", from: input.from, to: input.to });
    return Response.json({ ok: true, dates: [input.to] });
  } }), [input.to]);
  await assert.rejects(listLegalObservationDates({ ...input, to: "2026-12-18" }));
  await assert.rejects(listLegalObservationDates({ ...input, fetchImpl: async () => Response.json({ ok: false }) }));
});

test("links for other publication dates cannot be archived for the requested day", async () => {
  const stale = '<a href="/document/0001202612160001">older</a>';
  assert.deepEqual(parsePublicationIndex(stale + html, "2026-12-17"), [id]);
  const codes = [];
  let recorded = false;
  const result = await observeLegalPublications({ now, diagnostic: code => codes.push(code),
    fetchImpl: async () => new Response(stale, { headers: { "content-type": "text/html" } }),
    record: async () => { recorded = true; return { observed_count: 1, new_count: null }; } });
  assert.equal(result.state, "unavailable");
  assert.equal(recorded, false);
  assert.deepEqual(codes, ["source_format_unrecognized"]);
  await assert.rejects(recordLegalObservation({ url: "https://bridge.example", token: "synthetic-token",
    date: "2026-12-17", ids: ["0001202612160001"], fetchImpl: async () => { throw Error("must not send"); } }),
    /invalid_legal_observation/);
});


test("a saturated first page cannot be archived as a complete daily observation", async () => {
  const page = count => (count === 49 ? '<p>с 1 по 49 из 49</p>' : '') + Array.from({length: count}, (_, i) =>
    '<a href="/document/000120261217' + String(i + 1).padStart(4, "0") + '">doc</a>').join("");
  for (const count of [49, 50, 51]) {
    const diagnostics = [];
    let records = 0;
    const result = await observeLegalPublications({ now,
      fetchImpl: async () => new Response(page(count), { headers: { "content-type": "text/html" } }),
      record: async ({ ids }) => { records++; return { observed_count: ids.length, new_count: null }; },
      diagnostic: code => diagnostics.push(code),
    });
    assert.equal(result.state, count === 49 ? "observed" : "unavailable");
    assert.equal(records, count === 49 ? 1 : 0);
    if (count === 50) assert.deepEqual(diagnostics, ["source_index_may_be_incomplete"]);
  }
});

test("experimental pagination confirms all pages without writing a partial day", async () => {
  const { readLegalPages } = await import("../../scripts/experiments/legal-publication-pagination.mjs");
  const calls = [];
  const response = (page, total = 492, duplicate = false) => {
    const start = (page - 1) * 200 + 1, end = Math.min(page * 200, total);
    const links = Array.from({length: end-start+1}, (_, i) =>
      '<a href="/document/000120261217' + String(duplicate && i === 0 ? 1 : start+i).padStart(4,"0") + '">doc</a>').join("");
    return new Response('<p>Показаны на странице: с ' + start + ' по ' + end + ' из ' + total + '</p>' + links,
      {headers:{"content-type":"text/html"}});
  };
  const fetchPage = async (url, options) => {
    const u = new URL(url), page = Number(u.searchParams.get("index"));
    assert.equal(u.origin, "https://publication.pravo.gov.ru");
    assert.equal(u.searchParams.get("pageSize"), "200");
    assert.equal(options.redirect, "manual");
    calls.push(page);
    return response(page);
  };
  const complete = await readLegalPages({date:"2026-12-17",fetchImpl:fetchPage});
  assert.equal(complete.state,"complete");
  assert.equal(complete.ids.length,492);
  assert.deepEqual(calls,[1,2,3]);
  const duplicate = await readLegalPages({date:"2026-12-17",fetchImpl:async url => {
    const page = Number(new URL(url).searchParams.get("index"));
    return response(page,492,page===2);
  }});
  assert.equal(duplicate.state,"unavailable");
  assert.equal(duplicate.reason,"duplicate_document");
  assert.equal(duplicate.ids,undefined);
  const changed = await readLegalPages({date:"2026-12-17",fetchImpl:async url => {
    const page = Number(new URL(url).searchParams.get("index"));
    return response(page,page===1 ? 492 : 491);
  }});
  assert.equal(changed.reason,"inconsistent_range");
  const offline = await readLegalPages({date:"2026-12-17",fetchImpl:async () => { throw Error("offline"); }});
  assert.equal(offline.reason,"source_unavailable");
  const unconfirmed = await readLegalPages({date:"2026-12-17",fetchImpl:async () =>
    new Response('<a href="/document/' + id + '">doc</a>',{headers:{"content-type":"text/html"}})});
  assert.equal(unconfirmed.reason,"unconfirmed_range");
});

test("saturated daily index is archived only after all pages agree", async () => {
  const page = (index, total = 492) => {
    const start = (index - 1) * 200 + 1, end = Math.min(index * 200, total);
    const links = Array.from({ length: end - start + 1 }, (_, i) =>
      '<a href="/document/000120261217' + String(start + i).padStart(4, "0") + '">doc</a>').join("");
    return new Response('с ' + start + ' по ' + end + ' из ' + total + links,
      { headers: { "content-type": "text/html" } });
  };
  for (const inconsistent of [false, true]) {
    let records = 0;
    const result = await observeLegalPublications({ now, fetchImpl: async url => {
      const u = new URL(url);
      if (u.searchParams.get("pageSize") === "50") return new Response(
        Array.from({ length: 50 }, (_, i) => '<a href="/document/000120261217' + String(i+1).padStart(4,"0") + '">doc</a>').join(""),
        { headers: { "content-type": "text/html" } });
      const index = Number(u.searchParams.get("index"));
      return page(index, inconsistent && index === 2 ? 491 : 492);
    }, record: async ({ ids }) => {
      records++;
      assert.equal(ids.length, 492);
      return { observed_count: ids.length, new_count: null };
    } });
    assert.equal(result.state, inconsistent ? "unavailable" : "observed");
    assert.equal(records, inconsistent ? 0 : 1);
    if (!inconsistent) assert.equal(result.coverage, "complete_day");
  }
});

test("archive accepts bounded complete days and rejects oversized or mismatched IDs", async () => {
  const ids = Array.from({ length: 2000 }, (_, i) => "000120261217" + String(i+1).padStart(4, "0"));
  const request = { url: "https://bridge.example", token: "synthetic-token", date: "2026-12-17", ids };
  const result = await recordLegalObservation({ ...request, fetchImpl: async (_, options) => {
    assert.equal(JSON.parse(options.body).ids.length, 2000);
    return Response.json({ ok: true, observed_count: 2000, new_count: null });
  } });
  assert.equal(result.observed_count, 2000);
  await assert.rejects(recordLegalObservation({ ...request, ids: [...ids, "0001202612172001"] }));
  await assert.rejects(recordLegalObservation({ ...request, ids: ["0001202612160001"] }));
});

test("a short page without a confirmed range cannot mark a day complete", async () => {
  let recorded = false;
  const result = await observeLegalPublications({ now,
    fetchImpl: async () => new Response('<a href="/document/' + id + '">doc</a>',
      { headers: { "content-type": "text/html" } }),
    record: async () => { recorded = true; return { observed_count: 1, new_count: null }; },
  });
  assert.equal(result.state, "unavailable");
  assert.equal(recorded, false);
});

test("paginated official index retries transport failures without losing the page or accepting denials", async () => {
  const { readLegalPages } = await import("../../scripts/fam-legal-publication-pages.mjs");
  const calls = [];
  const result = await readLegalPages({ date: "2026-12-17", fetchImpl: async (url, options) => {
    const u = new URL(url);
    calls.push([u.origin, u.searchParams.get("index"), options.redirect]);
    if (u.origin === "https://publication.pravo.gov.ru") throw new Error("synthetic transport failure");
    return new Response('с 1 по 1 из 1 <a href="/document/' + id + '">doc</a>',
      { headers: { "content-type": "text/html" } });
  } });
  assert.equal(result.state, "complete");
  assert.deepEqual(result.ids, [id]);
  assert.deepEqual(calls, [
    ["https://publication.pravo.gov.ru", "1", "manual"],
    ["https://www.publication.pravo.gov.ru", "1", "manual"],
  ]);
  let attempts = 0;
  const denied = await readLegalPages({ date: "2026-12-17", fetchImpl: async () => {
    attempts++;
    return new Response(null, { status: 403 });
  } });
  assert.equal(denied.state, "unavailable");
  assert.equal(attempts, 1);
});

test("a broken response stream retries the official alternate before recording", async () => {
  const calls = [];
  const result = await observeLegalPublications({ now, fetchImpl: async url => {
    calls.push(new URL(url).origin);
    if (calls.length === 1) return new Response(new ReadableStream({
      start(controller) { controller.error(new Error("synthetic stream failure")); },
    }), { headers: { "content-type": "text/html" } });
    return new Response(html, { headers: { "content-type": "text/html" } });
  }, record: async () => ({ observed_count: 1, new_count: null }) });
  assert.equal(result.state, "observed");
  assert.deepEqual(calls, ["https://publication.pravo.gov.ru", "https://www.publication.pravo.gov.ru"]);
});
