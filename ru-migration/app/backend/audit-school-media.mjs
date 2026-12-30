import { pathToFileURL } from 'node:url';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbCredentials, getYdbDiscoveryOptions } from './auth/ydb-credentials.mjs';
import { createFilesystemPrivateStore } from './media/filesystem-private-store.mjs';
import { auditPrivateMedia } from './media/media-integrity-audit.mjs';

// Offline operator action. The flag is an assertion by the operator, not a
// mechanism that stops writers. Never expose this operation through HTTP.
export async function auditSchoolMedia(env, { driverFactory = (url, options) => new Driver(url, options),
  makeQuery = query, makeStore = createFilesystemPrivateStore } = {}) {
  if (env.FAM_RU_SCHOOL_AUDIT_QUIESCED !== '1' || env.FAM_RU_MEDIA_STORAGE !== 'filesystem'
      || !env.FAM_RU_YDB_STATIC_USER || !env.FAM_RU_YDB_PASSWORD_FILE)
    return { ok:false, code:'SCHOOL_AUDIT_NOT_AUTHORIZED' };
  let driver;
  try {
    const credentialsProvider = createYdbCredentials(env);
    const store = makeStore(env.FAM_RU_MEDIA_ROOT);
    driver = driverFactory(env.FAM_RU_DATABASE_URL, { credentialsProvider, ...getYdbDiscoveryOptions(env) });
    await driver.ready(AbortSignal.timeout(12000));
    return await auditPrivateMedia({ sql:makeQuery(driver), store, writersStopped:true });
  } catch { return { ok:false, code:'SCHOOL_AUDIT_UNAVAILABLE' }; }
  finally { await driver?.close?.(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await auditSchoolMedia(process.env);
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
