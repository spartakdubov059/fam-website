import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { auditPrivateMedia } from '../media/media-integrity-audit.mjs';

const user = '123e4567-e89b-42d3-a456-426614174000';
const key = 'pending/' + user + '/123e4567-e89b-42d3-a456-426614174001.webp';
const fakeSql = lists => ({ begin:async fn => {
  let index = 0;
  return fn(async () => [lists[index++] ?? []]);
} });

test('offline media audit verifies references and bytes and fails closed on gaps', async () => {
  const bytes = await sharp({ create:{ width:8, height:8, channels:3, background:'red' } }).webp().toBuffer();
  const lists = [[{ object_key:key, user_id:user, status:'linked' }], [{ id:'listing-1', school_id:'school-1', image_key:key, user_id:user }], [], []];
  const store = { get:async () => bytes };
  const run = (data, s = store) => auditPrivateMedia({ sql:fakeSql(data), store:s, writersStopped:true });
  assert.equal((await auditPrivateMedia({ sql:fakeSql(lists), store })).ok, false);
  const result = await run(lists);
  assert.equal(result.ok, true);
  assert.equal(result.objects, 1);
  assert.match(result.content_sha256, /^[a-f0-9]{64}$/);
  assert.equal((await run([lists[0], [], [], []])).code, 'MEDIA_AUDIT_ORPHAN_LINK');
  assert.equal((await run([[], lists[1], [], []])).code, 'MEDIA_AUDIT_BROKEN_REFERENCE');
  assert.equal((await run([lists[0], lists[1], lists[1], []])).code, 'MEDIA_AUDIT_DUPLICATE_REFERENCE');
  assert.equal((await run(lists, { get:async () => Buffer.from('broken') })).code, 'MEDIA_AUDIT_OBJECT_UNAVAILABLE_OR_INVALID');
  assert.equal((await run([lists[0], lists[1], [], Array(60001)])).code, 'MEDIA_AUDIT_INCOMPLETE_INVENTORY');
  assert.equal((await run([[{ object_key:key, status:'linked' }], [], [], []])).code, 'MEDIA_AUDIT_INVALID_UPLOAD');
});

test('historical rejected avatar reviews do not require retained image files', async () => {
  const statements = [];
  const sql = { begin:async fn => fn(async strings => { statements.push(strings.join('')); return [[]]; }) };
  const result = await auditPrivateMedia({ sql, store:{ get:async () => { throw Error(); } }, writersStopped:true });
  assert.equal(result.ok, true);
  assert.match(statements.find(statement => statement.includes('fam_avatar_reviews')), /status IN \('pending','approved'\)/);
});

test('profile avatars must point to an approved review of the same owner', async () => {
  const bytes = await sharp({ create:{ width:8, height:8, channels:3, background:'red' } }).webp().toBuffer();
  const id = '123e4567-e89b-42d3-a456-426614174002';
  const review = { id, school_id:'school-1', image_key:key, user_id:user, status:'approved' };
  const profile = { user_id:user, avatar_url:`/api/v1/avatars/${id}/photo` };
  const run = (r, p) => auditPrivateMedia({ sql:fakeSql([
    [{ object_key:key, user_id:user, status:'linked' }], [], [r], [], [p],
  ]), store:{ get:async () => bytes }, writersStopped:true });
  assert.equal((await run(review, profile)).ok, true);
  assert.equal((await run({ ...review, status:'pending' }, profile)).code, 'MEDIA_AUDIT_BROKEN_AVATAR_PROFILE');
  assert.equal((await run(review, { ...profile, user_id:'other' })).code, 'MEDIA_AUDIT_BROKEN_AVATAR_PROFILE');
  assert.equal((await run(review, { ...profile, avatar_url:'https://legacy.invalid/avatar' })).code, 'MEDIA_AUDIT_BROKEN_AVATAR_PROFILE');
});

test('moving an image between records changes the restore fingerprint', async () => {
  const bytes = await sharp({ create:{ width:8, height:8, channels:3, background:'red' } }).webp().toBuffer();
  const run = id => auditPrivateMedia({ sql:fakeSql([
    [{ object_key:key, user_id:user, status:'linked' }],
    [{ id, school_id:'school-1', image_key:key, user_id:user }], [], [], [],
  ]), store:{ get:async () => bytes }, writersStopped:true });
  const before = await run('listing-1'), after = await run('listing-2');
  assert.equal(before.ok, true);
  assert.equal(after.ok, true);
  assert.notEqual(before.content_sha256, after.content_sha256);
});
