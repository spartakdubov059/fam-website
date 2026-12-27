// Test fixture only. Verify header-based SigV4 independently of the AWS SDK.
// This is deliberately limited to the loopback synthetic S3 fixture.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function verifySyntheticS3Signature(request, body, { accessKeyId, secretAccessKey, region }) {
  try {
    if (!Buffer.isBuffer(body) || typeof request?.url !== 'string' || typeof request?.method !== 'string') return false;
    const match = /^AWS4-HMAC-SHA256 Credential=([^/ ,]+)\/(\d{8})\/([^/ ,]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([a-f0-9]{64})$/.exec(request.headers.authorization || '');
    if (!match || match[1] !== accessKeyId || match[3] !== region) return false;
    const [, , date, , signedHeaders, signature] = match;
    const names = signedHeaders.split(';');
    if (!names.includes('host') || !names.includes('x-amz-date') || !names.includes('x-amz-content-sha256')
        || names.join(';') !== [...new Set(names)].sort().join(';')) return false;
    const timestamp = request.headers['x-amz-date'];
    const payloadHash = request.headers['x-amz-content-sha256'];
    if (typeof timestamp !== 'string' || !/^\d{8}T\d{6}Z$/.test(timestamp) || !timestamp.startsWith(date)
        || payloadHash !== sha256(body)) return false;
    const headers = names.map(name => {
      const value = request.headers[name];
      if (typeof value !== 'string' || /[\r\n]/.test(value)) throw new Error('invalid header');
      return name + ':' + value.trim().replace(/\s+/g, ' ') + '\n';
    }).join('');
    const url = new URL(request.url, 'http://127.0.0.1');
    const query = [...url.searchParams].map(([key, value]) => [encode(key), encode(value)])
      .sort(([ak, av], [bk, bv]) => compare(ak, bk) || compare(av, bv))
      .map(([key, value]) => key + '=' + value).join('&');
    const canonical = [request.method, url.pathname, query, headers, signedHeaders, payloadHash].join('\n');
    const scope = date + '/' + region + '/s3/aws4_request';
    const stringToSign = ['AWS4-HMAC-SHA256', timestamp, scope, sha256(canonical)].join('\n');
    const key = hmac(hmac(hmac(hmac('AWS4' + secretAccessKey, date), region), 's3'), 'aws4_request');
    return timingSafeEqual(hmac(key, stringToSign), Buffer.from(signature, 'hex'));
  } catch { return false; }
}
