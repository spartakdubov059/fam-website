import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const web = new URL('../../web/', import.meta.url);
const read = file => readFile(new URL(file, web), 'utf8');

test('install banner follows the same seasonal material as the header', async () => {
  const [script, install, shell] = await Promise.all(['volna-install.js', 'volna-install.css', 'shell.css'].map(read));
  assert.match(script, /class="install-logo" aria-hidden="true"><span class="volna-symbol"/);
  assert.match(install, /\.install-logo \.volna-symbol\s*\{[^}]*background:var\(--volna-material\)/s);
  assert.match(install, /prefers-reduced-motion:no-preference[^]*\.install-logo \.volna-symbol::after[^]*mask:var\(--volna-material\)/);
  for (const mode of ['fairytale', 'soviet', 'evening']) {
    assert.match(shell, new RegExp(`data-winter-mode="${mode}"[^}]*--volna-material`));
    assert.ok((await readFile(new URL(`assets/volna-${mode}.webp`, web))).length > 0);
  }
});
