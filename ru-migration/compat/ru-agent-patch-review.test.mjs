import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { reviewRuPresentationPatch, RU_PRESENTATION_REVIEW_PATHS } from './ru-agent-patch-review.mjs';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ru-agent-review-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const path = RU_PRESENTATION_REVIEW_PATHS[0];
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), 'export const value = 1;\n');
  git('init', '-q'); git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const patch = value => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-export const value = 1;\n+${value}\n`;
  return { cwd, path, revision, patch, git };
}

test('reviews an actual patch in an isolated index without changing the checkout', t => {
  const f = fixture(t);
  const result = reviewRuPresentationPatch({ ...f, patch: f.patch('export const value = 2;'), approvedPaths: [f.path] });
  assert.equal(result.ok, true);
  assert.equal(result.independent_qa_required, true);
  assert.equal(result.release_authorized, false);
  assert.match(result.patch_sha256, /^[a-f0-9]{64}$/);
  assert.equal(readFileSync(join(f.cwd, f.path), 'utf8'), 'export const value = 1;\n');
  assert.equal(f.git('status', '--porcelain'), '');
});

test('rejects invalid syntax, revision, scope and non-applicable changes', t => {
  const f = fixture(t);
  const input = { cwd: f.cwd, revision: f.revision, patch: f.patch('export const value = ;'), approvedPaths: [f.path] };
  assert.equal(reviewRuPresentationPatch(input).code, 'JAVASCRIPT_SYNTAX_FAILED');
  assert.equal(reviewRuPresentationPatch({ ...input, revision: '0'.repeat(40) }).code, 'REVISION_MISMATCH');
  assert.equal(reviewRuPresentationPatch({ ...input, approvedPaths: ['main.js'] }).code, 'INVALID_PATCH_SCOPE');
  assert.equal(reviewRuPresentationPatch({ ...input, patch: input.patch.replace('-export const value = 1;', '-missing') }).code, 'PATCH_NOT_APPLICABLE');
  assert.equal(reviewRuPresentationPatch({ ...input, patch: input.patch + 'new file mode 100644\n' }).code, 'INVALID_PATCH_SCOPE');
  assert.equal(f.git('status', '--porcelain'), '');
});

test('rejects changes to files outside the approved subset', t => {
  const f = fixture(t);
  const other = RU_PRESENTATION_REVIEW_PATHS[1];
  assert.equal(reviewRuPresentationPatch({ cwd: f.cwd, revision: f.revision,
    patch: f.patch('export const value = 2;'), approvedPaths: [other] }).code, 'INVALID_PATCH_SCOPE');
});
