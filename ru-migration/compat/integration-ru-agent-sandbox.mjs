import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { runRuSandboxQa } from './ru-agent-sandbox-qa.mjs';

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
assert.equal(result.release_authorized, false);
console.log('RU_AGENT_SANDBOX_REGRESSION_REJECTED');
