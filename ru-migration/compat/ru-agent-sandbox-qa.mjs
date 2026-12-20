import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { reviewRuPresentationPatch, RU_AGENT_REVIEW_PATHS } from './ru-agent-patch-review.mjs';

const TESTS = [
  'ru-migration/app/backend/test/hero-carousel.test.mjs',
  'ru-migration/app/backend/test/navigation-ui.test.mjs',
  'ru-migration/app/backend/test/messages-ui.test.mjs',
  'ru-migration/app/backend/test/notifications-ui.test.mjs',
];
const SUPPORT = [...RU_AGENT_REVIEW_PATHS, 'ru-migration/app/web/shell.css', 'ru-migration/app/web/public-board.js', ...TESTS];
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = code => ({ ok: false, code, release_authorized: false });

// Execute only the fixed regression suite on an isolated copy. The image must
// already exist locally. No network, host checkout, credentials or writable
// host mounts are exposed to proposed code.
export function runRuSandboxQa({ cwd, revision, patch, approvedPaths, imageId, engine = 'podman', connection } = {}) {
  if (!['podman', 'docker'].includes(engine) || !/^sha256:[a-f0-9]{64}$/.test(imageId || '')
      || (connection !== undefined && (engine !== 'podman' || !/^[a-zA-Z0-9_-]{1,100}$/.test(connection))))
    return fail('INVALID_SANDBOX_CONFIGURATION');
  const review = reviewRuPresentationPatch({ cwd, revision, patch, approvedPaths });
  if (!review.ok) return review;
  const dir = mkdtempSync(join(homedir(), '.ru-agent-qa-'));
  const name = 'ru-agent-qa-' + randomUUID();
  const run = (command, args, options = {}) => spawnSync(command, args, {
    encoding: 'utf8', timeout: 90000, maxBuffer: 2 * 1024 * 1024, ...options,
  });
  const engineArgs = connection ? ['--connection', connection] : [];
  let attemptedContainer = false;
  try {
    chmodSync(dir, 0o755);
    for (const path of SUPPORT) {
      const source = run('git', ['show', revision + ':' + path], { cwd });
      if (source.status !== 0 || source.error) return fail('SANDBOX_SOURCE_UNAVAILABLE');
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
      writeFileSync(target, source.stdout, { mode: 0o644 });
    }
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n', { mode: 0o644 });
    const applied = run('git', ['apply', '--no-index', '--whitespace=error', '-'], { cwd: dir, input: patch,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: dir } });
    if (applied.status !== 0 || applied.error) return fail('SANDBOX_PATCH_FAILED');
    attemptedContainer = true;
    const result = run(engine, [...engineArgs, 'run', '--name', name, '--rm', '--pull=never',
      '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--pids-limit=64', '--memory=256m', '--cpus=1', '--user=65534:65534',
      '--volume', dir + ':/workspace:ro', '--workdir=/workspace', '--entrypoint=node', imageId,
      '--test', ...TESTS]);
    if (result.error || result.status === null || result.status > 1) return fail('SANDBOX_QA_UNAVAILABLE');
    if (result.status === 1) return fail('SANDBOX_REGRESSION_FAILED');
    const expected = TESTS.reduce((total, path) => {
      const source = run('git', ['show', revision + ':' + path], { cwd });
      return source.status === 0 ? total + [...source.stdout.matchAll(/^test\(/gm)].length : NaN;
    }, 0);
    const count = /^# tests (\d+)$/m.exec(result.stdout);
    const passed = /^# pass (\d+)$/m.exec(result.stdout);
    if (!count || !passed || !Number.isSafeInteger(expected) || expected < 1
        || Number(count[1]) !== expected || count[1] !== passed[1]
        || !/^# fail 0$/m.test(result.stdout) || !/^# skipped 0$/m.test(result.stdout)
        || !/^# cancelled 0$/m.test(result.stdout)) return fail('SANDBOX_QA_EVIDENCE_INCOMPLETE');
    return { ok: true, code: 'SANDBOX_REGRESSION_PASSED', revision, patch_sha256: review.patch_sha256,
      tests_run: Number(count[1]), output_sha256: hash(result.stdout), independent_security_review_required: true,
      release_authorized: false };
  } catch {
    return fail('SANDBOX_QA_UNAVAILABLE');
  } finally {
    if (attemptedContainer) run(engine, [...engineArgs, 'rm', '-f', name], { timeout: 15000 });
    rmSync(dir, { recursive: true, force: true });
  }
}
