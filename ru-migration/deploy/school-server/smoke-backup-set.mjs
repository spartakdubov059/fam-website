// Called only by the disposable synthetic backup smoke test.
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { backupMedia, restoreMedia } from './media-backup.mjs';
import { makeBackupSet, verifyBackupSet } from './backup-set.mjs';

const root=process.argv[2];
if (!root || !isAbsolute(root) || await realpath(root)!==root) throw Error('private test directory required');
const media=join(root,'synthetic-media'), backup=join(root,'media-backup'), restored=join(root,'media-restored');
const owner='123e4567-e89b-42d3-a456-426614174000';
const object='pending/'+owner+'/123e4567-e89b-42d3-a456-426614174001.webp';
await mkdir(join(media,'pending',owner),{recursive:true,mode:0o700});
const bytes=Buffer.from('synthetic media backup fixture');
await writeFile(join(media,object),bytes,{mode:0o600,flag:'wx'});
const mediaKey=randomBytes(32), setKey=randomBytes(32);
try {
  assert.equal(await backupMedia({root:media,destination:backup,key:mediaKey}),1);
  const inputs={database:join(root,'dump.enc'),mediaManifest:join(backup,'manifest.enc'),key:setKey};
  const receipt=await makeBackupSet({...inputs,snapshotId:'synthetic-snapshot'});
  assert.equal(await verifyBackupSet({...inputs,receipt}),true);
  assert.equal(await restoreMedia({source:backup,destination:restored,key:mediaKey}),1);
  assert.deepEqual(await readFile(join(restored,object)),bytes);
  console.log('SYNTHETIC_BACKUP_SET_RESTORE_PASS');
} finally { mediaKey.fill(0); setKey.fill(0); }
