import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createSyntheticBackupPartStore } from './synthetic-backup-part-store.mjs';

test('private synthetic S3 parts use conditional writes and verified bounded reads',async()=>{
  const objects=new Map(), bytes=randomBytes(128), sha=createHash('sha256').update(bytes).digest('hex');
  let corrupt=false, calls=0;
  const client={async send(command) {
    calls++;
    const input=command.input;
    assert.equal(input.Bucket,'synthetic-private');
    assert.equal(input.Key,'synthetic-migration-backup/parts/'+sha);
    if(command instanceof PutObjectCommand) {
      assert.equal(input.IfNoneMatch,'*');
      assert.equal(input.ServerSideEncryption,'AES256');
      if(objects.has(input.Key))throw Object.assign(Error(),{name:'PreconditionFailed'});
      objects.set(input.Key,Buffer.from(input.Body));return {};
    }
    assert.ok(command instanceof GetObjectCommand);
    if(!objects.has(input.Key))throw Object.assign(Error(),{name:'NoSuchKey'});
    const body=corrupt?Buffer.alloc(bytes.length):objects.get(input.Key);
    return {ContentType:'application/octet-stream',ContentLength:body.length,Body:Readable.from([body])};
  }};
  assert.throws(()=>createSyntheticBackupPartStore({environment:'production',bucket:'synthetic-private',client}));
  const store=createSyntheticBackupPartStore({environment:'synthetic',bucket:'synthetic-private',client});
  await assert.rejects(store.readPart('../escape'));
  assert.equal(calls,0);
  assert.equal(await store.readPart(sha),null);
  await store.putPartIfAbsent(sha,bytes);
  await store.putPartIfAbsent(sha,bytes);
  assert.deepEqual(await store.readPart(sha),bytes);
  corrupt=true;
  await assert.rejects(store.readPart(sha),/digest/);
  await assert.rejects(store.putPartIfAbsent(sha,bytes),/digest/);
});
