import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { mapLegacySchoolPulse } from './school-pulse-migration.mjs';

// Disposable-YDB schema and repository rehearsal. All identities and content are synthetic.
const schoolId = `synthetic-pulse-${randomUUID()}`;
const issuer = `https://synthetic-pulse-${randomUUID()}.invalid`;
const authorId = randomUUID();
const voterId = randomUUID();
const announcementId = randomUUID();
const pollId = randomUUID();
const createdAt = '2099-11-24T11:00:00.123456Z';
const publishedAt = '2099-11-24T12:00:00.123456Z';
const expiresAt = '2099-12-08T12:00:00.123456Z';
const closesAt = '2099-12-01T12:00:00.123456Z';
const mapped = mapLegacySchoolPulse({
  announcements: [{ id: announcementId, school_id: schoolId, author_id: null, title: 'Synthetic notice', body: 'Synthetic notice body',
    kind: 'news', event_starts_at: null, created_at: createdAt, published_at: publishedAt, expires_at: expiresAt }],
  polls: [{ id: pollId, school_id: schoolId, author_id: null, question: 'Synthetic poll question',
    options: ['Synthetic yes', 'Synthetic no'], created_at: publishedAt, closes_at: closesAt }],
  votes: [{ poll_id: pollId, voter_id: voterId, choice_index: 1, created_at: '2099-11-24T12:01:00.123456Z' }],
}, { profiles: [{ user_id: authorId, school_id: schoolId }, { user_id: voterId, school_id: schoolId }] });
assert.equal(mapped.ok, true, JSON.stringify(mapped));
assert.equal(mapped.live_import_authorized, false);
const driver = new Driver('grpc://127.0.0.1:2136/local');
let sql;
let connected = false;
let newAnnouncementId = null;
try {
  await driver.ready(); connected = true;
  const client = query(driver);
  sql = (strings, ...values) => { const statement = client(strings, ...values); statement.on('error', () => {}); return statement; };
  sql.begin = client.begin.bind(client);
  try {
    await sql.begin(async tx => {
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES (${issuer},${authorId},${authorId},${schoolId},'school_admin',true);`;
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES (${issuer},${voterId},${voterId},${schoolId},'student',true);`;
    for (const row of mapped.announcements) {
      await tx`INSERT INTO fam_school_announcements
        (announcement_id,school_id,author_id,title,body,kind,event_starts_at,published_at,expires_at,created_at)
        VALUES (${row.announcement_id},${row.school_id},CAST(NULL AS Utf8?),${row.title},${row.body},${row.kind},
          CAST(NULL AS Timestamp?),Unwrap(CAST(${row.published_at} AS Timestamp)),Unwrap(CAST(${row.expires_at} AS Timestamp)),CAST(${row.created_at} AS Timestamp?));`;
    }
    for (const row of mapped.polls) {
      await tx`INSERT INTO fam_school_polls
        (poll_id,school_id,author_id,question,options_json,closes_at,created_at)
        VALUES (${row.poll_id},${row.school_id},CAST(NULL AS Utf8?),${row.question},${row.options_json},
          Unwrap(CAST(${row.closes_at} AS Timestamp)),Unwrap(CAST(${row.created_at} AS Timestamp)));`;
    }
    for (const row of mapped.votes) {
      await tx`INSERT INTO fam_school_poll_votes (poll_id,voter_id,school_id,choice_index,created_at)
        VALUES (${row.poll_id},${row.voter_id},${row.school_id},Unwrap(CAST(${row.choice_index} AS Uint32)),Unwrap(CAST(${row.created_at} AS Timestamp)));`;
    }
    });
  } catch (error) {
    console.error('YDB_SYNTHETIC_SCHOOL_PULSE_WRITE_ISSUES', JSON.stringify(error?.cause?.issues ?? error?.issues ?? []));
    throw error;
  }
  const announcement = (await sql`SELECT author_id IS NULL AS author_is_null,
      created_at=CAST(${createdAt} AS Timestamp?) AS original_created_at,
      published_at=CAST(${publishedAt} AS Timestamp) AS published_at_preserved
    FROM fam_school_announcements WHERE announcement_id=${announcementId};`)[0][0];
  assert.deepEqual(announcement, { author_is_null: true, original_created_at: true, published_at_preserved: true });
  const poll = (await sql`SELECT author_id IS NULL AS author_is_null,
      created_at=CAST(${publishedAt} AS Timestamp) AS original_created_at
    FROM fam_school_polls WHERE poll_id=${pollId};`)[0][0];
  assert.deepEqual(poll, { author_is_null: true, original_created_at: true });
  const vote = (await sql`SELECT school_id,choice_index=1 AS choice_preserved,
      created_at=CAST('2099-11-24T12:01:00.123456Z' AS Timestamp) AS original_created_at
    FROM fam_school_poll_votes WHERE poll_id=${pollId} AND voter_id=${voterId};`)[0][0];
  assert.deepEqual(vote, { school_id: schoolId, choice_preserved: true, original_created_at: true });

  const repository = createYdbListingsRepository(sql);
  const published = await repository.publishSchoolAnnouncement({
    schoolId, authorId, title: 'Synthetic new notice', body: 'Synthetic new notice body', kind: 'news', eventStartsAt: null,
  });
  assert.equal(published.ok, true);
  newAnnouncementId = published.id;
  const newAnnouncement = (await sql`SELECT created_at IS NOT NULL AS has_created_at
    FROM fam_school_announcements WHERE announcement_id=${published.id};`)[0][0];
  assert.equal(newAnnouncement.has_created_at, true);
  console.log('YDB_SYNTHETIC_SCHOOL_PULSE_SOURCE_SHAPE_PASS: nullable deleted authors and independent announcement created_at preserved');
} finally {
  if (connected) await sql.begin(async tx => {
    await tx`DELETE FROM fam_school_poll_votes WHERE poll_id=${pollId};`;
    await tx`DELETE FROM fam_school_announcements WHERE announcement_id=${announcementId};`;
    if (newAnnouncementId) await tx`DELETE FROM fam_school_announcements WHERE announcement_id=${newAnnouncementId};`;
    await tx`DELETE FROM fam_school_polls WHERE poll_id=${pollId};`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject IN (${authorId},${voterId});`;
  });
  await driver.close();
}
