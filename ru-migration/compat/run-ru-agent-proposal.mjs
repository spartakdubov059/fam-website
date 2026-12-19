import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalRuModel, prepareRuAgentProposal } from './ru-agent-proposal.mjs';

// Local operator entry point. No queue transitions, pushes or deployments.
// The output directory is private and is never uploaded by this script.
try {
  const cwd = process.cwd();
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8',
    timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const branch = git('symbolic-ref', '--short', 'HEAD');
  if (!/^(?:codex\/|migration\/)/.test(branch)) throw Error('ISOLATED_BRANCH_REQUIRED');
  const model = createLocalRuModel({ enabled: process.env.FAM_RU_LOCAL_MODEL_ENABLED === '1' });
  const result = await prepareRuAgentProposal({ cwd, branch, revision: git('rev-parse', 'HEAD'),
    taskKey: process.argv[2], model });
  if (!result.ok) {
    console.error(result.code);
    process.exitCode = 1;
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'ru-agent-proposal-'));
    writeFileSync(join(dir, 'proposal.patch'), result.patch, { mode: 0o600, flag: 'wx' });
    writeFileSync(join(dir, 'review.json'), JSON.stringify({ ...result, patch: undefined }, null, 2),
      { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ code: result.code, directory: dir, release_authorized: false }));
  }
} catch {
  console.error('RU_AGENT_PROPOSAL_UNAVAILABLE');
  process.exitCode = 1;
}
