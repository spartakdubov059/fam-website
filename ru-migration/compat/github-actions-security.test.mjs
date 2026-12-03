import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflowPaths = [
  '../../.github/workflows/fam-ru-sdk-compat.yml',
  '../../.github/workflows/fam-ru-ydb-local.yml',
  '../../.github/workflows/fam-ru-agent-governance.yml',
];

function workflowSteps(source) {
  const blocks = [];
  let current = null;
  for (const line of source.split(/\r?\n/)) {
    if (/^ {6}-\s/.test(line)) {
      if (current) blocks.push(current.join('\n'));
      current = [line];
    } else if (current && /^ {0,5}\S/.test(line)) {
      blocks.push(current.join('\n'));
      current = null;
    } else if (current) current.push(line);
  }
  if (current) blocks.push(current.join('\n'));
  return blocks;
}

test('FAM RU workflows pin every GitHub Action and avoid persisted checkout credentials', () => {
  for (const relativePath of workflowPaths) {
    const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
    const steps = workflowSteps(source);
    const actions = steps.map(block => block.match(/^ {6}-\s+uses:\s*([^\s#]+)/m)
      || block.match(/^ {8}uses:\s*([^\s#]+)/m))
      .filter(Boolean)
      .map(([, reference]) => reference)
      .filter(reference => reference.startsWith('actions/'));

    assert.ok(actions.length > 0, `${relativePath} must declare GitHub Actions`);
    for (const reference of actions) {
      assert.match(reference, /^actions\/[a-z0-9_-]+@[a-f0-9]{40}$/i,
        `${relativePath} must pin ${reference} to a full commit SHA`);
    }

    const checkout = steps.find(block => /^ {6}-\s+uses:\s*actions\/checkout@/m.test(block)
      || /^ {8}uses:\s*actions\/checkout@/m.test(block));
    const setupNode = steps.find(block => /^ {6}-\s+uses:\s*actions\/setup-node@/m.test(block)
      || /^ {8}uses:\s*actions\/setup-node@/m.test(block));
    assert.ok(checkout && /^ {10}persist-credentials:\s*false\s*$/m.test(checkout),
      `${relativePath} checkout step must not persist its token`);
    assert.ok(setupNode && /^ {10}package-manager-cache:\s*false\s*$/m.test(setupNode),
      `${relativePath} setup-node step must keep automatic dependency caching disabled`);
  }
});
