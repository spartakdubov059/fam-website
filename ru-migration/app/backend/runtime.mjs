import { createFilesystemPrivateStore } from './media/filesystem-private-store.mjs';
import { createSmtpVerificationSender } from './services/smtp-verification-mail.mjs';
import { parseTrustedReviewIds } from './services/ru-pr-review-evidence.mjs';
import { Driver } from '@ydbjs/core';
import { query, identifier, fragment, join } from '@ydbjs/query';
import { createYdbCredentials, getYdbDiscoveryOptions } from './auth/ydb-credentials.mjs';
import { createOidcBearerAuthenticator } from './auth/oidc-bearer.mjs';
import { createDatabaseActorResolver } from './auth/database-actor.mjs';
import { createSuspensionWriteGuard } from './auth/suspension-write-guard.mjs';
import { createYandexIdAuth } from './auth/yandex-id.mjs';
import { createYdbSessionStore } from './auth/ydb-session-store.mjs';
import { createYdbListingsRepository } from './repositories/ydb-listings.mjs';
import { createYdbAgentTaskQueue } from './repositories/ydb-agent-task-queue.mjs';
import { createListingsApi } from './services/listings-api.mjs';
import { createMediaApi } from './services/media-api.mjs';
import { createS3PendingImageStore } from './media/s3-pending-store.mjs';
import { createPendingMediaCleanupOperation } from './services/cleanup-pending-media.mjs';
import { createAccountDeletionRecoveryOperation } from './services/recover-account-deletions.mjs';
import { createSchoolAgentReports } from './services/school-agent-reports.mjs';
import { createAgentDailyReport } from './services/agent-daily-report.mjs';
import { createOrchestratorDailyDigest } from './services/orchestrator-daily-digest.mjs';
import { createSiteErrorDigest } from './services/site-error-digest.mjs';
import { createSystemHealthTaskHandler } from './services/system-health-task.mjs';
import { createBackgroundSystemHealthTask } from './services/background-system-health.mjs';
import { createSafeAgentTaskWorker } from './services/safe-agent-task-worker.mjs';
import { createCoderTaskBridge } from './services/coder-task-bridge.mjs';
import { createRuPrCheckVerifier } from './services/ru-pr-check-evidence.mjs';
import { createRuPrCheckWorker } from './services/ru-pr-check-worker.mjs';
import { createYdbLegalDecisionArchive } from './services/fam-legal-decision-archive.mjs';
import { createScheduledSafeAgentRunner, createScheduledCoderTaskProducer } from './services/scheduled-safe-agent-runner.mjs';
import { checkSystemdTimerHealth } from './services/systemd-timer-health.mjs';
import { createYdbSchemaHealthCheck } from './services/ydb-schema-health.mjs';
import { createYandexPostboxSender } from './services/yandex-postbox.mjs';
import { createStepUpCookie } from './auth/step-up-cookie.mjs';
import { createPostboxContextAdapter } from './auth/postbox-context.mjs';
import { initializeOptionalLocalModeration } from './services/optional-local-moderation.mjs';
import { createLegacyLinkRuntime } from './services/legacy-link-runtime.mjs';
import { createAccountRecoveryRequests } from './services/account-recovery-requests.mjs';

export function getRuntimeReadiness({ yandexConfigured, oidcConfigured, databaseReady, schemaReady = false, mediaConfigured, mediaReady = false, emailConfigured = false }) {
  const authConfigured = Boolean(yandexConfigured || oidcConfigured);
  const databaseAvailable = databaseReady === true;
  const objectStorageAvailable = mediaConfigured === true && mediaReady === true;
  const emailAvailable = !yandexConfigured || emailConfigured === true;
  return {
    mode: 'isolated-copy',
    ready: authConfigured && databaseAvailable && schemaReady === true && objectStorageAvailable && emailAvailable,
    services: { auth: authConfigured, database: databaseAvailable, schema: schemaReady === true, objectStorage: objectStorageAvailable,
      ...(yandexConfigured ? { emailVerification: emailAvailable } : {}) },
    message: !authConfigured
      ? 'Yandex ID web authentication or OIDC bearer authentication is not configured.'
      : !databaseAvailable
        ? 'Russian backend database is not ready.'
        : schemaReady !== true
          ? 'Russian database schema is incomplete or unavailable.'
          : !objectStorageAvailable
          ? (mediaConfigured ? 'Russian object storage is unavailable.' : 'Russian object storage is not configured.')
          : !emailAvailable
            ? 'Email verification delivery is not configured for Yandex ID onboarding.'
          : yandexConfigured
            ? 'Russian backend, database, and object storage are configured.'
            : 'Russian backend, database, and object storage are configured with OIDC bearer authentication.',
  };
}

// Checking all tables is more expensive than SELECT 1. Coalesce concurrent
// requests and retry failures quickly without reading any user rows.
export function createSchemaReadinessProbe(check, { cacheMs = 60_000, now = Date.now } = {}) {
  if (typeof check !== 'function' || typeof now !== 'function' || !Number.isSafeInteger(cacheMs)
      || cacheMs < 1000 || cacheMs > 300_000) throw new TypeError('invalid schema readiness probe');
  let checkedAt = 0, cached = null, inFlight = null;
  return async () => {
    const time = now();
    if (cached !== null && time >= checkedAt && time - checkedAt < (cached ? cacheMs : Math.min(cacheMs, 5000))) return cached;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try { const result = await check(); cached = result?.ok === true && result.content_read === false
        && result.write_permissions_checked === false && Number.isSafeInteger(result.tables_checked) && result.tables_checked > 0; }
      catch { cached = false; }
      checkedAt = now();
      return cached;
    })();
    try { return await inFlight; } finally { inFlight = null; }
  };
}

export function getAuthConfiguration(env = {}) {
  const yandexValues = [env.FAM_RU_YANDEX_CLIENT_ID, env.FAM_RU_YANDEX_REDIRECT_URI, env.FAM_RU_SESSION_SECRET];
  const oidcValues = [env.FAM_RU_AUTH_ISSUER, env.FAM_RU_AUTH_AUDIENCE, env.FAM_RU_AUTH_JWKS_URL];
  const yandexPresent = yandexValues.some(Boolean);
  const oidcPresent = oidcValues.some(Boolean);
  const yandexConfigured = yandexValues.every(Boolean);
  const oidcConfigured = oidcValues.every(Boolean);
  if (yandexPresent && oidcPresent) return { valid: false, reason: 'conflicting_auth_modes' };
  if ((yandexPresent && !yandexConfigured) || (oidcPresent && !oidcConfigured)) {
    return { valid: false, reason: 'incomplete_auth_configuration' };
  }
  return { valid: true, yandexConfigured, oidcConfigured };
}

export async function checkYdbReadiness(sql) {
  if (typeof sql !== 'function') return false;
  try {
    await sql`SELECT 1 AS ready;`;
    return true;
  } catch {
    return false;
  }
}

// Cloud invocations must fail promptly when discovery is unavailable. Close
// the driver on failure so a later cold-start retry does not leak connections.
export async function initializeYdbDriver(driver, { timeoutMs = 12_000 } = {}) {
  if (!driver || typeof driver.ready !== 'function' || typeof driver.close !== 'function'
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new TypeError('invalid YDB startup configuration');
  }
  try {
    await driver.ready(AbortSignal.timeout(timeoutMs));
  } catch (error) {
    driver.close();
    throw error;
  }
}

export function createYdbReadinessProbe(sql, { cacheMs = 5000, now = () => Date.now() } = {}) {
  if (typeof sql !== 'function' || !Number.isSafeInteger(cacheMs) || cacheMs < 1000 || cacheMs > 30_000
      || typeof now !== 'function') throw new TypeError('invalid YDB readiness probe configuration');
  let cachedAt = 0;
  let cachedValue = null;
  let inFlight = null;
  return async function probeYdbReadiness() {
    const current = now();
    if (cachedValue !== null && current >= cachedAt && current - cachedAt < cacheMs) return cachedValue;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      cachedValue = await checkYdbReadiness(sql);
      cachedAt = now();
      return cachedValue;
    })();
    try { return await inFlight; } finally { inFlight = null; }
  };
}

// Bucket checks are read-only and coalesced to limit request volume.
export function createMediaReadinessProbe(store, { cacheMs = 300_000, now = Date.now } = {}) {
  if (!Number.isSafeInteger(cacheMs) || cacheMs < 1000 || cacheMs > 600_000 || typeof now !== 'function')
    throw new TypeError('invalid media readiness probe configuration');
  let checkedAt = 0, cached = null, inFlight = null;
  return async () => {
    if (!store || typeof store.checkAvailability !== 'function') return false;
    const time = now();
    if (cached !== null && time >= checkedAt && time - checkedAt < (cached ? cacheMs : Math.min(cacheMs, 15_000))) return cached;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try { cached = (await store.checkAvailability()) === true; } catch { cached = false; }
      checkedAt = now();
      return cached;
    })();
    try { return await inFlight; } finally { inFlight = null; }
  };
}

export async function createRuntime(env = process.env, { allowBackgroundJobsOnly = false, authFetch = globalThis.fetch,
  postboxFetch = globalThis.fetch, stageAuthenticate = null } = {}) {
  if (stageAuthenticate !== null && (typeof stageAuthenticate !== 'function' || env.FAM_RU_STAGE_ONLY !== '1'
      || env.FAM_RU_STAGE_SYNTHETIC_LOGIN !== '1' || allowBackgroundJobsOnly)) throw new Error('STAGE_AUTH_NOT_ALLOWED');
  const mailTransport = env.FAM_RU_MAIL_TRANSPORT || 'postbox';
  if (!['postbox','smtp'].includes(mailTransport)) throw new TypeError('invalid_mail_transport');
  if (mailTransport === 'smtp' && (env.FAM_RU_POSTBOX_IAM_TOKEN_FILE || env.FAM_RU_POSTBOX_YANDEX_METADATA === '1'))
    throw new TypeError('conflicting_mail_transport_configuration');
  const postboxMetadata = env.FAM_RU_POSTBOX_YANDEX_METADATA || '0';
  if (!['0', '1'].includes(postboxMetadata)) throw new TypeError('invalid_postbox_metadata_configuration');
  const withPostboxContext = createPostboxContextAdapter({ tokenFile: env.FAM_RU_POSTBOX_IAM_TOKEN_FILE,
    useYandexMetadata: postboxMetadata === '1' });
  const databaseUrl = env.FAM_RU_DATABASE_URL;
  const issuer = env.FAM_RU_AUTH_ISSUER;
  const audience = env.FAM_RU_AUTH_AUDIENCE;
  const jwksUri = env.FAM_RU_AUTH_JWKS_URL;
  const authConfig = getAuthConfiguration(env);
  if (!authConfig.valid && allowBackgroundJobsOnly !== true) return null;
  const yandexConfigured = authConfig.valid && authConfig.yandexConfigured;
  const safetyKey = env.FAM_RU_SAFETY_HMAC_KEY || (yandexConfigured ? env.FAM_RU_SESSION_SECRET : null);
  const oidcConfigured = authConfig.valid && authConfig.oidcConfigured;
  if (!databaseUrl || (!yandexConfigured && !oidcConfigured && allowBackgroundJobsOnly !== true)) return null;
  const mediaTransport = env.FAM_RU_MEDIA_STORAGE || 's3';
  if (!['s3','filesystem'].includes(mediaTransport)) throw new TypeError('invalid_media_storage');
  if (mediaTransport === 'filesystem' && Object.keys(env).some(key => key.startsWith('FAM_RU_S3_') && env[key] && env[key] !== '0'))
    throw new TypeError('conflicting_media_storage_configuration');
  const mediaMetadata = env.FAM_RU_S3_YANDEX_METADATA || '0';
  if (!['0','1'].includes(mediaMetadata)) throw new TypeError('invalid_s3_metadata_configuration');
  const mediaConfigured = mediaTransport === 'filesystem' ? Boolean(env.FAM_RU_MEDIA_ROOT) : Boolean(env.FAM_RU_S3_ENDPOINT && env.FAM_RU_S3_BUCKET
    && (mediaMetadata === '1' || (env.FAM_RU_S3_ACCESS_KEY_ID && env.FAM_RU_S3_SECRET_ACCESS_KEY)));
  const sendRoleVerificationEmail = mailTransport === 'smtp'
    ? createSmtpVerificationSender({ host: env.FAM_RU_SMTP_HOST, port: env.FAM_RU_SMTP_PORT,
      user: env.FAM_RU_SMTP_USER, passwordFile: env.FAM_RU_SMTP_PASSWORD_FILE, from: env.FAM_RU_SMTP_FROM })
    : createYandexPostboxSender({ fromEmail: env.FAM_RU_POSTBOX_FROM_EMAIL, fetchImpl: postboxFetch });
  const pendingImages = mediaConfigured ? (mediaTransport === 'filesystem'
    ? createFilesystemPrivateStore(env.FAM_RU_MEDIA_ROOT) : createS3PendingImageStore(env)) : null;
  const probeMediaReadiness = createMediaReadinessProbe(pendingImages);
  const credentialsProvider = createYdbCredentials(env);
  const driver = new Driver(databaseUrl, { credentialsProvider, ...getYdbDiscoveryOptions(env) });
  try { await initializeYdbDriver(driver); }
  catch (error) { pendingImages?.close?.(); throw error; }
  const sql = query(driver);
  const yandexAuth = yandexConfigured ? createYandexIdAuth({
    clientId: env.FAM_RU_YANDEX_CLIENT_ID,
    redirectUri: env.FAM_RU_YANDEX_REDIRECT_URI,
    sessionSecret: env.FAM_RU_SESSION_SECRET, fetchImpl: authFetch, sessionStore: createYdbSessionStore(sql),
  }) : null;
  const primaryAuthenticate = yandexAuth?.authenticate || (oidcConfigured
    ? createOidcBearerAuthenticator({ issuer, audience, jwksUri, fetchImpl: authFetch })
    : async () => null);
  const authenticate = stageAuthenticate
    ? async req => stageAuthenticate(req) || await primaryAuthenticate(req)
    : primaryAuthenticate;
  const probeYdbReadiness = createYdbReadinessProbe(sql);
  const schemaHealthCheck = createYdbSchemaHealthCheck(sql, { identifier, fragment, join });
  const probeSchemaReadiness = createSchemaReadinessProbe(schemaHealthCheck);
  const resolveActor = createDatabaseActorResolver(sql);
  const repository = createYdbListingsRepository(sql);
  const stepUpCookie = yandexAuth ? createStepUpCookie({ secret: env.FAM_RU_SESSION_SECRET,
    secure: new URL(env.FAM_RU_YANDEX_REDIRECT_URI).protocol === 'https:' }) : null;
  let legacyLink = null;
  try { if (!allowBackgroundJobsOnly) legacyLink = createLegacyLinkRuntime({ env, sql, authenticate, stepUpCookie }); }
  catch (error) { await driver.close(); throw error; }
  let accountRecoveryApi = null;
  if (!allowBackgroundJobsOnly && env.FAM_RU_ACCOUNT_RECOVERY_ENABLED === '1') {
    try {
      if (!legacyLink) throw new Error('legacy linking must be configured for recovery intake');
      accountRecoveryApi = createAccountRecoveryRequests({ sql, authenticate, stepUpCookie,
        origin: new URL(env.FAM_RU_YANDEX_REDIRECT_URI).origin, key: env.FAM_RU_SESSION_SECRET });
    } catch (error) { await legacyLink?.close(); await driver.close(); throw error; }
  }
  // Explicit opt-in; the model and its package must be provisioned locally.
  const { advisor: moderationAdvisor, status: moderationAdvisorStatus } = await initializeOptionalLocalModeration({
    enabled: env.FAM_RU_LOCAL_MODERATION_ADVISOR === '1' && !allowBackgroundJobsOnly,
  });
  if (moderationAdvisorStatus === 'unavailable_manual_review') {
    console.warn('Local moderation advisor unavailable; manual review remains required.');
  }
  const agentTaskQueue = createYdbAgentTaskQueue(sql);
  const legalDecisionArchive = createYdbLegalDecisionArchive(sql);
  const coderTaskBridge = createCoderTaskBridge({ queue: agentTaskQueue, token: env.FAM_RU_CODER_WORKER_TOKEN,
    qaToken: env.FAM_RU_QA_WORKER_TOKEN, legalDecisionArchive });
  const queueHealthCheck = async () => {
    const [health, safeAgentTasks] = await Promise.all([
      repository.getRuBackgroundQueueHealth(), agentTaskQueue.getSafeTaskQueueHealth(),
    ]);
    return { ...health, queues: { ...health.queues, safe_agent_tasks: safeAgentTasks },
      content_read: health.content_read === false && safeAgentTasks.content_read === false };
  };
  const getReadiness = async (functionContext = null) => {
    const [databaseReady, mediaReady] = await Promise.all([
      probeYdbReadiness(), mediaConfigured ? probeMediaReadiness() : false,
    ]);
    const schemaReady = databaseReady ? await probeSchemaReadiness() : false;
    return getRuntimeReadiness({ yandexConfigured: Boolean(yandexAuth), oidcConfigured,
      databaseReady, schemaReady, mediaConfigured, mediaReady,
      emailConfigured: Boolean(sendRoleVerificationEmail && (mailTransport === 'smtp'
        ? await sendRoleVerificationEmail.hasCredential() : await withPostboxContext.hasCredential(functionContext))) });
  };
  const systemHealthTask = allowBackgroundJobsOnly
    ? createBackgroundSystemHealthTask({ databaseCheck: probeYdbReadiness, schemaCheck: schemaHealthCheck, queueHealthCheck })
    : createSystemHealthTaskHandler({
      readinessCheck: getReadiness,
      timerCheck: checkSystemdTimerHealth,
      schemaCheck: schemaHealthCheck,
      queueHealthCheck,
    });
  const processSafeAgentTasks = createSafeAgentTaskWorker({ queue: agentTaskQueue, handlers: {
    queue_health_check: async () => {
      const health = await agentTaskQueue.getSafeTaskQueueHealth();
      if (health?.content_read !== false || !health.statuses) throw new Error('queue_health_unavailable');
      return `Проверка очереди завершена. Задач ожидают: ${health.statuses.queued}; просроченных lease: ${health.expired_leases}; неуспешных задач за сутки: ${health.failed_or_blocked_24h}. Пользовательское содержимое не читалось.`;
    },
    daily_report_digest: async () => {
      const result = await createOrchestratorDailyDigest({ repository })();
      return `Операционная сводка FAM за ${result.date}: ${result.processed ? 'обработана' : 'уже актуальна или ожидает повторного запуска'}. Использованы только агрегированные показатели.`;
    },
    system_health_check: systemHealthTask,
    site_error_digest: async () => {
      const result = await createSiteErrorDigest({ repository })();
      return `Сводка ошибок FAM за UTC слот ${result.slot}: обработано ${result.processed_count} задач. Хранятся только агрегированные категории, без текста запросов и личных данных.`;
    },
  } });
  const scheduledSafeAgentWorker = createScheduledSafeAgentRunner({ queue: agentTaskQueue, worker: processSafeAgentTasks });
  const prCheckWorker = env.FAM_RU_PR_CHECKS_ENABLED === '1' ? createRuPrCheckWorker({
    queue: agentTaskQueue, verify: createRuPrCheckVerifier({ token: env.FAM_RU_GITHUB_READ_TOKEN,
      reviewerIds: parseTrustedReviewIds(env.FAM_RU_GITHUB_REVIEWER_IDS),
      ownerIds: parseTrustedReviewIds(env.FAM_RU_GITHUB_OWNER_IDS) }),
  }) : null;
  const runSafeAgentWorker = async () => {
    const result = await scheduledSafeAgentWorker();
    if (!prCheckWorker) return result;
    try { return { ...result, pr_checks: await prCheckWorker() }; }
    catch { return { ...result, pr_checks: { unavailable: true, approval_changed: false } }; }
  };
  const enqueueSafeCoderTask = createScheduledCoderTaskProducer({ repository: {
    enqueueSafeCoderTask: slot => agentTaskQueue.enqueueSafeCoderTask(slot),
  } });
  const guardSuspendedWrites = createSuspensionWriteGuard({ authenticate, resolveActor, repository });
  const listingsApi = withPostboxContext(guardSuspendedWrites(createListingsApi({ authenticate, resolveActor, repository, pendingImages, safetyKey, moderationAdvisor,
    verificationKey: env.FAM_RU_SESSION_SECRET, sendRoleVerificationEmail, sendStepUpEmail: sendRoleVerificationEmail,
    stepUpCookie, authenticate: async req => {
      const identity = await authenticate(req);
      if (!identity || !stepUpCookie) return identity;
      const stepUpAt = stepUpCookie.read(req, identity);
      return stepUpAt ? { ...identity, step_up_confirmed_at: stepUpAt } : identity;
    } })));
  const mediaApi = guardSuspendedWrites(createMediaApi({ authenticate, resolveActor, pendingImages, repository }));
  return {
    listingsApi,
    mediaApi,
    legacyLinkApi: legacyLink?.handle || null,
    accountRecoveryApi,
    legacyLinkConfig: legacyLink?.publicConfig ? { ...legacyLink.publicConfig, recoveryAvailable: Boolean(accountRecoveryApi) } : null,
    getReadiness,
    getBackgroundReadiness: async ({ verifyMedia = false } = {}) => ({
      database: await probeYdbReadiness(), objectStorageConfigured: mediaConfigured,
      ...(verifyMedia ? { objectStorageReady: mediaConfigured && await probeMediaReadiness() } : {}),
    }),
    getRuBackgroundQueueHealth: async () => {
      const health = await repository.getRuBackgroundQueueHealth();
      return { ...health, queues: { ...health.queues, safe_agent_tasks: await agentTaskQueue.getSafeTaskQueueHealth() } };
    },
    getRuSchemaHealth: schemaHealthCheck,
    cleanupPendingMedia: createPendingMediaCleanupOperation({ repository, pendingImages }),
    recoverAccountDeletions: createAccountDeletionRecoveryOperation({ repository, pendingImages }),
    refreshSchoolAgentReports: createSchoolAgentReports({ repository, schools: () => repository.listSchools() }),
    refreshAgentDailyReport: createAgentDailyReport({ repository }),
    processOrchestratorDailyDigest: createOrchestratorDailyDigest({ repository }),
    processSiteErrorDigest: createSiteErrorDigest({ repository }),
    agentTaskQueue,
    coderTaskBridge,
    processSafeAgentTasks,
    runSafeAgentWorker,
    enqueueSafeCoderTask,
    authApi: yandexAuth?.handle || null,
    close: async () => { pendingImages?.close?.(); await legacyLink?.close(); await driver.close(); },
  };
}
