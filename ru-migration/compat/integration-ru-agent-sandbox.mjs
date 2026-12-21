import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { runRuSandboxQa } from './ru-agent-sandbox-qa.mjs';
import { prepareRuAgentProposal } from './ru-agent-proposal.mjs';

// Explicit opt-in because this starts an offline disposable container.
if (process.env.FAM_RU_SYNTHETIC_AGENT_QUEUE !== '1' || !process.env.FAM_RU_QA_IMAGE_ID)
  throw Error('offline_synthetic_qa_required');
const cwd = process.cwd();
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
const path = 'ru-migration/app/web/hero-carousel.js';
// A syntactically valid regression must fail the real browser-behaviour tests.
const patch = 'diff --git a/' + path + ' b/' + path + '\n--- a/' + path + '\n+++ b/' + path
  + '\n@@ -10,3 +10,3 @@\n export function heroDelayFor(slide, document) {'
  + '\n-  if (!document.body?.classList?.contains(\'ru-winter-active\')) return 4200;'
  + '\n+  if (!document.body?.classList?.contains(\'ru-winter-active\')) return 1;'
  + '\n   if (slide?.classList?.contains?.(\'hero-pulse-slide\')) return 12000;\n';
const result = runRuSandboxQa({ cwd, revision, patch, approvedPaths: [path],
  imageId: process.env.FAM_RU_QA_IMAGE_ID, engine: process.env.FAM_RU_QA_ENGINE || 'podman',
  connection: process.env.FAM_RU_QA_CONNECTION || undefined });
assert.equal(result.code, 'SANDBOX_REGRESSION_FAILED');
assert.ok(result.failed_suites.includes('ru-migration/app/backend/test/hero-carousel.test.mjs'));
assert.equal(result.release_authorized, false);
console.log('RU_AGENT_SANDBOX_REGRESSION_REJECTED');

// Use the real offline regression suite as developer preflight. The model
// response is synthetic; independent QA must still run after this step.
const correctedPatch = 'diff --git a/' + path + ' b/' + path + '\n--- a/' + path + '\n+++ b/' + path
  + '\n@@ -1,1 +1,2 @@\n+// Synthetic preflight correction\n function node(document, label, index) {\n';
let attempts = 0;
const proposal = await prepareRuAgentProposal({ cwd, revision, branch: 'codex/fam-ru-preflight-test',
  taskKey: 'audit_frontend_runtime', model: async ({ correction }) => {
    attempts++;
    if (attempts === 1) return patch;
    assert.equal(correction.reason, 'SANDBOX_REGRESSION_FAILED');
    assert.ok(correction.failed_suites.includes('ru-migration/app/backend/test/hero-carousel.test.mjs'));
    assert.equal(correction.previous_patch, patch);
    return correctedPatch;
  },
  preflight: input => runRuSandboxQa({ ...input, imageId: process.env.FAM_RU_QA_IMAGE_ID,
    engine: process.env.FAM_RU_QA_ENGINE || 'podman', connection: process.env.FAM_RU_QA_CONNECTION || undefined }),
});
assert.equal(attempts, 2);
assert.equal(proposal.code, 'PROPOSAL_AWAITING_INDEPENDENT_QA');
assert.equal(proposal.independent_qa_required, true);
assert.equal(proposal.release_authorized, false);
console.log('RU_AGENT_PREFLIGHT_CORRECTION_PASS: real offline regressions, independent QA still required');

// Exercise the newly permitted client files in the actual offline container.
const notificationPath = 'ru-migration/app/web/notifications.js';
const notificationPatch = (before, after) => 'diff --git a/' + notificationPath + ' b/' + notificationPath
  + '\n--- a/' + notificationPath + '\n+++ b/' + notificationPath
  + "\n@@ -109,5 +109,5 @@\n       const me = await request('/api/v1/me');"
  + '\n       if (generation !== sequence || suspended) return;'
  + '\n-' + before + '\n+' + after
  + "\n       panel.hidden = !reopen; open.setAttribute('aria-expanded', String(reopen));"
  + '\n       await refresh();\n';
const ownerLine = "      if (!me.response.ok || me.result?.profile?.id !== owner) throw Error('session_changed');";
const checkNotification = patch => runRuSandboxQa({ cwd, revision, patch, approvedPaths: [notificationPath],
  imageId: process.env.FAM_RU_QA_IMAGE_ID, engine: process.env.FAM_RU_QA_ENGINE || 'podman',
  connection: process.env.FAM_RU_QA_CONNECTION || undefined });
const good = checkNotification(notificationPatch(ownerLine, ownerLine + ' // Require matching owner.'));
assert.equal(good.code, 'SANDBOX_REGRESSION_PASSED');
assert.ok(good.tests_run > 40);
const bad = checkNotification(notificationPatch(ownerLine, "      if (!me.response.ok) throw Error('session_changed');"));
assert.equal(bad.code, 'SANDBOX_REGRESSION_FAILED');
console.log('RU_AGENT_CLIENT_RESILIENCE_QA_PASS', good.tests_run);
