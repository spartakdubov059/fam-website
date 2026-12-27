import { createHash, timingSafeEqual } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const MAX = 4*1024*1024+64;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const valid = sha => typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha);
const matches = (bytes,sha) => Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX
  && valid(sha) && timingSafeEqual(Buffer.from(hash(bytes),'hex'),Buffer.from(sha,'hex'));

// No credentials, endpoints or bucket are discovered here. Supply a separate
// synthetic-only client and private bucket. Never expose this adapter to HTTP.
export function createSyntheticBackupPartStore({environment,bucket,client} = {}) {
  if (environment !== 'synthetic' || typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)
    || typeof client?.send !== 'function') throw new TypeError('synthetic private backup store required');
  const key = sha => {
    if (!valid(sha)) throw new TypeError('invalid backup part digest');
    return 'synthetic-migration-backup/parts/'+sha;
  };
  async function readPart(sha) {
    let result;
    try { result = await client.send(new GetObjectCommand({Bucket:bucket,Key:key(sha)})); }
    catch (error) {
      if (error?.$metadata?.httpStatusCode === 404 || ['NoSuchKey','NotFound'].includes(error?.name)) return null;
      throw error;
    }
    const size = Number(result.ContentLength);
    if (result.ContentType !== 'application/octet-stream' || !Number.isSafeInteger(size) || size < 1 || size > MAX
      || typeof result.Body?.[Symbol.asyncIterator] !== 'function') throw Error('invalid backup part');
    let total = 0; const chunks = [];
    for await (const chunk of result.Body) {
      if (!(chunk instanceof Uint8Array) || (total += chunk.byteLength) > size) {
        result.Body.destroy?.(); throw Error('invalid backup part length');
      }
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks,total);
    if (total !== size || !matches(bytes,sha)) throw Error('invalid backup part digest');
    return bytes;
  }
  async function putPartIfAbsent(sha,bytes) {
    if (!matches(bytes,sha)) throw new TypeError('invalid backup part');
    try {
      await client.send(new PutObjectCommand({Bucket:bucket,Key:key(sha),Body:Buffer.from(bytes),
        ContentType:'application/octet-stream',ServerSideEncryption:'AES256',IfNoneMatch:'*'}));
    } catch (error) {
      if (error?.$metadata?.httpStatusCode !== 412 && !['PreconditionFailed'].includes(error?.name)) throw error;
    }
    if (!matches(await readPart(sha),sha)) throw Error('backup part write unverified');
  }
  return Object.freeze({readPart,putPartIfAbsent});
}
