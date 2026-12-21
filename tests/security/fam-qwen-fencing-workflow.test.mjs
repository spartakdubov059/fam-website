import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

for (const path of ['fam-qwen-attempt-fencing', 'staff-runtime-compat']) test(path + ' runs each migration once', () => {
  const workflow = readFileSync('.github/workflows/' + path + '.yml', 'utf8');
  const files = [...workflow.matchAll(/-f (supabase\/migrations\/[^\s\\]+)/g)].map(m => m[1]);
  assert.equal(files.length, 4);
  assert.equal(new Set(files).size, files.length);
  for (const file of files) assert.ok(existsSync(file), 'Missing migration: ' + file);
  assert.ok(files.some(f => f.endsWith('_fam_qwen_attempt_fencing.sql')));
  assert.ok(files.some(f => f.endsWith('_fam_qwen_qa_failure_transition.sql')));
});
