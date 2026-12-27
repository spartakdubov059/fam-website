import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { formatEventReviewCursor } from '../app/backend/services/event-review-cursor.mjs';

const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT;
if (process.env.FAM_RU_SYNTHETIC_EVENT_PAGES !== '1' || endpoint !== 'grpc://127.0.0.1:2222/local')
  throw Error('Disposable local preview YDB required');
const runId = process.env.FAM_RU_STAGING_RUN_ID;
if (!/^[a-f0-9]{32}$/.test(runId || '')
    || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== runId)
  throw Error('Local preview identity required');
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const event = randomUUID(), owner = randomUUID(), users = [randomUUID(), randomUUID()].sort();
const school = 'synthetic-review-pages-' + randomUUID(), rollback = Error('synthetic rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      for (const user of users) {
        await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
          VALUES ('synthetic-review-pages',${user},${user},${school},'student',true);`;
      }
      await tx`INSERT INTO fam_listings
        (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
        VALUES (${event},${owner},${school},'Тест','Синтетическое событие','Учёба','0',true,'','','request',0,'','none','active',CurrentUtcTimestamp());`;
      for (const user of users) {
        await tx`INSERT INTO fam_event_registrations (event_id,user_id,school_id,status,created_at)
          VALUES (${event},${user},${school},'pending',NULL);`;
      }
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: callback => callback(tx) }));
      const page = await repo.listPendingEventReviewsPage(school);
      assert.deepEqual(page.applications.map(row => row.user_id), users);
      const next = await repo.listPendingEventReviewsPage(school, formatEventReviewCursor('0', event, users[0]));
      assert.deepEqual(next.applications.map(row => row.user_id), [users[1]]);
      assert.deepEqual((await repo.listPendingEventReviewsPage('other-school')).applications, []);
      throw rollback;
    });
    throw Error('rollback was not requested');
  } catch (error) { if (error !== rollback && error?.cause !== rollback) throw error; }
  assert.deepEqual((await sql`SELECT id FROM fam_listings WHERE id=${event};`)[0], []);
  console.log('SYNTHETIC_EVENT_REVIEW_PAGES_PASS: ties, null timestamps, scope, rollback');
} finally { await driver.close(); }
