import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';

const workspace = process.env.GITHUB_WORKSPACE;
const root = resolve(workspace, 'source');
const modules = resolve(workspace, 'bounded-source/scripts');
const { postJson } = await import(pathToFileURL(resolve(modules, 'local-model-http.mjs')));
const { createRequestBudget } = await import(pathToFileURL(resolve(modules, 'local-model-budget.mjs')));
const budget = createRequestBudget({ maxRequests: 1, maxElapsedMs: 20 * 60 * 1000 });
const file = resolve(root, 'index.html');
const html = readFileSync(file, 'utf8');
const start = '  function normalizeDescriptionForEditor(';
const end = '  function makeDescriptionTemplate(';
const a = html.indexOf(start), b = html.indexOf(end, a);
if (a < 0 || b <= a || html.indexOf(start, a + 1) !== -1) throw Error('Ambiguous function boundaries');
const original = html.slice(a, b).trim();
const test = resolve(workspace, 'trial/tests/agent-integration/fam-description-decimals.test.mjs');
const check = () => spawnSync(process.execPath, ['--test', test], {
  env: { PATH: process.env.PATH, FAM_TEST_ROOT: root }, encoding: 'utf8', timeout: 60000,
});
if (check().status === 0) throw Error('Expected failing baseline');
let outcome = 'request_failed';
try {
  const response = await postJson('http://127.0.0.1:8080/v1/chat/completions', {
    model: 'Qwen3.8-27B-IQ2_XS', temperature: 0.1, top_p: 0.9, max_tokens: 1400, stream: false,
    response_format: { type: 'json_schema', json_schema: {
      name: 'replacement', strict: true, schema: { type: 'object', additionalProperties: false,
        properties: { replacement: { type: 'string' } }, required: ['replacement'] },
    } },
    messages: [
      { role: 'system', content: 'You are a local code developer. Return only the requested JSON. Do not execute commands or access external systems.' },
      { role: 'user', content: 'Fix the supplied JavaScript function. Decimal commas between digits in listing descriptions must remain intact, e.g. "цена 3,14 руб" becomes "Цена 3,14 руб.". Preserve ordinary punctuation spacing and line formatting. Return the complete replacement function in replacement. Source:\n' + original },
    ],
  }, { timeoutMs: budget.reserve(20 * 60 * 1000) });
  const result = JSON.parse(response?.choices?.[0]?.message?.content || '');
  const replacement = String(result.replacement || '').trim();
  outcome = 'invalid_function';
  if (!replacement.startsWith('function normalizeDescriptionForEditor(') || replacement.length > 6000) throw Error(outcome);
  new Script('(' + replacement + ')');
  writeFileSync(file, html.slice(0, a) + '  ' + replacement + '\n\n' + html.slice(b));
  outcome = 'tests_failed';
  const qa = check();
  if (qa.status !== 0) throw Error(outcome);
  execFileSync('git', ['diff', '--check'], { cwd: root });
  const names = execFileSync('git', ['diff', '--name-only'], { cwd: root, encoding: 'utf8' }).trim();
  if (names !== 'index.html') throw Error('unexpected_paths');
  const patch = execFileSync('git', ['diff', '--', 'index.html'], { cwd: root });
  if (patch.length > 15000) throw Error('oversized_patch');
  outcome = 'passed';
  console.log('FAM_FOCUSED_PATCH_BEGIN');
  console.log(patch.toString('base64'));
  console.log('FAM_FOCUSED_PATCH_END');
} catch (error) {
  console.log('FAM_FOCUSED_ERROR ' + outcome);
} finally {
  console.log('FAM_FOCUSED_RESULT ' + JSON.stringify({ outcome, ...budget.metrics() }));
}
