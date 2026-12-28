// Test-only object storage. The optional MinIO endpoint is deliberately loopback-only.
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

export function createSyntheticRehearsalObjectStore() {
  const endpoint = process.env.FAM_RU_SYNTHETIC_S3_ENDPOINT;
  if (endpoint && endpoint !== 'http://127.0.0.1:19000') throw Error('Invalid synthetic S3 endpoint');
  const client = endpoint ? new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true,
    credentials: { accessKeyId: 'synthetic-test-user', secretAccessKey: 'synthetic-test-password' } }) : null;
  const memory = new Map();
  function keyFor(scope, key) {
    if (!['source','bundle','chunked','event-source','event-target','parts'].includes(scope) || typeof key !== 'string' || !key || key.length > 1024
      || /[\u0000-\u001f]/u.test(key)) throw Error('Invalid synthetic object key');
    return scope + '/' + key;
  }
  async function get(scope, key) {
    const Key = keyFor(scope, key);
    if (!client) return memory.has(Key) ? Buffer.from(memory.get(Key)) : null;
    try {
      const result = await client.send(new GetObjectCommand({ Bucket: 'synthetic-local', Key }));
      return Buffer.from(await result.Body.transformToByteArray());
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 404) return null;
      throw error;
    }
  }
  async function set(scope, key, bytes, conditional = false) {
    const Key = keyFor(scope, key);
    if (!Buffer.isBuffer(bytes)) throw Error('Synthetic bytes required');
    if (!client) {
      if (conditional && memory.has(Key)) return false;
      memory.set(Key, Buffer.from(bytes)); return true;
    }
    try {
      await client.send(new PutObjectCommand({ Bucket: 'synthetic-local', Key, Body: bytes,
        ContentType: 'application/octet-stream', ServerSideEncryption: 'AES256',
        ...(conditional ? { IfNoneMatch: '*' } : {}) }));
      return true;
    } catch (error) {
      if (conditional && error?.$metadata?.httpStatusCode === 412) return false;
      throw error;
    }
  }
  return { get, set, close: () => client?.destroy() };
}
