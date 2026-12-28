import { pathToFileURL } from 'node:url';
import { createRuntime } from './runtime.mjs';
import { YANDEX_TIMER_JOBS } from './yandex-timer-jobs.mjs';

// One invocation per scheduler unit. Never accept commands or task payloads.
export async function runSchoolJob(job, { env = process.env, runtimeFactory = createRuntime } = {}) {
  if (env.FAM_RU_SCHOOL_JOBS_ENABLED !== '1' || !Object.hasOwn(YANDEX_TIMER_JOBS, job)
      || typeof job !== 'string') throw Error('SCHOOL_JOB_NOT_ALLOWED');
  const [method, needsMedia] = YANDEX_TIMER_JOBS[job];
  let runtime;
  try {
    runtime = await runtimeFactory(env, { allowBackgroundJobsOnly:true });
    if (!runtime) throw Error();
    if (needsMedia) {
      const ready = await runtime.getBackgroundReadiness?.({ verifyMedia:true });
      if (ready?.database !== true || ready?.objectStorageConfigured !== true || ready?.objectStorageReady !== true) throw Error();
    }
    if (job === 'runtime_health') return { ok:true, job };
    if (typeof runtime[method] !== 'function') throw Error();
    const result = await runtime[method](job === 'account_deletion_recovery' ? 10 : undefined);
    if (!result || (Number.isSafeInteger(result.failed) && result.failed !== 0)) throw Error();
    if (['account_deletion_recovery','pending_media_cleanup','safe_agent_worker'].includes(job)) {
      if (!Number.isSafeInteger(result.failed) || result.failed !== 0 || !Number.isSafeInteger(result.claimed)
          || result.claimed < 0) throw Error();
      const completed = job === 'pending_media_cleanup' ? result.deleted : result.completed;
      const blocked = job === 'safe_agent_worker' ? result.blocked : 0;
      if (!Number.isSafeInteger(completed) || completed < 0 || !Number.isSafeInteger(blocked)
          || blocked < 0 || completed + blocked !== result.claimed) throw Error();
    }
    return { ok:true, job };
  } catch { throw Error('SCHOOL_JOB_FAILED'); }
  finally { await runtime?.close?.(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw Error();
    console.log(JSON.stringify(await runSchoolJob(process.argv[2])));
  } catch { console.error('SCHOOL_JOB_FAILED'); process.exitCode = 1; }
}
