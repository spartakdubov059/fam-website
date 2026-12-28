import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { formatMessageCursor } from '../app/backend/services/message-page-cursor.mjs';
import { Readable } from 'node:stream';
import { inspect } from 'node:util';
import { Driver } from '@ydbjs/core';
import { query, identifier, fragment, join } from '@ydbjs/query';
import sharp from 'sharp';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { createYdbAgentTaskQueue } from '../app/backend/repositories/ydb-agent-task-queue.mjs';
import { createSafeAgentTaskWorker } from '../app/backend/services/safe-agent-task-worker.mjs';
import { createSystemHealthTaskHandler } from '../app/backend/services/system-health-task.mjs';
import { createOrchestratorDailyDigest } from '../app/backend/services/orchestrator-daily-digest.mjs';
import { createSiteErrorDigest, getSiteErrorDigestSlot } from '../app/backend/services/site-error-digest.mjs';
import { createScheduledSafeAgentRunner } from '../app/backend/services/scheduled-safe-agent-runner.mjs';
import { createDatabaseActorResolver } from '../app/backend/auth/database-actor.mjs';
import { createSuspensionWriteGuard } from '../app/backend/auth/suspension-write-guard.mjs';
import { createListingsApi } from '../app/backend/services/listings-api.mjs';
import { createServer } from '../app/backend/server.mjs';
import { createMediaApi } from '../app/backend/services/media-api.mjs';
import { createPendingImageStore } from '../app/backend/media/pending-images.mjs';
import { cleanupPendingMedia } from '../app/backend/services/cleanup-pending-media.mjs';
import { validAgentTaskTimings } from '../app/backend/services/agent-task-timing.mjs';
import { createS3PendingImageStore } from '../app/backend/media/s3-pending-store.mjs';
import { createAccountDeletionRecoveryOperation } from '../app/backend/services/recover-account-deletions.mjs';
import { createYdbSchemaHealthCheck } from '../app/backend/services/ydb-schema-health.mjs';
import { createRoleEmailVerification } from '../app/backend/services/role-email-verification.mjs';
import { createStepUpEmailVerification } from '../app/backend/services/step-up-email-verification.mjs';
import { createStepUpCookie } from '../app/backend/auth/step-up-cookie.mjs';

// This script is intentionally hard-wired to the disposable local database.
const driver = new Driver('grpc://127.0.0.1:2136/local');
let syntheticPendingImages;
let quotaPendingImages;
let cleanupSyntheticSchool;
try {
  await driver.ready();
  const client = query(driver);
  const sql = (strings, ...values) => { const statement = client(strings, ...values); statement.on('error', () => {}); return statement; };
  sql.begin = client.begin.bind(client);
  const repo = createYdbListingsRepository(sql);
  // Exercise the real applicant-page query, including the authorization join.
  const applicantSchool = 'synthetic-applicants-' + randomUUID(), applicantEvent = randomUUID(), applicantOwner = randomUUID();
  const applicantIds = [randomUUID(), randomUUID()].sort();
  await sql`INSERT INTO fam_listings (id,user_id,school_id,title,description,category,price_text,is_event,event_date,
    event_time,event_type,max_seats,image_key,photo_status,status,created_at)
    VALUES (${applicantEvent},${applicantOwner},${applicantSchool},'Тест','Тест','Афиша','Бесплатно',true,'2026-12-30',
      '12:00','request',0,'','none','active',CurrentUtcTimestamp());`;
  for (const id of applicantIds) {
    await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active,first_name)
      VALUES ('https://applicant.invalid',${id},${id},${applicantSchool},'student',true,'Тест');`;
    await sql`INSERT INTO fam_event_registrations (event_id,user_id,school_id,status,created_at)
      VALUES (${applicantEvent},${id},${applicantSchool},'pending',CurrentUtcTimestamp());`;
  }
  const applicantPage = await repo.listEventApplicantsPage(applicantEvent, applicantSchool, applicantOwner);
  assert.deepEqual(applicantPage.applicants.map(r => r.user_id), applicantIds);
  assert.deepEqual((await repo.listEventApplicantsPage(applicantEvent, applicantSchool, applicantOwner, applicantIds[0]))
    .applicants.map(r => r.user_id), [applicantIds[1]]);
  assert.deepEqual((await repo.listEventApplicantsPage(applicantEvent, applicantSchool, randomUUID())).applicants, []);
  assert.deepEqual((await repo.listEventApplicantsPage(applicantEvent, 'other-school', applicantOwner)).applicants, []);
  // A committed object write can lose its response. The durable pending row
  // must already exist, and the normal expiry worker must be able to clean it.
  const uploadOwner = randomUUID();
  const uploadPng = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#446688' } }).png().toBuffer();
  const uploadObjects = new Map();
  let uploadedKey;
  const uploadStore = createPendingImageStore({ sharp, bucket: 'synthetic-only', putObject: async ({ Key, Body }) => {
    uploadedKey = Key;
    const registered = await sql`SELECT status FROM fam_pending_media WHERE object_key = ${Key};`;
    assert.equal(registered?.[0]?.[0]?.status, 'pending');
    uploadObjects.set(Key, Body);
    throw new Error('synthetic storage response lost');
  } });
  const uploadApi = createMediaApi({ authenticate: async () => ({ subject: 'synthetic' }),
    resolveActor: async () => ({ id: uploadOwner }), repository: repo, pendingImages: uploadStore });
  const uploadRequest = Readable.from([uploadPng]);
  uploadRequest.method = 'POST'; uploadRequest.url = '/api/v1/media/pending';
  uploadRequest.headers = { 'content-type': 'image/png' };
  assert.equal((await uploadApi(uploadRequest)).status, 503);
  assert.ok(uploadedKey && uploadObjects.has(uploadedKey));
  await sql`UPDATE fam_pending_media SET created_at = Unwrap(CurrentUtcTimestamp() - Interval('P8D'))
    WHERE object_key = ${uploadedKey};`;
  const cleanedUpload = await cleanupPendingMedia({ repository: repo, pendingImages: {
    delete: async key => { assert.equal(key, uploadedKey); uploadObjects.delete(key); },
  } });
  assert.deepEqual(cleanedUpload, { claimed: 1, deleted: 1, failed: 0 });
  assert.equal(uploadObjects.size, 0);
  assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${uploadedKey};`)?.[0]?.length, 0);
  // Equal timestamps exercise the ID tie-breaker across poll pages.
  const pollSchool = 'synthetic-polls-' + randomUUID(), pollUser = randomUUID();
  const pollStamp = '2026-01-01T00:00:00Z', pollIds = [];
  for (let i = 0; i < 7; i++) {
    const id = randomUUID(); pollIds.push(id);
    await sql`INSERT INTO fam_school_polls (poll_id, school_id, author_id, question, options_json, closes_at, created_at)
      VALUES (${id}, ${pollSchool}, ${pollUser}, 'Синтетический опрос', '["Да","Нет"]',
        Unwrap(CurrentUtcTimestamp() + Interval('P7D')), Unwrap(CAST(${pollStamp} AS Timestamp))); `;
  }
  const firstPolls = await repo.listSchoolPulse(pollSchool, pollUser);
  assert.equal(firstPolls.polls.length, 3);
  assert.ok(firstPolls.polls_next_cursor);
  const secondPolls = await repo.listSchoolPollPage(pollSchool, pollUser, firstPolls.polls_next_cursor);
  assert.equal(secondPolls.polls.length, 3);
  const thirdPolls = await repo.listSchoolPollPage(pollSchool, pollUser, secondPolls.next_cursor);
  assert.equal(thirdPolls.next_cursor, null);
  assert.deepEqual([...firstPolls.polls, ...secondPolls.polls, ...thirdPolls.polls].map(p => p.id), pollIds.sort().reverse());
  assert.deepEqual((await repo.listSchoolPollPage('synthetic-other-school', pollUser, firstPolls.polls_next_cursor)).polls, []);
  const ideaSchool = 'synthetic-ideas-' + randomUUID();
  const ideaReviewer = randomUUID();
  for (const status of ['approved', 'approved', 'pending', 'rejected']) {
    await sql`INSERT INTO fam_ideas (id, user_id, school_id, text, image_status, ai_status, ai_summary, ai_reason, admin_status, created_at)
      VALUES (${randomUUID()}, ${randomUUID()}, ${ideaSchool}, 'synthetic', 'none', ${status}, '', '', 'new', CurrentUtcTimestamp());`;
  }
  const adminIdeas = await repo.listPendingSchoolIdeas(ideaSchool, ideaReviewer, 'school_admin');
  const councilIdeas = await repo.listPendingSchoolIdeas(ideaSchool, ideaReviewer, 'council_member');
  assert.equal(adminIdeas.length, 3);
  assert.equal(councilIdeas.length, 2);
  assert.ok(councilIdeas.every(row => row.ai_status === 'approved' && !Object.hasOwn(row, 'user_id')));
  const ideaCursor = formatMessageCursor(adminIdeas[0].cursor_micros, adminIdeas[0].id);
  assert.deepEqual((await repo.listPendingSchoolIdeas(ideaSchool, ideaReviewer, 'school_admin', ideaCursor)).map(row => row.id),
    adminIdeas.slice(1).map(row => row.id));
  assert.deepEqual(await repo.listPendingSchoolIdeas('synthetic-other-school', ideaReviewer, 'school_admin', ideaCursor), []);
  const workflowRows = await repo.listSchoolIdeaWorkflow(ideaSchool, ideaReviewer);
  assert.equal(workflowRows.length, 2, 'workflow only includes approved ideas');
  assert.ok(workflowRows.every(row => typeof row.is_own === 'boolean' && !Object.hasOwn(row, 'user_id')));
  const workflowCursor = formatMessageCursor(workflowRows[0].cursor_micros, workflowRows[0].id);
  assert.deepEqual((await repo.listSchoolIdeaWorkflow(ideaSchool, ideaReviewer, workflowCursor)).map(row => row.id),
    workflowRows.slice(1).map(row => row.id));
  assert.deepEqual(await repo.listSchoolIdeaWorkflow('synthetic-other-school', ideaReviewer, workflowCursor), []);
  // The ID tie-breaker must recover every row when a page ends within one timestamp.
  const workflowSchool = 'synthetic-workflow-' + randomUUID();
  const workflowStamp = new Date('2026-01-01T00:00:00Z'), workflowIds = [];
  for (let i = 0; i < 53; i++) {
    const id = randomUUID(); workflowIds.push(id);
    await sql`INSERT INTO fam_ideas (id, user_id, school_id, text, image_status, ai_status, ai_summary, ai_reason, admin_status, created_at)
      VALUES (${id}, ${ideaReviewer}, ${workflowSchool}, 'synthetic', 'none', 'approved', '', '', 'new', ${workflowStamp});`;
  }
  const workflowPage = await repo.listSchoolIdeaWorkflow(workflowSchool, ideaReviewer);
  assert.equal(workflowPage.length, 51);
  const workflowNext = await repo.listSchoolIdeaWorkflow(workflowSchool, ideaReviewer,
    formatMessageCursor(workflowPage[49].cursor_micros, workflowPage[49].id));
  assert.deepEqual(new Set([...workflowPage.slice(0, 50), ...workflowNext].map(row => row.id)), new Set(workflowIds));
  assert.ok([...workflowPage, ...workflowNext].every(row => row.is_own && !Object.hasOwn(row, 'user_id')));
  await sql`UPDATE fam_ideas SET admin_status = 'done' WHERE id = ${workflowIds[52]};`;
  const completedIdeas = await repo.listSchoolIdeaWorkflow(workflowSchool, ideaReviewer, null, 'done');
  assert.deepEqual(completedIdeas.map(row => row.id), [workflowIds[52]]);
  assert.deepEqual(await repo.listSchoolIdeaWorkflow('synthetic-other-school', ideaReviewer, null, 'done'), []);
  const newIdeas = await repo.listSchoolIdeaWorkflow(workflowSchool, ideaReviewer, null, 'new');
  assert.equal(newIdeas.length, 51);
  assert.ok(newIdeas.every(row => row.admin_status === 'new'));

  // Both administrative target lists must reach users beyond the first hundred.
  const targetSchool = 'synthetic-target-pages-' + randomUUID(), targetActor = randomUUID(), targetIds = [];
  for (let i = 0; i < 103; i++) {
    const id = randomUUID(); targetIds.push(id);
    await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active)
      VALUES ('https://issuer.synthetic', ${id}, ${id}, ${targetSchool}, 'council_member', true);`;
  }
  for (const list of [repo.listSuspensionTargets, repo.listSchoolRoleTargets]) {
    const first = await list(targetSchool, targetActor);
    assert.equal(first.length, 101);
    const second = await list(targetSchool, targetActor, first[99].id);
    assert.deepEqual(new Set([...first.slice(0, 100), ...second].map(row => row.id)), new Set(targetIds));
    assert.deepEqual(await list('synthetic-other-school', targetActor, first[99].id), []);
  }

  const reviewSchool = 'synthetic-review-' + randomUUID();
  for (let i = 0; i < 3; i++) {
    await sql`INSERT INTO fam_pending_messages (id, sender_id, receiver_id, school_id, listing_id, body, created_at)
      VALUES (${randomUUID()}, 'synthetic-sender', 'synthetic-receiver', ${reviewSchool}, '', 'synthetic', CurrentUtcTimestamp());`;
  }
  const reviewRows = await repo.listPendingMessages(reviewSchool);
  assert.equal(reviewRows.length, 3);
  const reviewCursor = formatMessageCursor(reviewRows[0].cursor_micros, reviewRows[0].id);
  const nextReviewRows = await repo.listPendingMessages(reviewSchool, reviewCursor);
  assert.deepEqual(nextReviewRows.map(row => row.id), reviewRows.slice(1).map(row => row.id));
  assert.deepEqual(await repo.listPendingMessages('synthetic-other-school', reviewCursor), []);

  // Lookup remains bounded even for accounts with more history than the list endpoint supports.
  const notificationOwner = 'synthetic-notification-owner';
  await repo.saveNotificationReadStates(notificationOwner, ['release:one', 'dismissed:release:one']);
  await repo.saveNotificationReadStates('synthetic-other-owner', ['release:other']);
  const notificationRows = await repo.lookupNotificationReadStates(notificationOwner,
    ['release:one', 'dismissed:release:one', 'release:other', 'release:missing']);
  assert.deepEqual(new Set(notificationRows.map(row => row.notification_key)),
    new Set(['release:one', 'dismissed:release:one']));
  assert.deepEqual(await repo.lookupNotificationReadStates(notificationOwner, []), []);

  const issueAccountSuspension = repo.issueAccountSuspension.bind(repo);
  repo.issueAccountSuspension = async input => {
    try { return await issueAccountSuspension(input); }
    catch (error) {
      const chain = [];
      for (let current = error, depth = 0; current && depth < 4; current = current.cause, depth += 1) {
        chain.push(`${current?.name || 'Error'}: ${String(current?.message || 'unknown')}`);
        if (Array.isArray(current?.issues)) chain.push(JSON.stringify(current.issues));
      }
      console.error('YDB_SYNTHETIC_SUSPENSION_ISSUE_ERROR:', chain.join(' <- ').slice(0, 2400));
      throw error;
    }
  };
  const schemaHealth = await createYdbSchemaHealthCheck(sql, { identifier, fragment, join })();
  assert.deepEqual(schemaHealth, { ok: true, tables_checked: 46, content_read: false, write_permissions_checked: false });
  const schoolSeedCollision = (await sql`SELECT id FROM fam_schools WHERE id = 'lyceum_3' LIMIT 1;`)[0];
  assert.equal(schoolSeedCollision.length, 0, 'synthetic school catalogue fixture must not overwrite an existing row');
  await sql`INSERT INTO fam_schools (id, name, city) VALUES ('lyceum_3', 'Синтетический лицей', 'Синтетический город');`;
  cleanupSyntheticSchool = () => sql`DELETE FROM fam_schools WHERE id = 'lyceum_3';`;
  const stepClock = Math.floor(Date.now() / 1000) - 10;
  const stepVerifyClock = stepClock + 1;
  const stepIdentity = { issuer: 'https://issuer.synthetic', subject: 'step-up-subject', email: 'step-up@example.test', session_binding: 'a'.repeat(64) };
  const stepEmail = createStepUpEmailVerification({ repository: repo,
    verificationKey: 'synthetic-step-up-verification-secret-long-enough', now: () => stepVerifyClock * 1000,
    createCode: () => '654321', sendEmail: async email => { assert.equal(email.to, stepIdentity.email); assert.equal(email.purpose, 'step_up'); } });
  assert.deepEqual(await stepEmail.start(stepIdentity, 'synthetic-function-access-token-long-enough'), { ok: true, sent: true });
  const stepVerified = await stepEmail.verify(stepIdentity, '654321');
  assert.equal(stepVerified.ok, true);
  const verifiedStepCookie = createStepUpCookie({ secret: 'synthetic-step-up-secret-that-is-long-enough', secure: false,
    now: () => stepVerifyClock * 1000 });
  const issuedStepCookie = verifiedStepCookie.issue(stepIdentity);
  assert.equal(issuedStepCookie.confirmedAt, stepClock + 1);
  assert.equal(verifiedStepCookie.read({ headers: { cookie: issuedStepCookie.setCookie.split(';')[0] } }, stepIdentity), stepClock + 1);
  assert.equal(verifiedStepCookie.read({ headers: { cookie: issuedStepCookie.setCookie.split(';')[0] } },
    { ...stepIdentity, session_binding: 'b'.repeat(64) }), null, 'another session cannot reuse the cookie');
  assert.equal((await stepEmail.verify(stepIdentity, '654321')).ok, false, 'the code cannot be reused');
  let limitedStepClock = stepClock + 2;
  const limitedStepIdentity = { issuer: 'https://issuer.synthetic', subject: 'step-up-rate-limit-subject', email: 'limited-step-up@example.test' };
  const limitedStepEmail = createStepUpEmailVerification({ repository: repo,
    verificationKey: 'synthetic-step-up-verification-secret-long-enough', now: () => limitedStepClock * 1000,
    createCode: () => '765432', sendEmail: async email => { assert.equal(email.to, limitedStepIdentity.email); } });
  assert.deepEqual(await limitedStepEmail.start(limitedStepIdentity, 'synthetic-function-access-token-long-enough'), { ok: true, sent: true });
  for (let attempt = 1; attempt <= 5; attempt++) {
    const invalid = await limitedStepEmail.verify(limitedStepIdentity, '000000');
    assert.equal(invalid.ok, false, `wrong code attempt ${attempt} must fail`);
    if (attempt === 5) assert.equal(invalid.code, 'verification_code_locked', 'fifth wrong code locks the current challenge');
  }
  assert.equal((await limitedStepEmail.verify(limitedStepIdentity, '765432')).ok, false,
    'the correct code is rejected after five failed attempts');
  assert.equal((await limitedStepEmail.start(limitedStepIdentity, 'synthetic-function-access-token-long-enough')).code, 'email_send_cooldown',
    'challenge requests are throttled for sixty seconds');
  limitedStepClock += 61;
  assert.deepEqual(await limitedStepEmail.start(limitedStepIdentity, 'synthetic-function-access-token-long-enough'), { ok: true, sent: true });
  limitedStepClock += 601;
  assert.deepEqual(await limitedStepEmail.start(limitedStepIdentity, 'synthetic-function-access-token-long-enough'), { ok: true, sent: true });
  limitedStepClock += 601;
  assert.equal((await limitedStepEmail.start(limitedStepIdentity, 'synthetic-function-access-token-long-enough')).code, 'email_send_rate_limited',
    'no more than three challenge emails can be sent in one hour');
  const beginAccountDeletion = repo.beginAccountDeletion.bind(repo);
  repo.beginAccountDeletion = async input => {
    try {
      const result = await beginAccountDeletion(input);
      console.error('YDB_SYNTHETIC_ACCOUNT_DELETION_BEGIN_RESULT:', JSON.stringify({ ok: result?.ok, code: result?.code, hasClaimToken: Boolean(result?.claim_token) }));
      return result;
    } catch (error) {
      console.error('YDB_SYNTHETIC_ACCOUNT_DELETION_BEGIN_ERROR:', error?.message || 'unknown');
      throw error;
    }
  };
  const finishAccountDeletion = repo.finishAccountDeletion.bind(repo);
  repo.finishAccountDeletion = async input => {
    try {
      const result = await finishAccountDeletion(input);
      if (!result?.ok) console.error('YDB_SYNTHETIC_ACCOUNT_DELETION_FINALIZE_REJECTED:', result?.code || 'unknown');
      return result;
    } catch (error) {
      console.error('YDB_SYNTHETIC_ACCOUNT_DELETION_FINALIZE_ERROR:', error?.message || 'unknown');
      throw error;
    }
  };
  await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active, first_name, last_name, class_name, city) VALUES ('https://issuer.synthetic', 'subject-1', 'synthetic-user', 'synthetic-school', 'student', true, 'Тест', 'Ученик', '8А', 'Казань');`;
  await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active) VALUES
    ('https://issuer.synthetic', 'subject-2', '11111111-1111-4111-8111-111111111111', 'synthetic-school', 'student', true),
    ('https://issuer.synthetic', 'subject-admin', '33333333-3333-4333-8333-333333333333', 'synthetic-school', 'school_admin', true),
    ('https://issuer.synthetic', 'subject-role-student', '55555555-5555-4555-8555-555555555555', 'synthetic-school', 'student', true),
    ('https://issuer.synthetic', 'subject-3', '22222222-2222-4222-8222-222222222222', 'other-school', 'student', true),
    ('https://issuer.synthetic', 'subject-council', '66666666-6666-4666-8666-666666666666', 'synthetic-school', 'council_member', true),
    ('https://issuer.synthetic', 'subject-role-target', '77777777-7777-4777-8777-777777777777', 'synthetic-school', 'council_member', true),
    ('https://issuer.synthetic', 'subject-admin-target', '88888888-8888-4888-8888-888888888888', 'synthetic-school', 'school_admin', true),
    ('https://issuer.synthetic', 'subject-delete-target', '99999999-9999-4999-8999-999999999999', 'synthetic-school', 'council_member', true),
    ('https://issuer.synthetic', 'subject-recovery', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'synthetic-school', 'student', true),
    ('https://issuer.synthetic', 'subject-lyceum-admin', '44444444-4444-4444-8444-444444444444', 'lyceum_3', 'school_admin', true),
    ('https://issuer.synthetic', 'subject-media', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'synthetic-school', 'student', true);`;
  const adminRaceIds = [
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  ];
  await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active) VALUES
    ('https://issuer.synthetic', 'subject-admin-race-a', ${adminRaceIds[0]}, 'synthetic-admin-race-school', 'school_admin', true),
    ('https://issuer.synthetic', 'subject-admin-race-b', ${adminRaceIds[1]}, 'synthetic-admin-race-school', 'school_admin', true);`;
  const adminRaceResults = await Promise.allSettled([
    repo.revokeSchoolRole({ schoolId: 'synthetic-admin-race-school', actorId: adminRaceIds[0], targetId: adminRaceIds[1] }),
    repo.revokeSchoolRole({ schoolId: 'synthetic-admin-race-school', actorId: adminRaceIds[1], targetId: adminRaceIds[0] }),
  ]);
  const adminRaceSuccesses = adminRaceResults.filter(result => result.status === 'fulfilled' && result.value?.ok);
  assert.equal(adminRaceSuccesses.length, 1,
    'serializable concurrent role revocations must allow at most one admin to lose the role');
  const losingAdminRace = adminRaceResults.filter(result => result.status === 'rejected' || !result.value?.ok);
  assert.equal(losingAdminRace.length, 1,
    'the competing demotion must stop after the other transaction changes its actor or target role');
  const remainingRaceAdmins = await sql`SELECT user_id FROM fam_user_profiles
    WHERE school_id = 'synthetic-admin-race-school' AND role = 'school_admin' AND active = true;`;
  assert.equal(remainingRaceAdmins?.[0]?.length, 1,
    'concurrent demotions must preserve one active school administrator');
  const accountRaceIds = [
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
  ];
  await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active) VALUES
    ('https://issuer.synthetic', 'subject-account-race-a', ${accountRaceIds[0]}, 'synthetic-account-race-school', 'school_admin', true),
    ('https://issuer.synthetic', 'subject-account-race-b', ${accountRaceIds[1]}, 'synthetic-account-race-school', 'school_admin', true);`;
  const accountRaceResults = await Promise.allSettled(accountRaceIds.map((userId, index) =>
    repo.beginAccountDeletion({ issuer: 'https://issuer.synthetic', subject: `subject-account-race-${index ? 'b' : 'a'}`, userId })));
  const accountRaceSuccesses = accountRaceResults.filter(result => result.status === 'fulfilled' && result.value?.ok);
  assert.equal(accountRaceSuccesses.length, 1,
    'serializable concurrent self-deletions must allow at most one administrator to deactivate');
  const losingAccountRace = accountRaceResults.filter(result => result.status === 'rejected' || !result.value?.ok);
  assert.equal(losingAccountRace.length, 1,
    'the competing self-deletion must stop after the other transaction deactivates its actor');
  const remainingAccountAdmins = await sql`SELECT user_id FROM fam_user_profiles
    WHERE school_id = 'synthetic-account-race-school' AND role = 'school_admin' AND active = true;`;
  assert.equal(remainingAccountAdmins?.[0]?.length, 1,
    'concurrent self-deletions must preserve one active school administrator');
  await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active, first_name, last_name, class_name)    VALUES ('https://issuer.synthetic', 'subject-safety-actor', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'synthetic-school', 'student', true, 'Тест', 'Нарушитель', '8Б');`;
  const resolveActor = createDatabaseActorResolver(sql);
  assert.deepEqual(await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-1' }), { id: 'synthetic-user', school_id: 'synthetic-school', role: 'student', first_name: 'Тест', last_name: 'Ученик', class_name: '8А', city: 'Казань', avatar_url: null, person_type: 'student', staff_position: null, staff_verification_status: 'not_required' });
  assert.equal(await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'unknown' }), null);
  const authenticate = async req => {
    const subject = ['Bearer synthetic-registrant', 'Bearer synthetic-recent-registrant'].includes(req.headers.authorization) ? 'subject-2'
      : req.headers.authorization === 'Bearer synthetic-admin' ? 'subject-admin'
        : req.headers.authorization === 'Bearer synthetic-media' ? 'subject-media'
        : req.headers.authorization === 'Bearer synthetic-role-student' ? 'subject-role-student'
        : req.headers.authorization === 'Bearer synthetic-council' ? 'subject-council'
        : req.headers.authorization === 'Bearer synthetic-new-student' ? 'subject-new'
          : req.headers.authorization === 'Bearer synthetic-new-staff' ? 'subject-new-staff'
          : req.headers.authorization === 'Bearer synthetic-other-school' ? 'subject-3'
          : req.headers.authorization === 'Bearer synthetic-lyceum-admin' ? 'subject-lyceum-admin'
          : req.headers.authorization === 'Bearer synthetic-safety-actor' ? 'subject-safety-actor' : 'subject-1';
    return { issuer: 'https://issuer.synthetic', subject,
      ...(subject === 'subject-role-student' ? { email: 'role-student@synthetic.example' } : {}),
      ...(subject === 'subject-new' ? { email: 'new-student@synthetic.example' } : {}),
      ...(subject === 'subject-new-staff' ? { email: 'new-staff@synthetic.example' } : {}),
      authenticated_at: ['Bearer synthetic-admin', 'Bearer synthetic-recent-registrant'].includes(req.headers.authorization) ? Math.floor(Date.now() / 1000) : null };
  };
  const deletedMediaKeys = [];
  const accountMediaKeys = new Set();
  let syntheticVerificationEmail;
  const emailVerificationKey = 'local-ci-only-synthetic-role-email-key-over-32-bytes';
  const emailVerification = createRoleEmailVerification({ repository: repo, verificationKey: emailVerificationKey,
    sendEmail: async message => { syntheticVerificationEmail = message; }, now: () => 1_800_000_000_000, createCode: () => '135790' });
  assert.equal(emailVerification.available, true, 'YDB repository and synthetic email sender configure the verifier');
  const reserveRoleEmailChallenge = repo.startRoleEmailVerification.bind(repo);
  repo.startRoleEmailVerification = async input => {
    try { return await reserveRoleEmailChallenge(input); }
    catch (error) {
      const chain = [];
      for (let current = error, depth = 0; current && depth < 3; current = current.cause, depth += 1) {
        chain.push(`${current?.name || 'Error'}: ${String(current?.message || 'unknown')}`);
        if (Array.isArray(current?.issues)) chain.push(JSON.stringify(current.issues));
      }
      const diagnostic = chain.join(' <- ').replace(/https:\/\/issuer\.synthetic/g, '[issuer]')
        .replace(/subject-role-student/g, '[subject]').replace(/[a-f0-9]{64}/gi, '[digest]')
        .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '[id]').slice(0, 2400);
      console.error('YDB_ROLE_EMAIL_CHALLENGE_ERROR:', diagnostic);
      throw error;
    }
  };
  const listingsApi = createSuspensionWriteGuard({ authenticate, resolveActor, repository: repo })(createListingsApi({
    authenticate,
    resolveActor,
    repository: repo,
    safetyKey: 'local-ci-only-synthetic-safety-key-over-32-bytes',
    verificationKey: emailVerificationKey,
    sendRoleVerificationEmail: async message => { syntheticVerificationEmail = message; },
    emailVerification,
    pendingImages: {
      get: async () => Buffer.from('synthetic-webp'),
      delete: async key => { deletedMediaKeys.push(key); accountMediaKeys.delete(key); },
      listUserObjects: async userId => [...accountMediaKeys].filter(key => key.startsWith(`pending/${userId}/`)),
      listAccountObjects: async (userId, ownedKeys = []) => [...new Set([
        ...[...accountMediaKeys].filter(key => key.startsWith(`pending/${userId}/`)), ...ownedKeys,
      ])],
    },
  }));
  const apiRequest = (method, url, token, body = {}) => {
    const request = body === null ? Readable.from([]) : Readable.from([Buffer.from(JSON.stringify(body))]);
    request.method = method; request.url = url; request.headers = { authorization: `Bearer ${token}` };
    return request;  };
  const privateObjects = new Map();
  syntheticPendingImages = createS3PendingImageStore({
    FAM_RU_S3_ENDPOINT: 'http://127.0.0.1:9000',
    FAM_RU_S3_BUCKET: 'synthetic-private',
    FAM_RU_S3_ACCESS_KEY_ID: 'synthetic-access',
    FAM_RU_S3_SECRET_ACCESS_KEY: 'synthetic-secret',
  }, {
    send: async input => { privateObjects.set(input.Key, { body: Buffer.from(input.Body), contentType: input.ContentType }); },
    get: async input => {
      const object = privateObjects.get(input.Key);
      return object ? { ContentType: object.contentType, ContentLength: object.body.length,
        Body: Readable.from([object.body]) } : null;
    },
    remove: async input => { privateObjects.delete(input.Key); },
    list: async input => ({ Contents: [...privateObjects.keys()].filter(key => key.startsWith(input.Prefix)).map(Key => ({ Key })), IsTruncated: false }),
  });
  const mediaApi = createMediaApi({ authenticate, resolveActor, repository: repo, pendingImages: syntheticPendingImages });
  const ownerPrivatePhotoKey = 'pending/11111111-1111-4111-8111-111111111111/12121212-1212-4212-8212-121212121212.webp';
  await repo.registerPendingImage('11111111-1111-4111-8111-111111111111', ownerPrivatePhotoKey);
  privateObjects.set(ownerPrivatePhotoKey, { body: Buffer.from('synthetic-webp'), contentType: 'image/webp' });
  const ownerPrivateListing = await repo.createListing({ user_id: '11111111-1111-4111-8111-111111111111', school_id: 'synthetic-school',
    title: 'Синтетическое неопубликованное объявление автора', description: 'Проверка доступа автора к своему одобренному фото',
    category: 'Учёба', price_text: 'Бесплатно', is_event: false, max_seats: 0, image_key: ownerPrivatePhotoKey,
    photo_status: 'approved', status: 'pending' });
  assert.equal((await mediaApi(apiRequest('GET', `/api/v1/listings/${ownerPrivateListing.id}/photo`, 'synthetic-registrant'))).status, 200,
    'the listing author can read their approved photo before the listing becomes public');
  assert.equal((await mediaApi(apiRequest('GET', `/api/v1/listings/${ownerPrivateListing.id}/photo`, 'synthetic-media'))).status, 404,
    'another student in the same school cannot read a non-public listing photo');
  const syntheticPng = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 42, g: 90, b: 140 } } }).png().toBuffer();
  const mediaServer = createServer({ mediaApi });
  await new Promise((resolve, reject) => {
    mediaServer.once('error', reject);
    mediaServer.listen(0, '127.0.0.1', resolve);
  });
  try {
  const origin = `http://127.0.0.1:${mediaServer.address().port}`;
  const mediaRequest = (method, path, token, body, contentType) => fetch(origin + path, { method,
    headers: { authorization: `Bearer ${token}`, ...(contentType ? { 'content-type': contentType } : {}) },
    ...(body ? { body } : {}) });
  const uploaded = await mediaRequest('POST', '/api/v1/media/pending', 'synthetic-media', syntheticPng, 'image/png');
  const mediaUpload = { status: uploaded.status, body: await uploaded.json() };
  assert.equal(mediaUpload.status, 201);
  const mediaKey = mediaUpload.body.image.key;
  const storedImage = privateObjects.get(mediaKey);
  assert.equal(storedImage?.contentType, 'image/webp');
  assert.equal((await sharp(storedImage.body).metadata()).format, 'webp', 'the synthetic upload is actually decoded and re-encoded');
  const pendingMediaRow = await sql`SELECT user_id, status FROM fam_pending_media WHERE object_key = ${mediaKey} LIMIT 1;`;
  assert.deepEqual(pendingMediaRow[0][0], { user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', status: 'pending' });
  const mediaListing = await repo.createListing({ user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', school_id: 'synthetic-school',
    title: 'Синтетическое фото', description: 'Проверка загрузки', category: 'Вещи', price_text: 'Бесплатно', is_event: false,
    event_date: null, event_time: null, event_type: null, max_seats: 0, image_key: mediaKey, photo_status: 'pending', status: 'pending' });
  assert.ok(mediaListing?.id, 'the verified uploader can link their own private image to a pending listing');
  const linkedMediaRow = await sql`SELECT status FROM fam_pending_media WHERE object_key = ${mediaKey} LIMIT 1;`;
  assert.equal(linkedMediaRow[0][0].status, 'linked');
  const photoPath = `/api/v1/listings/${mediaListing.id}/photo`;
  assert.equal((await mediaRequest('GET', photoPath, 'synthetic-media')).status, 403);
  const moderatorPhoto = await mediaRequest('GET', photoPath, 'synthetic-admin');
  assert.equal(moderatorPhoto.status, 200);
  assert.match(moderatorPhoto.headers.get('cache-control'), /no-store/);
  assert.deepEqual(Buffer.from(await moderatorPhoto.arrayBuffer()), storedImage.body);
  const decision = JSON.stringify({ decision: 'approve' });
  assert.equal((await mediaRequest('PATCH', photoPath, 'synthetic-media', decision, 'application/json')).status, 403);
  const approved = await mediaRequest('PATCH', photoPath, 'synthetic-admin', decision, 'application/json');
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).photo_status, 'approved');
  assert.equal((await mediaRequest('GET', photoPath, 'synthetic-media')).status, 200);
  assert.equal((await mediaRequest('GET', photoPath, 'synthetic-registrant')).status, 404);
  } finally {
    await new Promise((resolve, reject) => mediaServer.close(error => error ? reject(error) : resolve()));
  }
  await syntheticPendingImages.close();
  syntheticPendingImages = null;
  const savedNotificationState = await listingsApi(apiRequest('POST', '/api/v1/notification-reads', 'synthetic-registrant', {
    expected_account_id: '11111111-1111-4111-8111-111111111111',
    notification_keys: ['release:synthetic', 'dismissed:school-listing:synthetic-id'],
  }));
  assert.deepEqual(savedNotificationState, { status: 200, body: { ok: true } });
  const ownNotificationState = await listingsApi(apiRequest('GET', '/api/v1/notification-reads', 'synthetic-registrant'));
  assert.deepEqual(new Set(ownNotificationState.body.notification_keys), new Set(['release:synthetic', 'dismissed:school-listing:synthetic-id']));
  const isolatedNotificationState = await listingsApi(apiRequest('GET', '/api/v1/notification-reads', 'synthetic-other-school'));
  assert.deepEqual(isolatedNotificationState.body.notification_keys, [], 'notification read state is isolated by authenticated account');
  const agentMetrics = await repo.getSchoolAgentMetrics('synthetic-school');
  assert.ok(Number.isInteger(agentMetrics.listings.active));
  const globalAgentMetrics = await repo.getGlobalAgentDailyMetrics();
  assert.ok(Number.isInteger(globalAgentMetrics.listings.active));
  assert.ok(Number.isInteger(globalAgentMetrics.safety.unreviewed));
  assert.ok(Number.isInteger(globalAgentMetrics.ideas.pending));
  assert.ok(Number.isInteger(globalAgentMetrics.safety.high_unreviewed));
  assert.ok(globalAgentMetrics.safety.high_unreviewed <= globalAgentMetrics.safety.unreviewed);
  assert.deepEqual(Object.keys(globalAgentMetrics.tasks).sort(), ['blocked_24h', 'completed_24h', 'failed_24h', 'queued']);
  await repo.saveGlobalAgentDailyReport({ date: '2026-11-14',
    summary: 'Синтетическая внутренняя сводка', metrics: globalAgentMetrics });
  const savedGlobalAgentReport = await sql`SELECT report_date, summary, metrics_json FROM fam_agent_daily_reports WHERE report_date = '2026-11-14';`;
  assert.equal(savedGlobalAgentReport?.[0]?.[0]?.summary, 'Синтетическая внутренняя сводка');
  assert.deepEqual(JSON.parse(savedGlobalAgentReport[0][0].metrics_json), globalAgentMetrics);
  const digestDate = new Date().toISOString().slice(0, 10);
  assert.deepEqual(await repo.enqueueAgentDailyDigestTask(digestDate), { created: true, status: 'queued' });
  assert.deepEqual(await repo.enqueueAgentDailyDigestTask(digestDate), { created: false, status: 'queued' },
    'one durable aggregate digest task is created per UTC date');
  const digestClaim = await repo.claimAgentDailyDigestTask('synthetic-digest-worker', digestDate);
  assert.equal(digestClaim?.report_date, digestDate);
  assert.match(digestClaim?.claim_token ?? '', /^[0-9a-f-]{36}$/i);
  assert.equal(await repo.claimAgentDailyDigestTask('second-synthetic-worker', digestDate), null,
    'a live lease prevents a second worker from claiming the task');
  const digestMetrics = await repo.getAgentDailyDigestMetrics();
  const { task_timing, ...digestCounts } = digestMetrics;
  assert.deepEqual(Object.keys(digestCounts).sort(), ['active_listings', 'blocked_tasks_24h', 'completed_tasks_24h',
    'failed_tasks_24h', 'new_listings_24h', 'pending_ideas', 'queued_tasks'].sort());
  assert.ok(Object.values(digestCounts).every(Number.isSafeInteger));
  assert.equal(validAgentTaskTimings(task_timing), true);
  assert.equal(await repo.completeAgentDailyDigestTask({ reportDate: digestDate, claimToken: digestClaim.claim_token,
    metrics: digestMetrics, summary: 'Синтетический агрегированный digest.' }), true);
  assert.equal(await repo.completeAgentDailyDigestTask({ reportDate: digestDate, claimToken: digestClaim.claim_token,
    metrics: digestMetrics, summary: 'Повторное завершение запрещено.' }), false,
  'a completed task cannot be completed again with a stale lease token');
  const savedDigest = await sql`SELECT status, metrics_json, summary FROM fam_agent_daily_digest_tasks WHERE report_date = ${digestDate};`;
  assert.equal(savedDigest?.[0]?.[0]?.status, 'completed');
  assert.deepEqual(JSON.parse(savedDigest[0][0].metrics_json), digestMetrics);
  assert.equal(savedDigest[0][0].summary, 'Синтетический агрегированный digest.');
  assert.equal(await repo.recordSiteError({ eventCode: 'js_runtime', pageArea: 'other', occurredAt: new Date('2026-11-14T12:34:00.000Z') }), 1);
  assert.equal(await repo.recordSiteError({ eventCode: 'js_runtime', pageArea: 'other', occurredAt: new Date('2026-11-14T12:59:00.000Z') }), 2);
  assert.equal(await repo.recordSiteError({ eventCode: 'js_runtime', pageArea: 'other', occurredAt: new Date('2026-11-14T13:00:00.000Z') }), 1);
  const siteErrorBuckets = await sql`SELECT hour_bucket, event_code, page_area, event_count FROM fam_site_error_counts WHERE event_code = 'js_runtime' AND page_area = 'other' ORDER BY hour_bucket ASC;`;
  assert.deepEqual(siteErrorBuckets?.[0] ?? [], [
    { hour_bucket: new Date('2026-11-14T12:00:00.000Z'), event_code: 'js_runtime', page_area: 'other', event_count: 2 },
    { hour_bucket: new Date('2026-11-14T13:00:00.000Z'), event_code: 'js_runtime', page_area: 'other', event_count: 1 },
  ]);
  const alertBucket = new Date();
  alertBucket.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 3; i++) {
    const occurredAt = new Date(alertBucket.getTime() + i * 60_000);
    await repo.recordSiteError({ eventCode: 'database_request_failed', pageArea: 'database', occurredAt });
  }
  for (let i = 0; i < 10; i++) {
    const occurredAt = new Date(alertBucket.getTime() + i * 60_000);
    await repo.recordSiteError({ eventCode: 'unhandled_rejection', pageArea: 'other', occurredAt });
  }  const technicalAlerts = await repo.listSiteErrorAlerts();
  assert.deepEqual(technicalAlerts, [
    { hour_bucket: alertBucket, event_code: 'unhandled_rejection', page_area: 'other', event_count: 10, severity: 'warning' },
    { hour_bucket: alertBucket, event_code: 'database_request_failed', page_area: 'database', event_count: 3, severity: 'critical' },
  ]);
  const digestSlotKey = getSiteErrorDigestSlot(new Date());
  assert.deepEqual(await repo.enqueueSiteErrorDigestTask(digestSlotKey), { created: true, status: 'queued' });
  assert.deepEqual(await repo.enqueueSiteErrorDigestTask(digestSlotKey), { created: false, status: 'queued' },
    'only one aggregate site error digest task is queued per UTC hour at minute 30');
  const siteErrorClaim = await repo.claimSiteErrorDigestTask('synthetic-site-error-worker');
  assert.equal(siteErrorClaim.digest_slot, digestSlotKey);
  assert.match(siteErrorClaim.claim_token, /^[0-9a-f-]{36}$/i);
  assert.equal(await repo.claimSiteErrorDigestTask('second-site-error-worker'), null,
    'a live lease prevents another worker from claiming the digest');
  const siteErrorMetrics = await repo.getSiteErrorDigestMetrics();
  assert.equal(siteErrorMetrics.total_events_24h, 13);
  assert.equal(siteErrorMetrics.events_last_hour, 13);
  assert.deepEqual(siteErrorMetrics.events, [
    { event_code: 'unhandled_rejection', page_area: 'other', occurrences: 10 },
    { event_code: 'database_request_failed', page_area: 'database', occurrences: 3 },
  ]);
  assert.equal(await repo.completeSiteErrorDigestTask({ digestSlot: digestSlotKey, claimToken: siteErrorClaim.claim_token,
    metrics: siteErrorMetrics, summary: 'Синтетическая агрегированная сводка ошибок.' }), true);
  assert.equal(await repo.completeSiteErrorDigestTask({ digestSlot: digestSlotKey, claimToken: siteErrorClaim.claim_token,
    metrics: siteErrorMetrics, summary: 'Повторная запись запрещена.' }), false, 'a completed task rejects a stale lease token');
  const savedSiteErrorDigest = await sql`SELECT status, metrics_json, summary FROM fam_site_error_digest_tasks WHERE digest_slot = ${digestSlotKey};`;
  assert.equal(savedSiteErrorDigest?.[0]?.[0]?.status, 'completed');
  assert.deepEqual(JSON.parse(savedSiteErrorDigest[0][0].metrics_json), siteErrorMetrics);
  assert.doesNotMatch(savedSiteErrorDigest[0][0].summary, /student|user_id|https?:|stack|телефон|почта/i);
  const backgroundQueueHealth = await repo.getRuBackgroundQueueHealth();
  assert.equal(backgroundQueueHealth.content_read, false);
  assert.equal(backgroundQueueHealth.queues.daily_reports.statuses.completed, 1);
  assert.equal(backgroundQueueHealth.queues.site_error_digests.statuses.completed, 1);
  assert.equal(backgroundQueueHealth.queues.daily_reports.expired_leases, 0);
  assert.equal(backgroundQueueHealth.queues.site_error_digests.expired_leases, 0);  await repo.saveSchoolAgentReport({ schoolId: 'synthetic-school', date: '2026-11-14',
    summary: 'Синтетическая сводка без пользовательских данных', metrics: agentMetrics });
  const syntheticIdeaId = 'a'.repeat(64);
  const insertedSyntheticAgentIdea = await repo.createSchoolAgentIdea({ id: syntheticIdeaId, schoolId: 'synthetic-school', date: '2026-11-14', count: 1,
    rule: { key: 'integration_review', title: 'Проверить синтетический сигнал', summary: () => 'Только синтетическая проверка.',
      benefit: 'Проверка YDB.', evidence: () => 'Синтетическая агрегированная запись.', proposedBy: 'integration_test' } });
  assert.equal(insertedSyntheticAgentIdea, true);
  assert.equal(await repo.createSchoolAgentIdea({ id: syntheticIdeaId, schoolId: 'synthetic-school', date: '2026-11-14', count: 1,
    rule: { key: 'integration_review', title: 'Проверить синтетический сигнал', summary: () => 'Повтор не должен создавать дубль.',
      benefit: 'Проверка YDB.', evidence: () => 'Синтетическая агрегированная запись.', proposedBy: 'integration_test' } }), false,
  'daily reruns must not duplicate a same-school same-day rule proposal');
  const agentDashboard = await listingsApi(apiRequest('GET', '/api/v1/school/admin/agent-dashboard', 'synthetic-admin'));
  assert.equal(agentDashboard.status, 200);
  assert.equal(agentDashboard.body.report.summary, 'Синтетическая сводка без пользовательских данных');
  assert.ok(agentDashboard.body.ideas.some(idea => idea.id === syntheticIdeaId));
  const otherSchoolAgentDashboard = await listingsApi(apiRequest('GET', '/api/v1/school/admin/agent-dashboard', 'synthetic-lyceum-admin'));
  assert.equal(otherSchoolAgentDashboard.status, 200);
  assert.equal(otherSchoolAgentDashboard.body.ideas.some(idea => idea.id === syntheticIdeaId), false);
  const reviewedAgentIdea = await listingsApi(apiRequest('PATCH', `/api/v1/school/admin/agent-ideas/${syntheticIdeaId}`, 'synthetic-admin', { decision: 'approve' }));
  assert.deepEqual(reviewedAgentIdea, { status: 200, body: { ok: true, status: 'approved' } });
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/school/admin/agent-ideas/${syntheticIdeaId}`, 'synthetic-admin', { decision: 'reject' }))).status, 409);
  const suspensionTargets = await listingsApi(apiRequest('GET', '/api/v1/suspensions/targets', 'synthetic-admin'));
  assert.equal(suspensionTargets.status, 200);
  assert.equal(suspensionTargets.body.targets.some(row => row.id === '22222222-2222-4222-8222-222222222222'), false,
    'suspension target directory never includes another school');
  assert.equal(suspensionTargets.body.targets.some(row => row.id === '33333333-3333-4333-8333-333333333333'), false,
    'administrator cannot suspend self');
  const suspensionIssue = await listingsApi(apiRequest('PATCH', '/api/v1/suspensions/11111111-1111-4111-8111-111111111111', 'synthetic-admin', {
    action: 'issue', duration_hours: 24, reason: 'Repeatedly disrupted the shared school board.',
  }));  assert.equal(suspensionIssue.status, 201);
  assert.equal(suspensionIssue.body.suspension.target_role, 'student');
  const openSuspension = await sql`SELECT suspension_id FROM fam_account_suspension_open WHERE target_id = '11111111-1111-4111-8111-111111111111';`;
  assert.equal(openSuspension[0][0].suspension_id, suspensionIssue.body.suspension.suspension_id);
  assert.equal((await listingsApi(apiRequest('PATCH', '/api/v1/suspensions/11111111-1111-4111-8111-111111111111', 'synthetic-admin', {
    action: 'issue', duration_hours: 72, reason: 'Repeatedly disrupted the shared school board.',
  }))).status, 409, 'a second active restriction cannot be issued');
  const suspensionAudit = await sql`SELECT action, duration_hours FROM fam_account_suspension_audit WHERE target_id = '11111111-1111-4111-8111-111111111111';`;
  assert.equal(suspensionAudit[0].length, 1);
  assert.equal(suspensionAudit[0][0].action, 'issued');
  const suspensionLift = await listingsApi(apiRequest('PATCH', '/api/v1/suspensions/11111111-1111-4111-8111-111111111111', 'synthetic-admin', { action: 'lift' }));
  assert.equal(suspensionLift.status, 200);
  const liftedRecord = await sql`SELECT status, lifted_by FROM fam_account_suspensions WHERE suspension_id = ${suspensionIssue.body.suspension.suspension_id};`;
  assert.equal(liftedRecord[0][0].status, 'lifted');
  assert.equal(liftedRecord[0][0].lifted_by, '33333333-3333-4333-8333-333333333333');
  const clearedSuspension = await sql`SELECT suspension_id FROM fam_account_suspension_open WHERE target_id = '11111111-1111-4111-8111-111111111111';`;
  assert.equal(clearedSuspension[0].length, 0, 'lifting removes the open key atomically with the audit record');
  const finalSuspensionAudit = await sql`SELECT action FROM fam_account_suspension_audit WHERE target_id = '11111111-1111-4111-8111-111111111111' ORDER BY created_at ASC;`;
  assert.deepEqual(finalSuspensionAudit[0].map(row => row.action), ['issued', 'lifted']);
  const staleAdminAuth = await listingsApi(apiRequest('PATCH', '/api/v1/suspensions/11111111-1111-4111-8111-111111111111', 'synthetic-stale-admin', { action: 'lift' }));
  assert.equal(staleAdminAuth.status, 403);
  const roleTargets = await listingsApi(apiRequest('GET', '/api/v1/role-management/targets', 'synthetic-admin'));
  assert.equal(roleTargets.status, 200);
  assert.ok(roleTargets.body.targets.some(row => row.id === '77777777-7777-4777-8777-777777777777'));
  assert.ok(!roleTargets.body.targets.some(row => row.id === '33333333-3333-4333-8333-333333333333'), 'administrator cannot demote self');
  const revokeCouncilRole = await listingsApi(apiRequest('PATCH', '/api/v1/role-management/77777777-7777-4777-8777-777777777777', 'synthetic-admin', { action: 'revoke' }));
  assert.deepEqual(revokeCouncilRole, { status: 200, body: { ok: true, target_id: '77777777-7777-4777-8777-777777777777', previous_role: 'council_member', role: 'student' } });
  assert.equal((await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-role-target' })).role, 'student');
  const revokedAudit = await sql`SELECT action, previous_role FROM fam_school_admin_audit WHERE target_id = '77777777-7777-4777-8777-777777777777';`;
  assert.equal(revokedAudit[0][0].action, 'role_revoked');  assert.equal(revokedAudit[0][0].previous_role, 'council_member');
  const revokeSecondAdmin = await listingsApi(apiRequest('PATCH', '/api/v1/role-management/88888888-8888-4888-8888-888888888888', 'synthetic-admin', { action: 'revoke' }));
  assert.deepEqual(revokeSecondAdmin, { status: 200, body: { ok: true, target_id: '88888888-8888-4888-8888-888888888888', previous_role: 'school_admin', role: 'student' } });
  assert.equal((await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-admin-target' })).role, 'student');
  const deniedStaleRevoke = await listingsApi(apiRequest('PATCH', '/api/v1/role-management/88888888-8888-4888-8888-888888888888', 'synthetic-stale-admin', { action: 'revoke' }));
  assert.equal(deniedStaleRevoke.status, 403, 'role revocation requires recent authentication');
  const otherSchoolRevoke = await listingsApi(apiRequest('PATCH', '/api/v1/role-management/44444444-4444-4444-8444-444444444444', 'synthetic-admin', { action: 'revoke' }));
  assert.equal(otherSchoolRevoke.status, 404, 'role revocation cannot cross school boundaries');
  const pulseAnnouncement = await listingsApi(apiRequest('POST', '/api/v1/pulse/announcements', 'synthetic-admin', {
    title: 'Проверка школьной доски', body: 'Встреча состоится в пятницу', kind: 'news', school_id: 'other-school', author_id: '22222222-2222-4222-8222-222222222222',
  }));
  assert.equal(pulseAnnouncement.status, 201, JSON.stringify(pulseAnnouncement.body));
  const longOpenEventDescription = 'Открытое школьное событие. '.repeat(30);
  await sql`INSERT INTO fam_listings (id, user_id, school_id, title, description, category, price_text,
      is_event, event_date, event_time, event_type, max_seats, image_key, photo_status, status, created_at)
    VALUES ('synthetic-open-event', 'synthetic-user', 'synthetic-school', 'Открытый день школы', ${longOpenEventDescription},
      'Мероприятия', 'Бесплатно', true, '2099-12-31', '12:00', 'open', 0, '', 'none', 'active', CurrentUtcTimestamp());`;
  await sql`INSERT INTO fam_listings (id, user_id, school_id, title, description, category, price_text,
      is_event, event_date, event_time, event_type, max_seats, image_key, photo_status, status, created_at)
    VALUES ('synthetic-limited-event', 'synthetic-user', 'synthetic-school', 'Событие с местами', 'Закрытая регистрация',
      'Мероприятия', 'Бесплатно', true, '2099-12-31', '12:00', 'open', 10, '', 'none', 'active', CurrentUtcTimestamp());`;
  await sql`INSERT INTO fam_listings (id, user_id, school_id, title, description, category, price_text,
      is_event, event_date, event_time, event_type, max_seats, image_key, photo_status, status, created_at)
    VALUES ('synthetic-expired-event', 'synthetic-user', 'synthetic-school', 'Прошедшее событие', 'Дата уже прошла',
      'Мероприятия', 'Бесплатно', true, '2000-01-01', '12:00', 'open', 0, '', 'none', 'active', CurrentUtcTimestamp());`;
  const pulsePoll = await listingsApi(apiRequest('POST', '/api/v1/pulse/polls', 'synthetic-council', {
    question: 'Какую книгу обсудим?', options: ['Сказки', 'Фантастика', 'Приключения', 'Детектив', 'Научная фантастика', 'Поэзия', 'История', 'Другое'],
  }));
  assert.equal(pulsePoll.status, 201);
  const invalidPulsePoll = await listingsApi(apiRequest('POST', '/api/v1/pulse/polls', 'synthetic-council', {
    question: 'Какую книгу обсудим?', options: ['Сказки', ' сказки '],
  }));
  assert.equal(invalidPulsePoll.status, 400);
  const pulseRead = await listingsApi(apiRequest('GET', '/api/v1/pulse', 'synthetic-registrant'));
  assert.equal(pulseRead.status, 200);
  assert.ok(pulseRead.body.announcements.some(row => row.id === pulseAnnouncement.body.id));
  assert.equal(pulseRead.body.announcements[0].author_id, undefined, 'school pulse never exposes author identity');
  const openEvent = pulseRead.body.announcements.find(row => row.id === 'synthetic-open-event');
  assert.equal(openEvent?.kind, 'open_event', 'active no-capacity event is included in school pulse');
  assert.equal(openEvent.event_date, '2099-12-31');
  assert.ok(Array.from(openEvent.body).length <= 450, 'event description is capped by Unicode characters');
  assert.equal(pulseRead.body.announcements.some(row => row.id === 'synthetic-limited-event'), false,
    'events with a seat limit do not enter open-event feed');
  assert.equal(pulseRead.body.announcements.some(row => row.id === 'synthetic-expired-event'), false,
    'past events do not enter the feed');
  assert.ok(pulseRead.body.polls.some(row => row.id === pulsePoll.body.id));
  const pollVoters = ['synthetic-user', 'synthetic-registrant', 'synthetic-role-student', 'synthetic-admin', 'synthetic-council'];
  for (const [index, token] of pollVoters.entries()) {
    const vote = await listingsApi(apiRequest('POST', `/api/v1/pulse/polls/${pulsePoll.body.id}/votes`, token, { choice_index: index === 4 ? 7 : index * 2 }));
    assert.equal(vote.status, 201);
  }  const duplicatePollVote = await listingsApi(apiRequest('POST', `/api/v1/pulse/polls/${pulsePoll.body.id}/votes`, 'synthetic-registrant', { choice_index: 0 }));
  assert.equal(duplicatePollVote.status, 409);
  const invalidUpperPollVote = await listingsApi(apiRequest('POST', `/api/v1/pulse/polls/${pulsePoll.body.id}/votes`, 'synthetic-admin', { choice_index: 8 }));
  assert.equal(invalidUpperPollVote.status, 400);
  const otherSchoolPulse = await listingsApi(apiRequest('GET', '/api/v1/pulse', 'synthetic-other-school'));
  assert.equal(otherSchoolPulse.status, 200);
  assert.equal(otherSchoolPulse.body.announcements.length, 0, 'school pulse feed cannot cross school boundaries');
  const pulseAfterVotes = await listingsApi(apiRequest('GET', '/api/v1/pulse', 'synthetic-registrant'));
  const visiblePoll = pulseAfterVotes.body.polls.find(row => row.id === pulsePoll.body.id);
  assert.equal(visiblePoll.total_votes, 5);
  assert.deepEqual(visiblePoll.counts, [1, 0, 1, 0, 1, 0, 1, 1], 'eight-choice totals appear only after five synthetic votes');
  assert.equal(visiblePoll.my_vote, 2);
  const deletionRequest = await listingsApi(apiRequest('POST', '/api/v1/deletion-requests', 'synthetic-council', {
    target_id: '11111111-1111-4111-8111-111111111111', reason_code: 'spam',
    reason: 'Repeated unrelated posts in the school group.',
  }));
  assert.equal(deletionRequest.status, 202);
  assert.equal(deletionRequest.body.already_exists, false);
  const duplicateDeletionRequest = await listingsApi(apiRequest('POST', '/api/v1/deletion-requests', 'synthetic-council', {
    target_id: '11111111-1111-4111-8111-111111111111', reason_code: 'spam',
    reason: 'Repeated unrelated posts in the school group.',
  }));
  assert.equal(duplicateDeletionRequest.status, 200);
  assert.equal(duplicateDeletionRequest.body.request_id, deletionRequest.body.request_id);
  const deletionQueue = await listingsApi(apiRequest('GET', '/api/v1/deletion-requests/review', 'synthetic-admin'));
  assert.equal(deletionQueue.status, 200);
  assert.equal(deletionQueue.body.requests.length, 1);
  assert.equal(Object.hasOwn(deletionQueue.body.requests[0], 'issuer'), false);
  const ownDeletionRequests = await listingsApi(apiRequest('GET', '/api/v1/deletion-requests', 'synthetic-council'));
  assert.equal(ownDeletionRequests.status, 200);
  assert.equal(ownDeletionRequests.body.requests.length, 1);
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/deletion-requests/review', 'synthetic-lyceum-admin'))).body.requests.length, 0,    'the review queue is restricted to the administrator school');
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/deletion-requests/${deletionRequest.body.request_id}`, 'synthetic-admin', {
    decision: 'reject', review_note: 'Проверено в тестовой школе',
  })), { status: 200, body: { ok: true, status: 'rejected' } });
  const updatedOwnDeletionRequests = await listingsApi(apiRequest('GET', '/api/v1/deletion-requests', 'synthetic-council'));
  assert.equal(updatedOwnDeletionRequests.body.requests[0].status, 'rejected');
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/deletion-requests/review', 'synthetic-admin'))).body.requests.length, 0);
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/deletion-requests/review', 'synthetic-registrant'))).status, 403);
  assert.equal((await listingsApi(apiRequest('POST', '/api/v1/deletion-requests', 'synthetic-registrant', {
    target_id: '11111111-1111-4111-8111-111111111111', reason_code: 'spam', reason: 'Repeated unrelated posts in group.',
  }))).status, 403);
  console.log('YDB_ACCOUNT_DELETION_REQUEST_PASS: council submission/history, school-scoped admin queue/rejection, duplicate guard, and role enforcement');
  assert.equal((await listingsApi(apiRequest('POST', '/api/v1/profile-requests', 'synthetic-new-student', {
    school_id: 'lyceum_3', first_name: 'Тест', last_name: 'Профиль', class_name: '7Б', role: 'school_admin',
  }))).status, 403, 'an unverified identity cannot create a school profile request');
  const sendProfileEmail = await listingsApi(apiRequest('POST', '/api/v1/profile-requests/email-verification', 'synthetic-new-student', { action: 'send' }),
    { token: { access_token: 'synthetic-yandex-function-iam-token-0123456789' } });
  assert.deepEqual(sendProfileEmail, { status: 202, body: { ok: true, sent: true, already_verified: false } });
  assert.deepEqual({ to: syntheticVerificationEmail.to, code: syntheticVerificationEmail.code },
    { to: 'new-student@synthetic.example', code: '135790' });
  const storedProfileChallenge = await sql`SELECT email_digest, code_digest FROM fam_role_email_verifications
    WHERE issuer = 'https://issuer.synthetic' AND subject = 'subject-new' LIMIT 1;`;
  assert.match(storedProfileChallenge[0][0].email_digest, /^[a-f0-9]{64}$/);
  assert.match(storedProfileChallenge[0][0].code_digest, /^[a-f0-9]{64}$/);
  assert.equal(storedProfileChallenge[0][0].email_digest.includes('new-student@synthetic.example'), false);
  assert.equal(storedProfileChallenge[0][0].code_digest.includes('135790'), false);
  assert.deepEqual(await listingsApi(apiRequest('POST', '/api/v1/profile-requests/email-verification', 'synthetic-new-student', { action: 'verify', code: '135790' })),
    { status: 200, body: { ok: true, email_verified: true } });
  console.log('YDB_PROFILE_EMAIL_VERIFICATION_PASS: unverified identity is blocked, synthetic code verifies, and YDB stores only HMAC digests');
  const profileSubmission = await listingsApi(apiRequest('POST', '/api/v1/profile-requests', 'synthetic-new-student', {
    school_id: 'lyceum_3', first_name: 'Тест', last_name: 'Профиль', class_name: '7Б',
    person_type: 'student', role: 'school_admin',
  }));
  assert.equal(profileSubmission.status, 202, JSON.stringify(profileSubmission));
  assert.equal(profileSubmission.body.status, 'pending');
  const privateProfileStatus = await listingsApi(apiRequest('GET', '/api/v1/profile-requests', 'synthetic-new-student'));
  assert.equal(privateProfileStatus.status, 200);
  assert.equal(privateProfileStatus.body.request.status, 'pending');
  assert.deepEqual(Object.keys(privateProfileStatus.body.request).sort(), ['created_at', 'request_id', 'school_id', 'status']);
  assert.equal(await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-new' }), null,
    'an access request alone never creates a profile');
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/profile-requests/review', 'synthetic-student'))).status, 403,
    'students cannot read access requests');
  const profileQueue = await listingsApi(apiRequest('GET', '/api/v1/profile-requests/review', 'synthetic-lyceum-admin'));
  assert.equal(profileQueue.status, 200);
  const profileRequest = profileQueue.body.requests.find(row => row.first_name === 'Тест' && row.last_name === 'Профиль');
  assert.ok(profileRequest);
  assert.equal(Object.hasOwn(profileRequest, 'subject'), false, 'review queue omits external identity subjects');  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/profile-requests/${profileRequest.request_id}`, 'synthetic-admin', { decision: 'approve' }))).status, 404,
    'an administrator from another school cannot approve the request');
  const profileDecision = await listingsApi(apiRequest('PATCH', `/api/v1/profile-requests/${profileRequest.request_id}`, 'synthetic-lyceum-admin', { decision: 'approve' }));
  assert.deepEqual(profileDecision, { status: 200, body: { ok: true, status: 'approved' } });
  const approvedActor = await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-new' });
  assert.ok(approvedActor);
  assert.match(approvedActor.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual({ school_id: approvedActor.school_id, role: approvedActor.role, first_name: approvedActor.first_name,
    last_name: approvedActor.last_name, class_name: approvedActor.class_name }, {
    school_id: 'lyceum_3', role: 'student', first_name: 'Тест', last_name: 'Профиль', class_name: '7Б',
  });
  const unverifiedRoleSubmission = await listingsApi(apiRequest('POST', '/api/v1/role-requests', 'synthetic-role-student', { requested_role: 'Участник Ученического совета' }));
  assert.equal(unverifiedRoleSubmission.status, 403, 'school role request stays closed before the account email is verified');
  const sendRoleEmail = await listingsApi(apiRequest('POST', '/api/v1/role-requests/email-verification', 'synthetic-role-student', { action: 'send' }),
    { token: { access_token: 'synthetic-yandex-function-iam-token-0123456789' } });
  assert.deepEqual(sendRoleEmail, { status: 202, body: { ok: true, sent: true, already_verified: false } });
  assert.deepEqual({ to: syntheticVerificationEmail.to, code: syntheticVerificationEmail.code },
    { to: 'role-student@synthetic.example', code: '135790' });
  const storedChallenge = await sql`SELECT email_digest, code_digest, attempt_count FROM fam_role_email_verifications
    WHERE issuer = 'https://issuer.synthetic' AND subject = 'subject-role-student' LIMIT 1;`;
  assert.match(storedChallenge[0][0].email_digest, /^[a-f0-9]{64}$/);
  assert.match(storedChallenge[0][0].code_digest, /^[a-f0-9]{64}$/);
  assert.equal(storedChallenge[0][0].code_digest.includes('135790'), false);
  assert.equal(storedChallenge[0][0].email_digest.includes('role-student@synthetic.example'), false);
  const verifyRoleEmail = await listingsApi(apiRequest('POST', '/api/v1/role-requests/email-verification', 'synthetic-role-student', { action: 'verify', code: '135790' }));
  assert.deepEqual(verifyRoleEmail, { status: 200, body: { ok: true, email_verified: true } });
  const roleSubmission = await listingsApi(apiRequest('POST', '/api/v1/role-requests', 'synthetic-role-student', { requested_role: 'Участник Ученического совета' }));
  assert.equal(roleSubmission.status, 202, 'a verified student may request a fixed school role');
  const roleStatus = await listingsApi(apiRequest('GET', '/api/v1/role-requests', 'synthetic-role-student'));
  assert.equal(roleStatus.body.role, 'student');
  assert.equal(roleStatus.body.request.request_id, roleSubmission.body.request_id);
  await sql`UPDATE fam_user_profiles SET first_name = 'Тест', last_name = 'Заявитель', class_name = '8А'
    WHERE user_id = '55555555-5555-4555-8555-555555555555';`;
  const roleQueue = await listingsApi(apiRequest('GET', '/api/v1/role-requests/review', 'synthetic-admin'));
  assert.equal(roleQueue.status, 200);
  const roleRequest = roleQueue.body.requests.find(row => row.request_id === roleSubmission.body.request_id);
  assert.ok(roleRequest);
  assert.equal(roleRequest.requested_role, 'council_member');
  assert.deepEqual(roleRequest, { request_id: roleSubmission.body.request_id, account_code: '555555', applicant_name: 'Тест Заявитель',
    class_name: '8А', requested_role: 'council_member', status: 'pending', created_at: roleRequest.created_at,
    review_started_at: null, review_started_by_me: false });
  assert.equal(Object.hasOwn(roleRequest, 'user_id'), false, 'same-school reviewer gets a short account code instead of the full Yandex-linked ID');
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/role-requests/${roleRequest.request_id}`, 'synthetic-lyceum-admin', { action: 'start_review' }))).status, 409,
    'a different school cannot claim the role request');
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/role-requests/${roleRequest.request_id}`, 'synthetic-admin', { action: 'start_review' }))).status, 200);
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/role-requests/${roleRequest.request_id}`, 'synthetic-admin', { decision: 'approve' })),
    { status: 200, body: { ok: true, status: 'approved' } });
  const elevatedActor = await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-role-student' });
  assert.equal(elevatedActor.role, 'council_member', 'only the same-school administrator decision grants the role');
  const elevatedRoleStatus = await listingsApi(apiRequest('GET', '/api/v1/role-requests', 'synthetic-role-student'));  assert.equal(elevatedRoleStatus.body.role, 'council_member', 'the profile UI can refresh its database-backed role after approval');
  const profileEdit = await listingsApi(apiRequest('PATCH', '/api/v1/me', 'synthetic-role-student', {
    expected_revision: (await listingsApi(apiRequest('GET', '/api/v1/me', 'synthetic-role-student'))).body.profile.profile_revision,
    first_name: 'Советник', last_name: 'Тестовый', class_name: '9Б', role: 'school_admin', school_id: 'other-school', user_id: 'forged-user',
  }));
  assert.equal(profileEdit.status, 200);
  assert.deepEqual({ role: profileEdit.body.profile.role, school_id: profileEdit.body.profile.school_id,
    first_name: profileEdit.body.profile.first_name, last_name: profileEdit.body.profile.last_name, class_name: profileEdit.body.profile.class_name }, {
    role: 'council_member', school_id: 'synthetic-school', first_name: 'Советник', last_name: 'Тестовый', class_name: '9Б',
  });
  const auditRows = await sql`SELECT action, status FROM fam_school_role_request_audit WHERE request_id = ${roleRequest.request_id};`;
  assert.equal(auditRows?.[0]?.length, 3, 'submission, review claim, and decision are retained in the audit table');
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/profile-requests', 'synthetic-new-student'))).body.request.status, 'approved');
  assert.equal((await listingsApi(apiRequest('POST', '/api/v1/profile-requests', 'synthetic-new-staff', {
    school_id: 'lyceum_3', first_name: 'Тест', last_name: 'Сотрудник', person_type: 'school_staff', staff_position: 'Учитель',
  }))).status, 403, 'an unverified school employee identity cannot create a profile request');
  const sendStaffEmail = await listingsApi(apiRequest('POST', '/api/v1/profile-requests/email-verification', 'synthetic-new-staff', { action: 'send' }),
    { token: { access_token: 'synthetic-yandex-function-iam-token-0123456789' } });
  assert.deepEqual(sendStaffEmail, { status: 202, body: { ok: true, sent: true, already_verified: false } });
  assert.deepEqual({ to: syntheticVerificationEmail.to, code: syntheticVerificationEmail.code },
    { to: 'new-staff@synthetic.example', code: '135790' });
  assert.deepEqual(await listingsApi(apiRequest('POST', '/api/v1/profile-requests/email-verification', 'synthetic-new-staff', { action: 'verify', code: '135790' })),
    { status: 200, body: { ok: true, email_verified: true } });
  const staffProfileSubmission = await listingsApi(apiRequest('POST', '/api/v1/profile-requests', 'synthetic-new-staff', {
    school_id: 'lyceum_3', first_name: 'Тест', last_name: 'Сотрудник', person_type: 'school_staff', staff_position: 'Учитель',
  }));
  assert.equal(staffProfileSubmission.status, 202);
  const staffRequest = (await listingsApi(apiRequest('GET', '/api/v1/profile-requests/review', 'synthetic-lyceum-admin')))
    .body.requests.find(row => row.first_name === 'Тест' && row.last_name === 'Сотрудник');
  assert.equal(staffRequest.person_type, 'school_staff');
  assert.equal(staffRequest.staff_position, 'Учитель');
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/profile-requests/${staffRequest.request_id}`, 'synthetic-lyceum-admin', { decision: 'approve' }))).status, 200);
  const pendingStaff = await listingsApi(apiRequest('GET', '/api/v1/staff-verifications', 'synthetic-lyceum-admin'));
  assert.equal(pendingStaff.status, 200);
  const staffToVerify = pendingStaff.body.requests.find(row => row.first_name === 'Тест' && row.last_name === 'Сотрудник');
  assert.ok(staffToVerify);
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/staff-verifications/${staffToVerify.user_id}`, 'synthetic-lyceum-admin', { decision: 'approved' }))).status, 200);
  const verifiedStaff = await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-new-staff' });
  assert.equal(verifiedStaff.person_type, 'school_staff');
  assert.equal(verifiedStaff.staff_position, 'Учитель');
  assert.equal(verifiedStaff.staff_verification_status, 'approved');  const legacyStaffEdit = await listingsApi(apiRequest('PATCH', '/api/v1/me', 'synthetic-new-staff', {
    expected_revision: (await listingsApi(apiRequest('GET', '/api/v1/me', 'synthetic-new-staff'))).body.profile.profile_revision,
    first_name: 'Тест', last_name: 'Сотрудник после правки',
  }));
  assert.equal(legacyStaffEdit.status, 200);
  assert.equal(legacyStaffEdit.body.profile.person_type, 'school_staff');
  assert.equal(legacyStaffEdit.body.profile.staff_position, 'Учитель');
  assert.equal(legacyStaffEdit.body.profile.staff_verification_status, 'approved',
    'an older profile form that omits category fields preserves verified staff status');
  const changedStaffPosition = await listingsApi(apiRequest('PATCH', '/api/v1/me', 'synthetic-new-staff', {
    expected_revision: (await listingsApi(apiRequest('GET', '/api/v1/me', 'synthetic-new-staff'))).body.profile.profile_revision,
    first_name: 'Тест', last_name: 'Сотрудник', person_type: 'school_staff', staff_position: 'Директор', class_name: '',
  }));
  assert.equal(changedStaffPosition.status, 200);
  assert.equal(changedStaffPosition.body.profile.staff_verification_status, 'pending',
    'changing a verified staff position requires school administrator review again');
  // Exercise the actual HTTP routing, JSON serialization and YDB-backed
  // authorization together. The identity provider is synthetic in this test.
  const httpServer = createServer({ listingsApi });
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  let approvedListingId;
  try {
    const origin = `http://127.0.0.1:${httpServer.address().port}`;
    const request = async (method, path, token, body) => {
      const response = await fetch(origin + path, { method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    };
    const page = await fetch(origin + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /shell-bootstrap\.js/);
    const apiSubmission = await request('POST', '/api/v1/listings', 'synthetic-student', {
      title: 'Обмен учебниками', description: 'Синтетическое объявление для интеграционной проверки', category: 'Учёба',
    });
    assert.equal(apiSubmission.status, 201);
    assert.equal(apiSubmission.body.status, 'pending');
    const listingId = apiSubmission.body.id;
    approvedListingId = listingId;
    const before = await request('GET', '/api/v1/listings', 'synthetic-student');
    assert.equal(before.status, 200);
    assert.equal(before.body.listings.some(row => row.id === listingId), false);
    assert.equal((await request('PATCH', `/api/v1/listings/${listingId}/moderation`, 'synthetic-student',
      { decision: 'approve' })).status, 403);
    const approval = await request('PATCH', `/api/v1/listings/${listingId}/moderation`, 'synthetic-admin',
      { decision: 'approve' });
    assert.deepEqual(approval, { status: 200, body: { ok: true, status: 'active' } });
    const after = await request('GET', '/api/v1/listings', 'synthetic-student');
    assert.equal(after.status, 200);
    assert.equal(after.body.listings.some(row => row.id === listingId), true);
  } finally {
    await new Promise((resolve, reject) => httpServer.close(error => error ? reject(error) : resolve()));
  }
  const title = "Синтетическая книга'); DELETE FROM fam_listings; --";
  const listing = await repo.createListing({ user_id: 'synthetic-user', school_id: 'synthetic-school', title,
    description: 'Учебник', category: 'Учёба', price_text: 'Бесплатно', is_event: false,
    event_date: null, event_time: null, event_type: null, max_seats: 0, status: 'pending' });
  const sets = await sql`SELECT id, user_id, school_id, title, status FROM fam_listings WHERE id = ${listing.id};`;  assert.equal(sets[0].length, 1);
  assert.equal(sets[0][0].title, title);
  assert.equal(sets[0][0].user_id, 'synthetic-user');
  assert.equal(sets[0][0].school_id, 'synthetic-school');
  assert.equal(sets[0][0].status, 'pending');
  assert.equal(await repo.setFavorite('synthetic-user', listing.id, true, 'synthetic-school'), false, 'pending listings cannot be favorited');
  const beforeDirectModeration = await repo.listActiveListings('synthetic-school');
  assert.equal(beforeDirectModeration.some(row => row.id === approvedListingId), true,
    'the separately API-approved item remains public');
  assert.equal(beforeDirectModeration.some(row => row.id === listing.id), false, 'pending content must not appear publicly');
  assert.equal(await repo.moderateListing(listing.id, 'other-school', '33333333-3333-4333-8333-333333333333', 'active'), false, 'other school cannot moderate');
  assert.equal(await repo.moderateListing(listing.id, 'synthetic-school', '33333333-3333-4333-8333-333333333333', 'active'), true, 'school moderator can approve pending listing');
  const publicListings = await repo.listActiveListings('synthetic-school');
  assert.equal(publicListings.some(row => row.id === approvedListingId), true);
  const publicDirectListing = publicListings.find(row => row.id === listing.id);
  assert.ok(publicDirectListing);
  assert.deepEqual(await repo.listActiveListings('other-school'), [], 'the public feed never returns another school\'s listings');
  const notificationOwnerListing = await repo.createListing({ user_id: '11111111-1111-4111-8111-111111111111', school_id: 'synthetic-school',
    title: 'Синтетический материал для личной фильтрации уведомлений', description: 'Этот материал не должен попасть автору в новые объявления',
    category: 'Учёба', price_text: 'Бесплатно', is_event: false, event_date: null, event_time: null, event_type: null,
    max_seats: 0, status: 'pending' });
  assert.equal(await repo.moderateListing(notificationOwnerListing.id, 'synthetic-school', '33333333-3333-4333-8333-333333333333', 'active'), true);
  const schoolNotificationFeed = await listingsApi(apiRequest('GET', '/api/v1/notifications/listings', 'synthetic-registrant'));
  assert.equal(schoolNotificationFeed.status, 200);
  assert.ok(schoolNotificationFeed.body.listings.some(row => row.id === approvedListingId),
    'a member receives notifications for another active listing from their school');
  assert.ok(schoolNotificationFeed.body.listings.some(row => row.id === listing.id));
  assert.ok(!schoolNotificationFeed.body.listings.some(row => row.id === notificationOwnerListing.id),
    'the author never receives a new-listing notification for their own material');
  assert.ok(schoolNotificationFeed.body.listings.every(row => !Object.hasOwn(row, 'school_id') && !Object.hasOwn(row, 'user_id')),
    'the notification projection omits school and author identifiers');
  const otherSchoolNotificationFeed = await listingsApi(apiRequest('GET', '/api/v1/notifications/listings', 'synthetic-other-school'));
  assert.deepEqual(otherSchoolNotificationFeed, { status: 200, body: { ok: true, listings: [], has_more: false, next_cursor: null } },
    'notification query does not return another school\'s active content');
  assert.ok(await repo.deleteOwnListing('11111111-1111-4111-8111-111111111111', notificationOwnerListing.id, 'synthetic-school'),
    'remove the isolated notification fixture before unrelated own-listing assertions');
  assert.equal(await repo.getListingContactRecipient(listing.id, '11111111-1111-4111-8111-111111111111', 'synthetic-school'), 'synthetic-user',
    'a same-school member can contact the owner of an active listing');
  assert.equal(await repo.getListingContactRecipient(listing.id, 'synthetic-user', 'synthetic-school'), null,
    'listing owners cannot open a self-conversation');
  assert.equal(await repo.getListingContactRecipient(listing.id, '11111111-1111-4111-8111-111111111111', 'other-school'), null,
    'listing contact lookup cannot cross school boundaries');
  assert.equal(publicDirectListing.title, title);
  assert.equal(Object.hasOwn(publicDirectListing, 'user_id'), false);
  assert.equal(Object.hasOwn(publicDirectListing, 'school_id'), false);
  assert.equal(await repo.setFavorite('synthetic-user', listing.id, true, 'synthetic-school'), true);
  assert.deepEqual(await repo.listFavoriteIds('synthetic-user','synthetic-school'), [listing.id]);
  assert.deepEqual(await repo.listFavoriteIds('synthetic-user','other-school'), [],
    'favorites from a previous school must not be exposed in another school');
  await assert.rejects(repo.listFavoriteIds('synthetic-user'), /invalid favorite scope/);
  assert.deepEqual(await repo.lookupFavoriteIds('synthetic-user','synthetic-school',[listing.id,randomUUID()]),[listing.id]);
  assert.deepEqual(await repo.lookupFavoriteIds('synthetic-user','other-school',[listing.id]),[]);
  assert.deepEqual(await repo.lookupFavoriteIds('another-user','synthetic-school',[listing.id]),[]);
  await assert.rejects(repo.lookupFavoriteIds('synthetic-user','synthetic-school',Array(101).fill(listing.id)),/invalid favorite scope/);
  assert.equal(await repo.setFavorite('synthetic-user', listing.id, false, 'synthetic-school'), true);
  assert.deepEqual(await repo.listFavoriteIds('synthetic-user','synthetic-school'), []);

  const deletionPhotoKey = 'pending/11111111-1111-4111-8111-111111111111/cccccccc-cccc-4ccc-8ccc-cccccccccccc.webp';  await repo.registerPendingImage('11111111-1111-4111-8111-111111111111', deletionPhotoKey);
  const deletable = await repo.createListing({ user_id: '11111111-1111-4111-8111-111111111111', school_id: 'synthetic-school',
    title: 'Своё синтетическое объявление', description: 'Проверка удаления владельцем', category: 'Учёба',
    price_text: 'Бесплатно', is_event: false, max_seats: 0, image_key: deletionPhotoKey, photo_status: 'approved', status: 'pending' });
  assert.equal(await repo.moderateListing(deletable.id, 'synthetic-school', '33333333-3333-4333-8333-333333333333', 'active'), true);
  assert.equal(await repo.setFavorite('synthetic-user', deletable.id, true, 'synthetic-school'), true);
  assert.deepEqual((await listingsApi(apiRequest('GET', '/api/v1/me/listings', 'synthetic-registrant'))).body.listing_ids, [deletable.id],
    'private own-listing projection only returns the authenticated student’s active ids');
  assert.equal((await listingsApi(apiRequest('DELETE', `/api/v1/listings/${deletable.id}`, 'synthetic-student', null))).status, 404,
    'a different student cannot remove someone else’s listing');
  assert.equal((await listingsApi(apiRequest('DELETE', `/api/v1/listings/${deletable.id}`, 'synthetic-admin', null))).status, 404,
    'school staff cannot use the owner route for someone else’s listing');
  const foreignPhoto = 'pending/22222222-2222-4222-8222-222222222222/dddddddd-dddd-4ddd-8ddd-dddddddddddd.webp';
  await sql`UPDATE fam_listings SET image_key = ${foreignPhoto} WHERE id = ${deletable.id};`;
  assert.equal((await listingsApi(apiRequest('DELETE', `/api/v1/listings/${deletable.id}`, 'synthetic-registrant', null))).status, 503,
    'a corrupted foreign media reference blocks deletion');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id = ${deletable.id};`)[0].length, 1);
  assert.equal((await sql`SELECT status FROM fam_pending_media WHERE object_key = ${deletionPhotoKey};`)[0][0].status, 'linked');
  await sql`UPDATE fam_listings SET image_key = ${deletionPhotoKey} WHERE id = ${deletable.id};`;
  const ownDelete = await listingsApi(apiRequest('DELETE', `/api/v1/listings/${deletable.id}`, 'synthetic-registrant', null));
  assert.deepEqual(ownDelete, { status: 200, body: { ok: true, deleted: true, image_cleanup: 'complete' } });
  assert.deepEqual(deletedMediaKeys, [deletionPhotoKey]);
  assert.equal((await repo.listActiveListings('synthetic-school')).some(row => row.id === deletable.id), false);
  assert.deepEqual(await repo.listFavoriteIds('synthetic-user','synthetic-school'), []);
  assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${deletionPhotoKey};`)?.[0]?.length ?? 0, 0,
    'deleted listing cleanup removes its media registry entry after the object store confirms deletion');
  const idea = await repo.createIdea({ user_id: 'synthetic-user', school_id: 'synthetic-school',
    text: 'Синтетическая идея книжного обмена', ai_status: 'pending', ai_summary: 'Синтетическая идея',
    ai_reason: 'review_unavailable', admin_status: 'new' });
  const ideaRows = await sql`SELECT user_id, school_id, text, ai_status, admin_status FROM fam_ideas WHERE id = ${idea.id};`;
  assert.equal(ideaRows[0][0].user_id, 'synthetic-user');
  assert.equal(ideaRows[0][0].school_id, 'synthetic-school');
  assert.equal(ideaRows[0][0].ai_status, 'pending');
  assert.equal(ideaRows[0][0].admin_status, 'new');
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/school/ideas', 'synthetic-council'))).body.ideas
    .some(item => item.id === idea.id), false, 'council cannot read AI-pending idea text from the review queue');
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/${idea.id}/moderation`, 'synthetic-council', { decision: 'reject' }))).status,
    403, 'council cannot decide an AI-pending idea through the HTTP route');
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/${idea.id}/moderation`, 'synthetic-admin', { decision: 'approve' })),
    { status: 200, body: { ok: true, ai_status: 'approved' } });
  const reviewedIdeaRows = await sql`SELECT ai_status FROM fam_ideas WHERE id = ${idea.id};`;  assert.equal(reviewedIdeaRows[0][0].ai_status, 'approved', 'school review publishes only an explicitly approved pending idea');
  assert.ok((await listingsApi(apiRequest('GET', '/api/v1/school/ideas', 'synthetic-council'))).body.ideas
    .some(item => item.id === idea.id), 'council can see the idea after administrator approval');
  assert.equal((await sql`SELECT action FROM fam_school_content_audit WHERE entity_id = ${idea.id};`)[0][0].action,
    'idea_text_approved', 'school text decisions are auditable without recording the idea text');
  const ideaWorkflow = await listingsApi(apiRequest('GET', '/api/v1/school/ideas/workflow', 'synthetic-admin'));
  assert.equal(ideaWorkflow.status, 200);
  assert.ok(ideaWorkflow.body.ideas.some(item => item.id === idea.id), 'approved school ideas appear in the scoped workflow list');
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/workflow/${idea.id}/status`, 'synthetic-admin', { status: 'in_progress' })),
    { status: 200, body: { ok: true, admin_status: 'in_progress' } });
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/workflow/${idea.id}/status`, 'synthetic-admin', { status: 'done' })),
    { status: 200, body: { ok: true, admin_status: 'done' } });
  assert.equal((await sql`SELECT admin_status FROM fam_ideas WHERE id = ${idea.id};`)[0][0].admin_status, 'done');
  assert.deepEqual(new Set((await sql`SELECT action FROM fam_school_content_audit WHERE entity_id = ${idea.id};`)[0].map(row => row.action)),
    new Set(['idea_text_approved', 'idea_workflow_in_progress', 'idea_workflow_done']), 'status transitions are audited without storing idea text');
  // Use a real fixture listing belonging to the sender, not an unrelated profile UUID.
  const linkedListingId = listing.id;
  assert.ok(linkedListingId);
  const message = await repo.createMessage({ sender_id: 'synthetic-user', receiver_id: '11111111-1111-4111-8111-111111111111', school_id: 'synthetic-school', listing_id: linkedListingId, body: 'Синтетическое одобренное сообщение' });
  assert.match(message.id, /^[0-9a-f-]{36}$/i, 'message linked to an existing same-school participant listing is inserted');
  for (let index = 0; index < 7; index++) {
    const accepted = await repo.createMessage({ sender_id: 'synthetic-user', receiver_id: '11111111-1111-4111-8111-111111111111',
      school_id: 'synthetic-school', listing_id: linkedListingId, body: `Синтетическое сообщение ${index}` });
    assert.ok(accepted?.id, `message ${index + 2} must be accepted before counting quota`);
  }
  assert.deepEqual(await repo.createMessage({ sender_id: 'synthetic-user', receiver_id: '11111111-1111-4111-8111-111111111111',
    school_id: 'synthetic-school', listing_id: linkedListingId, body: 'Девятое синтетическое сообщение' }), { ok: false, code: 'rate_limited' });
  const messageQuota = await sql`SELECT submission_count FROM fam_submission_quotas
    WHERE user_id = 'synthetic-user' AND action = 'message' ORDER BY window_start DESC LIMIT 1;`;
  assert.equal(messageQuota?.[0]?.[0]?.submission_count, 8, 'direct messages enforce the eight-per-minute bucket');
  const messageRows = await sql`SELECT sender_id, receiver_id, school_id, listing_id, body, is_read FROM fam_messages WHERE id = ${message.id};`;
  assert.equal(messageRows[0][0].receiver_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(messageRows[0][0].school_id, 'synthetic-school');
  assert.equal(messageRows[0][0].listing_id, linkedListingId);
  assert.equal(messageRows[0][0].is_read, false);
  const ownRateLimitedMessages = await repo.listMessages('synthetic-user', 'synthetic-school');
  assert.equal(ownRateLimitedMessages.length, 8, 'the sender inbox contains all eight allowed messages');
  assert.ok(ownRateLimitedMessages.some(row => row.id === message.id));
  assert.deepEqual(await repo.listMessages('unrelated-user', 'synthetic-school'), []);
  assert.equal(await repo.markMessageRead('synthetic-user', 'synthetic-school', message.id), false, 'sender cannot mark the recipient inbox as read');
  assert.equal(await repo.markMessageRead('11111111-1111-4111-8111-111111111111', 'synthetic-school', message.id), true);
  // A separate synthetic school exercises pages beyond the old 100-row cap.
  const inboxOwner = 'abababab-abab-4aba-8aba-abababababab';
  const inboxPeer = 'bcbcbcbc-bcbc-4bcb-8bcb-bcbcbcbcbcbc';
  const otherPeer = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
  for (let start = 0; start < 106; start += 10) {
    await Promise.all(Array.from({ length: Math.min(10, 106 - start) }, (_, index) => {
      const n = start + index;
      const id = 'dddddddd-dddd-4ddd-8ddd-' + String(n + 1).padStart(12, '0');
      return sql`INSERT INTO fam_messages (id,sender_id,receiver_id,school_id,listing_id,body,is_read,created_at)
        VALUES (${id},${inboxOwner},${n === 105 ? otherPeer : inboxPeer},'synthetic-history-school','',
          ${'Synthetic history ' + n},true,Unwrap(CAST('2026-01-01T00:00:00.000000Z' AS Timestamp)));`;
    }));
  }
  const inboxFirst = await repo.listMessagesPage(inboxOwner, 'synthetic-history-school');
  const inboxNext = await repo.listMessagesPage(inboxOwner, 'synthetic-history-school', { page: 1 });
  assert.equal(inboxFirst.messages.length, 100); assert.equal(inboxFirst.has_more, true);
  assert.equal(inboxNext.messages.length, 6); assert.equal(inboxNext.has_more, false);
  assert.equal(new Set([...inboxFirst.messages, ...inboxNext.messages].map(row => row.id)).size, 106);
  assert.ok(inboxFirst.next_cursor);
  await sql`INSERT INTO fam_messages (id,sender_id,receiver_id,school_id,listing_id,body,is_read,created_at)
    VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',${inboxOwner},${otherPeer},'synthetic-history-school','',
      'New synthetic message',true,Unwrap(CAST('2026-01-02T00:00:00.000000Z' AS Timestamp))); `;
  const inboxAfterInsert = await repo.listMessagesPage(inboxOwner, 'synthetic-history-school', { before: inboxFirst.next_cursor });
  assert.deepEqual(inboxAfterInsert.messages.map(row => row.id), inboxNext.messages.map(row => row.id),
    'new messages must not shift the older page');
  const peerFirst = await repo.listMessagesPage(inboxOwner, 'synthetic-history-school', { peerId: inboxPeer });
  const peerNext = await repo.listMessagesPage(inboxOwner, 'synthetic-history-school', { peerId: inboxPeer, page: 1 });
  assert.equal(peerFirst.has_more, true); assert.equal(peerNext.messages.length, 5);
  assert.ok([...peerFirst.messages, ...peerNext.messages].every(row => row.receiver_id === inboxPeer));
  assert.deepEqual(await repo.listMessagesPage(inboxOwner, 'other-school'), { messages: [], has_more: false, next_cursor: null });
  const readRows = await sql`SELECT is_read FROM fam_messages WHERE id = ${message.id};`;
  assert.equal(readRows[0][0].is_read, true);
  assert.deepEqual(await repo.createMessage({ sender_id: 'synthetic-user', receiver_id: '22222222-2222-4222-8222-222222222222', school_id: 'synthetic-school', body: 'cross-school synthetic' }),
    { ok: false, code: 'recipient_unavailable' });

  await sql`DELETE FROM fam_submission_quotas WHERE user_id = 'synthetic-user' AND action = 'message';`;
  const messageServer = createServer({ listingsApi });
  await new Promise((resolve, reject) => {
    messageServer.once('error', reject);
    messageServer.listen(0, '127.0.0.1', resolve);
  });
  try {
  const origin = `http://127.0.0.1:${messageServer.address().port}`;
  const request = async (method, path, token, body) => {
    const response = await fetch(origin + path, { method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const pendingMessageResponse = await request('POST', '/api/v1/messages', 'synthetic-user', {
    receiver_id: '11111111-1111-4111-8111-111111111111', body: 'Синтетическое сообщение ожидает школьной проверки',
  });
  assert.equal(pendingMessageResponse.status, 201);
  assert.deepEqual({ ok: pendingMessageResponse.body.ok, status: pendingMessageResponse.body.status }, { ok: true, status: 'pending' });
  const pendingMessageQuota = await sql`SELECT submission_count FROM fam_submission_quotas
    WHERE user_id = 'synthetic-user' AND action = 'message' ORDER BY window_start DESC LIMIT 1;`;
  assert.equal(pendingMessageQuota?.[0]?.[0]?.submission_count, 1,
    'manual-review messages consume the same source-compatible message quota');
  const pendingMessageId = pendingMessageResponse.body.id;
  assert.equal((await repo.listMessages('11111111-1111-4111-8111-111111111111', 'synthetic-school')).some(row => row.id === pendingMessageId), false,
    'recipient inbox cannot see messages awaiting review');
  assert.equal((await repo.listPendingMessages('synthetic-school')).some(row => row.id === pendingMessageId), true);
  assert.equal((await repo.listPendingMessages('lyceum_3')).some(row => row.id === pendingMessageId), false,
    'pending messages are school-scoped');
  assert.equal(await repo.decidePendingMessage({ messageId: pendingMessageId, schoolId: 'synthetic-school', reviewerId: '44444444-4444-4444-8444-444444444444', decision: 'approve' }), false,    'an administrator from another school cannot approve the message');
  const beforeDelivery = await request('GET', '/api/v1/messages', 'synthetic-registrant');
  assert.equal(beforeDelivery.status, 200);
  assert.equal(beforeDelivery.body.messages.some(row => row.id === pendingMessageId), false);
  assert.equal((await request('GET', '/api/v1/messages/moderation', 'synthetic-registrant')).status, 403);
  const messageReviewQueue = await request('GET', '/api/v1/messages/moderation', 'synthetic-admin');
  assert.equal(messageReviewQueue.status, 200);
  assert.equal(messageReviewQueue.body.messages.some(row => row.id === pendingMessageId), true);
  const messageReview = await request('PATCH', `/api/v1/messages/moderation/${pendingMessageId}`, 'synthetic-admin', { decision: 'approve' });
  assert.equal(messageReview.status, 200);
  assert.equal((await repo.listPendingMessages('synthetic-school')).some(row => row.id === pendingMessageId), false);
  assert.equal((await repo.listMessages('11111111-1111-4111-8111-111111111111', 'synthetic-school')).some(row => row.id === pendingMessageId), true,
    'approved message is atomically delivered to the recipient inbox');
  const delivered = await request('GET', '/api/v1/messages', 'synthetic-registrant');
  assert.equal(delivered.status, 200);
  assert.equal(delivered.body.messages.some(row => row.id === pendingMessageId), true);
  assert.equal((await request('PATCH', `/api/v1/messages/${pendingMessageId}/read`, 'synthetic-registrant')).status, 200);
  } finally {
    await new Promise((resolve, reject) => messageServer.close(error => error ? reject(error) : resolve()));
  }

  const rejectedPending = await repo.createPendingMessage({ sender_id: 'synthetic-user', receiver_id: '11111111-1111-4111-8111-111111111111',
    school_id: 'synthetic-school', body: 'Синтетическое сообщение будет отклонено' });
  assert.equal(await repo.decidePendingMessage({ messageId: rejectedPending.id, schoolId: 'synthetic-school', reviewerId: '33333333-3333-4333-8333-333333333333', decision: 'reject' }), true);
  assert.equal((await repo.listMessages('11111111-1111-4111-8111-111111111111', 'synthetic-school')).some(row => row.id === rejectedPending.id), false,
    'rejected message is never delivered');

  const limitedEvent = await repo.createListing({ user_id: '33333333-3333-4333-8333-333333333333', school_id: 'synthetic-school',
    title: 'Синтетическая встреча с ограниченным числом мест', description: 'Проверка атомарной записи', category: 'Афиша',
    price_text: 'Бесплатно', is_event: true, event_date: '2099-05-01', event_time: '12:00', event_type: 'limited', max_seats: 1, status: 'pending' });
  assert.equal(await repo.moderateListing(limitedEvent.id, 'synthetic-school', '33333333-3333-4333-8333-333333333333', 'active'), true);
  const eventFavoriteUser = '11111111-1111-4111-8111-111111111111';
  assert.equal(await repo.setFavorite(eventFavoriteUser, limitedEvent.id, true, 'synthetic-school'), true);
  const favoriteEvents = await repo.listActiveListingsPage('synthetic-school', { favoriteUserId: eventFavoriteUser });
  assert.ok(favoriteEvents.listings.some(row => row.id === limitedEvent.id && row.is_event === true),
    'favorited events are included in the favorites page');
  const publicEventCheckPage = await repo.listActiveListingsPage('synthetic-school');
  assert.equal(publicEventCheckPage.listings.some(row => row.id === limitedEvent.id), false,
    'events remain in the public agenda');
  assert.equal(await repo.setFavorite(eventFavoriteUser, limitedEvent.id, false, 'synthetic-school'), true);

  const eventApiRequest = apiRequest('POST', `/api/v1/listings/${limitedEvent.id}/registrations`, 'synthetic-registrant', null);
  const registrationResponse = await listingsApi(eventApiRequest);
  assert.equal(registrationResponse.status, 201);
  assert.equal(registrationResponse.body.registration.status, 'confirmed');
  assert.equal(await repo.getEventOccupancy(limitedEvent.id), 1);
  const crossSchoolRegistration = await listingsApi(apiRequest('POST', `/api/v1/listings/${limitedEvent.id}/registrations`, 'synthetic-other-school', null));
  assert.deepEqual(crossSchoolRegistration, { status: 404, body: { ok: false, error: 'event_unavailable' } },
    'a student from another school cannot register for the event');
  assert.equal(await repo.getEventOccupancy(limitedEvent.id), 1, 'a rejected cross-school registration does not consume a seat');
  await assert.rejects(repo.registerForEvent(limitedEvent.id, '22222222-2222-4222-8222-222222222222', 'synthetic-school'), error => error.code === 'no_seats_available');
  assert.equal(await repo.cancelEventRegistration(limitedEvent.id, '11111111-1111-4111-8111-111111111111', 'other-school'), false);
  assert.equal(await repo.cancelEventRegistration(limitedEvent.id, '11111111-1111-4111-8111-111111111111', 'synthetic-school'), true);
  // Exercise the real keyset boundary on a separate synthetic school.
  const pageSchool = 'synthetic-event-pages', pageUser = 'synthetic-page-user';
  const pageIds = Array.from({ length: 101 }, () => randomUUID());
  const listingValues = join(pageIds.map(id => fragment`(${id},${pageUser},${pageSchool},'Тест','Тест',
    'Мероприятия','Бесплатно',true,'2099-12-31','12:00','open',Unwrap(CAST(0 AS Uint32)),
    '','none','active',CurrentUtcTimestamp())`), ',');
  await sql`INSERT INTO fam_listings (id,user_id,school_id,title,description,category,price_text,is_event,
    event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at) VALUES ${listingValues};`;
  const registrationValues = join(pageIds.map(id => fragment`(${id},${pageUser},${pageSchool},'confirmed',CurrentUtcTimestamp())`), ',');
  await sql`INSERT INTO fam_event_registrations (event_id,user_id,school_id,status,created_at) VALUES ${registrationValues};`;
  const firstPage = await repo.listEventRegistrations(pageUser, pageSchool);
  assert.equal(firstPage.registrations.length, 100);
  assert.equal(firstPage.has_more, true);
  const lastPage = await repo.listEventRegistrations(pageUser, pageSchool, firstPage.next_cursor);
  assert.equal(lastPage.registrations.length, 1);
  assert.equal(lastPage.has_more, false);
  assert.deepEqual(new Set([...firstPage.registrations, ...lastPage.registrations].map(row => row.event_id)), new Set(pageIds));
  assert.deepEqual((await repo.listEventRegistrations(pageUser, 'other-school')).registrations, []);
  const scopedRegistrations = await repo.listEventRegistrations('11111111-1111-4111-8111-111111111111', 'synthetic-school');
  assert.ok(scopedRegistrations.registrations.some(row => row.event_id === limitedEvent.id));
  assert.deepEqual((await repo.listEventRegistrations('11111111-1111-4111-8111-111111111111', 'other-school')).registrations, []);
  assert.equal(await repo.getEventOccupancy(limitedEvent.id), 0);
  assert.deepEqual((await listingsApi(apiRequest('GET', '/api/v1/event-registrations', 'synthetic-registrant'))).body.registrations
    .filter(row => row.event_id === limitedEvent.id).map(row => row.status), ['cancelled']);
  const cancelledOccupancy = await listingsApi(apiRequest('GET', `/api/v1/listings/${limitedEvent.id}/occupancy`, 'synthetic-registrant'));
  assert.deepEqual(cancelledOccupancy, { status: 200, body: { ok: true, taken: 0 } },
    'same-school occupancy is available while its event is active');
  assert.deepEqual(await listingsApi(apiRequest('GET', `/api/v1/listings/${limitedEvent.id}/occupancy`, 'synthetic-other-school')),
    { status: 404, body: { ok: false, error: 'event_unavailable' } }, 'another school cannot inspect occupancy');
  const reRegistration = await repo.registerForEvent(limitedEvent.id, '11111111-1111-4111-8111-111111111111', 'synthetic-school');
  assert.equal(reRegistration.status, 'confirmed', 'a cancelled registration can be created again');
  assert.equal(await repo.getEventOccupancy(limitedEvent.id), 1);
  const cancelRegisterRace = await Promise.allSettled([
    repo.cancelEventRegistration(limitedEvent.id, '11111111-1111-4111-8111-111111111111', 'synthetic-school'),
    repo.registerForEvent(limitedEvent.id, '11111111-1111-4111-8111-111111111111', 'synthetic-school'),
  ]);
  assert.equal(cancelRegisterRace.filter(result => result.status === 'fulfilled').length, 1,
    'one of the conflicting cancel/re-register transactions commits and the other surfaces its serialization conflict');
  const registrationAfterRace = await sql`SELECT status FROM fam_event_registrations
    WHERE event_id = ${limitedEvent.id} AND user_id = '11111111-1111-4111-8111-111111111111' LIMIT 1;`;
  assert.ok(['cancelled', 'confirmed'].includes(registrationAfterRace?.[0]?.[0]?.status),
    'race leaves one valid terminal registration state');
  const reservedRegistrations = await sql`SELECT COUNT(*) AS count FROM fam_event_registrations
    WHERE event_id = ${limitedEvent.id} AND status IN ('pending', 'confirmed');`;
  assert.equal(Number(reservedRegistrations?.[0]?.[0]?.count ?? -1),
    Number(await repo.getEventOccupancy(limitedEvent.id)), 'seat counter equals the number of active reservations after the race');
  const occupancyAfterRace = Number(await repo.getEventOccupancy(limitedEvent.id));
  assert.equal(occupancyAfterRace, registrationAfterRace?.[0]?.[0]?.status === 'cancelled' ? 0 : 1,
    'the serialized race keeps occupancy consistent with its final registration state');
  await sql`UPDATE fam_listings SET status = 'rejected' WHERE id = ${limitedEvent.id};`;
  const hiddenOccupancy = await listingsApi(apiRequest('GET', `/api/v1/listings/${limitedEvent.id}/occupancy`, 'synthetic-registrant'));
  assert.deepEqual(hiddenOccupancy, { status: 404, body: { ok: false, error: 'event_unavailable' } },
    'occupancy is hidden after the event is no longer active');
  await sql`UPDATE fam_listings SET status = 'active' WHERE id = ${limitedEvent.id};`;
  const concurrentEvent = await repo.createListing({ user_id: '33333333-3333-4333-8333-333333333333', school_id: 'synthetic-school',
    title: 'Синтетическое мероприятие для гонки за местом', description: 'Параллельная проверка вместимости', category: 'Афиша',
    price_text: 'Бесплатно', is_event: true, event_date: '2099-05-03', event_time: '12:00', event_type: 'limited', max_seats: 1, status: 'pending' });
  assert.equal(await repo.moderateListing(concurrentEvent.id, 'synthetic-school', '33333333-3333-4333-8333-333333333333', 'active'), true);
  const concurrentAttempts = await Promise.allSettled([
    repo.registerForEvent(concurrentEvent.id, '11111111-1111-4111-8111-111111111111', 'synthetic-school'),
    repo.registerForEvent(concurrentEvent.id, '22222222-2222-4222-8222-222222222222', 'synthetic-school'),
  ]);
  assert.equal(concurrentAttempts.filter(result => result.status === 'fulfilled').length, 1,
    'serializable capacity check permits at most one successful registration for the final seat');
  assert.equal(await repo.getEventOccupancy(concurrentEvent.id), 1, 'concurrent requests cannot overbook or lose the occupancy count');

  const reviewEvent = await repo.createListing({ user_id: '33333333-3333-4333-8333-333333333333', school_id: 'synthetic-school',
    title: 'Синтетическое мероприятие по заявкам', description: 'Проверка школьного решения', category: 'Афиша',
    price_text: 'Бесплатно', is_event: true, event_date: '2099-05-02', event_time: '12:00', event_type: 'request', max_seats: 0, status: 'pending' });
  assert.equal(await repo.moderateListing(reviewEvent.id, 'synthetic-school', '33333333-3333-4333-8333-333333333333', 'active'), true);
  const requestResponse = await listingsApi(apiRequest('POST', `/api/v1/listings/${reviewEvent.id}/registrations`, 'synthetic-registrant', null));
  assert.equal(requestResponse.status, 201);
  assert.equal(requestResponse.body.registration.status, 'pending');
  assert.equal(await repo.getEventOccupancy(reviewEvent.id), 1);
  const reviewQueue = await listingsApi(apiRequest('GET', '/api/v1/event-registrations/review', 'synthetic-admin'));
  assert.equal(reviewQueue.status, 200);
  assert.equal(reviewQueue.body.applications.some(row => row.event_id === reviewEvent.id && row.user_id === '11111111-1111-4111-8111-111111111111'), true,
    'same-school moderator can see the synthetic pending registration');
  assert.equal(reviewQueue.body.applications.some(row => row.user_id === '22222222-2222-4222-8222-222222222222'), false,
    'event review queue excludes registrations from other schools');
  const studentReviewQueue = await listingsApi(apiRequest('GET', '/api/v1/event-registrations/review', 'synthetic-student'));
  assert.equal(studentReviewQueue.status, 403, 'students cannot read the event review queue');
  assert.equal(await repo.moderateEventRegistration(reviewEvent.id, '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 'other-school', 'confirmed'), false,    'event registration review is scoped to the event owner school');
  const reviewResponse = await listingsApi(apiRequest('PATCH', `/api/v1/listings/${reviewEvent.id}/registrations/11111111-1111-4111-8111-111111111111`, 'synthetic-admin', { decision: 'reject' }));
  assert.deepEqual(reviewResponse, { status: 200, body: { ok: true, status: 'rejected' } });
  assert.equal(await repo.getEventOccupancy(reviewEvent.id), 0, 'rejecting a pending request releases its reserved seat');
  await sql`UPSERT INTO fam_account_suspensions
    (school_id, target_id, suspension_id, target_role, duration_hours, reason, status, issued_by, created_at, expires_at)
    VALUES ('synthetic-school', 'synthetic-user', 'synthetic-suspension', 'student', 24,
      'Synthetic integration suspension', 'active', 'synthetic-admin', CurrentUtcTimestamp(),
      Unwrap(CurrentUtcTimestamp() + Interval('PT24H')));`;
  const suspendedWrite = await listingsApi(apiRequest('POST', '/api/v1/listings', 'synthetic-user', {
    title: 'Не должно сохраниться', description: 'Synthetic suspension guard', category: 'Учёба',
  }));
  assert.equal(suspendedWrite.status, 403, 'active account suspension blocks authenticated writes');
  assert.equal(suspendedWrite.body.error, 'account_suspended');
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/listings', 'synthetic-user'))).status, 200,
    'account suspension leaves read access available');
  assert.equal((await repo.getActiveAccountSuspension('synthetic-school', 'synthetic-user'))?.reason,
    'Synthetic integration suspension');
  const photoKey = 'pending/33333333-3333-4333-8333-333333333333/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  await repo.registerPendingImage('33333333-3333-4333-8333-333333333333', photoKey);
  const photoListing = await repo.createListing({ user_id: '33333333-3333-4333-8333-333333333333', school_id: 'synthetic-school',
    title: 'Синтетическое объявление с фото', description: 'Изображение остаётся закрытым до отдельного одобрения', category: 'Творчество',
    price_text: 'Бесплатно', is_event: false, max_seats: 0, image_key: photoKey,
    photo_status: 'pending', status: 'pending' });
  assert.equal(await repo.claimPendingImageDeletion('33333333-3333-4333-8333-333333333333', photoKey), null,
    'an uploaded image cannot be discarded after it is atomically linked to a listing');
  assert.equal(await repo.moderateListing(photoListing.id, 'synthetic-school', '33333333-3333-4333-8333-333333333333', 'active'), false,
    'listing with pending photo cannot become public');
  assert.equal((await repo.listActiveListings('synthetic-school')).some(row => row.id === photoListing.id), false,
    'pending photo listing remains absent from the public projection');  const avatarKey = 'pending/11111111-1111-4111-8111-111111111111/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.webp';
  await repo.registerPendingImage('11111111-1111-4111-8111-111111111111', avatarKey);
  const avatarSubmit = await listingsApi(apiRequest('POST', '/api/v1/me/avatar', 'synthetic-registrant', { image_key: avatarKey }));
  assert.equal(avatarSubmit.status, 202, 'avatar uploads stay private and enter manual school review');
  const avatarQueue = await listingsApi(apiRequest('GET', '/api/v1/avatars/moderation', 'synthetic-admin', null));
  assert.equal(avatarQueue.status, 200);
  assert.ok(avatarQueue.body.requests.some(item => item.id === avatarSubmit.body.request_id));
  assert.equal((await repo.listPendingAvatarReviews('other-school')).some(item => item.id === avatarSubmit.body.request_id), false,
    'other schools cannot discover pending avatars');
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/avatars/${avatarSubmit.body.request_id}/moderation`, 'synthetic-registrant', { decision: 'approve' }))).status, 403,
    'students cannot approve an avatar');
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/avatars/${avatarSubmit.body.request_id}/moderation`, 'synthetic-admin', { decision: 'approve' }))).status, 200);
  assert.equal(await repo.isCurrentAvatar(avatarSubmit.body.request_id), true,
    'approved avatar URL is associated with the reviewed profile');
  const orphanKey = 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp';
  await repo.registerPendingImage('11111111-1111-4111-8111-111111111111', orphanKey);
  await sql`UPDATE fam_pending_media SET created_at = Unwrap(CurrentUtcTimestamp() - Interval('P8D')) WHERE object_key = ${orphanKey};`;
  const expiredMediaClaims = await repo.claimExpiredPendingImages(10);
  assert.deepEqual(expiredMediaClaims.map(item => item.object_key), [orphanKey],
    'stale unlinked uploads are claimed while the image attached to a listing is preserved');
  assert.equal(await repo.finishPendingImageCleanup(orphanKey, expiredMediaClaims[0].claim_token, true), true);
  assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${orphanKey};`)?.[0]?.length ?? 0, 0,
    'completed cleanup removes the private media registry row');
  const otherSchoolPending = await repo.createListing({ user_id: '22222222-2222-4222-8222-222222222222', school_id: 'other-school',
    title: 'Чужое школьное объявление', description: 'Не должно попасть в очередь', category: 'Учёба',
    price_text: 'Бесплатно', is_event: false, max_seats: 0, status: 'pending' });
  const moderationQueue = await listingsApi(apiRequest('GET', '/api/v1/listings/moderation', 'synthetic-admin'));
  assert.equal(moderationQueue.status, 200);
  assert.ok(moderationQueue.body.listings.some(row => row.id === photoListing.id), 'school queue includes its own pending photo listing');
  assert.ok(!moderationQueue.body.listings.some(row => row.id === otherSchoolPending.id), 'school queue excludes other-school listings');  assert.equal(moderationQueue.body.listings.find(row => row.id === photoListing.id).photo_url, `/api/v1/listings/${photoListing.id}/photo`);
  const schoolDeleteMedia = 'pending/55555555-5555-4555-8555-555555555555/dddddddd-dddd-4ddd-8ddd-dddddddddddd.webp';
  await repo.registerPendingImage('55555555-5555-4555-8555-555555555555', schoolDeleteMedia);
  const schoolDeleteListing = await repo.createListing({ user_id: '55555555-5555-4555-8555-555555555555', school_id: 'synthetic-school',
    title: 'Синтетическое объявление для удаления администратором', description: 'Тестируется только на одноразовой базе', category: 'Книги',
    price_text: 'Бесплатно', is_event: false, max_seats: 0, image_key: schoolDeleteMedia, photo_status: 'pending', status: 'pending' });
  accountMediaKeys.add(schoolDeleteMedia);
  assert.equal((await listingsApi(apiRequest('DELETE', `/api/v1/school/listings/${otherSchoolPending.id}`, 'synthetic-admin', {
    confirmation: 'УДАЛИТЬ ОБЪЯВЛЕНИЕ ШКОЛЫ',
  }))).status, 404, 'administrator cannot delete another school listing');
  const schoolDeleteResult = await listingsApi(apiRequest('DELETE', `/api/v1/school/listings/${schoolDeleteListing.id}`, 'synthetic-admin', {
    confirmation: 'УДАЛИТЬ ОБЪЯВЛЕНИЕ ШКОЛЫ',
  }));
  assert.deepEqual(schoolDeleteResult, { status: 200, body: { ok: true, deleted: true, image_cleanup: 'complete' } });
  assert.ok(deletedMediaKeys.includes(schoolDeleteMedia), 'school listing deletion removes its registered private image');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id = ${schoolDeleteListing.id};`)?.[0]?.length ?? 0, 0);
  assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${schoolDeleteMedia};`)?.[0]?.length ?? 0, 0);
  const schoolDeleteAudit = await sql`SELECT school_id, actor_id, entity_id, entity_type, action FROM fam_school_content_audit WHERE entity_id = ${schoolDeleteListing.id};`;
  assert.deepEqual(schoolDeleteAudit?.[0]?.[0], { school_id: 'synthetic-school', actor_id: '33333333-3333-4333-8333-333333333333',
    entity_id: schoolDeleteListing.id, entity_type: 'listing', action: 'listing_deleted' });
  const adminOverview = await listingsApi(apiRequest('GET', '/api/v1/school/admin/overview', 'synthetic-admin'));
  assert.equal(adminOverview.status, 200);
  assert.ok(adminOverview.body.users.some(row => row.id === '33333333-3333-4333-8333-333333333333'));
  assert.ok(!adminOverview.body.users.some(row => row.id === '22222222-2222-4222-8222-222222222222'), 'school overview excludes profiles from other schools');
  assert.ok(adminOverview.body.listings.some(row => row.id === otherSchoolPending.id) === false, 'school overview excludes listings from another school');
  assert.ok(adminOverview.body.audit.some(row => row.action === 'listing_deleted'), 'school overview returns the recent school action audit');
  const safetyFingerprint = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  for (let i = 0; i < 3; i++) {
    await sql`INSERT INTO fam_safety_incidents (school_id, pair_fingerprint, source_kind, category, incident_id, severity,
      created_at, reviewed_at, reviewed_by, actor_id, target_id, source_origin, evidence_excerpt)      VALUES ('synthetic-school', ${safetyFingerprint}, 'message', 'targeted_harassment', ${`aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`},
        ${i === 0 ? 'medium' : 'high'}, CurrentUtcTimestamp(), NULL, NULL, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        '11111111-1111-4111-8111-111111111111', 'fam.example.ru', 'synthetic sanitized excerpt');`;
  }
  const safetyReports = await listingsApi(apiRequest('GET', '/api/v1/school/admin/safety-reports', 'synthetic-admin'));
  assert.equal(safetyReports.status, 200);
  const safetyGroup = safetyReports.body.reports.find(row => row.fingerprint === safetyFingerprint);
  assert.equal(safetyGroup.occurrences, 3);
  assert.equal(safetyGroup.severity, 'high');
  assert.equal(safetyGroup.actor.first_name, 'Тест');
  const emittedSafety = await listingsApi(apiRequest('POST', '/api/v1/messages', 'synthetic-safety-actor', {
    receiver_id: '11111111-1111-4111-8111-111111111111', body: 'Поступали угрозы в адрес ученика.',
  }));
  assert.equal(emittedSafety.status, 201);
  assert.equal(emittedSafety.body.status, 'pending');
  for (const body of ['Давайте все будем высмеивать одного ученика в чате.',
    'Напишите ему все неприятные сообщения, чтобы он ушёл из чата.']) {
    const reviewed = await listingsApi(apiRequest('POST', '/api/v1/messages', 'synthetic-safety-actor', {
      receiver_id: '55555555-5555-4555-8555-555555555555', body,
    }));
    assert.equal(reviewed.status, 201);
    assert.equal(reviewed.body.status, 'pending', 'new local safety markers remain pending for human review');
  }
  assert.equal((await sql`SELECT id FROM fam_messages WHERE sender_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';`)?.[0]?.length ?? 0, 0,
    'unreviewed message stays out of the recipient inbox');
  assert.equal((await sql`SELECT id FROM fam_pending_messages WHERE sender_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';`)?.[0]?.length ?? 0, 3,
    'unreviewed message is kept in the school review queue');
  const localIncidents = await sql`SELECT category, severity, evidence_excerpt FROM fam_safety_incidents
    WHERE actor_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      AND target_id = '55555555-5555-4555-8555-555555555555' AND source_kind = 'message'
      AND category IN ('targeted_harassment', 'negative_personal_call');`;
  const localIncidentByCategory = new Map((localIncidents?.[0] ?? []).map(row => [row.category, row]));
  assert.deepEqual([...localIncidentByCategory.keys()].sort(), ['negative_personal_call', 'targeted_harassment']);
  for (const row of localIncidentByCategory.values()) {
    assert.equal(row.severity, 'medium');
    assert.equal(typeof row.evidence_excerpt, 'string', 'local classifier stores bounded evidence for same-school review');
    assert.ok(row.evidence_excerpt.length > 0 && row.evidence_excerpt.length <= 260);
    assert.doesNotMatch(row.evidence_excerpt, /@[\w.-]+|https?:\/\/|\+?\d[\d\s().-]{7,}\d/i,
      'stored evidence excludes email addresses, URLs and phone numbers');
  }
  assert.equal(localIncidentByCategory.get('targeted_harassment')?.evidence_excerpt,
    'Давайте все будем высмеивать одного ученика в чате.');
  assert.equal(localIncidentByCategory.get('negative_personal_call')?.evidence_excerpt,
    'Напишите ему все неприятные сообщения, чтобы он ушёл из чата.');
  const emittedIncident = await sql`SELECT pair_fingerprint, category, severity, evidence_excerpt FROM fam_safety_incidents
    WHERE actor_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND source_kind = 'message'
      AND category = 'threat_or_intimidation' ORDER BY created_at DESC LIMIT 1;`;
  assert.match(emittedIncident?.[0]?.[0]?.pair_fingerprint || '', /^[0-9a-f]{64}$/);
  assert.equal(emittedIncident?.[0]?.[0]?.category, 'threat_or_intimidation');
  assert.equal(emittedIncident?.[0]?.[0]?.severity, 'high');
  assert.equal(emittedIncident?.[0]?.[0]?.evidence_excerpt, 'Поступали угрозы в адрес ученика.',
    'service-classified messages keep the same bounded excerpt contract for the same-school reviewer');
  const emittedQueue = await listingsApi(apiRequest('GET', '/api/v1/school/admin/safety-reports', 'synthetic-admin'));
  assert.ok(emittedQueue.body.reports.some(row => row.category === 'threat_or_intimidation'));
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/school/admin/safety-reports', 'synthetic-lyceum-admin'))).body.reports.length, 0,
    'safety reports are isolated by school');
  assert.deepEqual(await listingsApi(apiRequest('PATCH', '/api/v1/school/admin/safety-reports', 'synthetic-admin', {    fingerprint: safetyFingerprint, category: 'targeted_harassment', source_kind: 'message',
  })), { status: 200, body: { ok: true } });
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/school/admin/safety-reports', 'synthetic-admin'))).body.reports.some(row => row.fingerprint === safetyFingerprint), false,
    'acknowledged safety clusters leave the unreviewed queue');
  const adminIdeaImageKey = 'pending/33333333-3333-4333-8333-333333333333/aaaaaaaa-0000-4000-8000-000000000001.webp';
  accountMediaKeys.add(adminIdeaImageKey);
  await repo.registerPendingImage('33333333-3333-4333-8333-333333333333', adminIdeaImageKey);
  const adminOwnIdea = await repo.createIdea({ user_id: '33333333-3333-4333-8333-333333333333', school_id: 'synthetic-school',
    text: 'Идея администратора для самопроверки', image_keys: [adminIdeaImageKey], image_status: 'pending',
    ai_status: 'approved', admin_status: 'new' });
  assert.equal((await repo.listPendingSchoolIdeas('synthetic-school', '33333333-3333-4333-8333-333333333333', 'school_admin'))
    .some(idea => idea.id === adminOwnIdea.id), false, 'review queue omits the reviewer own submission');
  assert.equal(await repo.reviewSchoolIdeaImages({ ideaId: adminOwnIdea.id, schoolId: 'synthetic-school',
    reviewerId: '33333333-3333-4333-8333-333333333333', decision: 'approve' }), false,
  'school staff cannot approve their own idea photo');
  const deletedAdminIdea = await listingsApi(apiRequest('DELETE', `/api/v1/ideas/${adminOwnIdea.id}`, 'synthetic-admin', null));
  assert.deepEqual(deletedAdminIdea, { status: 200, body: { ok: true, deleted: true, image_cleanup: 'complete' } },
    'an idea author can delete their own idea and immediately clean linked private photos');
  assert.ok(deletedMediaKeys.includes(adminIdeaImageKey));
  assert.equal((await sql`SELECT id FROM fam_ideas WHERE id = ${adminOwnIdea.id};`)[0].length, 0);
  assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${adminIdeaImageKey};`)[0].length, 0);
  const deletingUserId = '11111111-1111-4111-8111-111111111111';
  const deletingImageKey = `pending/${deletingUserId}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.webp`;
  const attachedIdeaImageKey = `pending/${deletingUserId}/dddddddd-dddd-4ddd-8ddd-dddddddddddd.webp`;
  const rejectedIdeaImageKey = `pending/${deletingUserId}/ffffffff-ffff-4fff-8fff-ffffffffffff.webp`;
  accountMediaKeys.add(deletingImageKey);
  await repo.registerPendingImage(deletingUserId, deletingImageKey);
  accountMediaKeys.add(attachedIdeaImageKey);
  await repo.registerPendingImage(deletingUserId, attachedIdeaImageKey);
  const ideaSubmission = await listingsApi(apiRequest('POST', '/api/v1/ideas', 'synthetic-registrant', {
    text: 'Добавить синтетическую книжную полку в школьную библиотеку', image_keys: [attachedIdeaImageKey],
  }));
  assert.equal(ideaSubmission.status, 201);
  assert.equal(ideaSubmission.body.image_status, 'pending');
  const ideaQueue = await listingsApi(apiRequest('GET', '/api/v1/school/ideas', 'synthetic-admin'));
  const submittedIdea = ideaQueue.body.ideas.find(idea => idea.id === ideaSubmission.body.id);
  assert.equal(submittedIdea.image_status, 'pending');  assert.deepEqual(submittedIdea.image_keys, [attachedIdeaImageKey]);
  assert.equal(Object.hasOwn(submittedIdea, 'user_id'), false, 'school review queue omits the submitter identity');
  assert.equal(submittedIdea.ai_status, 'pending', 'no provider means human review');
  assert.equal((await listingsApi(apiRequest('GET', '/api/v1/school/ideas', 'synthetic-council'))).body.ideas
    .some(item => item.id === ideaSubmission.body.id), false, 'pending text is not visible to council');
  assert.equal((await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/${ideaSubmission.body.id}/images`, 'synthetic-council', { decision: 'approve' }))).status, 404);
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/${ideaSubmission.body.id}/moderation`, 'synthetic-admin', { decision: 'approve' })),
    { status: 200, body: { ok: true, ai_status: 'approved' } });
  assert.ok((await listingsApi(apiRequest('GET', '/api/v1/school/ideas', 'synthetic-council'))).body.ideas
    .some(item => item.id === ideaSubmission.body.id), 'council can review photos after school approval');
  assert.deepEqual((await listingsApi(apiRequest('GET', '/api/v1/school/ideas', 'synthetic-lyceum-admin'))).body.ideas, [],
    'school idea queue is isolated by school');
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/${ideaSubmission.body.id}/images`, 'synthetic-council', { decision: 'approve' })),
    { status: 200, body: { ok: true, image_status: 'approved' } });
  assert.equal((await repo.getSchoolIdeaImage(ideaSubmission.body.id, 0)).image_status, 'approved');
  accountMediaKeys.add(rejectedIdeaImageKey);
  await repo.registerPendingImage(deletingUserId, rejectedIdeaImageKey);
  const rejectedIdea = await listingsApi(apiRequest('POST', '/api/v1/ideas', 'synthetic-registrant', {
    text: 'Проверка безопасного отклонения фото', image_keys: [rejectedIdeaImageKey],
  }));
  assert.equal(rejectedIdea.status, 201);
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/${rejectedIdea.body.id}/images`, 'synthetic-admin', { decision: 'reject' })),
    { status: 200, body: { ok: true, image_status: 'rejected' } });
  const rejectedIdeaRow = await sql`SELECT image_status FROM fam_ideas WHERE id = ${rejectedIdea.body.id};`;
  assert.deepEqual(rejectedIdeaRow[0][0], { image_status: 'rejected' });
  assert.deepEqual(await repo.listPendingSchoolIdeas('synthetic-school', '33333333-3333-4333-8333-333333333333', 'school_admin')
    .then(rows => rows.find(row => row.id === rejectedIdea.body.id)?.image_keys), []);
  assert.equal((await repo.listPendingSchoolIdeas('synthetic-school', '66666666-6666-4666-8666-666666666666', 'council_member'))
    .some(row => row.id === rejectedIdea.body.id), false, 'pending text remains hidden from council');
  assert.equal(await repo.getSchoolIdeaImage(rejectedIdea.body.id, 0), null,
    'rejected school idea image is no longer readable');
  assert.equal((await sql`SELECT status FROM fam_pending_media WHERE object_key = ${rejectedIdeaImageKey};`)[0][0].status, 'pending',
    'rejected school idea image returns to the bounded orphan cleanup queue');
  const rejectedTextImageKey = `pending/${deletingUserId}/12345678-1234-4234-8234-123456789012.webp`;
  await repo.registerPendingImage(deletingUserId, rejectedTextImageKey);
  const rejectedTextIdea = await repo.createIdea({ user_id: deletingUserId, school_id: 'synthetic-school',
    text: 'Идея отклоняется модератором школы', image_keys: [rejectedTextImageKey], image_status: 'pending',
    ai_status: 'pending', admin_status: 'new' });
  assert.deepEqual(await listingsApi(apiRequest('PATCH', `/api/v1/school/ideas/${rejectedTextIdea.id}/moderation`, 'synthetic-admin', { decision: 'reject' })),
    { status: 200, body: { ok: true, ai_status: 'rejected' } });  assert.equal((await repo.listPendingSchoolIdeas('synthetic-school', '66666666-6666-4666-8666-666666666666', 'council_member'))
    .some(row => row.id === rejectedTextIdea.id), false, 'rejected idea text leaves the school review queue');
  assert.equal(await repo.getSchoolIdeaImage(rejectedTextIdea.id, 0), null, 'text rejection prevents reading its attached photo');
  assert.equal((await sql`SELECT status FROM fam_pending_media WHERE object_key = ${rejectedTextImageKey};`)[0][0].status, 'pending',
    'text rejection safely releases its photo to the bounded orphan cleanup queue');
  const deletingListing = await repo.createListing({ user_id: deletingUserId, school_id: 'synthetic-school',
    title: 'Собственное объявление для удаления аккаунта', description: 'Удаление проверяется только на синтетической базе', category: 'Учёба',
    price_text: 'Бесплатно', is_event: false, max_seats: 0, image_key: deletingImageKey, photo_status: 'pending', status: 'pending' });
  const mediaDeletesBeforeMismatch = deletedMediaKeys.length;
  const staleAccountDeletion = await listingsApi(apiRequest('DELETE', '/api/v1/me/account', 'synthetic-recent-registrant', {
    confirmation: 'УДАЛИТЬ МОЙ АККАУНТ', expected_account_id: '22222222-2222-4222-8222-222222222222',
  }));
  assert.deepEqual(staleAccountDeletion, { status: 409, body: { ok: false, error: 'account_changed' } });
  assert.equal(deletedMediaKeys.length, mediaDeletesBeforeMismatch, 'a stale account confirmation cannot delete media');
  assert.ok(await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-2' }), 'the authenticated account remains linked');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id = ${deletingListing.id};`)[0].length, 1,
    'a stale account confirmation cannot delete content');
  const accountDeletion = await listingsApi(apiRequest('DELETE', '/api/v1/me/account', 'synthetic-recent-registrant', {
    confirmation: 'УДАЛИТЬ МОЙ АККАУНТ', expected_account_id: deletingUserId,
  }));
  assert.deepEqual(accountDeletion, { status: 200, body: { ok: true, deleted: true, removed_images: 4 } });
  assert.ok(deletedMediaKeys.includes(deletingImageKey), 'account deletion removes all private objects under its owner prefix');
  assert.ok(deletedMediaKeys.includes(attachedIdeaImageKey), 'account deletion removes linked idea photos');
  assert.ok(deletedMediaKeys.includes(rejectedIdeaImageKey), 'account deletion removes rejected idea photos awaiting orphan cleanup');
  assert.equal(await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-2' }), null,
    'account deletion removes the identity mapping after cleanup');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id = ${deletingListing.id};`)?.[0]?.length ?? 0, 0);
  assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${deletingImageKey};`)?.[0]?.length ?? 0, 0);
  assert.equal((await sql`SELECT idea_id FROM fam_idea_images WHERE user_id = ${deletingUserId};`)?.[0]?.length ?? 0, 0,
    'account deletion removes private idea image references');
  const requestedTargetId = '99999999-9999-4999-8999-999999999999';
  const requestedImageKey = `pending/${requestedTargetId}/dddddddd-dddd-4ddd-8ddd-dddddddddddd.webp`;
  accountMediaKeys.add(requestedImageKey);
  await repo.registerPendingImage(requestedTargetId, requestedImageKey);
  const requestedAvatarKey = `pending/${requestedTargetId}/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.webp`;
  accountMediaKeys.add(requestedAvatarKey);
  await repo.registerPendingImage(requestedTargetId, requestedAvatarKey);
  await sql`INSERT INTO fam_avatar_reviews (id, user_id, school_id, image_key, status, created_at, reviewed_by, reviewed_at)
    VALUES ('eeeeeeee-0000-4000-8000-000000000001', ${requestedTargetId}, 'synthetic-school', ${requestedAvatarKey}, 'pending', CurrentUtcTimestamp(), '', NULL);`;
  await sql`INSERT INTO fam_notification_reads (user_id, notification_key, read_at)
    VALUES (${requestedTargetId}, 'synthetic-notification', CurrentUtcTimestamp());`;
  await sql`INSERT INTO fam_submission_quotas (user_id, action, window_start, submission_count)
    VALUES (${requestedTargetId}, 'listing', CurrentUtcTimestamp(), Unwrap(CAST(1 AS Uint32)));`;
  const deletionAuditId = 'eeeeeeee-0000-4000-8000-000000000002';
  await sql`INSERT INTO fam_school_content_audit (event_id, school_id, actor_id, entity_id, entity_type, action, details, created_at)
    VALUES (${deletionAuditId}, 'synthetic-school', ${requestedTargetId}, 'synthetic-entity', 'listing', 'synthetic_review', '{}', CurrentUtcTimestamp());`;
  const deletionSafetyFingerprint = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const deletionSafetyId = 'eeeeeeee-0000-4000-8000-000000000003';
  await sql`INSERT INTO fam_safety_incidents (school_id, pair_fingerprint, source_kind, category, incident_id, severity,
    created_at, reviewed_at, reviewed_by, actor_id, target_id, source_origin, evidence_excerpt)
    VALUES ('synthetic-school', ${deletionSafetyFingerprint}, 'message', 'targeted_harassment', ${deletionSafetyId}, 'medium',
      CurrentUtcTimestamp(), NULL, NULL, ${requestedTargetId}, '33333333-3333-4333-8333-333333333333', 'fam.example.ru', 'sanitized synthetic evidence');`;
  const requestedDeletion = await listingsApi(apiRequest('POST', '/api/v1/deletion-requests', 'synthetic-council', {
    target_id: requestedTargetId, reason_code: 'spam', reason: 'Repeated unrelated messages in the synthetic school test.',
  }));
  assert.equal(requestedDeletion.status, 202);
  const approvedDeletion = await listingsApi(apiRequest('PATCH', `/api/v1/deletion-requests/${requestedDeletion.body.request_id}`, 'synthetic-admin', {    decision: 'approve', confirmation: 'УДАЛИТЬ АККАУНТ УЧАСТНИКА', review_note: 'Подтверждено синтетическим тестом',
  }));
  assert.deepEqual(approvedDeletion, { status: 200, body: { ok: true, deleted: true, removed_images: 2 } });
  assert.ok(deletedMediaKeys.includes(requestedImageKey), 'approved deletion removes private media for the requested synthetic account');
  assert.ok(deletedMediaKeys.includes(requestedAvatarKey), 'approved deletion also removes a linked avatar object');
  assert.equal(await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-delete-target' }), null,
    'approved deletion removes the requested profile identity mapping');
  assert.equal((await sql`SELECT id FROM fam_avatar_reviews WHERE user_id = ${requestedTargetId};`)?.[0]?.length ?? 0, 0);
  assert.equal((await sql`SELECT notification_key FROM fam_notification_reads WHERE user_id = ${requestedTargetId};`)?.[0]?.length ?? 0, 0);
  assert.equal((await sql`SELECT action FROM fam_submission_quotas WHERE user_id = ${requestedTargetId};`)?.[0]?.length ?? 0, 0);
  const anonymizedAudit = await sql`SELECT actor_id FROM fam_school_content_audit WHERE event_id = ${deletionAuditId};`;
  assert.equal(anonymizedAudit?.[0]?.[0]?.actor_id, 'deleted-account');
  const anonymizedSafety = await sql`SELECT actor_id, target_id, source_origin, evidence_excerpt FROM fam_safety_incidents
    WHERE school_id = 'synthetic-school' AND pair_fingerprint = ${deletionSafetyFingerprint} AND incident_id = ${deletionSafetyId};`;
  assert.deepEqual(anonymizedSafety?.[0]?.[0], { actor_id: null, target_id: null, source_origin: null, evidence_excerpt: null });
  const approvedRequest = await sql`SELECT status, reviewed_by, review_note FROM fam_account_deletion_requests WHERE request_id = ${requestedDeletion.body.request_id};`;
  assert.deepEqual(approvedRequest[0][0], { status: 'approved', reviewed_by: '33333333-3333-4333-8333-333333333333', review_note: 'Подтверждено синтетическим тестом' });
  assert.equal((await sql`SELECT request_id FROM fam_account_deletion_open WHERE target_id = ${requestedTargetId};`)?.[0]?.length ?? 0, 0,
    'approved deletion closes the unique open request while retaining the decision record');
  const adminDeleteTargetId = '77777777-7777-4777-8777-777777777777';
  const adminDeleteImageKey = `pending/${adminDeleteTargetId}/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.webp`;
  accountMediaKeys.add(adminDeleteImageKey);
  await repo.registerPendingImage(adminDeleteTargetId, adminDeleteImageKey);
  const adminDeleteListing = await repo.createListing({ user_id: adminDeleteTargetId, school_id: 'synthetic-school',
    title: 'Объявление аккаунта для административного удаления', description: 'Синтетическая YDB проверка', category: 'Учёба',
    price_text: 'Бесплатно', is_event: false, max_seats: 0, image_key: adminDeleteImageKey, photo_status: 'pending', status: 'pending' });
  const adminDeletion = await listingsApi(apiRequest('DELETE', `/api/v1/school/accounts/${adminDeleteTargetId}`, 'synthetic-admin', {
    confirmation: 'УДАЛИТЬ АККАУНТ УЧАСТНИКА',
  }));
  assert.deepEqual(adminDeletion, { status: 200, body: { ok: true, deleted: true, removed_images: 1 } });
  assert.ok(deletedMediaKeys.includes(adminDeleteImageKey), 'direct school-admin deletion removes the eligible synthetic target private image');
  assert.equal(await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-role-target' }), null,
    'direct school-admin deletion removes only the same-school student identity mapping');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id = ${adminDeleteListing.id};`)?.[0]?.length ?? 0, 0);
  const adminDeleteAudit = await sql`SELECT action, previous_role FROM fam_school_admin_audit WHERE target_id = ${adminDeleteTargetId};`;
  assert.deepEqual(adminDeleteAudit[0], [{ action: 'account_deleted', previous_role: 'student' }],
    'administrator deletion is preserved in the audit after the profile is removed');
  const recoveryUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
  const recoveryImageKey = `pending/${recoveryUserId}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.webp`;
  accountMediaKeys.add(recoveryImageKey);
  await repo.registerPendingImage(recoveryUserId, recoveryImageKey);
  const startedRecovery = await repo.beginAccountDeletion({ issuer: 'https://issuer.synthetic', subject: 'subject-recovery', userId: recoveryUserId });
  assert.equal(startedRecovery.ok, true);
  await sql`UPDATE fam_account_deletion_jobs SET claim_until = Unwrap(CurrentUtcTimestamp() - Interval('PT1M')) WHERE user_id = ${recoveryUserId};`;
  const recoverAccountDeletions = createAccountDeletionRecoveryOperation({ repository: repo, pendingImages: {
    listUserObjects: async userId => [...accountMediaKeys].filter(key => key.startsWith(`pending/${userId}/`)),
      listAccountObjects: async (userId, ownedKeys = []) => [...new Set([
        ...[...accountMediaKeys].filter(key => key.startsWith(`pending/${userId}/`)), ...ownedKeys,
      ])],
    delete: async key => { deletedMediaKeys.push(key); accountMediaKeys.delete(key); },
  } });
  const concurrentRecovery = await Promise.allSettled([
    recoverAccountDeletions(10),
    recoverAccountDeletions(10),
  ]);
  const completedRecovery = concurrentRecovery.filter(result => result.status === 'fulfilled'
    && result.value?.claimed === 1 && result.value?.completed === 1 && result.value?.failed === 0);
  assert.equal(completedRecovery.length, 1,
    'two concurrent recovery workers must finalize an expired account deletion job only once');
  const losingRecovery = concurrentRecovery.filter(result => result.status === 'rejected'
    || result.value?.completed !== 1);
  assert.equal(losingRecovery.length, 1, 'the competing recovery worker must not finish the same leased job');
  assert.equal(deletedMediaKeys.filter(key => key === recoveryImageKey).length, 1,
    'the private recovery image must only be deleted by the successful claim');
  assert.equal(await resolveActor({ issuer: 'https://issuer.synthetic', subject: 'subject-recovery' }), null,
    'manual recovery removes the synthetic account identity after deleting private media');
  assert.equal((await sql`SELECT user_id FROM fam_account_deletion_jobs WHERE user_id = ${recoveryUserId};`)?.[0]?.length ?? 0, 0);
  const quotaUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
  const quotaListing = { user_id: quotaUserId, school_id: 'synthetic-school', title: 'Синтетическое объявление',    description: 'Проверка ограничения количества', category: 'Учёба', price_text: 'Бесплатно', is_event: false,
    max_seats: 0, status: 'pending' };
  const legacyBucketUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad';
  const legacyBucketListing = { ...quotaListing, user_id: legacyBucketUserId, title: 'Синтетическая проверка старых окон' };
  const firstLegacyWindow = new Date(Date.now() - 40 * 60_000);
  const secondLegacyWindow = new Date(Date.now() - 10 * 60_000);
  await sql`INSERT INTO fam_submission_quotas (user_id, action, window_start, submission_count)
    VALUES (${legacyBucketUserId}, 'listing', Unwrap(CAST(${firstLegacyWindow.toISOString()} AS Timestamp)), Unwrap(CAST(3 AS Uint32)));`;
  await sql`INSERT INTO fam_submission_quotas (user_id, action, window_start, submission_count)
    VALUES (${legacyBucketUserId}, 'listing', Unwrap(CAST(${secondLegacyWindow.toISOString()} AS Timestamp)), Unwrap(CAST(1 AS Uint32)));`;
  assert.ok((await repo.createListing(legacyBucketListing)).id,
    'one remaining listing is allowed after aggregating both active legacy hour buckets');
  const consolidatedLegacyQuota = await sql`SELECT window_start, submission_count FROM fam_submission_quotas
    WHERE user_id = ${legacyBucketUserId} AND action = 'listing' ORDER BY window_start;`;
  assert.equal(consolidatedLegacyQuota[0].length, 1, 'legacy quota buckets are consolidated in YDB');
  assert.equal(Number(consolidatedLegacyQuota[0][0].submission_count), 5, 'legacy quota counts are preserved');
  assert.equal(new Date(consolidatedLegacyQuota[0][0].window_start).getTime(), firstLegacyWindow.getTime(),
    'consolidation retains the earliest active quota window');
  assert.deepEqual(await repo.createListing(legacyBucketListing), { ok: false, code: 'rate_limited' },
    'the next listing remains blocked after legacy buckets are consolidated');
  await sql`DELETE FROM fam_listings WHERE user_id = ${legacyBucketUserId};`;
  await sql`DELETE FROM fam_submission_quotas WHERE user_id = ${legacyBucketUserId};`;
  for (let i = 0; i < 5; i++) await repo.createListing(quotaListing);
  const listingQuotaState = await sql`SELECT action, submission_count, window_start FROM fam_submission_quotas WHERE user_id = ${quotaUserId};`;
  assert.equal(Number(listingQuotaState[0].find(row => row.action === 'listing')?.submission_count), 5,
    'the serializable counter records the five allowed listings');
  assert.deepEqual(await repo.createListing(quotaListing), { ok: false, code: 'rate_limited' },
    'the sixth listing in one hour is rejected for this synthetic account');
  const quotaAvatarKey = `pending/${quotaUserId}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp`;
  await repo.registerPendingImage(quotaUserId, quotaAvatarKey);
  privateObjects.set(quotaAvatarKey, { body: Buffer.from('synthetic-webp'), contentType: 'image/webp' });
  quotaPendingImages = createS3PendingImageStore({
    FAM_RU_S3_ENDPOINT: 'http://127.0.0.1:9000', FAM_RU_S3_BUCKET: 'synthetic-private',
    FAM_RU_S3_ACCESS_KEY_ID: 'synthetic-access', FAM_RU_S3_SECRET_ACCESS_KEY: 'synthetic-secret',
  }, {
    send: async input => { privateObjects.set(input.Key, { body: Buffer.from(input.Body), contentType: input.ContentType }); },
    get: async input => {
      const object = privateObjects.get(input.Key);
      return object ? { ContentType: object.contentType, ContentLength: object.body.length,
        Body: Readable.from([object.body]) } : null;
    },
    remove: async input => { privateObjects.delete(input.Key); },
  });
  const quotaAvatarApi = createListingsApi({ authenticate: async () => ({ issuer: 'https://issuer.synthetic', subject: 'quota-avatar-user' }),
    resolveActor: async () => ({ id: quotaUserId, school_id: 'synthetic-school', role: 'student' }), repository: repo,
    pendingImages: quotaPendingImages });
  const quotaAvatarResponse = await quotaAvatarApi(apiRequest('POST', '/api/v1/me/avatar', 'quota-avatar', { image_key: quotaAvatarKey }));
  assert.equal(quotaAvatarResponse.status, 429, 'avatar submission shares the exhausted listing quota');
  assert.equal(privateObjects.has(quotaAvatarKey), false, 'the rejected avatar object is removed from private storage');
  const quotaAvatarState = await sql`SELECT status FROM fam_pending_media WHERE object_key = ${quotaAvatarKey} LIMIT 1;`;
  assert.equal(quotaAvatarState[0].length, 0, 'the rejected avatar registration is removed through the cleanup lease');
  const rejectedAvatar = await sql`SELECT id FROM fam_avatar_reviews WHERE user_id = ${quotaUserId} AND status = 'pending';`;
  assert.equal(rejectedAvatar[0].length, 0, 'a rate-limited avatar is not queued for review');
  const quotaIdea = { user_id: quotaUserId, school_id: 'synthetic-school', text: 'Синтетическая идея',
    ai_status: 'pending', ai_summary: 'Идея', ai_reason: 'review_unavailable', admin_status: 'new' };
  for (let i = 0; i < 5; i++) await repo.createIdea(quotaIdea);
  assert.deepEqual(await repo.createIdea(quotaIdea), { ok: false, code: 'rate_limited' },
    'the sixth idea in one hour is rejected for this synthetic account');
  for (let i = 0; i < 5; i++) await repo.reserveImageUpload(quotaUserId);
  assert.equal(await repo.reserveImageUpload(quotaUserId), false,
    'a sixth image decode reservation in one hour is rejected for this synthetic account');
  const quotaRows = await sql`SELECT action, submission_count FROM fam_submission_quotas WHERE user_id = ${quotaUserId};`;
  assert.deepEqual(Object.fromEntries(quotaRows[0].map(row => [row.action, Number(row.submission_count)])), { idea: 5, image_upload: 5, listing: 5 });
  const indexProbes = await Promise.all([
    sql`SELECT id FROM fam_avatar_reviews VIEW fam_avatar_reviews_user_id_idx WHERE user_id = ${quotaUserId};`,
    sql`SELECT announcement_id FROM fam_school_announcements VIEW fam_school_announcements_author_id_idx WHERE author_id = ${quotaUserId};`,
    sql`SELECT poll_id FROM fam_school_polls VIEW fam_school_polls_author_id_idx WHERE author_id = ${quotaUserId};`,
    sql`SELECT choice_index FROM fam_school_poll_votes VIEW fam_school_poll_votes_voter_id_idx WHERE voter_id = ${quotaUserId};`,
  ]);
  assert.ok(indexProbes.every(rows => (rows?.[0]?.length ?? 0) === 0), 'all four FK lookup indexes are usable on the empty synthetic tables');
  const agentQueue = createYdbAgentTaskQueue(sql);
  const coderBucket = new Date();
  coderBucket.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 3; i++) {
    await repo.recordSiteError({ eventCode: 'js_runtime', pageArea: 'auth', occurredAt: new Date(coderBucket.getTime() + i * 60_000) });
  }
  const coderSlotDate = new Date();
  coderSlotDate.setUTCMinutes(Math.floor(coderSlotDate.getUTCMinutes() / 15) * 15, 0, 0);
  const coderSlot = coderSlotDate.toISOString().slice(0, 16);
  const coderTask = await agentQueue.enqueueSafeCoderTask(coderSlot);
  assert.equal(coderTask.created, true, 'thresholded aggregate telemetry creates a synthetic manual-review task');
  assert.equal(coderTask.task_key, 'audit_frontend_runtime');
  const initialCoderQueueHealth = await agentQueue.getAgentTaskQueueHealth();
  assert.equal(initialCoderQueueHealth.queued, 1);
  assert.equal(initialCoderQueueHealth.claimed, 0);
  assert.deepEqual(Object.keys(initialCoderQueueHealth).sort(),
    ['awaiting_approval', 'claimed', 'expired_leases', 'failed_last_24h', 'in_progress', 'oldest_queued_minutes', 'queued']);
  const initialAgentMetrics = await agentQueue.getAgentTaskMetrics();
  assert.ok(initialAgentMetrics.some(row => row.agent_key === 'technical' && row.status === 'queued' && row.count === 1));
  assert.ok(initialAgentMetrics.every(row => Object.keys(row).sort().join(',') === 'agent_key,count,status'),
    'task metrics expose only the allowlisted aggregate contract');
  assert.equal((await agentQueue.enqueueSafeCoderTask(coderSlot)).created, false, 'coder task enqueue is idempotent per quarter-hour slot');
  const claimedBeforeCoder = await agentQueue.claimSafeTasks(5);
  assert.equal(claimedBeforeCoder.some(task => task.task_type === 'coder_patch_request'), false,
    'the automated worker allowlist never claims coder tasks');
  const queuedCoder = await sql`SELECT status, payload_json FROM fam_agent_tasks WHERE id = ${coderTask.id};`;
  assert.equal(queuedCoder?.[0]?.[0]?.status, 'queued', 'coder task stays out of the automated safe worker');
  const coderPayload = JSON.parse(queuedCoder?.[0]?.[0]?.payload_json ?? 'null');
  assert.deepEqual(Object.keys(coderPayload).sort(), ['event_code', 'occurrences', 'page_area', 'task_key'],
    'coder task carries only the fixed aggregate schema');
  assert.equal(coderPayload.task_key, coderTask.task_key);
  assert.ok(['js_runtime', 'unhandled_rejection', 'listings_load_failed'].includes(coderPayload.event_code));
  assert.ok(['auth', 'listings', 'notifications', 'database', 'other'].includes(coderPayload.page_area));
  assert.ok(Number.isInteger(coderPayload.occurrences) && coderPayload.occurrences >= 3 && coderPayload.occurrences <= 1000);
  const concurrentCoderClaims = await Promise.allSettled([
    agentQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 }),
    agentQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 }),
  ]);
  const successfulCoderClaims = concurrentCoderClaims
    .filter(result => result.status === 'fulfilled' && result.value !== null)
    .map(result => result.value);
  assert.equal(successfulCoderClaims.length, 1,
    `concurrent coder bridge calls must issue one live claim; outcomes: ${concurrentCoderClaims.map(result =>
      result.status === 'fulfilled' ? (result.value ? 'claimed' : 'empty') : `rejected: ${inspect(result.reason, { depth: 5 })}`).join(' | ')}`);
  const coderClaim = successfulCoderClaims[0];
  assert.equal(coderClaim.id, coderTask.id);
  assert.equal(coderClaim.task_key, coderPayload.task_key);
  const claimedCoderQueueHealth = await agentQueue.getAgentTaskQueueHealth();
  assert.equal(claimedCoderQueueHealth.queued, 0);
  assert.equal(claimedCoderQueueHealth.claimed, 1);
  const claimedAgentMetrics = await agentQueue.getAgentTaskMetrics();
  assert.ok(claimedAgentMetrics.some(row => row.agent_key === 'technical' && row.status === 'claimed' && row.count === 1));
  assert.equal(await agentQueue.releaseSafeCoderTask({ id: coderClaim.id, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: coderClaim.claim_token }), true, 'archive failure can safely return an unstarted claim');
  const releasedCoderRow = await sql`SELECT status, attempt_count, claim_token FROM fam_agent_tasks WHERE id = ${coderTask.id};`;
  assert.equal(releasedCoderRow?.[0]?.[0]?.status, 'queued');
  assert.equal(releasedCoderRow?.[0]?.[0]?.attempt_count, 0, 'archive failure does not consume an execution attempt');
  assert.equal(releasedCoderRow?.[0]?.[0]?.claim_token, null);
  const archiveRetryClaim = await agentQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 });
  assert.notEqual(archiveRetryClaim.claim_token, coderClaim.claim_token);
  assert.equal(await agentQueue.finishSafeCoderTask({ id: coderClaim.id, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: coderClaim.claim_token, resultCode: 'model_failed' }), false, 'released claim token is stale');
  assert.equal(await agentQueue.finishSafeCoderTask({ id: archiveRetryClaim.id, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: archiveRetryClaim.claim_token, resultCode: 'model_failed' }), true);
  assert.equal(await agentQueue.finishSafeCoderTask({ id: coderClaim.id, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: coderClaim.claim_token, resultCode: 'model_failed' }), false, 'finished coder leases cannot be replayed');
  const failedRetryClaim = await agentQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 });
  assert.equal(failedRetryClaim.id, coderTask.id, 'a retryable model failure is requeued and claimed once');
  assert.notEqual(failedRetryClaim.claim_token, coderClaim.claim_token, 'a retry receives a fresh claim token');
  const failedRetryRow = await sql`SELECT status, attempt_count, max_attempts, claim_token, result_summary
    FROM fam_agent_tasks WHERE id = ${coderTask.id} LIMIT 1;`;
  assert.equal(failedRetryRow?.[0]?.[0]?.status, 'claimed');
  assert.equal(failedRetryRow?.[0]?.[0]?.attempt_count, 2);
  assert.equal(failedRetryRow?.[0]?.[0]?.max_attempts, 2);
  assert.equal(failedRetryRow?.[0]?.[0]?.claim_token, failedRetryClaim.claim_token);
  assert.ok((await sql`SELECT event_type FROM fam_agent_task_events WHERE task_id = ${coderTask.id};`)
    ?. [0]?.some(event => event.event_type === 'retry_scheduled'));
  assert.equal(await agentQueue.finishSafeCoderTask({ id: failedRetryClaim.id, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: failedRetryClaim.claim_token, resultCode: 'model_failed' }), true);
  assert.equal(await agentQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 }), null,
    'a failed model execution is not retried after the attempt budget is exhausted');
  const failedRetryFinal = await sql`SELECT status, attempt_count, max_attempts FROM fam_agent_tasks WHERE id = ${coderTask.id} LIMIT 1;`;
  assert.equal(failedRetryFinal?.[0]?.[0]?.status, 'failed');
  assert.equal(failedRetryFinal?.[0]?.[0]?.attempt_count, 2);
  assert.equal(failedRetryFinal?.[0]?.[0]?.max_attempts, 2);
  const retryTaskId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const retryPayload = JSON.stringify({ task_key: 'audit_frontend_runtime', event_code: 'js_runtime', page_area: 'other', occurrences: 3 });
  await sql`INSERT INTO fam_agent_tasks
    (id, agent_key, task_type, title, description, priority, status, source, approval_required,
      payload_json, result_summary, attempt_count, max_attempts, available_at, claim_token,
      claimed_by, claimed_at, lease_expires_at, started_at, finished_at, created_at, updated_at)
    VALUES (${retryTaskId}, 'technical', 'coder_patch_request', 'Synthetic retry lifecycle',
      'Synthetic data only.', 'normal', 'claimed', 'scheduled_audit', false, ${retryPayload}, 'stale result',
      Unwrap(CAST(1 AS Uint32)), Unwrap(CAST(3 AS Uint32)), CurrentUtcTimestamp(), 'stale-token',
      'fam-agent-qwen-coder-v1', CurrentUtcTimestamp() - Interval('PT3H'),
      CurrentUtcTimestamp() - Interval('PT1H'), CurrentUtcTimestamp() - Interval('PT3H'),
      CurrentUtcTimestamp(), CurrentUtcTimestamp(), CurrentUtcTimestamp());`;
  const retryClaim = await agentQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 });
  assert.equal(retryClaim.id, retryTaskId, 'an expired attempt is requeued and claimed again');
  assert.notEqual(retryClaim.claim_token, 'stale-token');
  const retriedRow = await sql`SELECT status, attempt_count, claim_token, started_at, finished_at, result_summary
    FROM fam_agent_tasks WHERE id = ${retryTaskId} LIMIT 1;`;
  assert.equal(retriedRow?.[0]?.[0]?.status, 'claimed');
  assert.equal(retriedRow?.[0]?.[0]?.attempt_count, 2);
  assert.equal(retriedRow?.[0]?.[0]?.claim_token, retryClaim.claim_token);
  assert.equal(retriedRow?.[0]?.[0]?.started_at, null);
  assert.equal(retriedRow?.[0]?.[0]?.finished_at, null);
  assert.equal(retriedRow?.[0]?.[0]?.result_summary,
    'Ограниченное техническое задание принято локальным анализатором.');
  assert.ok((await sql`SELECT event_type FROM fam_agent_task_events WHERE task_id = ${retryTaskId};`)
    ?. [0]?.some(event => event.event_type === 'retry_scheduled'));
  await sql`DELETE FROM fam_agent_task_events WHERE task_id = ${retryTaskId};`;
  await sql`DELETE FROM fam_agent_tasks WHERE id = ${retryTaskId};`;
  await sql`DELETE FROM fam_site_error_counts
    WHERE hour_bucket = Unwrap(CAST(${coderBucket.toISOString()} AS Timestamp))
      AND event_code = 'js_runtime' AND page_area = 'auth';`;
  for (const [index, [eventCode, pageArea, taskKey]] of [
    ['notifications_load_failed', 'notifications', 'audit_client_resilience'],
    ['database_request_failed', 'database', 'audit_client_resilience'],
    ['auth_backend_failed', 'auth', 'audit_client_resilience'],
  ].entries()) {
    await sql`DELETE FROM fam_site_error_counts WHERE event_code IN
      ('js_runtime', 'unhandled_rejection', 'listings_load_failed', 'notifications_load_failed',
        'database_request_failed', 'auth_backend_failed');`;
    const eventBucket = new Date();
    eventBucket.setUTCMinutes(0, 0, 0);
    await sql`UPSERT INTO fam_site_error_counts
      (hour_bucket, event_code, page_area, event_count, created_at, updated_at)
      VALUES (Unwrap(CAST(${eventBucket.toISOString()} AS Timestamp)), ${eventCode}, ${pageArea},
        Unwrap(CAST(3 AS Uint32)), CurrentUtcTimestamp(), CurrentUtcTimestamp());`;
    const followupSlotDate = new Date(coderSlotDate.getTime() + (index + 1) * 15 * 60 * 1000);
    const followupTask = await agentQueue.enqueueSafeCoderTask(followupSlotDate.toISOString().slice(0, 16));
    assert.equal(followupTask.created, true, `${eventCode} aggregate creates a synthetic coder review task`);
    assert.equal(followupTask.task_key, taskKey, `${eventCode} maps to its fixed task key`);
    const followupPayloadRows = await sql`SELECT status, payload_json FROM fam_agent_tasks WHERE id = ${followupTask.id} LIMIT 1;`;
    assert.equal(followupPayloadRows?.[0]?.[0]?.status, 'queued',
      'new coder task remains outside the automated safe-worker allowlist');
    const followupPayload = JSON.parse(followupPayloadRows?.[0]?.[0]?.payload_json ?? 'null');
    assert.deepEqual(followupPayload, { task_key: taskKey, event_code: eventCode, page_area: pageArea, occurrences: 3 });
    const followupClaim = await agentQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 });
    assert.equal(followupClaim.id, followupTask.id);
    assert.equal(followupClaim.event_code, eventCode);
    assert.equal(await agentQueue.finishSafeCoderTask({ id: followupClaim.id, workerId: 'fam-agent-qwen-coder-v1',
      claimToken: followupClaim.claim_token, resultCode: 'model_no_patch' }), true);
    await sql`DELETE FROM fam_site_error_counts
      WHERE hour_bucket = Unwrap(CAST(${eventBucket.toISOString()} AS Timestamp))
        AND event_code = ${eventCode} AND page_area = ${pageArea};`;
  }
  const lifecycleTaskId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const lifecyclePayload = JSON.stringify({ task_key: 'audit_frontend_runtime', event_code: 'js_runtime', page_area: 'other', occurrences: 3 });
  await sql`INSERT INTO fam_agent_tasks
    (id, agent_key, task_type, title, description, priority, status, source, approval_required,
      payload_json, result_summary, attempt_count, max_attempts, available_at, claim_token,
      claimed_by, claimed_at, lease_expires_at, started_at, finished_at, created_at, updated_at)
    VALUES (${lifecycleTaskId}, 'technical', 'coder_patch_request', 'Synthetic lifecycle verification',
      'Synthetic data only.', 'normal', 'queued', 'scheduled_audit', false, ${lifecyclePayload}, NULL,
      Unwrap(CAST(0 AS Uint32)), Unwrap(CAST(1 AS Uint32)), CurrentUtcTimestamp(), NULL, NULL, NULL,
      NULL, NULL, NULL, CurrentUtcTimestamp(), CurrentUtcTimestamp());`;
  const lifecycleClaim = await agentQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 });
  assert.equal(lifecycleClaim.id, lifecycleTaskId);
  assert.equal(await agentQueue.startSafeCoderTask({ id: lifecycleTaskId, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: lifecycleClaim.claim_token }), true);
  assert.equal(await agentQueue.heartbeatSafeCoderTask({ id: lifecycleTaskId, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: lifecycleClaim.claim_token }), true);
  assert.equal(await agentQueue.advanceSafeCoderTask({ id: lifecycleTaskId, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: lifecycleClaim.claim_token, stage: 'model_generated', patchSha256: 'a'.repeat(64) }), true);
  assert.equal(await agentQueue.heartbeatSafeCoderTask({ id: lifecycleTaskId, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: lifecycleClaim.claim_token }), true);
  assert.equal(await agentQueue.advanceSafeCoderTask({ id: lifecycleTaskId, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: lifecycleClaim.claim_token, stage: 'qa_passed', patchSha256: 'a'.repeat(64), reviewerId: 'fam-ru-independent-qa-v1' }), true);
  const lifecyclePrUrl = 'https://github.com/spartakdubov059/fam-website/pull/42';
  const lifecycleCommitSha = '0123456789abcdef0123456789abcdef01234567';
  assert.equal(await agentQueue.advanceSafeCoderTask({ id: lifecycleTaskId, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: lifecycleClaim.claim_token, stage: 'pr_created', prNumber: 42,
    prUrl: lifecyclePrUrl, commitSha: lifecycleCommitSha }), true);
  const lifecycleResult = await sql`SELECT status, claimed_by, claim_token, lease_expires_at, result_summary,
      pr_url, pr_commit_sha
    FROM fam_agent_tasks WHERE id = ${lifecycleTaskId} LIMIT 1;`;
  assert.equal(lifecycleResult?.[0]?.[0]?.status, 'awaiting_approval');
  assert.equal(lifecycleResult?.[0]?.[0]?.claimed_by, null, 'PR handoff releases the worker');
  assert.equal(lifecycleResult?.[0]?.[0]?.claim_token, null);
  assert.equal(lifecycleResult?.[0]?.[0]?.lease_expires_at, null);
  assert.equal(lifecycleResult?.[0]?.[0]?.pr_url, lifecyclePrUrl);
  assert.equal(lifecycleResult?.[0]?.[0]?.pr_commit_sha, lifecycleCommitSha);
  assert.ok(lifecycleResult?.[0]?.[0]?.result_summary?.includes(`${lifecyclePrUrl} (${lifecycleCommitSha})`));
  assert.match(lifecycleResult?.[0]?.[0]?.result_summary ?? '', /независимая проверка кода, CI и решение владельца ещё ожидаются/);
  assert.equal(await agentQueue.heartbeatSafeCoderTask({ id: lifecycleTaskId, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: lifecycleClaim.claim_token }), false, 'a released claim cannot heartbeat or replay');
  await sql`DELETE FROM fam_agent_task_events WHERE task_id = ${lifecycleTaskId};`;
  await sql`DELETE FROM fam_agent_tasks WHERE id = ${lifecycleTaskId};`;
  const safeTask = await agentQueue.enqueueSafeTask('queue_health_check', '2026-11-20T03:00');
  assert.equal(safeTask.created, true);
  assert.equal((await agentQueue.enqueueSafeTask('queue_health_check', '2026-11-20T03:00')).created, false,
    'safe scheduled task enqueue is idempotent');
  const claimedSafeTasks = await agentQueue.claimSafeTasks(1);
  assert.equal(claimedSafeTasks.length, 1);
  assert.equal(claimedSafeTasks[0].task_type, 'queue_health_check');
  assert.equal(Object.hasOwn(claimedSafeTasks[0], 'payload'), false, 'worker claim does not expose arbitrary task payload');
  assert.equal(await agentQueue.finishSafeTask({ id: claimedSafeTasks[0].id, claimToken: claimedSafeTasks[0].claim_token,
    status: 'completed', summary: 'Synthetic aggregate queue check completed.' }), true);
  assert.equal(await agentQueue.finishSafeTask({ id: claimedSafeTasks[0].id, claimToken: claimedSafeTasks[0].claim_token,
    status: 'completed', summary: 'Stale claim must not complete.' }), false, 'finished claims cannot be replayed');
  const safeQueueHealth = await agentQueue.getSafeTaskQueueHealth();
  assert.equal(safeQueueHealth.statuses.completed, 1);
  assert.equal(safeQueueHealth.content_read, false);
  const concurrentEnqueues = await Promise.all([
    agentQueue.enqueueSafeTask('queue_health_check', '2026-11-20T03:15'),
    agentQueue.enqueueSafeTask('queue_health_check', '2026-11-20T03:15'),
  ]);
  assert.equal(concurrentEnqueues.filter(result => result.created).length, 1,
    'concurrent idempotent enqueues create one task');
  const concurrentClaims = await Promise.all([agentQueue.claimSafeTasks(1), agentQueue.claimSafeTasks(1)]);
  assert.equal(concurrentClaims.reduce((total, tasks) => total + tasks.length, 0), 1,
    'a concurrent worker cannot claim the same task twice');
  const racedClaim = concurrentClaims.flat()[0];
  assert.equal(await agentQueue.finishSafeTask({ id: racedClaim.id, claimToken: racedClaim.claim_token,
    status: 'completed', summary: 'Concurrent synthetic claim completed once.' }), true);
  const syntheticSystemHealth = createSystemHealthTaskHandler({
    readinessCheck: async () => ({ ready: true, services: { auth: true, database: true, objectStorage: true } }),
    timerCheck: async () => ({ ok: true, timers: [{ unit: 'fam-ru-synthetic.timer', ok: true }] }),
    queueHealthCheck: async () => {
      const health = await repo.getRuBackgroundQueueHealth();
      const safeTasks = await agentQueue.getSafeTaskQueueHealth();
      return { ...health, queues: { ...health.queues, safe_agent_tasks: safeTasks }, content_read: false };
    },
    schemaCheck: async () => schemaHealth,
  });
  let scheduledTime = new Date('2026-11-20T03:40:00.000Z');
  const scheduledWorker = createSafeAgentTaskWorker({ queue: agentQueue, handlers: {
    queue_health_check: async () => {
      const health = await agentQueue.getSafeTaskQueueHealth();
      return `Синтетическая проверка очередей: ожидают ${health.statuses.queued}; содержимое не читалось.`;
    },
    daily_report_digest: async () => {
      const result = await createOrchestratorDailyDigest({ repository: repo, now: () => scheduledTime })();
      return `Синтетическая сводка за ${result.date} обработана агрегированно.`;
    },
    system_health_check: syntheticSystemHealth,
    site_error_digest: async () => {
      const result = await createSiteErrorDigest({ repository: repo, now: () => scheduledTime })();
      return `Синтетическая сводка ошибок за ${result.slot} обработана агрегированно.`;
    },
  } });
  const scheduledRuns = [];
  for (const slot of ['2026-11-20T03:40:00.000Z', '2026-11-20T04:00:00.000Z', '2026-11-20T04:15:00.000Z', '2026-11-20T04:30:00.000Z', '2026-11-20T04:45:00.000Z']) {
    scheduledTime = new Date(slot);
    scheduledRuns.push(await createScheduledSafeAgentRunner({ queue: agentQueue, worker: scheduledWorker,
      now: () => new Date(slot) })());
  }
  assert.deepEqual(scheduledRuns.map(result => ({ scheduled: result.scheduled, created: result.created,
    claimed: result.claimed, completed: result.completed, blocked: result.blocked, failed: result.failed })), [
    { scheduled: 1, created: 1, claimed: 1, completed: 1, blocked: 0, failed: 0 },
    { scheduled: 1, created: 1, claimed: 1, completed: 1, blocked: 0, failed: 0 },
    { scheduled: 0, created: 0, claimed: 0, completed: 0, blocked: 0, failed: 0 },
    { scheduled: 1, created: 1, claimed: 1, completed: 1, blocked: 0, failed: 0 },
    { scheduled: 0, created: 0, claimed: 0, completed: 0, blocked: 0, failed: 0 },
  ], 'only the active source schedule slots enqueue through the real YDB queue and safe worker');
  const scheduledRows = await sql`SELECT task_type, status FROM fam_agent_tasks WHERE source = 'scheduled_audit'
    AND task_type IN ('system_health_check', 'daily_report_digest', 'site_error_digest');`;
  assert.deepEqual(new Set((scheduledRows?.[0] ?? []).map(row => `${row.task_type}:${row.status}`)),
    new Set(['system_health_check:completed', 'daily_report_digest:completed', 'site_error_digest:completed']));
  console.log('YDB_LOCAL_INTEGRATION_PASS: school profile/role/deletion requests, same-school account and listing deletion, school content/polls, own-profile identity, private media cleanup, manual school-scoped avatar review and approval, aggregate agent reports and school-bound idea review, allowlisted hourly error telemetry, idempotent concurrent enqueue and exclusive lease-based safe agent queue, exact PR URL and commit evidence on owner-approval tasks, 03:40/04:00/04:30 UTC schedule-to-worker flows with negative 04:15/04:45 checks, synthetic health checks and real digest handlers, persistent hourly listing/idea/image-upload quotas, four secondary lookup indexes, listings, favorites, ideas, messages, events, all on disposable synthetic local database');
} catch (error) {
  console.error(inspect(error, { depth: null }));
  process.exitCode = 1;
} finally {
  syntheticPendingImages?.close();
  quotaPendingImages?.close();
  try { await cleanupSyntheticSchool?.(); } catch { /* disposable fixture cleanup is best effort */ }
  await driver.close();
}
