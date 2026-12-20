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
        false,'','','',0,'','none','active',Unwrap(CAST(${'2026-01-01T12:00:00.123456Z'} AS Timestamp)));`));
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
  assert.match(first.body.next_cursor, /^\d+\.[0-9a-f-]{36}$/);
  // A new record arriving between pages must not shift the remaining results.
  const newer = randomUUID();
  await sql`INSERT INTO fam_listings
    (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,
     max_seats,image_key,photo_status,status,created_at)
    VALUES (${newer},'11111111-1111-4111-8111-111111111111','synthetic-staging-school',
      'Проверка Новая запись','Синтетическое объявление','Учёба','Бесплатно',false,'','','',0,'','none','active',
      Unwrap(CAST(${'2026-01-02T12:00:00.123456Z'} AS Timestamp))); `;
  const continued = await get('?q=Проверка&category=Учёба&before=' + encodeURIComponent(first.body.next_cursor));
  assert.equal(continued.status, 200);
  assert.equal(continued.body.has_more, false);
  assert.equal(new Set([...first.body.listings, ...continued.body.listings].map(row => row.id)).size, 105);
  assert.ok(ids.every(id => [...first.body.listings, ...continued.body.listings].some(row => row.id === id)));
  assert.equal(continued.body.listings.some(row => row.id === newer), false);
  assert.equal((await get('?before=invalid')).status, 400);
  assert.equal((await get('?before=' + encodeURIComponent(first.body.next_cursor) + '&page=1')).status, 400);
  const search = await get('?q=редкий атлас&category=Учёба');
  assert.equal(search.status, 200);
  assert.deepEqual(search.body.listings.map(row => row.id), [ids[104]]);
  assert.equal((await get('?page=-1')).status, 400);
  assert.equal((await get('?page=0&page=1')).status, 400);
  const favorite = await fetch(origin + `/api/v1/listings/${ids[104]}/favorite`, {
    method: 'PUT', headers: { cookie, origin },
  });
  assert.equal(favorite.status, 200);
  const ownLookup = await fetch(origin + '/api/v1/me/listings/lookup', {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ listing_ids: [ids[104], foreignId] }),
  });
  assert.equal(ownLookup.status, 200);
  assert.deepEqual((await ownLookup.json()).listing_ids, [ids[104]]);
  const foreignFavorite = await fetch(origin + `/api/v1/listings/${foreignId}/favorite`, {
    method: 'PUT', headers: { cookie, origin },
  });
  assert.equal(foreignFavorite.status, 404);
  const favorites = await get('?view=favorites');
  assert.equal(favorites.status, 200);
  assert.deepEqual(favorites.body.listings.map(row => row.id), [ids[104]]);
  // The private owner history must paginate and exclude another school even for the same owner.
  const ownPage = async before => {
    const response = await fetch(origin + '/api/v1/me/listings'
      + (before ? '?before=' + encodeURIComponent(before) : ''), { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const ownFirst = await ownPage();
  assert.equal(ownFirst.has_more, true);
  assert.equal(ownFirst.listing_ids.includes(foreignId), false);
  const ownNext = await ownPage(ownFirst.next_cursor);
  const ownIds = [...ownFirst.listings, ...ownNext.listings].map(row => row.id);
  assert.ok(ids.every(id => ownIds.includes(id)));
  assert.equal(ownIds.includes(foreignId), false);
  assert.equal(new Set(ownIds).size, ownIds.length);
  const foreignDelete = await fetch(origin + '/api/v1/listings/' + foreignId, {
    method: 'DELETE', headers: { cookie, origin },
  });
  assert.equal(foreignDelete.status, 404);
  const badCursor = await fetch(origin + '/api/v1/me/listings?before=invalid', { headers: { cookie } });
  assert.equal(badCursor.status, 400);
  // Equal timestamps exercise the UUID tie-breaker in the real YDB cursor.
  const incoming = Array.from({ length: 52 }, () => randomUUID());
  const student = '11111111-1111-4111-8111-111111111111';
  const secondStudent = '22222222-2222-4222-8222-222222222222';
  for (let start = 0; start < incoming.length; start += 10) {
    await Promise.all(incoming.slice(start, start + 10).map(id => sql`INSERT INTO fam_messages
      (id,sender_id,receiver_id,school_id,listing_id,body,is_read,created_at)
      VALUES (${id},${secondStudent},${student},'synthetic-staging-school','','Синтетическое сообщение',false,
        Unwrap(CAST(${'2026-01-01T12:00:00.123456Z'} AS Timestamp)));`));
  }
  const foreignMessage = randomUUID();
  await sql`INSERT INTO fam_messages (id,sender_id,receiver_id,school_id,listing_id,body,is_read,created_at)
    VALUES (${foreignMessage},${secondStudent},${student},'other-synthetic-school','','Чужая школа',false,CurrentUtcTimestamp());`;
  const notifications = async before => {
    const response = await fetch(origin + '/api/v1/notifications/messages'
      + (before ? '?before=' + encodeURIComponent(before) : ''), { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const recent = await notifications();
  assert.equal(recent.has_more, true);
  const older = await notifications(recent.next_cursor);
  const all = [...recent.messages, ...older.messages].map(row => row.id);
  assert.equal(new Set(all).size, all.length, 'cursor pages must not overlap');
  assert.ok(incoming.every(id => all.includes(id)), 'all synthetic messages must be reachable');
  assert.equal(all.includes(foreignMessage), false, 'other school must remain private');
  const invalid = await fetch(origin + '/api/v1/notifications/messages?before=invalid', { headers: { cookie } });
  assert.equal(invalid.status, 400);
  // Private idea history must include every page, even with equal timestamps.
  const ideaIds = Array.from({ length: 52 }, () => randomUUID());
  for (let start = 0; start < ideaIds.length; start += 10) {
    await Promise.all(ideaIds.slice(start, start + 10).map(id => sql`INSERT INTO fam_ideas
      (id,user_id,school_id,text,image_status,ai_status,ai_summary,ai_reason,admin_status,created_at)
      VALUES (${id},${student},'synthetic-staging-school','Синтетическая идея','none','approved','','','new',
        Unwrap(CAST(${'2026-01-01T12:00:00.123456Z'} AS Timestamp)));`));
  }
  const otherIdea = randomUUID();
  await sql`INSERT INTO fam_ideas
    (id,user_id,school_id,text,image_status,ai_status,ai_summary,ai_reason,admin_status,created_at)
    VALUES (${otherIdea},${secondStudent},'synthetic-staging-school','Чужая идея','none','approved','','','new',CurrentUtcTimestamp());`;
  const ideasPage = async cursor => {
    const response = await fetch(origin + '/api/v1/me/ideas' + (cursor ? '?before=' + encodeURIComponent(cursor) : ''), { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const ideasFirst = await ideasPage();
  assert.equal(ideasFirst.owner_id, student);
  assert.equal(ideasFirst.has_more, true);
  const ideasSecond = await ideasPage(ideasFirst.next_cursor);
  assert.equal(ideasSecond.has_more, false);
  const ideaResults = [...ideasFirst.ideas, ...ideasSecond.ideas].map(row => row.id);
  assert.equal(new Set(ideaResults).size, ideaResults.length);
  assert.ok(ideaResults.length >= 52);
  assert.ok(ideaIds.every(id => ideaResults.includes(id)));
  assert.equal(ideaResults.includes(otherIdea), false);
  const invalidIdea = await fetch(origin + '/api/v1/me/ideas?before=invalid', { headers: { cookie } });
  assert.equal(invalidIdea.status, 400);
  console.log('LOCAL_PAGINATION_PASS: listing and private idea cursors, timestamp ties, search, school and account isolation, favorites and invalid parameters');
} finally { await driver.close(); }
