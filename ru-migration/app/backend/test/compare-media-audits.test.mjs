import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { compareMediaAudits } from '../media/compare-media-audits.mjs';
test('restoration requires matching valid media audits', () => {
  const a = {ok:true,objects:2,referenced_objects:1,content_sha256:'a'.repeat(64)};
  assert.equal(compareMediaAudits(a,a).ok,true);
  assert.equal(compareMediaAudits(a,{...a,objects:3}).ok,false);
  assert.equal(compareMediaAudits(a,{...a,content_sha256:'b'.repeat(64)}).ok,false);
  assert.equal(compareMediaAudits(a,{...a,ok:false}).ok,false);
});

test('operator comparison rejects mismatches and linked input files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'volna-audit-compare-'));
  try {
    const before = join(dir, 'before'), after = join(dir, 'after'), link = join(dir, 'link');
    const audit = { ok:true, objects:1, referenced_objects:1, content_sha256:'a'.repeat(64) };
    await writeFile(before, JSON.stringify(audit));
    await writeFile(after, JSON.stringify(audit));
    await symlink(before, link);
    const cli = fileURLToPath(new URL('../media/compare-media-audits.mjs', import.meta.url));
    const run = (a,b) => spawnSync(process.execPath, [cli,a,b], { encoding:'utf8' });
    assert.equal(run(before,after).status, 0);
    assert.equal(run(before,link).status, 1);
    await writeFile(after, JSON.stringify({ ...audit, content_sha256:'b'.repeat(64) }));
    assert.equal(run(before,after).status, 1);
  } finally { await rm(dir, { recursive:true, force:true }); }
});
