import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageFunction } from './package-yandex-function.mjs';

const execFileAsync = promisify(execFile);

test('Yandex Function archive includes approved runtime files and excludes workspace copies', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'fam-ru-ycf-package-test-'));
  const output = path.join(temp, 'function.zip');
  try {
    const result = await packageFunction(output, { delivery: 'storage' });
    assert.equal(result.runtime, 'nodejs22');
    assert.deepEqual(result.entrypoints, ['index.handler', 'timer.handler']);
    assert.ok(result.bytes <= 128 * 1024 * 1024);
    assert.equal(result.delivery, 'storage');
    if (result.bytes > 3.5 * 1024 * 1024) {
      const direct = path.join(temp, 'direct.zip');
      await assert.rejects(packageFunction(direct), /direct upload ceiling/);
      await assert.rejects(access(direct), {code:'ENOENT'});
    }
    await assert.rejects(packageFunction(output, {delivery:'storage'}), /already exists/);

    const { stdout } = await execFileAsync('unzip', ['-Z1', output]);
    const entry = await execFileAsync('unzip', ['-p', output, 'index.cjs']);
    assert.match(entry.stdout, /mod\.handler\(event, context\)/, 'invocation context must reach Postbox and other adapters');
    const names = new Set(stdout.split('\n').filter(Boolean));
    for (const required of [
      'index.cjs', 'timer.cjs', 'package.json', 'package-lock.json',
      'app/backend/yandex-function.mjs', 'app/backend/schema/37_step_up_email_challenges.yql',
      'app/backend/schema/46_feedbacks.yql',
      'app/backend/schema/48_coder_task_pr_evidence.yql',
      'app/backend/schema/49_legal_decision_archive.yql',
      'app/backend/services/fam-legal-decision-archive.mjs',
      'app/backend/services/fam-legal-consultation.mjs',
      'app/web/index.html', 'app/web/step-up-email.js', 'app/web/winter-season.js',
      'app/web/manifest.webmanifest', 'app/web/pwa.js', 'app/web/sw.js', 'app/web/offline.html',
      'app/web/legacy-link-ui.js', 'app/web/auth-feedback.js',
      'app/web/assets/volna-pwa-192.png', 'app/web/assets/volna-pwa-512.png',
      'app/web/assets/winter/fairytale-banner-original-1.webp',
      'app/backend/auth/legacy-supabase-link-proof.mjs', 'app/backend/services/ru-pr-check-worker.mjs',
      'app/backend/auth/legacy-auth-status-reader.mjs', 'app/backend/repositories/legacy-account-link-ydb.mjs',
      'app/backend/services/legacy-link-runtime.mjs',
      ...Array.from({ length: 12 }, (_, index) => `app/web/assets/banner-${index + 1}.webp`),
    ]) assert.ok(names.has(required), `archive is missing ${required}`);
    for (const excluded of [
      'app/backend/schema/37_step_up_email_challenges 2.yql',
      'app/web/step-up-email 2.js',
    ]) assert.equal(names.has(excluded), false, `archive includes untracked workspace copy ${excluded}`);
    assert.equal([...names].some(name => /(^|\/)(?:node_modules|test|\.git)(\/|$)|(^|\/)\.env(?:\.|$)|\.(?:pem|key)$/i.test(name)), false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('release packaging reads the selected commit even when the working tree has edits', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'fam-ru-ycf-revision-test-'));
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  try {
    const revision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
    const archive = path.join(temp, 'function.zip');
    const result = await packageFunction(archive, { delivery: 'storage', revision });
    assert.equal(result.revision, revision);
    for (const file of ['public-board.js', 'auth-feedback.js']) {
      const source = await execFileAsync('git', ['show', revision + ':ru-migration/app/web/' + file], { cwd: repo });
      const packaged = await execFileAsync('unzip', ['-p', archive, 'app/web/' + file]);
      assert.equal(packaged.stdout, source.stdout, file + ' must come from the selected commit');
    }
    await assert.rejects(packageFunction(path.join(temp, 'invalid.zip'), { revision: 'not-a-commit' }));
  } finally { await rm(temp, { recursive: true, force: true }); }
});
