import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

function signupRedirect(origin, pathname) {
  const match = html.match(/function famSignupRedirectUrl\(\) \{[\s\S]*?\n  \}/);
  assert.ok(match, "signup redirect helper must be present");
  return new Function("window", match[0] + "\nreturn famSignupRedirectUrl();")({
    location: { origin, pathname },
  });
}

test("initial GitHub Pages render never navigates to Netlify", () => {
  const head = html.slice(0, html.indexOf("<meta charset="));
  assert.ok(head.includes("<head>"));
  assert.doesNotMatch(head, /location\.replace|fam-domain-health\.json\?t=/);
});

test("email confirmation stays on the host where the user signed up", () => {
  assert.equal(
    signupRedirect("https://spartakdubov059.github.io", "/fam-website/"),
    "https://spartakdubov059.github.io/fam-website/",
  );
  assert.equal(
    signupRedirect("https://famru.netlify.app", "/"),
    "https://famru.netlify.app/",
  );
});

test("signup redirects reject unapproved origins", () => {
  assert.equal(signupRedirect("https://unknown.example", "/"), "https://famru.netlify.app/");
  assert.equal(signupRedirect("https://spartakdubov059.github.io", "/unrelated-site"), "https://famru.netlify.app/");
});
