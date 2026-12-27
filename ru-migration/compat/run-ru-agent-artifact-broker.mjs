import { createRuArtifactBroker } from './ru-agent-artifact-broker.mjs';

try {
  const env = process.env;
  const port = Number(env.FAM_RU_ARTIFACT_BROKER_PORT);
  if (env.FAM_RU_ARTIFACT_BROKER_ENABLED !== '1' || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error('INVALID_CONFIGURATION');
  const server = createRuArtifactBroker({ directory: env.FAM_RU_AGENT_ARTIFACT_DIR,
    writerToken: env.FAM_RU_ARTIFACT_WORKER_TOKEN, readerToken: env.FAM_RU_ARTIFACT_READER_TOKEN });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.listen(port, '127.0.0.1', () => console.log('RU_ARTIFACT_BROKER_READY'));
  server.on('error', () => { console.error('RU_ARTIFACT_BROKER_UNAVAILABLE'); process.exitCode = 1; });
} catch {
  console.error('RU_ARTIFACT_BROKER_CONFIGURATION_INVALID');
  process.exitCode = 1;
}
