import { inspectRuPrReviews } from './ru-pr-review-evidence.mjs';

const REPO = 'spartakdubov059/fam-website';
// Reviewed workflow Git blob IDs. Updating a workflow requires an explicit pin review.
export const REQUIRED_RU_WORKFLOWS = Object.freeze([
  { name: 'Installed SDK & Sharp smoke test', file: 'fam-ru-sdk-compat.yml', blob: '24086c8aabb7c2ac909707c3c91a13566ab721e9' },
  { name: 'local-ydb', file: 'fam-ru-ydb-local.yml', blob: 'e33c93a037a6b2fc80e17c18fc2f50e739fa8204' },
  { name: 'Russian content safety tests', file: 'moderation-regression.yml', blob: '59a6d0eba2153b31fd4416d71014286452b1aa54' },
  { name: 'Изолированные тесты штаба FAM RU', file: 'fam-ru-agent-governance.yml', blob: 'c21d784757ac9f59b5f1b0bbc964160042cb1c1c' },
].map(Object.freeze));
const workflowPath = file => `.github/workflows/${file}`;
const SHA = /^[0-9a-f]{40}$/i;

// Read-only evidence. This does not review code or authorize a merge.
export function createRuPrCheckVerifier({ fetchImpl = globalThis.fetch, token, reviewerIds = [], ownerIds = [] } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch required');
  async function get(path) {
    const response = await fetchImpl(`https://api.github.com/repos/${REPO}${path}`, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('github_unavailable');
    const body = await response.text();
    if (body.length > 2_000_000) throw new Error('github_response_too_large');
    return JSON.parse(body);
  }
  return async function verify({ number, sha } = {}) {
    if (!Number.isSafeInteger(number) || number < 1 || number > 99_999_999 || !SHA.test(sha || ''))
      throw new TypeError('invalid_pr_reference');
    const expected = sha.toLowerCase();
    const inspect = pr => pr?.number === number && pr.state === 'open' && pr.merged !== true
      && pr.head?.repo?.full_name?.toLowerCase() === REPO.toLowerCase()
      && (pr.head?.ref?.startsWith('codex/fam-ru-') || pr.head?.ref === 'migration/yandex-cloud')
      && pr.head?.sha?.toLowerCase() === expected;
    const pull = await get(`/pulls/${number}`);
    if (!inspect(pull)) return { ok: false, reason: 'pr_scope_or_revision_mismatch' };
    const data = await get(`/commits/${expected}/check-runs?per_page=100&filter=latest`);
    if (!Number.isSafeInteger(data.total_count) || data.total_count > 100
        || !Array.isArray(data.check_runs) || data.check_runs.length !== data.total_count)
      return { ok: false, reason: 'incomplete_check_list' };
    const runs = await get(`/actions/runs?head_sha=${expected}&per_page=100`);
    if (!Number.isSafeInteger(runs.total_count) || runs.total_count > 100
        || !Array.isArray(runs.workflow_runs) || runs.workflow_runs.length !== runs.total_count)
      return { ok: false, reason: 'incomplete_workflow_list' };
    const checks = [];
    for (const required of REQUIRED_RU_WORKFLOWS) {
      const matches = data.check_runs.filter(c => c.name === required.name && c.app?.slug === 'github-actions'
        && c.head_sha?.toLowerCase() === expected);
      const matchingRuns = runs.workflow_runs.filter(r => r.path === workflowPath(required.file)
        && r.head_sha?.toLowerCase() === expected && r.event === 'pull_request'
        && r.status === 'completed' && r.conclusion === 'success'
        && Number.isSafeInteger(r.check_suite_id) && r.check_suite_id > 0);
      let passed = matches.length === 1 && matches[0].status === 'completed'
        && matches[0].conclusion === 'success' && matchingRuns.length === 1
        && matches[0].check_suite?.id === matchingRuns[0].check_suite_id;
      if (passed) {
        const file = await get(`/contents/${workflowPath(required.file)}?ref=${expected}`);
        passed = file.type === 'file' && file.sha === required.blob;
      }
      checks.push({ name: required.name, passed });
    }
    const review = await inspectRuPrReviews({ get, number, revision: expected, pull, reviewerIds, ownerIds });
    if (!inspect(await get(`/pulls/${number}`))) return { ok: false, reason: 'pr_changed_during_check' };
    return { ok: checks.every(c => c.passed), reason: checks.every(c => c.passed) ? 'checks_passed' : 'checks_pending_or_failed',
      number, sha: expected, checks, ...review };
  };
}
