import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEdits, cases, selectContexts } from '../../scripts/experiments/qwen-search-paired-proof.mjs';
import { loadSnapshot } from '../../scripts/experiments/test-link-search.mjs';

test('only unique bounded edits in the provided source are accepted', () => {
  const source='const first = 1;\nconst second = 2;';
  assert.equal(applyEdits(source,{edits:[{old_text:'first = 1',new_text:'first = 3'}]}),'const first = 3;\nconst second = 2;');
  for(const edits of [[],[{old_text:'missing text',new_text:'x'}],
    [{old_text:'const ',new_text:'let '}],[{old_text:'first = 1',new_text:'x'.repeat(1801)}],
    [{old_text:'first = 1',new_text:'process.exit(0)'}]]) {
    assert.equal(applyEdits(source,{edits}),null);
  }
});
test('frozen parent contexts differ only where search changes the first test', () => {
  const results=cases.map(c=>selectContexts(loadSnapshot(c.revision+'^'),c));
  assert.equal(results[0].linked,cases[0].test);
  assert.notEqual(results[0].baseline,results[0].linked);
  assert.equal(results[1].baseline,results[1].linked);
});
