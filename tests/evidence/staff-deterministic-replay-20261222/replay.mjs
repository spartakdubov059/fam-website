import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

// Local deterministic worker for one reviewed transformation. Never publishes.
const [repo, base, candidate] = process.argv.slice(2);
if (!repo || !/^[0-9a-f]{40}$/.test(base || '') || !/^[0-9a-f]{40}$/.test(candidate || ''))
  throw new Error('repository_and_exact_revisions_required');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const file = 'scripts/fam-staff-deadlines.mjs';
const test = 'tests/security/staff-bridge-redirect.test.mjs';
const before = git('show', base + ':' + file);
let after = before;
for (const [oldText, newText] of [
  ['{ method: "POST",\n    headers:', '{ method: "POST", redirect: "error",\n    headers:'],
  ['method: "POST", headers:', 'method: "POST", redirect: "error", headers:']
]) {
  if (after.split(oldText).length !== 2) throw new Error('ambiguous_worker_edit');
  after = after.replace(oldText, newText);
}
if (after !== git('show', candidate + ':' + file)) throw new Error('candidate_mismatch');
const digest = value => createHash('sha256').update(value).digest('hex');
const testSource = git('show', candidate + ':' + test);
// Only this reviewed synthetic fixture may execute in this local replay.
if (digest(after) !== 'd94492b86757d5ff7fd436f6cf921556d8c7f9af7fa9f846180705157db5dcd1' ||
    digest(testSource) !== 'ff4c2adfab6e59cd3cba9acad79764c8788d35e04099f8867dc50c67fe8b61e6')
  throw new Error('unreviewed_fixture');
const root = mkdtempSync(join(tmpdir(), 'volna-staff-replay-'));
mkdirSync(join(root, 'scripts'), { recursive: true });
mkdirSync(join(root, 'tests/security'), { recursive: true });
writeFileSync(join(root, file), after);
writeFileSync(join(root, test), testSource);
// QA is a separate process and receives no bridge credentials.
const qa = spawnSync(process.execPath, ['--test', test], {
  cwd: root, encoding: 'utf8', timeout: 30000,
  env: { PATH: process.env.PATH, HOME: root, TMPDIR: root }
});
const passed = !qa.error && qa.status === 0;
const result = { scope: 'local_deterministic_worker', base, candidate,
  source_sha256: digest(readFileSync(join(root, file))),
  test_sha256: digest(readFileSync(join(root, test))),
  qa_exit: qa.status, qa_passed: passed, owner_approved: false, published: false };
console.log(JSON.stringify(result, null, 2));
process.exitCode = passed ? 0 : 1;
