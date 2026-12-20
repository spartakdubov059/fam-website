import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cases = JSON.parse(readFileSync(new URL('../tests/fixtures/fam-sdlc-historical.json', import.meta.url)));
const args = process.argv.slice(2);
const root = resolve(args[0] || '.');
const number = Number(args[1]);
const candidate = args[2] === '--candidate';
const item = cases.find(c => c.pr === number);
if (!item) throw new Error('Provide checkout path and historical PR number');
const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
const revision = head.status === 0 ? head.stdout.trim() : null;
const output = { mode: 'observe', pr: number, expected_revision: item.revision, revision, runner: item.runner };
const path = resolve(root, item.test);
if (!revision || (!candidate && revision !== item.revision)) {
  output.status = 'revision_mismatch';
} else if (item.runner !== 'node') {
  output.status = 'requires_' + item.runner;
} else if (relative(root, path).startsWith('..') || !existsSync(path) || !/\.test\.(mjs|cjs)$/.test(path)) {
  output.status = 'test_unavailable';
} else {
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', item.pattern, path], {
    cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: mkdtempSync(resolve(tmpdir(), 'sdlc-replay-home-')), TZ: 'UTC', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const passed = Number(run.stdout?.match(/^# pass (\d+)$/m)?.[1] || 0);
  output.passed = passed;
  output.status = run.status === 0 && passed > 0 ? 'verified_test_pass' : 'test_failed_or_unavailable';
}
process.stdout.write(JSON.stringify(output, null, 2) + '\n');
if (output.status !== 'verified_test_pass') process.exitCode = 2;
