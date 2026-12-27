import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {sealSyntheticBackup,openSyntheticBackup} from './synthetic-backup-encryption.mjs';

test('synthetic envelope authenticates payload and uses fresh nonces',()=>{
  const key=randomBytes(32),plain=Buffer.from('synthetic records');
  const first=sealSyntheticBackup(plain,key),second=sealSyntheticBackup(plain,key);
  assert.equal(first.ok,true);
  assert.notDeepEqual(first.bytes,second.bytes);
  assert.deepEqual(openSyntheticBackup(first.bytes,key).bytes,plain);
  assert.equal(openSyntheticBackup(first.bytes,randomBytes(32)).code,'SYNTHETIC_ENVELOPE_AUTHENTICATION_FAILED');
  const damaged=Buffer.from(first.bytes);
  damaged[damaged.length-1]^=1;
  assert.equal(openSyntheticBackup(damaged,key).code,'SYNTHETIC_ENVELOPE_AUTHENTICATION_FAILED');
  assert.equal(openSyntheticBackup(first.bytes.subarray(0,8),key).ok,false);
  assert.equal(sealSyntheticBackup(plain,Buffer.alloc(31)).ok,false);
  assert.equal(sealSyntheticBackup(Buffer.alloc(8*1024*1024+1),key).ok,false);
});

test('media and records cannot be substituted and media has its own bound',()=>{
  const key=randomBytes(32),media=Buffer.alloc(9*1024*1024,42);
  const sealed=sealSyntheticBackup(media,key,'media');
  assert.equal(sealed.ok,true);
  assert.equal(openSyntheticBackup(sealed.bytes,key,'records').ok,false);
  assert.deepEqual(openSyntheticBackup(sealed.bytes,key,'media').bytes,media);
  assert.equal(sealSyntheticBackup(media,key,'records').ok,false);
  assert.equal(sealSyntheticBackup(Buffer.from('x'),key,'unknown').ok,false);
});
