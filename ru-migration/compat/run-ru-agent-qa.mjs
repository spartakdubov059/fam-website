import { readRuAgentArtifact } from './ru-agent-artifact.mjs';
import { createRuQaBridge } from './ru-agent-qa-bridge.mjs';
import { reviewRuAgentTask } from './ru-agent-independent-qa.mjs';

try {
  const artifact = readRuAgentArtifact({ directory: process.env.FAM_RU_AGENT_ARTIFACT_DIR, taskId: process.argv[2] });
  if (!artifact) throw new Error('INVALID_QA_ARTIFACT');
  const bridge = createRuQaBridge({ url: process.env.FAM_RU_AGENT_BRIDGE_URL, token: process.env.FAM_RU_QA_WORKER_TOKEN });
  const result = await reviewRuAgentTask({ cwd: process.cwd(), taskId: artifact.taskId, claimToken: artifact.claimToken,
    revision: artifact.revision, patch: artifact.patch, expectedPatchSha256: artifact.patchSha256,
    approvedPaths: artifact.approvedPaths, imageId: process.env.FAM_RU_QA_IMAGE_ID,
    engine: process.env.FAM_RU_QA_ENGINE || 'podman', connection: process.env.FAM_RU_QA_CONNECTION || undefined, bridge });
  console.log(result.code);
  if (!result.ok) process.exitCode = 1;
} catch {
  console.error('QA_CONFIGURATION_OR_ARTIFACT_INVALID');
  process.exitCode = 1;
}
