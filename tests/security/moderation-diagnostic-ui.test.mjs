import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");

test("diagnostic control is nested in the administrator-only panel", () => {
  const adminPanel = html.indexOf('<div id="councilAdminTools" class="profile-box hidden"');
  const button = html.indexOf('id="moderationDiagnosticButton"');
  const result = html.indexOf('id="moderationDiagnosticResults"');
  const panelEnd = html.indexOf('<details class="profile-inline-disclosure council-subpanel" open>', button);

  assert.notEqual(adminPanel, -1);
  assert.ok(button > adminPanel && button < panelEnd);
  assert.ok(result > button && result < panelEnd);
  assert.match(html.slice(button - 400, button + 500), /data-action="run-moderation-diagnostic"/);
  assert.match(html, /councilAdminTools"\)\.classList\.toggle\("hidden", profile\.role !== "school_admin"\)/);
});

test("client rechecks school admin role and applies a one-minute single-flight cooldown", () => {
  const start = html.indexOf("async function runModerationDiagnostic()");
  const end = html.indexOf("async function loadCouncilAdminTools()", start);
  const code = html.slice(start, end);

  assert.ok(start !== -1 && end > start);
  assert.match(html, /MODERATION_DIAGNOSTIC_COOLDOWN_MS = 60_000/);
  assert.match(code, /!user \|\| profile\?\.role !== "school_admin"/);
  assert.match(code, /if \(moderationDiagnosticBusy\) return/);
  assert.match(code, /moderationDiagnosticNextAllowedAt = Date\.now\(\) \+ MODERATION_DIAGNOSTIC_COOLDOWN_MS/);
});

test("client calls only the fixed diagnostic endpoint through the authenticated site client", () => {
  const start = html.indexOf("async function runModerationDiagnostic()");
  const end = html.indexOf("async function loadCouncilAdminTools()", start);
  const code = html.slice(start, end);

  assert.match(code, /sb\.functions\.invoke\("moderation-diagnostic"\)/);
  assert.doesNotMatch(code, /localStorage|sessionStorage|access_token|OPENAI_API_KEY|service_role|Storage|submit-content|insert\(/i);
  assert.doesNotMatch(code, /console\.(?:log|warn|error)|error\.message/);
});

test("diagnostic responses render only safe labels with textContent", () => {
  const start = html.indexOf("function setModerationDiagnosticResult(");
  const end = html.indexOf("async function runModerationDiagnostic()", start);
  const renderer = html.slice(start, end);

  assert.match(renderer, /MODERATION_DIAGNOSTIC_ERROR_LABELS\[code\]/);
  assert.match(renderer, /node\.textContent =/);
  assert.doesNotMatch(renderer, /innerHTML|JSON\.stringify|base64|categories|input/);
});
