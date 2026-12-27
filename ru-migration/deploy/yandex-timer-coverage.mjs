import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { YANDEX_TIMER_JOBS } from '../app/backend/yandex-timer-jobs.mjs';

// Offline coverage check for the proposed trigger-ID map. It cannot verify
// trigger existence, schedules, permissions, billing or cloud configuration.
export function assessYandexTimerCoverage(map) {
  const required = Object.keys(YANDEX_TIMER_JOBS);
  if (!map || typeof map !== 'object' || Array.isArray(map)
      || Object.getPrototypeOf(map) !== Object.prototype || Object.keys(map).length > 32
      || Object.entries(map).some(([id, job]) => !/^[a-zA-Z0-9-]{6,80}$/.test(id)
        || typeof job !== 'string' || !Object.hasOwn(YANDEX_TIMER_JOBS, job))) {
    return { ok: false, code: 'INVALID_TIMER_MAP', missing: required, cloud_verified: false };
  }
  const mapped = new Set(Object.values(map));
  const missing = required.filter(job => !mapped.has(job));
  return { ok: missing.length === 0, code: missing.length ? 'TIMER_JOBS_MISSING' : 'TIMER_MAP_COVERED',
    missing, cloud_verified: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const map = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const result = assessYandexTimerCoverage(map);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 2;
  } catch { console.error('INVALID_TIMER_MAP'); process.exitCode = 2; }
}
