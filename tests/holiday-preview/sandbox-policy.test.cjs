const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const config = fs.readFileSync(require.resolve("../../fam-holiday-config.js"), "utf8");

function initialize(hostname, search = "") {
  const policies = [];
  const requests = [];
  const document = {
    head: { appendChild: (element) => policies.push(element) },
    readyState: "loading",
    addEventListener() {},
    querySelector: () => null,
    createElement: (tag) => ({ tagName: tag.toUpperCase() }),
  };
  const window = {
    location: { hostname, search, origin: `https://${hostname}`, href: `https://${hostname}/` },
    fetch: (input) => {
      requests.push(input);
      return Promise.resolve(input);
    },
  };
  vm.runInNewContext(config, { window, document, URL, Request, Set, Promise, TypeError });
  return { window, policies, requests };
}

test("Sites preview hosts fail closed into the sandbox and install an origin-only network policy", () => {
  const state = initialize("odnoshkolniki-winter-review-dec2026.lunaraloha.chatgpt.site");
  assert.equal(state.window.FAMPreviewSandbox, true);
  assert.equal(state.policies.length, 1);
  assert.equal(state.policies[0].httpEquiv, "Content-Security-Policy");
  assert.equal(state.policies[0].content, "connect-src 'self'");
});

test("known production hosts stay live unless an explicit local preview is requested", () => {
  assert.equal(initialize("spartakdubov059.github.io").window.FAMPreviewSandbox, false);
  assert.equal(initialize("famru.netlify.app").window.FAMPreviewSandbox, false);
  assert.equal(initialize("127.0.0.1", "?fam-preview=sandbox").window.FAMPreviewSandbox, true);
  assert.equal(initialize("deploy-preview-123--famru.netlify.app").window.FAMPreviewSandbox, true);
});

test("sandbox rewrites live Supabase fetches to the same-origin synthetic route", async () => {
  const state = initialize("127.0.0.1", "?fam-preview=sandbox");
  const result = await state.window.fetch("https://tfacqpljrvfpcrhdovbu.supabase.co/rest/v1/profiles");
  assert.equal(new URL(result).origin, "https://127.0.0.1");
  assert.equal(new URL(result).pathname, "/__fam-synthetic/rest/v1/profiles");
  assert.equal(new URL(state.requests[0]).origin, "https://127.0.0.1");
});


test("hosted private previews show only synthetic sample content by default", () => {
  const hosted = initialize("odnoshkolniki-winter-review-dec2026.lunaraloha.chatgpt.site");
  assert.equal(Boolean(hosted.window.FAMPreviewDemoData), true);
  const optedOut = initialize("odnoshkolniki-winter-review-dec2026.lunaraloha.chatgpt.site", "?fam-demo=0");
  assert.equal(Boolean(optedOut.window.FAMPreviewDemoData), false);
  const localGuest = initialize("127.0.0.1", "?fam-preview=sandbox");
  assert.equal(Boolean(localGuest.window.FAMPreviewDemoData), false);
});
