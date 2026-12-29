import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, chmod, access, rm, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { transformDatabaseBackup } from '../../../deploy/school-server/database-backup.mjs';

test('offline database export backup authenticates before publishing a restore', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'volna-db-backup-')));
  try {
    await chmod(dir, 0o700);
    const source=join(dir,'dump.tar'), backup=join(dir,'dump.enc'), restored=join(dir,'restored.tar');
    const data=randomBytes(1024*1024+31), key=randomBytes(32);
    await writeFile(source,data,{mode:0o600});
    await transformDatabaseBackup({operation:'backup',source,destination:backup,key});
    assert.notDeepEqual(await readFile(backup),data);
    await transformDatabaseBackup({operation:'restore',source:backup,destination:restored,key});
    assert.deepEqual(await readFile(restored),data);
    await assert.rejects(transformDatabaseBackup({operation:'restore',source:backup,destination:join(dir,'wrong'),key:randomBytes(32)}));
    await assert.rejects(access(join(dir,'wrong')));
    await assert.rejects(access(join(dir,'wrong.incomplete')));
    const corrupt=await readFile(backup);corrupt[40]^=1;
    await writeFile(join(dir,'corrupt'),corrupt,{mode:0o600});
    await assert.rejects(transformDatabaseBackup({operation:'restore',source:join(dir,'corrupt'),destination:join(dir,'bad'),key}));
    await assert.rejects(access(join(dir,'bad')));
    await assert.rejects(transformDatabaseBackup({operation:'backup',source,destination:restored,key}));
    assert.deepEqual(await readFile(restored),data);
    await symlink(source,join(dir,'source-link'));
    await assert.rejects(transformDatabaseBackup({operation:'backup',source:join(dir,'source-link'),destination:join(dir,'linked'),key}));
    const publicDir=join(dir,'public');await mkdir(publicDir,{mode:0o755});
    await assert.rejects(transformDatabaseBackup({operation:'backup',source,destination:join(publicDir,'dump'),key}));
  } finally { await rm(dir,{recursive:true,force:true}); }
});
