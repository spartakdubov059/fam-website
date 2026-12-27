import { readRuAgentArtifact } from './ru-agent-artifact.mjs';
import { createRuArtifactClient } from './ru-agent-artifact-broker.mjs';
import { createRuQaBridge } from './ru-agent-qa-bridge.mjs';
import { reviewRuAgentTask } from './ru-agent-independent-qa.mjs';

async function main() {
  const env = process.env;
  if (env.FAM_RU_CODER_WORKER_TOKEN || env.FAM_RU_ARTIFACT_WORKER_TOKEN) throw Error('QA_ROLE_SEPARATION_REQUIRED');
  const broker = env.FAM_RU_ARTIFACT_BROKER_URL
    ? createRuArtifactClient({ url: env.FAM_RU_ARTIFACT_BROKER_URL, token: env.FAM_RU_ARTIFACT_READER_TOKEN }) : null;
  const mode = process.argv[2];
  const watch = mode === '--watch';
  if (watch && (!broker || env.FAM_RU_QA_WORKER_ENABLED !== '1')) throw Error('QA_WATCH_NOT_ENABLED');
  const bridge = createRuQaBridge({ url: env.FAM_RU_AGENT_BRIDGE_URL, token: env.FAM_RU_QA_WORKER_TOKEN });
  async function runOne(taskId) {
    const artifact = broker ? await broker.read(taskId)
      : readRuAgentArtifact({ directory: env.FAM_RU_AGENT_ARTIFACT_DIR, taskId });
    if (!artifact) throw Error('INVALID_QA_ARTIFACT');
    const result = await reviewRuAgentTask({ cwd: process.cwd(), taskId: artifact.taskId, claimToken: artifact.claimToken,
      revision: artifact.revision, patch: artifact.patch, expectedPatchSha256: artifact.patchSha256,
      approvedPaths: artifact.approvedPaths, imageId: env.FAM_RU_QA_IMAGE_ID,
      engine: env.FAM_RU_QA_ENGINE || 'podman', connection: env.FAM_RU_QA_CONNECTION || undefined, bridge });
    // These outcomes are returned only after the queue confirms the QA stage.
    if (broker && ['SANDBOX_REGRESSION_PASSED', 'SANDBOX_REGRESSION_FAILED'].includes(result.code)) {
      if (!await broker.acknowledge(artifact.taskId, artifact.patchSha256)) throw Error('QA_ACK_UNCONFIRMED');
    }
    console.log(result.code);
    return result.ok;
  }
  if (!watch) {
    const id = mode === '--next' && broker ? await broker.next() : mode;
    if (!id && mode === '--next' && broker) { console.log('NO_ARTIFACT_TASK'); return; }
    if (!await runOne(id)) process.exitCode = 1;
    return;
  }
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  while (!stopping) {
    let delay = 15000;
    try {
      const id = await broker.next();
      if (id) { delay = await runOne(id) ? 1000 : 60000; }
    } catch { console.error('QA_RETRY_REQUIRED'); delay = 60000; }
    for (let elapsed = 0; elapsed < delay && !stopping; elapsed += 1000)
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, delay - elapsed)));
  }
}

try { await main(); }
catch { console.error('QA_CONFIGURATION_OR_ARTIFACT_INVALID'); process.exitCode = 1; }
