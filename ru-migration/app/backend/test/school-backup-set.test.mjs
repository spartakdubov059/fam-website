import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { makeBackupSet, verifyBackupSet } from '../../../deploy/school-server/backup-set.mjs';

test('backup set rejects changed files, wrong key and altered snapshot', async () => {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'volna-set-')));
  try {
    const database=join(dir,'db.enc'), mediaManifest=join(dir,'manifest.enc'), key=randomBytes(32);
    await writeFile(database,'synthetic-db',{mode:0o600});
    await writeFile(mediaManifest,'synthetic-media',{mode:0o600});
    const receipt=await makeBackupSet({database,mediaManifest,key,snapshotId:'test-1'});
    assert.equal(await verifyBackupSet({receipt,database,mediaManifest,key}),true);
    assert.equal(await verifyBackupSet({receipt,database,mediaManifest,key:randomBytes(32)}),false);
    assert.equal(await verifyBackupSet({receipt:{...receipt,payload:receipt.payload.replace('test-1','test-2')},database,mediaManifest,key}),false);
    await writeFile(mediaManifest,'different',{mode:0o600});
    assert.equal(await verifyBackupSet({receipt,database,mediaManifest,key}),false);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
