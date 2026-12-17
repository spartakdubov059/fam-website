import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { origin, ydbPort, verifyStagingInstance } from './staging-config.mjs';

// Only the verified disposable local staging instance may receive these rows.
await verifyStagingInstance();
const driver = new Driver(`grpc://127.0.0.1:${ydbPort}/local`, { 'ydb.sdk.enable_discovery': false });
try {
  await driver.ready();
  const sql = query(driver);
  const ids = Array.from({ length: 105 }, () => randomUUID());
  for (let start = 0; start < ids.length; start += 10) {
    await Promise.all(ids.slice(start, start + 10).map((id, index) => sql`INSERT INTO fam_listings
      (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,
       max_seats,image_key,photo_status,status,created_at)
      VALUES (${id},'11111111-1111-4111-8111-111111111111','synthetic-staging-school',
        ${start + index === 104 ? 'Проверка Редкий Атлас' : 'Проверка Учебная книга'},'Синтетическое описание','Учёба','Бесплатно',
        false,'','','',0,'','none','active',CurrentUtcTimestamp());`));
  }
  const foreignId = randomUUID();
  await sql`INSERT INTO fam_listings
    (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,
     max_seats,image_key,photo_status,status,created_at)
    VALUES (${foreignId},'11111111-1111-4111-8111-111111111111','other-synthetic-school',
      'Проверка Редкий Атлас','Чужая школа','Учёба','Бесплатно',false,'','','',0,'','none','active',CurrentUtcTimestamp());`;
  const login = async account => {
    const response = await fetch(origin + '/local-session', { method: 'POST', redirect: 'manual',
      headers: { origin }, body: new URLSearchParams({ account }) });
    assert.equal(response.status, 303);
    return response.headers.getSetCookie()[0].split(';', 1)[0];
  };
  const cookie = await login('student');
  const get = async path => {
    const response = await fetch(origin + '/api/v1/listings' + path, { headers: { cookie } });
    return { status: response.status, body: await response.json() };
  };
  const first = await get('?page=0&category=Учёба&q=Проверка');
  const second = await get('?page=1&category=Учёба&q=Проверка');
  assert.equal(first.status, 200);
  assert.equal(first.body.listings.length, 100);
  assert.equal(first.body.has_more, true);
  assert.equal(second.body.listings.length, 5);
  assert.equal(second.body.has_more, false);
  assert.equal(new Set([...first.body.listings, ...second.body.listings].map(row => row.id)).size, 105);
  const search = await get('?q=редкий атлас&category=Учёба');
  assert.equal(search.status, 200);
  assert.deepEqual(search.body.listings.map(row => row.id), [ids[104]]);
  assert.equal((await get('?page=-1')).status, 400);
  assert.equal((await get('?page=0&page=1')).status, 400);
  const favorite = await fetch(origin + `/api/v1/listings/${ids[104]}/favorite`, {
    method: 'PUT', headers: { cookie, origin },
  });
  assert.equal(favorite.status, 200);
  const foreignFavorite = await fetch(origin + `/api/v1/listings/${foreignId}/favorite`, {
    method: 'PUT', headers: { cookie, origin },
  });
  assert.equal(foreignFavorite.status, 404);
  const favorites = await get('?view=favorites');
  assert.equal(favorites.status, 200);
  assert.deepEqual(favorites.body.listings.map(row => row.id), [ids[104]]);
  console.log('LOCAL_PAGINATION_PASS: 105 rows, second page, Cyrillic search, school isolation, favorites and invalid parameters');
} finally { await driver.close(); }
