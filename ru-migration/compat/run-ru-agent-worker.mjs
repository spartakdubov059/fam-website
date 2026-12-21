import { execFileSync } from 'node:child_process';
import { createRuArtifactClient } from './ru-agent-artifact-broker.mjs';
import { isRuAgentArtifactDirectory, saveRuAgentArtifact } from './ru-agent-artifact.mjs';
import { createRuQaBridge } from './ru-agent-qa-bridge.mjs';
import { createLocalRuModel } from './ru-agent-proposal.mjs';
import { runRuAgentQueueTask, watchRuAgentQueue } from './ru-agent-queue-runner.mjs';
import { runRuSandboxQa } from './ru-agent-sandbox-qa.mjs';

// Explicit operator entry point. This process never receives QA authority.
try {
  const env = process.env;
  const watch = process.argv[2] === '--watch';
  if (process.argv.length > (watch ? 3 : 2)) throw Error('INVALID_ARGUMENTS');
  const broker = env.FAM_RU_ARTIFACT_BROKER_URL
    ? createRuArtifactClient({ url: env.FAM_RU_ARTIFACT_BROKER_URL, token: env.FAM_RU_ARTIFACT_WORKER_TOKEN }) : null;
  if (env.FAM_RU_QUEUE_WORKER_ENABLED !== '1' || env.FAM_RU_QA_WORKER_TOKEN || env.FAM_RU_ARTIFACT_READER_TOKEN
      || (watch && !broker) || (!broker && !isRuAgentArtifactDirectory(env.FAM_RU_AGENT_ARTIFACT_DIR))) throw Error('INVALID_WORKER_CONFIGURATION');
  const cwd = process.cwd();
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8',
    timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const bridge = createRuQaBridge({ url: env.FAM_RU_AGENT_BRIDGE_URL, token: env.FAM_RU_CODER_WORKER_TOKEN });
  const model = createLocalRuModel({ enabled: env.FAM_RU_LOCAL_MODEL_ENABLED === '1',
    endpoint: env.FAM_RU_LOCAL_MODEL_URL, modelId: env.FAM_RU_LOCAL_MODEL_ID });
  let preflight;
  if (env.FAM_RU_DEVELOPER_PREFLIGHT === '1') {
    const imageId = env.FAM_RU_PREFLIGHT_IMAGE_ID;
    const engine = env.FAM_RU_PREFLIGHT_ENGINE || 'podman';
    const connection = env.FAM_RU_PREFLIGHT_CONNECTION || undefined;
    if (!/^sha256:[a-f0-9]{64}$/.test(imageId || '') || !['podman', 'docker'].includes(engine)
        || (connection && (engine !== 'podman' || !/^[a-zA-Z0-9_-]{1,100}$/.test(connection))))
      throw Error('INVALID_PREFLIGHT_CONFIGURATION');
    preflight = input => runRuSandboxQa({ ...input, imageId, engine, connection });
  }
  const runOne = async () => {
    const branch = git('symbolic-ref', '--short', 'HEAD');
    const revision = git('rev-parse', '--verify', 'HEAD');
    if (!/^(?:codex\/|migration\/)/.test(branch)) throw Error('ISOLATED_BRANCH_REQUIRED');
    return runRuAgentQueueTask({ cwd, branch, revision, bridge, model, preflight,
      saveProposal: value => broker ? broker.save(value) : saveRuAgentArtifact({ directory: env.FAM_RU_AGENT_ARTIFACT_DIR, ...value }) });
  };
  let result;
  if (watch) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    result = await watchRuAgentQueue({ runOne, signal: controller.signal, report: code => console.log(code) });
  } else result = await runOne();
  console.log(result.code);
  if (!result.ok) process.exitCode = 1;
} catch {
  console.error('RU_AGENT_WORKER_CONFIGURATION_OR_RUNTIME_UNAVAILABLE');
  process.exitCode = 1;
}
