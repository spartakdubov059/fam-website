import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

// Offline only. Produces a REST request body, never calls Yandex Cloud.
const id = value => typeof value === 'string' && /^[a-z0-9]{20,50}$/.test(value);
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const secretNames = ['FAM_RU_SESSION_SECRET','FAM_RU_SAFETY_HMAC_KEY',
  'FAM_RU_S3_ACCESS_KEY_ID','FAM_RU_S3_SECRET_ACCESS_KEY'];
const fields = ['containerId','serviceAccountId','imageUrl','imageDigest','origin','databaseUrl',
  'yandexClientId','bucket','sender','secrets'];
function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k));
}

export function prepareContainerRevision(config) {
  const fail = () => { throw new TypeError('INVALID_CONTAINER_REVISION_CONFIG'); };
  const metadataStorage = config?.storageMode === 'yandex-metadata';
  const expectedFields = metadataStorage ? [...fields,'storageMode'] : fields;
  const requiredSecrets = metadataStorage ? secretNames.slice(0,2) : secretNames;
  if (!exact(config,expectedFields) || !id(config.containerId) || !id(config.serviceAccountId)
      || typeof config.imageUrl !== 'string'
      || !/^cr\.yandex\/[a-z0-9]{20,50}\/[a-z0-9][a-z0-9._/-]*$/.test(config.imageUrl)
      || !digest(config.imageDigest)
      || typeof config.origin !== 'string' || !/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(config.origin)
      || typeof config.databaseUrl !== 'string'
      || !/^grpcs:\/\/ydb\.serverless\.yandexcloud\.net:2135\/\?database=\/ru-central1\/[a-z0-9]{20,50}\/[a-z0-9]{20,50}$/.test(config.databaseUrl)
      || typeof config.yandexClientId !== 'string' || !/^[a-f0-9]{32}$/.test(config.yandexClientId)
      || typeof config.bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket)
      || typeof config.sender !== 'string' || !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(config.sender)
      || !exact(config.secrets,requiredSecrets)) fail();
  const secrets = requiredSecrets.map(environmentVariable => {
    const ref = config.secrets[environmentVariable];
    if (!exact(ref,['id','versionId','key']) || !id(ref.id) || !id(ref.versionId)
        || typeof ref.key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(ref.key)) fail();
    return { ...ref, environmentVariable };
  });
  if (new Set(secrets.map(ref => [ref.id, ref.versionId, ref.key].join('/'))).size !== secrets.length) fail();
  const imageSpec = { imageUrl: config.imageUrl + '@' + config.imageDigest, environment: {
    NODE_ENV:'production', FAM_RU_HOST:'0.0.0.0', PORT:'8080',
    FAM_RU_DATABASE_URL:config.databaseUrl, FAM_RU_YANDEX_CLIENT_ID:config.yandexClientId,
    FAM_RU_YANDEX_REDIRECT_URI:config.origin + '/auth/yandex/callback',
    FAM_RU_S3_ENDPOINT:'https://storage.yandexcloud.net', FAM_RU_S3_REGION:'ru-central1',
    FAM_RU_S3_BUCKET:config.bucket, FAM_RU_POSTBOX_FROM_EMAIL:config.sender,
    FAM_RU_POSTBOX_YANDEX_METADATA:'1',
    ...(metadataStorage ? { FAM_RU_S3_YANDEX_METADATA:'1' } : {}),
  }};
  return { containerId:config.containerId, serviceAccountId:config.serviceAccountId, imageSpec,
    resources:{ memory:'536870912', cores:'1', coreFraction:'100' }, executionTimeout:'30s',
    concurrency:'1', provisionPolicy:{ minInstances:'0' }, runtime:{ http:{} },
    metadataOptions:{ gceHttpEndpoint:'ENABLED', awsV1HttpEndpoint:'DISABLED', awsV2HttpEndpoint:'DISABLED' },
    secrets };
}

// Compare a separately obtained GetRevision response to the reviewed request.
// This does not verify IAM, billing, secret contents or public access.
export function verifyContainerRevision(config, revisionId, observed) {
  const denied = code => ({ ok:false, code, deployment_authorized:false });
  let expected;
  try { expected = prepareContainerRevision(config); } catch { return denied('INVALID_CONFIG'); }
  if (!id(revisionId) || !observed || observed.id !== revisionId || observed.status !== 'ACTIVE'
      || observed.containerId !== expected.containerId || observed.serviceAccountId !== expected.serviceAccountId
      || observed.image?.imageDigest !== config.imageDigest
      || observed.image?.imageUrl !== expected.imageSpec.imageUrl
      || !isDeepStrictEqual(observed.image?.environment,expected.imageSpec.environment)
      || !isDeepStrictEqual(observed.resources,expected.resources)
      || observed.executionTimeout !== expected.executionTimeout || observed.concurrency !== expected.concurrency
      || observed.provisionPolicy?.minInstances !== '0'
      || !isDeepStrictEqual(observed.runtime,expected.runtime)
      || !isDeepStrictEqual(observed.metadataOptions,expected.metadataOptions)
      || !Array.isArray(observed.secrets) || observed.secrets.length !== expected.secrets.length
      || !expected.secrets.every(secret => observed.secrets.some(item => isDeepStrictEqual(item,secret)))
      || (observed.image.command?.command?.length || observed.image.args?.args?.length)
      || observed.image.workingDir || observed.connectivity?.networkId
      || observed.storageMounts?.length || observed.mounts?.length)
    return denied('REVISION_MISMATCH');
  return { ok:true, code:'REVISION_MATCHED', deployment_authorized:false };
}

// CLI reads local JSON only. No cloud requests are made.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [mode, configPath, revisionId, observedPath] = process.argv.slice(2);
    const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
    if (mode === 'prepare' && configPath && !revisionId) {
      console.log(JSON.stringify(prepareContainerRevision(await readJson(configPath)), null, 2));
    } else if (mode === 'verify' && configPath && revisionId && observedPath) {
      const result = verifyContainerRevision(await readJson(configPath), revisionId, await readJson(observedPath));
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 2;
    } else throw new Error('invalid arguments');
  } catch {
    console.error('INVALID_CONTAINER_REVISION_INPUT');
    process.exitCode = 2;
  }
}
