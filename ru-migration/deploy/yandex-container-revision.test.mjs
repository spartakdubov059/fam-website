import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareContainerRevision, verifyContainerRevision } from './yandex-container-revision.mjs';

const id = 'a'.repeat(20);
const config = () => ({
  containerId:id, serviceAccountId:'b'.repeat(20), imageUrl:'cr.yandex/' + id + '/preview',
  imageDigest:'sha256:' + 'c'.repeat(64), origin:'https://demo.example.org',
  databaseUrl:'grpcs://ydb.serverless.yandexcloud.net:2135/?database=/ru-central1/' + id + '/' + 'd'.repeat(20),
  yandexClientId:'e'.repeat(32), bucket:'demo-private-bucket', sender:'sender@example.org',
  secrets:Object.fromEntries(['FAM_RU_SESSION_SECRET','FAM_RU_SAFETY_HMAC_KEY','FAM_RU_S3_ACCESS_KEY_ID',
    'FAM_RU_S3_SECRET_ACCESS_KEY'].map((name,i) => [name,{ id, versionId:'f'.repeat(20), key:'key' + i }])),
});
function observed(c) {
  const request = prepareContainerRevision(c);
  const { imageSpec, ...rest } = request;
  return { ...rest, id:'g'.repeat(20), status:'ACTIVE',
    image:{ ...imageSpec, imageDigest:c.imageDigest } };
}

test('offline request binds image, account, metadata and pinned Lockbox references', () => {
  const c = config(), request = prepareContainerRevision(c);
  assert.equal(request.imageSpec.imageUrl, c.imageUrl + '@' + c.imageDigest);
  assert.equal(request.imageSpec.environment.FAM_RU_POSTBOX_YANDEX_METADATA, '1');
  assert.equal(request.secrets.length, 4);
  assert.equal(request.provisionPolicy.minInstances, '0');
  assert.ok(!Object.hasOwn(request.imageSpec.environment, 'FAM_RU_SESSION_SECRET'));
  assert.equal(verifyContainerRevision(c, 'g'.repeat(20), observed(c)).ok, true);
  assert.equal(verifyContainerRevision(c, 'g'.repeat(20), observed(c)).deployment_authorized, false);
});

test('rejects mutable images, unpinned secrets, extra fields and non-HTTPS callbacks', () => {
  for (const change of [{imageDigest:'latest'}, {origin:'http://demo.example.org'},
    {imageUrl:'cr.yandex/' + id + '/preview:latest'}, {token:'do-not-accept'},
    {secrets:{}}, {databaseUrl:'grpcs://external.example.org'}]) {
    assert.throws(() => prepareContainerRevision({...config(), ...change}), /INVALID_CONTAINER_REVISION_CONFIG/);
  }
  const c = config();
  delete c.secrets.FAM_RU_SESSION_SECRET.versionId;
  assert.throws(() => prepareContainerRevision(c), /INVALID_CONTAINER_REVISION_CONFIG/);
});

test('rejects substituted revisions, credentials, permissions and runtime overrides', () => {
  const c = config(), revision = 'g'.repeat(20);
  for (const change of [{status:'OBSOLETE'}, {containerId:'z'.repeat(20)},
    {serviceAccountId:'z'.repeat(20)}, {provisionPolicy:{minInstances:'1'}},
    {metadataOptions:{gceHttpEndpoint:'DISABLED'}}, {secrets:[]}, {runtime:{task:{}}},
    {connectivity:{networkId:id}}, {mounts:[{}]}]) {
    assert.equal(verifyContainerRevision(c, revision, {...observed(c), ...change}).ok, false);
  }
  const image = observed(c).image;
  for (const change of [{imageDigest:'sha256:' + 'd'.repeat(64)}, {environment:{}},
    {command:{command:['sh']}}, {workingDir:'/tmp'}]) {
    assert.equal(verifyContainerRevision(c, revision, {...observed(c), image:{...image,...change}}).ok, false);
  }
  assert.equal(verifyContainerRevision(c, 'h'.repeat(20), observed(c)).ok, false);
});

test('container revision can use workload identity for private storage without S3 secrets', () => {
  const c = config();
  c.storageMode = 'yandex-metadata';
  delete c.secrets.FAM_RU_S3_ACCESS_KEY_ID;
  delete c.secrets.FAM_RU_S3_SECRET_ACCESS_KEY;
  const request = prepareContainerRevision(c);
  assert.equal(request.imageSpec.environment.FAM_RU_S3_YANDEX_METADATA, '1');
  assert.equal(request.secrets.length, 2);
  assert.throws(() => prepareContainerRevision({ ...c, storageMode:'unknown' }));
});
