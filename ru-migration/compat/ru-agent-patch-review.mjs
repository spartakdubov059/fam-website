import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Only existing, explicitly reviewed presentation modules are eligible here.
// Authentication, moderation, data, deployment and agent permissions stay out.
export const RU_PRESENTATION_REVIEW_PATHS = Object.freeze([
  'ru-migration/app/web/hero-carousel.js',
  'ru-migration/app/web/navigation.js',
  'ru-migration/app/web/public-board.css',
]);
// Client-only recovery UI. Server, identity and permission code remain excluded.
export const RU_CLIENT_RESILIENCE_REVIEW_PATHS = Object.freeze([
  'ru-migration/app/web/messages.js',
  'ru-migration/app/web/notifications.js',
]);
export const RU_AGENT_REVIEW_PATHS = Object.freeze([
  ...RU_PRESENTATION_REVIEW_PATHS, ...RU_CLIENT_RESILIENCE_REVIEW_PATHS,
]);
const allowed = new Set(RU_AGENT_REVIEW_PATHS);
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = code => ({ ok: false, code, release_authorized: false });

// Review a proposed diff in a private Git index. Never modify the checkout,
// execute proposed code, or claim that syntax checks constitute independent QA.
export function reviewRuPresentationPatch({ cwd, revision, patch, approvedPaths } = {}) {
  if (typeof cwd !== 'string' || typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)
      || typeof patch !== 'string' || !patch.startsWith('diff --git ')
      || Buffer.byteLength(patch) > 120000 || !Array.isArray(approvedPaths)
      || !approvedPaths.length || approvedPaths.length > allowed.size
      || new Set(approvedPaths).size !== approvedPaths.length || approvedPaths.some(path => !allowed.has(path))
      || /^(?:GIT binary patch|Binary files |rename |copy |new file mode|deleted file mode|old mode|new mode|similarity index|dissimilarity index)/m.test(patch))
    return fail('INVALID_PATCH_SCOPE');
  const dir = mkdtempSync(join(tmpdir(), 'ru-agent-review-'));
  mkdirSync(join(dir, 'objects'));
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMPDIR: dir,
    HOME: dir, GIT_INDEX_FILE: join(dir, 'index'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
  };
  const run = (command, args, input) => spawnSync(command, args, {
    cwd, env, input, encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 * 1024,
  });
  const git = (args, input) => run('git', ['-c', 'core.hooksPath=/dev/null', ...args], input);
  const success = result => result.status === 0 && !result.error;
  try {
    const head = git(['rev-parse', '--verify', 'HEAD']);
    if (!success(head) || head.stdout.trim() !== revision) return fail('REVISION_MISMATCH');
    const objects = git(['rev-parse', '--git-path', 'objects']);
    if (!success(objects)) return fail('REVIEW_INDEX_UNAVAILABLE');
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = resolve(cwd, objects.stdout.trim());
    env.GIT_OBJECT_DIRECTORY = join(dir, 'objects');
    if (!success(git(['read-tree', revision]))) return fail('REVIEW_INDEX_UNAVAILABLE');
    if (!success(git(['apply', '--cached', '--check', '--whitespace=error', '-'], patch))
        || !success(git(['apply', '--cached', '--whitespace=error', '-'], patch))) return fail('PATCH_NOT_APPLICABLE');
    const changes = git(['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-status', '-z', revision]);
    if (!success(changes)) return fail('REVIEW_DIFF_UNAVAILABLE');
    const parts = changes.stdout.split('\0');
    if (parts.pop() !== '' || !parts.length || parts.length % 2) return fail('INVALID_PATCH_SCOPE');
    const paths = [];
    for (let i = 0; i < parts.length; i += 2) {
      const [status, path] = parts.slice(i, i + 2);
      if (status !== 'M' || !approvedPaths.includes(path) || !allowed.has(path)) return fail('INVALID_PATCH_SCOPE');
      const entry = git(['ls-files', '--stage', '--', path]);
      if (!success(entry) || !entry.stdout.startsWith('100644 ')) return fail('INVALID_PATCH_MODE');
      const blob = git(['show', ':' + path]);
      if (!success(blob)) return fail('PATCH_CONTENT_UNAVAILABLE');
      if (path.endsWith('.js') && !success(run(process.execPath, ['--input-type=module', '--check'], blob.stdout)))
        return fail('JAVASCRIPT_SYNTAX_FAILED');
      paths.push(path);
    }
    return { ok: true, code: 'PATCH_STATIC_REVIEW_PASSED', paths, revision,
      patch_sha256: digest(patch), independent_qa_required: true, release_authorized: false };
  } catch {
    return fail('PATCH_REVIEW_UNAVAILABLE');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
