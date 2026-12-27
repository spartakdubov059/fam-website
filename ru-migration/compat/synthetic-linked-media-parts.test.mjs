import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { sealSyntheticLinkedMediaParts,decodeSyntheticLinkedMediaParts,
  verifySyntheticLinkedMediaParts,restoreSyntheticLinkedMediaParts } from './synthetic-linked-media-parts.mjs';

test('invalid linked records never access the backup or destination stores', async () => {
  let touched = false;
  const access = async () => { touched = true; throw Error('unexpected access'); };
  const options = {key:randomBytes(32),input:{recordBytes:Buffer.from('invalid')},
    bytes:Buffer.from('invalid'),sha256:'0'.repeat(64),readPart:access,putPartIfAbsent:access,
    readObject:access,putIfAbsent:access};
  assert.equal((await sealSyntheticLinkedMediaParts(options.input,options)).ok,false);
  assert.equal(decodeSyntheticLinkedMediaParts(options).ok,false);
  assert.equal((await verifySyntheticLinkedMediaParts(options)).ok,false);
  assert.equal((await restoreSyntheticLinkedMediaParts(options)).ok,false);
  assert.equal(touched,false);
});
