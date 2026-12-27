function port(value, fallback) {
  const parsed = Number(value || fallback);
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) throw new Error('Invalid local staging port');
  return parsed;
}

export const httpPort = port(process.env.FAM_RU_STAGING_HTTP_PORT, 4178);
export const ydbPort = port(process.env.FAM_RU_STAGING_YDB_PORT, 2136);
if (httpPort === ydbPort) throw new Error('Staging ports must differ');
export const origin = `http://${process.env.FAM_RU_REUSE_SYNTHETIC_RUN_ID ? 'localhost' : '127.0.0.1'}:${httpPort}`;

export async function verifyStagingInstance() {
  const runId = process.env.FAM_RU_STAGING_RUN_ID;
  if (!runId || !/^[a-f0-9]{32}$/.test(runId)) throw new Error('A unique staging run ID is required');
  const response = await fetch(origin + '/local-ready', { redirect: 'error' });
  if (!response.ok || await response.text() !== runId) throw new Error('Refusing to use a different staging instance');
}
