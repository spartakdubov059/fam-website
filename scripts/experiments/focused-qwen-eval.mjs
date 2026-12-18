import { spawn, spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const root = resolve(process.env.RUNNER_TEMP, 'paired-qwen');
const repo = process.cwd();
const controls = [
  ['after', '66fd8680e57eeb44c69e1f6d9d80a9f8ddf86c08'],
];
const cases = [
  { id: 295, base: '1f0f4f0efe0ec4963c0acc8112b8ac0cc1ed5cb2', fixed: '918fb858fb0ab15d10b40eb6882fa26815b48f2f',
    test: 'tests/agent-benchmark/time-ago.test.mjs', pattern: 'Unix epoch value zero',
    task: 'Исправь только timeAgo в index.html. Нулевой Unix timestamp должен быть допустимым, невалидные даты возвращают пустую строку. Сохрани подписи корректных дат. Не меняй тесты.' },
  { id: 300, base: '3eb5a48cd9d594c3767dc3bdd5c1e4d311a2ee92', fixed: '6d35978477f971959b96b5750b0443d4b8f8c91d',
    test: 'tests/agent-generated/fam-1c881d8d1ae5284df9b5.test.mjs', pattern: 'focused case',
    task: 'Исправь только listingPhotoStatusText в index.html. Неизвестные статусы, включая унаследованные имена объектов, должны возвращать пустую строку. Сохрани подписи известных статусов. Не меняй тесты или модерационные решения.' },
  { id: 270, base: 'c19f1807881134fbda68b137ed03857a09056120', fixed: '765fa27a4dc4d4ee265efd047f8cb4238bd15588',
    test: 'tests/security/fam-domain-fallback.test.mjs', pattern: 'standalone entry point',
    task: 'Исправь только автоматический переход с GitHub Pages на Netlify в начале index.html. Страница должна оставаться самостоятельной точкой входа. Не меняй авторизацию, ссылки подтверждения или другие файлы.' },
];
const cleanEnv = { PATH: process.env.PATH, HOME: root, TZ: 'UTC', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
mkdirSync(root, { recursive: true });
function command(args, cwd = repo) {
  return spawnSync('git', args, { cwd, env: cleanEnv, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
}
function must(args, cwd) {
  const r = command(args, cwd);
  if (r.status !== 0) throw new Error('git_operation_failed');
  return r.stdout;
}
let counts = null;
const proxy = createServer((incoming, outgoing) => {
  let body = '';
  incoming.on('data', chunk => { body += chunk; if (body.length > 2_000_000) incoming.destroy(); });
  incoming.on('end', () => {
    try {
      const payload = JSON.parse(body);
      payload.cache_prompt = false;
      const serialized = JSON.stringify(payload);
      if (counts) {
        counts.requests++;
        const last = payload.messages?.at(-1)?.content || '';
        if (/Повтори предыдущий ответ как один корректный JSON|Ты уже подтвердила конкретный|Проверка git apply --check отклонила/.test(last)) counts.retries++;
      }
      const upstream = request({ hostname: '127.0.0.1', port: 8081, path: incoming.url, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(serialized) } },
      response => { outgoing.writeHead(response.statusCode); response.pipe(outgoing); });
      outgoing.on('close', () => upstream.destroy());
      upstream.on('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
      upstream.end(serialized);
    } catch { outgoing.writeHead(400); outgoing.end(); }
  });
});
await new Promise((ok, fail) => { proxy.once('error', fail); proxy.listen(8080, '127.0.0.1', ok); });
function runModel(control, taskDir, task) {
  return new Promise(resolveRun => {
    const child = spawn(process.execPath, [join(control, 'scripts/run-local-coder.mjs')], {
      cwd: taskDir, env: { ...cleanEnv, GITHUB_WORKSPACE: taskDir, RUNNER_TEMP: join(taskDir, '.eval-output'),
        FAM_MODEL_ID: 'Qwen3.8-27B-IQ2_XS', FAM_NARROW_TIMEAGO_BENCHMARK: '1', FAM_TASK: task }, stdio: 'ignore',
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 120_000);
    child.on('error', () => { clearTimeout(timer); resolveRun({ exit: null, timedOut }); });
    child.on('close', exit => { clearTimeout(timer); resolveRun({ exit, timedOut }); });
  });
}
function testCase(c, dir) {
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', c.pattern, join(dir, c.test)],
    { cwd: dir, env: cleanEnv, encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
  return { pass: run.status === 0 && Number(run.stdout?.match(/^# pass (\d+)$/m)?.[1] || 0) > 0,
    assertion: /ERR_ASSERTION/.test(run.stdout || '') };
}
const rows = [];
try {
  for (const [ci, c] of cases.filter(c => c.id === 295).entries()) {
    for (const [name, sha] of (ci % 2 ? [...controls].reverse() : controls)) {
      const control = join(root, 'control-' + name);
      if (!existsSync(control)) must(['worktree', 'add', '--quiet', '--detach', control, sha]);
      const dir = join(root, 'case-' + c.id + '-' + name);
      must(['worktree', 'add', '--quiet', '--detach', dir, c.base]);
      const output = join(dir, '.eval-output');
      mkdirSync(output, { recursive: true });
      // The independent test is withheld from the model and copied only for QA.
      counts = { requests: 0, retries: 0 };
      const start = performance.now();
      const model = await runModel(control, dir, c.task);
      const elapsed = Math.round((performance.now() - start) / 1000);
      const usage = counts;
      counts = null;
      const patch = join(output, 'fam-agent/fam-agent.patch');
      const row = { task: c.id, config: name, elapsed_seconds: elapsed, ...usage, codex_interventions: 0,
        applicable_patch: false, qa_pass: false, status: model.timedOut ? 'time_limit' : 'no_patch' };
      const testPath = join(dir, c.test);
      mkdirSync(dirname(testPath), { recursive: true });
      writeFileSync(testPath, must(['show', c.fixed + ':' + c.test]));
      const baseline = testCase(c, dir);
      if (!baseline.assertion || baseline.pass) row.status = 'baseline_inconclusive';
      else if (model.exit === 0 && existsSync(patch)) {
        const content = readFileSync(patch, 'utf8');
        const stats = command(['apply', '--numstat', patch], dir);
        const summary = command(['apply', '--summary', patch], dir);
        const allowed = stats.status === 0 && stats.stdout.trim().split('\n').every(line => /^\d+\t\d+\tindex\.html$/.test(line)) &&
          stats.stdout.trim().length > 0 && summary.status === 0 && !summary.stdout.trim() && !content.includes('GIT binary patch');
        if (allowed && command(['apply', '--check', patch], dir).status === 0 && command(['apply', patch], dir).status === 0) {
          row.applicable_patch = true;
          row.qa_pass = testCase(c, dir).pass;
          row.status = row.qa_pass ? 'qa_pass' : 'qa_failed';
        } else row.status = 'patch_rejected';
      } else if (model.exit !== 0 && !model.timedOut) row.status = 'model_error';
      rows.push(row);
      console.log('PAIRED_RESULT=' + JSON.stringify(row));
    }
  }
  console.log('PAIRED_SUMMARY=' + JSON.stringify(rows));
} finally { proxy.close(); }
