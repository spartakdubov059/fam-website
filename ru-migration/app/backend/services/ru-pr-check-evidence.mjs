const REPO = 'spartakdubov059/fam-website';
const REQUIRED = Object.freeze(['Installed SDK & Sharp smoke test', 'local-ydb',
  'Russian content safety tests', 'Изолированные тесты штаба FAM RU']);
const SHA = /^[0-9a-f]{40}$/i;

// Read-only evidence. This does not review code or authorize a merge.
export function createRuPrCheckVerifier({ fetchImpl = globalThis.fetch, token } = {}) {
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
    if (!inspect(await get(`/pulls/${number}`))) return { ok: false, reason: 'pr_scope_or_revision_mismatch' };
    const data = await get(`/commits/${expected}/check-runs?per_page=100&filter=latest`);
    if (!Number.isSafeInteger(data.total_count) || data.total_count > 100
        || !Array.isArray(data.check_runs) || data.check_runs.length !== data.total_count)
      return { ok: false, reason: 'incomplete_check_list' };
    const checks = REQUIRED.map(name => {
      const matches = data.check_runs.filter(c => c.name === name && c.app?.slug === 'github-actions'
        && c.head_sha?.toLowerCase() === expected);
      return { name, passed: matches.length === 1 && matches[0].status === 'completed'
        && matches[0].conclusion === 'success' };
    });
    if (!inspect(await get(`/pulls/${number}`))) return { ok: false, reason: 'pr_changed_during_check' };
    return { ok: checks.every(c => c.passed), reason: checks.every(c => c.passed) ? 'checks_passed' : 'checks_pending_or_failed',
      number, sha: expected, checks, codeReview: 'not_verified', ownerApproval: 'not_verified' };
  };
}
