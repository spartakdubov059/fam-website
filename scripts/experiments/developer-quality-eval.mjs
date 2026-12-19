import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { startIsolatedServer } from './isolated-server.mjs';
import { startTelemetry } from './inference-telemetry.mjs';

const cases = [
  { id: '274', base: '44af43186866e08174d85881aedd8e6a50203b45', fixed: '420d99d9ccb187a3bcd09a5fa1dbabe0a941e4e2',
    file: 'scripts/check-fam-domain-sync.mjs', test: 'tests/security/fam-domain-sync.test.mjs',
    start: 'export function isPublicAssetPath(', end: '\n}',
    tests: ['only shared public static assets are selected', 'adds core FAM files and ignores host-specific and non-public paths'],
    requirement: 'Update isPublicAssetPath to exclude school-pulse-demo.html and standalone holiday-preview pages. Allow holiday-preview/assets/ and holiday-preview/season-policy.js subject to existing guards. Preserve all other path restrictions.' },
  { id: '275', base: '01a9f23831856853d5a51a2ccbb3d262c3ae1ae7', fixed: 'fd1a08e0f7464510575ad70e67f7837ca5f19270',
    file: '.github/workflows/fam-pages-production.yml', test: 'tests/security/fam-pages-release.test.mjs',
    start: '      - uses: actions/upload-pages-artifact@v3', end: '      - name: Confirm deployed main revision',
    tests: ['GitHub Pages release is main-only and automatic after the approved merge'],
    requirement: 'Give the Pages upload artifact and deployment matching unique names derived from github.run_id and github.run_attempt. Preserve all other workflow behavior and permissions.' },
  { id: '611', base: '6c4f9d126e10b980243f9c0ba212d5cc2b7b952c', fixed: '6117880e571f1d61be5ea844d96ae6dd274069ce',
    file: 'scripts/fam-agent-authority.mjs', test: 'tests/security/fam-agent-authority.test.mjs',
    start: 'export function authorizeStaffAction(', end: '\n}',
    tests: ['each declared capability is role-specific and inspectable while runtime gates are explicit'],
    requirement: 'For allowlisted actions that only make recommendations, make the returned effect explicitly indicate recommendation only with no action. Preserve all authorization predicates and other effects.' },
];
const root = process.cwd();
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8e6, stdio: ['ignore','pipe','pipe'] });
const telemetry = await startTelemetry();
const deadlineMs = 240000;
function section(s, c) {
  const a = s.indexOf(c.start), b = s.indexOf(c.end, a + c.start.length);
  if (a < 0 || b < 0 || s.indexOf(c.start, a + 1) !== -1) throw Error('section_missing');
  const end = c.end === '\n}' ? b + 2 : b;
  return { before: s.slice(0,a), text: s.slice(a,end), after: s.slice(end) };
}
function excerpts(source, names) {
  return names.map(name => {
    const marker = 'test("' + name + '"';
    const a = source.indexOf(marker), b = source.indexOf('\n});', a);
    if (a < 0 || b < 0) throw Error('test_missing');
    return source.slice(a,b+4);
  }).join('\n');
}
function uniqueReplace(source, oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string' || !oldText || oldText.length > 30000 ||
      newText.length > 30000 || source.indexOf(oldText) < 0 || source.indexOf(oldText) !== source.lastIndexOf(oldText))
    throw Error('invalid_edit_anchor');
  return source.replace(oldText, () => newText);
}
function preflight(c, original, candidate, scope, dir) {
  if (candidate === original || candidate.length > original.length + 12000 || candidate.length < original.length - 12000)
    throw Error('invalid_change_size');
  if (!candidate.startsWith(scope.before) || !candidate.endsWith(scope.after)) throw Error('outside_target_section');
  if (c.id === '611') {
    const mask = s => s.replace(/effect: "(?:bounded_role_action|recommendation_only_no_action)"/g, 'effect: "<value>"');
    if (mask(candidate) !== mask(original)) throw Error('authority_change_forbidden');
  }
  if (c.id === '275') {
    const part = section(candidate,c).text;
    if (!part.includes('actions/upload-pages-artifact@v3') || !part.includes('actions/deploy-pages@v4') ||
        !part.includes('artifact_name:')) throw Error('workflow_structure_invalid');
  }
  writeFileSync(join(dir,c.file), candidate);
  if (c.file.endsWith('.mjs')) {
    const check = spawnSync(process.execPath, ['--check', c.file], { cwd: dir, timeout: 10000, stdio: 'ignore' });
    if (check.status !== 0) throw Error('syntax_invalid');
  }
  const diff = execFileSync('git', ['diff','--',c.file], { cwd: dir, encoding:'utf8', maxBuffer: 2e6 });
  if (!diff) throw Error('empty_diff');
  const check = spawnSync('git', ['diff','--check','--',c.file], { cwd: dir, timeout: 10000, stdio: 'ignore' });
  if (check.status !== 0) throw Error('diff_invalid');
  return diff;
}
async function run(c, mode) {
  const t = performance.now(), result = { task: c.id, mode, patch: false, qa: false, requests: 0, retries: 0, codex_interventions: 0 };
  const dir = join(process.env.RUNNER_TEMP || '/tmp', 'quality-' + c.id + '-' + mode);
  mkdirSync(dir, { recursive: false });
  // Create a detached historical checkout. The fixed revision supplies the complete trusted test suite only.
  git('worktree','add','--quiet','--detach',dir,c.base);
  const target = join(dir,c.file), original = readFileSync(target,'utf8');
  const scope = section(original,c), testSource = git('show',c.fixed + ':' + c.test);
  const testPath = join(dir,c.test);
  mkdirSync(dirname(testPath), { recursive: true });
  writeFileSync(testPath,testSource);
  const relevantTests = excerpts(testSource,c.tests);
  let server, attempts = [], lastError = null;
  try {
    server = await startIsolatedServer();
    telemetry.setPid(server.pid);
    result.startup_ms = server.startup_ms;
    attempts = telemetry.begin();
    const until = t + deadlineMs;
    for (let attempt = 0; attempt < (mode === 'improved' ? 2 : 1); attempt++) {
      const remaining = Math.floor(until - performance.now());
      if (remaining < 1000) { lastError = 'deadline'; break; }
      const instruction = mode === 'baseline'
        ? 'Return one JSON object with a replacement string containing the complete target section. Preserve the surrounding code. No markdown.'
        : 'Return one JSON object with edits, an array of at most three objects with old_text and new_text. Each old_text must occur exactly once in the target section. Make the smallest necessary change. No markdown.';
      const context = mode === 'improved' && c.id === '611'
        ? scope.text.slice(scope.text.indexOf('  if (action !== "propose_reassign")'), scope.text.indexOf('  const sourceEvidenceValid'))
        : scope.text;
      const prompt = [instruction, 'Requirement: ' + c.requirement, 'Target: ' + c.file,
        'Target section:\n' + context,
        mode === 'improved' ? 'Existing relevant tests:\n' + relevantTests : '',
        lastError ? 'Previous output failed preliminary validation. Error code: ' + lastError + '. Return a corrected JSON edit.' : ''
      ].filter(Boolean).join('\n\n');
      result.requests++;
      if (attempt) result.retries++;
      let content;
      try {
        const response = await fetch('http://127.0.0.1:8080/v1/chat/completions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'local', messages: [{ role: 'user', content: prompt }],
            temperature: 0.1, top_p: 0.9, max_tokens: 1536, response_format: {
              type: 'json_schema', json_schema: { name: 'patch', strict: true, schema: mode === 'baseline'
                ? { type: 'object', additionalProperties: false, properties: { replacement: { type: 'string' } }, required: ['replacement'] }
                : { type: 'object', additionalProperties: false, properties: { edits: { type: 'array', minItems: 1, maxItems: 3,
                    items: { type: 'object', additionalProperties: false, properties: { old_text: { type: 'string' }, new_text: { type: 'string' } },
                      required: ['old_text','new_text'] } } }, required: ['edits'] } }
            } }),
          signal: AbortSignal.timeout(remaining)
        });
        if (!response.ok) throw Error('inference_http');
        content = (await response.json()).choices?.[0]?.message?.content;
      } catch { lastError = 'inference_interrupted'; break; }
      try {
        let parsed;
        try { parsed = JSON.parse(content); } catch { throw Error('invalid_json'); }
        let candidate;
        if (mode === 'baseline') {
          if (typeof parsed.replacement !== 'string') throw Error('missing_replacement');
          candidate = scope.before + parsed.replacement + scope.after;
        } else {
          if (!Array.isArray(parsed.edits) || !parsed.edits.length || parsed.edits.length > 3) throw Error('invalid_edits');
          let next = scope.text;
          for (const edit of parsed.edits) next = uniqueReplace(next,edit?.old_text,edit?.new_text);
          candidate = scope.before + next + scope.after;
        }
        preflight(c,original,candidate,scope,dir);
        result.patch = true;
        lastError = null;
        const qaStart = performance.now();
        const qa = spawnSync(process.execPath,['--test',c.test], { cwd:dir, encoding:'utf8', timeout:60000,
          maxBuffer:4e6, env: { PATH:process.env.PATH, HOME:'/tmp' } });
        result.qa_ms = Math.round(performance.now()-qaStart);
        result.qa = qa.status === 0;
        result.qa_exit = qa.status;
        result.failed_test_count = [...(qa.stdout || '').matchAll(/^not ok \d+ - /gm)].length;
        break;
      } catch (e) {
        const allowed = ['invalid_edit_anchor','invalid_change_size','outside_target_section','authority_change_forbidden',
          'workflow_structure_invalid','syntax_invalid','empty_diff','diff_invalid','invalid_json','missing_replacement','invalid_edits'];
        lastError = allowed.includes(e.message) ? e.message : 'preflight_error';
        writeFileSync(target,original);
      }
    }
  } catch { lastError = 'server_or_harness_failure'; }
  finally {
    telemetry.end();
    if (server) await server.stop();
  }
  result.error = lastError;
  result.elapsed_ms = Math.round(performance.now()-t);
  result.inference = attempts.map(({ first_token_ms, elapsed_ms, timings, status, prompt_chars }) =>
    ({ first_token_ms, elapsed_ms, timings, status, prompt_chars }));
  console.log('QUALITY_RESULT=' + JSON.stringify(result));
}
try {
  for (const [i,c] of cases.entries()) {
    for (const mode of (i % 2 ? ['improved','baseline'] : ['baseline','improved'])) await run(c,mode);
  }
  console.log('RESOURCE_SUMMARY=' + JSON.stringify(telemetry.resources));
} finally { telemetry.close(); }
