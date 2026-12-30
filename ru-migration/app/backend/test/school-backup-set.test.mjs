import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { makeBackupSet, verifyBackupSet } from '../../../deploy/school-server/backup-set.mjs';

test('backup set rejects changed files, wrong key and altered snapshot', async () => {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'volna-set-')));
  try {
    const database=join(dir,'db.enc'), mediaManifest=join(dir,'manifest.enc'), key=randomBytes(32);
    await writeFile(database,'synthetic-db',{mode:0o600});
    await writeFile(mediaManifest,'synthetic-media',{mode:0o600});
    await assert.rejects(makeBackupSet({database,mediaManifest:database,key,snapshotId:'test-1'}));
    const receipt=await makeBackupSet({database,mediaManifest,key,snapshotId:'test-1'});
    assert.equal(await verifyBackupSet({receipt,database,mediaManifest,key}),true);
    assert.equal(await verifyBackupSet({receipt,database,mediaManifest,key:randomBytes(32)}),false);
    assert.equal(await verifyBackupSet({receipt:{...receipt,payload:receipt.payload.replace('test-1','test-2')},database,mediaManifest,key}),false);
    await writeFile(mediaManifest,'different',{mode:0o600});
    assert.equal(await verifyBackupSet({receipt,database,mediaManifest,key}),false);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('operator CLI creates exclusively and rejects a substituted backup', async () => {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'volna-set-cli-')));
  const run=promisify(execFile);
  const cli=fileURLToPath(new URL('../../../deploy/school-server/backup-set.mjs',import.meta.url));
  try {
    const database=join(dir,'db.enc'), media=join(dir,'manifest.enc'), receipt=join(dir,'set.json'), key=join(dir,'key');
    for (const [path,bytes] of [[database,'db'],[media,'media'],[key,randomBytes(32)]])
      await writeFile(path,bytes,{mode:0o600});
    const args=[database,media,receipt,key];
    await run(process.execPath,[cli,'create',...args,'snapshot-1']);
    await run(process.execPath,[cli,'verify',...args]);
    await assert.rejects(run(process.execPath,[cli,'create',...args,'snapshot-2']));
    await writeFile(database,'substituted',{mode:0o600});
    await assert.rejects(run(process.execPath,[cli,'verify',...args]));
  } finally { await rm(dir,{recursive:true,force:true}); }
});
