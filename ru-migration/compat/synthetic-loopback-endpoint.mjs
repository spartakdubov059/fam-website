// A replay may use the independently restored target in sequential mode.
// Never accept a hostname, remote endpoint or the PostgreSQL port.
export function isSequentialRestoreEndpoint(endpoint, env = process.env) {
  const port = env.FAM_RU_SYNTHETIC_RESTORE_PORT || '2237';
  return env.FAM_RU_SYNTHETIC_SEQUENTIAL === '1' && /^[1-9][0-9]{3,4}$/.test(port)
    && Number(port) >= 1024 && Number(port) <= 65535 && port !== '55432'
    && port !== (env.FAM_RU_SYNTHETIC_SOURCE_PORT || '2236')
    && endpoint === 'grpc://127.0.0.1:' + port + '/local';
}

export function isSyntheticReplayEndpoint(endpoint, env = process.env) {
  return /^grpc:\/\/127\.0\.0\.1:(2136|2236|2243)\/local$/.test(endpoint || '')
    || isSequentialRestoreEndpoint(endpoint, env);
}
