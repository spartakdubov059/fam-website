import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { formatMessageCursor } from '../app/backend/services/message-page-cursor.mjs';

// CI uses only the workflow's disposable loopback YDB container. Local runs
// additionally require the identity of a running synthetic preview.
const ci = process.env.GITHUB_ACTIONS === 'true' && process.env.FAM_RU_SYNTHETIC_NOTIFICATION_CI === '1';
const port = ci ? '2136' : process.env.FAM_RU_SYNTHETIC_NOTIFICATION_PORT || '2222';
const ports = new Map([['2222', '4222'], ['2228', '4228']]);
if (!ci) {
  if (process.env.FAM_RU_SYNTHETIC_NOTIFICATION_PAGES !== '1' || !ports.has(port))
    throw Error('Disposable synthetic preview required');
  const runId = process.env.FAM_RU_STAGING_RUN_ID;
  if (!/^[a-f0-9]{32}$/.test(runId || '')) throw Error('Synthetic run identity required');
  const origin = 'http://127.0.0.1:' + ports.get(port);
  const health = await (await fetch(origin + '/api/health')).json();
  if (health.mode !== 'local-synthetic' || await (await fetch(origin + '/local-ready')).text() !== runId)
    throw Error('Synthetic preview identity mismatch');
}

const driver = new Driver('grpc://127.0.0.1:' + port + '/local', { 'ydb.sdk.enable_discovery': false });
const school = 'synthetic-notification-pages-' + randomUUID();
const owner = randomUUID(), ids = Array.from({ length: 10 }, () => randomUUID()).sort().reverse();
const time = new Date().toISOString();
const rollback = Error('synthetic notification rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      for (const id of ids) {
        await tx`INSERT INTO fam_listings
          (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
          VALUES (${id},${randomUUID()},${school},'Тест','Синтетическое объявление','Учёба','0',false,'','','',0,'','none','active',
            Unwrap(CAST(${time} AS Timestamp))); `;
      }
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: callback => callback(tx) }));
      const first = await repo.listRecentSchoolNotificationListings(school, owner);
      assert.equal(first.length, 9);
      assert.deepEqual(first.slice(0, 8).map(row => row.id), ids.slice(0, 8));
      const cursor = formatMessageCursor(first[7].cursor_micros, first[7].id);
      const next = await repo.listRecentSchoolNotificationListings(school, owner, cursor);
      assert.deepEqual(next.map(row => row.id), ids.slice(8));
      assert.deepEqual(await repo.listRecentSchoolNotificationListings('other-synthetic-school', owner), []);
      throw rollback;
    });
    throw Error('Rollback was not requested');
  } catch (error) { if (error !== rollback && error?.cause !== rollback) throw error; }
  const remaining = await sql`SELECT id FROM fam_listings WHERE school_id=${school} LIMIT 1;`;
  assert.deepEqual(remaining[0], []);
  console.log('SYNTHETIC_NOTIFICATION_PAGES_PASS: 10 tied listings, scoped cursor, rollback');
} finally { await driver.close(); }
