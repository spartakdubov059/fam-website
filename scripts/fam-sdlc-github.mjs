import { pathToFileURL } from 'node:url';

// Read-only observation of one repository. No URLs or credentials from task reports.
const REPO = 'spartakdubov059/fam-website';
const ROOT = 'https://api.github.com/repos/' + REPO;
const SHA = /^[a-f0-9]{40}$/;
const LOGIN = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/;
const REQUIRED = {
  'Russian content safety tests': '.github/workflows/moderation-regression.yml',
  observe: '.github/workflows/fam-sdlc-observe.yml'
};
const validId = id => Number.isSafeInteger(id) && id > 0;
const validUser = u => u?.type === 'User' && validId(u.id) && LOGIN.test(u.login || '');

// Only explicitly registered, narrow changes may be assessed automatically.
// Everything else stays with a human reviewer.
export function changePolicy(files) {
  if (!Array.isArray(files) || !files.length || files.some(f => !f?.filename || !['added', 'modified'].includes(f.status))) return null;
  const names = new Set(files.map(f => f.filename));
  const only = allowed => [...names].every(name => allowed.includes(name));
  if (names.has('scripts/fam-sdlc-github.mjs') && names.has('tests/agent-integration/fam-sdlc-github.test.mjs') &&
    only(['scripts/fam-sdlc-github.mjs', 'scripts/fam-sdlc-evidence.mjs', 'tests/agent-integration/fam-sdlc-github.test.mjs',
      'tests/agent-integration/fam-sdlc-evidence.test.mjs', 'docs/FAM_SDLC_OBSERVATION.md'])) {
    return { kind: 'observer', checks: REQUIRED, protectedFiles: [] };
  }
  if (only(['price-format.js'])) {
    return { kind: 'price_format', checks: { observe: '.github/workflows/fam-sdlc-observe.yml' },
      protectedFiles: ['tests/moderation/listing-price-format.test.mjs', 'index.html'] };
  }
  if (only(['scripts/fam-agent-report.mjs'])) {
    return { kind: 'agent_report', checks: { observe: '.github/workflows/fam-sdlc-observe.yml' },
      protectedFiles: ['tests/security/fam-agent-report.test.mjs'] };
  }
  if ([...names].every(name => ['README.md', 'CHANGELOG.md'].includes(name) ||
    (/^docs\/[a-z][a-z0-9-]*\.md$/.test(name) &&
      !/(security|privacy|moderation|sql|deploy|release|governance|legal|auth|database|staff|agent|owner|secret|qwen)/i.test(name)))) {
    return { kind: 'documentation', checks: { observe: '.github/workflows/fam-sdlc-observe.yml' }, protectedFiles: [] };
  }
  return null;
}

export function githubReader(fetchImpl = globalThis.fetch, token = process.env.GITHUB_TOKEN) {
  return async path => {
    const compare = /^\/compare\/[a-f0-9]{40}\.\.\.[a-f0-9]{40}$/.test(path);
    if (!compare && ((!/^\/(?:[A-Za-z0-9_./-]+)(?:\?[A-Za-z0-9_=&-]+)?$/.test(path) && path !== '') || path.includes('..')))
      throw new Error('invalid_path');
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'fam-sdlc-observer', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetchImpl(ROOT + path, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('github_http_' + response.status);
    return { data: await response.json(), next: /<[^>]+>;\s*rel="next"/.test(response.headers.get('link') || '') };
  };
}

async function pages(read, path, key) {
  const values = [];
  for (let page = 1; page <= 3; page++) {
    const { data, next } = await read(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    const list = key ? data?.[key] : data;
    if (!Array.isArray(list)) throw new Error('invalid_page');
    values.push(...list);
    if (!next) return values;
  }
  throw new Error('incomplete_pagination');
}

export async function observePullRequest(number, scope = 'candidate', read = githubReader()) {
  const start = performance.now();
  const missing = [];
  const result = { mode: 'observe', pr: number, scope, decision: 'not_confirmed', missing, evidence: {} };
  const finish = () => ({ ...result, elapsed_ms: Math.round(performance.now() - start) });
  if (!validId(number) || !['candidate', 'released'].includes(scope)) {
    missing.push('invalid_request');
    return finish();
  }
  try {
    const { data: repo } = await read('');
    const { data: pr } = await read('/pulls/' + number);
    if (repo?.full_name?.toLowerCase() !== REPO.toLowerCase() || pr?.number !== number ||
      pr?.base?.repo?.full_name?.toLowerCase() !== REPO.toLowerCase() || pr?.base?.ref !== 'main' ||
      pr?.head?.repo?.full_name?.toLowerCase() !== REPO.toLowerCase() || repo?.default_branch !== 'main' ||
      !SHA.test(pr?.head?.sha || '') || !SHA.test(pr?.base?.sha || '') || !validUser(pr?.user) || !validUser(repo?.owner)) {
      missing.push('repository_or_identity'); return finish();
    }
    const sha = pr.head.sha;
    const { data: main } = await read('/git/ref/heads/main');
    if (main?.ref !== 'refs/heads/main' || main?.object?.type !== 'commit' || !SHA.test(main?.object?.sha || '')) {
      missing.push('trusted_main'); return finish();
    }
    const policySha = main.object.sha;
    result.evidence.revision = sha;
    const files = await pages(read, '/pulls/' + number + '/files');
    const policy = changePolicy(files);
    if (!policy) missing.push('unsupported_change_scope');
    else result.evidence.policy = policy.kind;
    const commits = await pages(read, '/pulls/' + number + '/commits');
    if (!commits.length || commits.length !== pr.commits || commits.at(-1)?.sha !== sha ||
      commits.some(c => !SHA.test(c.sha || '') || !validUser(c.author) || !validUser(c.committer))) {
      missing.push('complete_commit_authors');
    }
    const authors = new Set([pr.user.id, ...commits.flatMap(c => [c.author?.id, c.committer?.id]).filter(validId)]);
    const runs = await pages(read, '/commits/' + sha + '/check-runs?filter=latest', 'check_runs');
    result.evidence.checks = {};
    // These are observed GitHub Actions checks, not proof of required CI or QA.
    const actionChecks = runs.filter(r => r.app?.slug === 'github-actions' && r.head_sha === sha && validId(r.id));
    result.evidence.observed_checks = {
      total: actionChecks.length,
      success: actionChecks.filter(r => r.status === 'completed' && r.conclusion === 'success').length,
      failure: actionChecks.filter(r => r.status === 'completed' && ['failure','timed_out','cancelled','action_required'].includes(r.conclusion)).length,
      other: actionChecks.filter(r => r.status !== 'completed' || !['success','failure','timed_out','cancelled','action_required'].includes(r.conclusion)).length,
    };
    const workflows = await pages(read, '/actions/runs?head_sha=' + sha, 'workflow_runs');
    for (const [name, path] of Object.entries(policy?.checks || {})) {
      const matching = runs.filter(r => r.name === name && r.app?.slug === 'github-actions' && r.head_sha === sha && validId(r.id));
      const run = matching.length === 1 && matching[0];
      const workflow = run && workflows.find(w => w.check_suite_id === run.check_suite?.id &&
        w.head_sha === sha && w.event === 'pull_request' && w.path === path && w.conclusion === 'success');
      let unchanged = false;
      if (workflow) {
        try {
          const { data: baseFile } = await read('/contents/' + path + '?ref=' + policySha);
          const { data: headFile } = await read('/contents/' + path + '?ref=' + sha);
          unchanged = baseFile?.type === 'file' && SHA.test(baseFile.sha || '') && baseFile.sha === headFile?.sha;
        } catch (error) {
          if (error.message !== 'github_http_404') throw error;
        }
      }
      const good = run && workflow && unchanged && run.status === 'completed' && run.conclusion === 'success';
      result.evidence.checks[name] = good ? matching[0].id : null;
      if (!good) missing.push('check:' + name);
    }
    for (const path of policy?.protectedFiles || []) {
      try {
        const baseFile = (await read('/contents/' + path + '?ref=' + policySha)).data;
        const headFile = (await read('/contents/' + path + '?ref=' + sha)).data;
        if (baseFile?.type !== 'file' || !SHA.test(baseFile.sha || '') || baseFile.sha !== headFile?.sha) {
          missing.push('protected_file:' + path);
        }
      } catch (error) {
        if (error.message !== 'github_http_404') throw error;
        missing.push('protected_file:' + path);
      }
    }
    const reviews = await pages(read, '/pulls/' + number + '/reviews');
    const latest = new Map();
    for (const r of reviews) {
      if (!validUser(r.user) || !validId(r.id) || !Number.isFinite(Date.parse(r.submitted_at))) continue;
      const previous = latest.get(r.user.id);
      if (!previous || Date.parse(r.submitted_at) > Date.parse(previous.submitted_at) ||
        (r.submitted_at === previous.submitted_at && r.id > previous.id)) latest.set(r.user.id, r);
    }
    const approvals = [...latest.values()].filter(r => r.state === 'APPROVED' && r.commit_id === sha && !authors.has(r.user.id));
    const owner = approvals.find(r => r.user.id === repo.owner.id);
    // A repository owner may also be the PR author. An explicit owner command
    // authorizes the revision, while a separate non-author review remains mandatory.
    const comments = await pages(read, '/issues/' + number + '/comments');
    const commands = comments.filter(c => validId(c.id) && validUser(c.user) && c.user.id === repo.owner.id &&
      Number.isFinite(Date.parse(c.updated_at)) &&
      (c.body?.trim() === '/approve ' + sha || c.body?.trim() === '/revoke ' + sha))
      .sort((a,b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id - a.id);
    const command = commands[0];
    const ownerReview = latest.get(repo.owner.id);
    const blockedByReview = command && ownerReview && ['CHANGES_REQUESTED', 'DISMISSED'].includes(ownerReview.state) &&
      Date.parse(ownerReview.submitted_at) >= Date.parse(command.updated_at);
    const ownerApproval = command ? (command.body.trim() === '/approve ' + sha && !blockedByReview ? command.id : null) : owner?.id;
    result.evidence.owner_approval = ownerApproval ?? null;
    if (!ownerApproval) missing.push('owner_approval');
    let independent = null;
    for (const r of approvals.filter(r => r.user.id !== repo.owner.id)) {
      const { data: permission } = await read('/collaborators/' + r.user.login + '/permission');
      if (permission?.user?.id === r.user.id && ['admin', 'maintain', 'write'].includes(permission.permission)) {
        independent = r; break;
      }
    }
    result.evidence.independent_review = independent?.id ?? null;
    if (!independent) missing.push('independent_review');
    if (scope === 'released') {
      // A merge and a successful PR check alone do not prove a production release.
      if (!pr.merged || !SHA.test(pr.merge_commit_sha || '')) missing.push('merged_revision');
      else {
        const mergeSha = pr.merge_commit_sha;
        // A merged PR may target another branch, or main may have been
        // force-updated. Require the exact merge commit to be on current main.
        const { data: ancestry } = await read('/compare/' + mergeSha + '...' + policySha);
        const onMain = ancestry?.base_commit?.sha === mergeSha && ancestry?.merge_base_commit?.sha === mergeSha &&
          ancestry?.behind_by === 0 && ((ancestry.status === 'identical' && mergeSha === policySha && ancestry.ahead_by === 0) ||
          (ancestry.status === 'ahead' && mergeSha !== policySha && Number.isSafeInteger(ancestry.ahead_by) && ancestry.ahead_by > 0));
        if (onMain) result.evidence.merge_revision = mergeSha;
        else missing.push('main_ancestry');
        const deployments = await pages(read, '/deployments?sha=' + mergeSha);
        const production = deployments.filter(d => d.sha === mergeSha && d.environment === 'production' && validId(d.id));
        let deployed = false;
        const dated = production.filter(d => Number.isFinite(Date.parse(d.created_at)))
          .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
        if (dated.length && dated.length === production.length) {
          const statuses = await pages(read, '/deployments/' + dated[0].id + '/statuses');
          const newest = statuses.filter(s => validId(s.id) && Number.isFinite(Date.parse(s.created_at)))
            .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0];
          deployed = newest?.state === 'success';
        }
        result.evidence.production_deployed = deployed && onMain;
        if (!deployed) missing.push('production_deployment');
        const post = await pages(read, '/commits/' + mergeSha + '/check-runs?filter=latest', 'check_runs');
        const checks = post.filter(r => r.name === 'postrelease-verification' && r.app?.slug === 'github-actions' && r.head_sha === mergeSha);
        const postRuns = await pages(read, '/actions/runs?head_sha=' + mergeSha, 'workflow_runs');
        const trusted = checks.length === 1 && postRuns.some(w => w.check_suite_id === checks[0].check_suite?.id &&
          w.head_sha === mergeSha && w.event === 'push' && w.path === '.github/workflows/postrelease-verification.yml' && w.conclusion === 'success');
        if (!trusted || checks[0].status !== 'completed' || checks[0].conclusion !== 'success') missing.push('postrelease_verification');
        if (trusted) {
          try {
            const path = '/contents/.github/workflows/postrelease-verification.yml?ref=';
            const base = (await read(path + policySha)).data;
            const merged = (await read(path + mergeSha)).data;
            if (base?.type !== 'file' || !SHA.test(base.sha || '') || base.sha !== merged?.sha) missing.push('trusted_postrelease_workflow');
          } catch (error) {
            if (error.message !== 'github_http_404') throw error;
            missing.push('trusted_postrelease_workflow');
          }
        }
      }
    }
    // Review and issue-comment changes do not necessarily change the head SHA.
    // Re-read the evidence before confirming a snapshot.
    if (!missing.length) {
      const reviewSignature = rows => JSON.stringify(rows.filter(r => validId(r.id) && validUser(r.user))
        .map(r => [r.id, r.user.id, r.state, r.commit_id, r.submitted_at]).sort((a, b) => a[0] - b[0]));
      const commandSignature = rows => JSON.stringify(rows.filter(c => validId(c.id) && validUser(c.user) &&
        c.user.id === repo.owner.id && ['/approve ' + sha, '/revoke ' + sha].includes(c.body?.trim()))
        .map(c => [c.id, c.user.id, c.body.trim(), c.updated_at]).sort((a, b) => a[0] - b[0]));
      const finalReviews = await pages(read, '/pulls/' + number + '/reviews');
      const finalComments = await pages(read, '/issues/' + number + '/comments');
      if (reviewSignature(reviews) !== reviewSignature(finalReviews) ||
          commandSignature(comments) !== commandSignature(finalComments)) missing.push('snapshot_changed');
    }
    const { data: finalPr } = await read('/pulls/' + number);
    const { data: finalMain } = await read('/git/ref/heads/main');
    if (finalPr?.head?.sha !== sha || finalPr?.updated_at !== pr.updated_at ||
      finalPr?.merged !== pr.merged || finalPr?.merge_commit_sha !== pr.merge_commit_sha ||
      finalPr?.base?.ref !== 'main' || finalPr?.base?.sha !== pr.base.sha ||
      finalPr?.base?.repo?.full_name?.toLowerCase() !== REPO.toLowerCase() ||
      finalPr?.head?.repo?.full_name?.toLowerCase() !== REPO.toLowerCase() ||
      finalPr?.user?.id !== pr.user.id || finalMain?.object?.sha !== policySha) missing.push('snapshot_changed');
    if (!missing.length) result.decision = scope === 'released' ? 'release_confirmed' : 'candidate_confirmed';
  } catch (error) {
    missing.push('github_data_unavailable');
  }
  return finish();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await observePullRequest(Number(process.argv[2]), process.argv[3] || 'candidate');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
