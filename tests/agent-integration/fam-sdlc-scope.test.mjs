import test from 'node:test';
import assert from 'node:assert/strict';
import { changePolicy } from '../../scripts/fam-sdlc-github.mjs';

const files = (...names) => names.map(filename => ({ filename, status: 'modified' }));
test('registered low-risk changes have a specific CI contract', () => {
  assert.equal(changePolicy(files('price-format.js')).kind, 'price_format');
  assert.equal(changePolicy(files('scripts/fam-agent-report.mjs')).kind, 'agent_report');
  assert.equal(changePolicy(files('README.md', 'docs/volna-guide.md')).kind, 'documentation');
  assert.equal(changePolicy(files('scripts/fam-sdlc-github.mjs', 'tests/agent-integration/fam-sdlc-github.test.mjs')).kind, 'observer');
  assert.ok(changePolicy(files('price-format.js')).protectedFiles.includes('tests/moderation/listing-price-format.test.mjs'));
});
test('mixed, sensitive, unknown and renamed changes require manual review', () => {
  for (const names of [
    ['price-format.js', 'index.html'], ['supabase/migrations/change.sql'],
    ['docs/security-guide.md'], ['docs/sql.md'], ['AGENTS.md'],
    ['.github/workflows/fam-sdlc-observe.yml'], ['scripts/fam-agent-governance.mjs'],
    ['price-format.js', 'tests/moderation/listing-price-format.test.mjs'], ['unknown.js']
  ]) assert.equal(changePolicy(files(...names)), null);
  assert.equal(changePolicy([{ filename: 'price-format.js', status: 'renamed' }]), null);
  assert.equal(changePolicy([{ filename: 'price-format.js', status: 'removed' }]), null);
  assert.equal(changePolicy([]), null);
});
