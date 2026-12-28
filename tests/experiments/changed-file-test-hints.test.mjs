import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareSearch } from '../../scripts/experiments/test-link-search.mjs';
import { changedFileTestHints } from '../../scripts/experiments/changed-file-test-hints.mjs';

const index = prepareSearch(new Map([
  ['scripts/a.mjs', 'export const a = 1;'],
  ['scripts/b.mjs', 'export const b = 2;'],
  ['tests/a.test.mjs', 'import {a} from "../scripts/a.mjs";'],
  ['tests/b.test.mjs', 'import {b} from "../scripts/b.mjs";'],
  ['tests/dynamic.test.mjs', 'import(variable);'],
]));

test('two files share one index while unknown test links stay visible', () => {
  const result = changedFileTestHints(index, ['scripts/a.mjs', 'scripts/b.mjs']);
  assert.equal(result.coverage_verified, false);
  assert.equal(result.advisory, true);
  assert.equal(result.results[0].suggestions[0].path, 'tests/a.test.mjs');
  assert.equal(result.results[1].suggestions[0].path, 'tests/b.test.mjs');
  assert.ok(result.results[0].unconfirmed_tests.some(x => x.path === 'tests/dynamic.test.mjs'));
  assert.ok(result.unresolved_references.some(x => x.path === 'tests/dynamic.test.mjs'));
});

test('missing, duplicate, test and excess targets fail closed', () => {
  for (const files of [[], ['missing'], ['scripts/a.mjs', 'scripts/a.mjs'],
    ['tests/a.test.mjs'], ['scripts/a.mjs','scripts/b.mjs','missing']])
    assert.throws(() => changedFileTestHints(index, files));
});
