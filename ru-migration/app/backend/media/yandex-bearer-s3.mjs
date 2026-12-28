import { S3Client } from '@aws-sdk/client-s3';
import { createYandexMetadataTokenProvider } from '../auth/yandex-metadata-token.mjs';

// Yandex Object Storage accepts IAM bearer tokens without SigV4. This mode
// cannot produce presigned URLs and is restricted to the official endpoint.
export function createYandexBearerS3Client({ endpoint, region, metadataFetch, requestHandler } = {}) {
  if (endpoint !== 'https://storage.yandexcloud.net' || region !== 'ru-central1')
    throw new TypeError('invalid_yandex_storage_endpoint');
  const getToken = createYandexMetadataTokenProvider({ metadataFetch });
  const client = new S3Client({ endpoint, region, forcePathStyle:true,
    // The SDK resolves an identity before its signing step. These inert values
    // never leave the process because signing is removed below.
    credentials:{ accessKeyId:'unused', secretAccessKey:'unused' },
    ...(requestHandler ? { requestHandler } : {}) });
  if (!client.middlewareStack.remove('httpSigningMiddleware')) throw Error('unsupported_s3_signing_middleware');
  client.middlewareStack.add(next => async args => {
    const token = await getToken();
    if (!token || !args.request?.headers) throw Error('yandex_storage_identity_unavailable');
    const target = args.request;
    if (target.protocol !== 'https:' || target.hostname !== 'storage.yandexcloud.net' || target.port)
      throw Error('invalid_yandex_storage_request');
    for (const name of Object.keys(target.headers)) if (name.toLowerCase() === 'authorization') delete target.headers[name];
    target.headers.authorization = 'Bearer ' + token;
    return next(args);
  }, { step:'finalizeRequest', priority:'low', name:'yandexWorkloadIdentity' });
  return client;
}
