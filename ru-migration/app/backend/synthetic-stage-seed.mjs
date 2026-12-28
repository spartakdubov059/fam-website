// Operator-invoked synthetic fixtures. Never imported by the application server.
import { createHash } from 'node:crypto';
import { verifyStagingMarker } from './staging-server.mjs';
import { createYdbListingsRepository } from './repositories/ydb-listings.mjs';
import { STAGE_ISSUER } from './auth/stage-synthetic-auth.mjs';

const issuer = STAGE_ISSUER;
const digest = value => createHash('sha256').update(value).digest('hex');
function fixtureId(marker, label) {
  const h = digest(marker + ':' + label).slice(0, 32).split('');
  h[12] = '4'; h[16] = '8';
  const s = h.join('');
  return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');
}

// Caller must explicitly supply the verified staging SQL and private image
// store. No real identity can authenticate as the synthetic issuer.
export async function seedSyntheticStage({ sql, images, sharp, marker }) {
  await verifyStagingMarker(sql, marker);
  if (!images?.put || typeof sharp !== 'function') throw new Error('INVALID_SEED_DEPENDENCIES');
  const schoolId = 'synthetic-stage-' + marker;
  const seals = await sql`SELECT school_id FROM fam_school_bootstrap_seals WHERE school_id = ${schoolId} LIMIT 2;`;
  if (seals[0]?.length !== 1) throw new Error('STAGING_SCHOOL_NOT_SEALED');

  const repo = createYdbListingsRepository(sql);
  const people = [
    { label: 'student', role: 'student', first: 'Тест', last: 'Ученик' },
    { label: 'second', role: 'student', first: 'Второй', last: 'Ученик' },
    { label: 'admin', role: 'school_admin', first: 'Тест', last: 'Администратор' },
    { label: 'council', role: 'council_member', first: 'Тест', last: 'Совет' },
  ];
  for (const p of people) {
    const id = fixtureId(marker, p.label);
    const subject = marker + ':' + p.label;
    const rows = await sql`SELECT user_id, school_id, role, active, first_name, last_name FROM fam_user_profiles
      WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 2;`;
    if (rows[0].length) {
      const row = rows[0][0];
      if (rows[0].length !== 1 || row.user_id !== id || row.school_id !== schoolId || row.role !== p.role
          || row.active !== true || row.first_name !== p.first || row.last_name !== p.last)
        throw new Error('SYNTHETIC_PROFILE_CONFLICT');
    } else {
      await sql`INSERT INTO fam_user_profiles
        (issuer, subject, user_id, school_id, role, active, first_name, last_name, class_name, city)
        VALUES (${issuer}, ${subject}, ${id}, ${schoolId}, ${p.role}, true, ${p.first}, ${p.last}, '8А', 'Казань');`;
    }
  }
  const student = fixtureId(marker, 'student'), second = fixtureId(marker, 'second');
  const admin = fixtureId(marker, 'admin');
  const examples = [
    ['book','Сборник задач','Учёба','#4765a6'],
    ['lamp','Настольная лампа','Вещи','#258276'],
    ['pencils','Цветные карандаши','Творчество','#a65383'],
  ];
  for (const [label,title,category,color] of examples) {
    const id = fixtureId(marker, label);
    let rows = await sql`SELECT user_id, school_id, title, image_key, photo_status, status
      FROM fam_listings WHERE id = ${id} LIMIT 2;`;
    if (!rows[0].length) {
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="' + color + '"/><rect x="215" y="65" width="210" height="270" rx="18" fill="#f3d9a1"/></svg>');
      const bytes = await sharp(svg).png().toBuffer();
      const image = await images.put({ userId: student, bytes, contentType: 'image/png',
        idempotencyKey: digest(marker + ':image:' + label).slice(0,32),
        beforeWrite: async key => {
          if (!await repo.registerPendingImageReplay(student, key)) throw new Error('SYNTHETIC_MEDIA_CONFLICT');
        } });
      const result = await repo.createListing({ submission_id: id, user_id: student, school_id: schoolId,
        title, description: 'Вымышленный пример для проверки стенда.', category, price_text: 'Бесплатно',
        is_event: false, max_seats: 0, image_key: image.key, photo_status: 'pending', status: 'pending' });
      if (result.id !== id) throw new Error('SYNTHETIC_LISTING_CONFLICT');
      rows = await sql`SELECT user_id, school_id, title, image_key, photo_status, status
        FROM fam_listings WHERE id = ${id} LIMIT 2;`;
    }
    const row = rows[0][0];
    if (rows[0].length !== 1 || row.user_id !== student || row.school_id !== schoolId || row.title !== title
        || !row.image_key?.startsWith('pending/' + student + '/') || !['pending','active'].includes(row.status))
      throw new Error('SYNTHETIC_LISTING_CONFLICT');
    if (row.status === 'pending') {
      if (row.photo_status === 'pending' && !await repo.moderateListingPhoto(id, schoolId, admin, 'approved'))
        throw new Error('SYNTHETIC_PHOTO_REVIEW_FAILED');
      if (!await repo.moderateListing(id, schoolId, admin, 'active')) throw new Error('SYNTHETIC_REVIEW_FAILED');
    } else if (row.photo_status !== 'approved') throw new Error('SYNTHETIC_PHOTO_CONFLICT');
  }
  const eventId = fixtureId(marker, 'event');
  const event = await repo.createListing({ submission_id: eventId, user_id: admin, school_id: schoolId,
    title: 'Книжный клуб', description: 'Встреча в тестовой библиотеке.', category: 'Мероприятия',
    price_text: 'Бесплатно', is_event: true, event_date: '2099-12-01', event_time: '15:00',
    event_type: 'open', max_seats: 0, image_key: '', photo_status: 'none', status: 'pending' });
  if (event.id !== eventId) throw new Error('SYNTHETIC_EVENT_CONFLICT');
  const eventRows = await sql`SELECT status FROM fam_listings WHERE id = ${eventId};`;
  if (eventRows[0][0]?.status === 'pending'
      && !await repo.moderateListing(eventId, schoolId, admin, 'active')) throw new Error('SYNTHETIC_EVENT_REVIEW_FAILED');
  const messageId = fixtureId(marker, 'message');
  const message = await repo.createMessage({ submission_id: messageId, sender_id: student, receiver_id: second,
    school_id: schoolId, body: 'Встретимся в библиотеке?' });
  if (message.id !== messageId) throw new Error('SYNTHETIC_MESSAGE_CONFLICT');
  const ideaId = fixtureId(marker, 'idea');
  const idea = await repo.createIdea({ submission_id: ideaId, user_id: student, school_id: schoolId,
    text: 'Поставить полку для обмена книгами', image_keys: [], ai_status: 'pending', admin_status: 'new' });
  if (idea.id !== ideaId) throw new Error('SYNTHETIC_IDEA_CONFLICT');
  const ideaRows = await sql`SELECT ai_status FROM fam_ideas WHERE id = ${ideaId};`;
  if (ideaRows[0][0]?.ai_status === 'pending'
      && !await repo.reviewSchoolIdeaText({ ideaId, schoolId, reviewerId: admin, decision: 'approve' }))
    throw new Error('SYNTHETIC_IDEA_REVIEW_FAILED');
  for (const [label, table] of [['announcement','announcement'], ['poll','poll']]) {
    const id = fixtureId(marker, label);
    if (table === 'announcement') {
      const existing = await sql`SELECT school_id, title FROM fam_school_announcements WHERE announcement_id = ${id};`;
      if (existing[0].length) {
        if (existing[0][0].school_id !== schoolId || existing[0][0].title !== 'Неделя чтения') throw new Error('SYNTHETIC_PULSE_CONFLICT');
      } else await sql`INSERT INTO fam_school_announcements
        (announcement_id, school_id, author_id, title, body, kind, event_starts_at, published_at, expires_at, created_at)
        VALUES (${id}, ${schoolId}, ${admin}, 'Неделя чтения', 'Вымышленная выставка книг.', 'news',
          CAST(NULL AS Timestamp?), CurrentUtcTimestamp(), Unwrap(CurrentUtcTimestamp() + Interval('P14D')), CurrentUtcTimestamp());`;
    } else {
      const existing = await sql`SELECT school_id, question FROM fam_school_polls WHERE poll_id = ${id};`;
      if (existing[0].length) {
        if (existing[0][0].school_id !== schoolId || existing[0][0].question !== 'Какую выставку устроим?') throw new Error('SYNTHETIC_PULSE_CONFLICT');
      } else await sql`INSERT INTO fam_school_polls
        (poll_id, school_id, author_id, question, options_json, closes_at, created_at)
        VALUES (${id}, ${schoolId}, ${admin}, 'Какую выставку устроим?', '["Книги","Рисунки"]',
          Unwrap(CurrentUtcTimestamp() + Interval('P14D')), CurrentUtcTimestamp());`;
    }
  }
  return { profiles: people.length, photoListings: examples.length, events: 1, messages: 1, ideas: 1, announcements: 1, polls: 1 };
}
