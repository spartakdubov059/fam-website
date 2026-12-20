// Read-only evidence. Trusted reviewer and owner IDs must be configured outside
// the pull request. This never approves or merges a pull request.
const validId = id => Number.isSafeInteger(id) && id > 0;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const ids = value => Array.isArray(value) && value.every(validId) && new Set(value).size === value.length;

// Empty or malformed configuration grants no trust. IDs are GitHub numeric
// account IDs supplied by an authorized operator, never by a pull request.
export function parseTrustedReviewIds(value) {
  if (typeof value !== 'string' || value.length > 1000 || !/^\d+(?:,\d+)*$/.test(value)) return [];
  const parsed = value.split(',').map(Number);
  return parsed.length <= 20 && ids(parsed) ? parsed : [];
}

export async function inspectRuPrReviews({ get, number, revision, pull, reviewerIds = [], ownerIds = [] }) {
  const unknown = { codeReview: 'not_verified', ownerApproval: 'not_verified' };
  if (typeof get !== 'function' || !validId(number) || !sha(revision) || !validId(pull?.user?.id)
      || !Number.isSafeInteger(pull?.commits) || pull.commits < 1 || pull.commits > 250
      || !ids(reviewerIds) || !ids(ownerIds) || (!reviewerIds.length && !ownerIds.length)) return unknown;
  async function allPages(path) {
    const rows = [];
    for (let page = 1; page <= 3; page++) {
      const part = await get(path + '?per_page=100&page=' + page);
      if (!Array.isArray(part) || part.length > 100) throw Error('invalid_review_page');
      rows.push(...part);
      if (part.length < 100) return rows;
    }
    throw Error('incomplete_review_pages');
  }
  try {
    const commits = await allPages('/pulls/' + number + '/commits');
    if (commits.length !== pull.commits || commits.at(-1)?.sha !== revision
        || commits.some(c => !sha(c?.sha) || !validId(c.author?.id) || !validId(c.committer?.id))
        || new Set(commits.map(c => c.sha)).size !== commits.length) return unknown;
    const authors = new Set([pull.user.id, ...commits.flatMap(c => [c.author.id, c.committer.id])]);
    const reviews = await allPages('/pulls/' + number + '/reviews');
    if (reviews.some(r => !validId(r?.id) || !validId(r.user?.id)
        || !['APPROVED','CHANGES_REQUESTED','DISMISSED','COMMENTED','PENDING'].includes(r.state))
        || new Set(reviews.map(r => r.id)).size !== reviews.length) return unknown;
    const latest = new Map();
    for (const review of reviews) {
      if (['COMMENTED','PENDING'].includes(review.state)) continue;
      const previous = latest.get(review.user.id);
      if (!previous || review.id > previous.id) latest.set(review.user.id, review);
    }
    if ([...latest.values()].some(r => r.state === 'CHANGES_REQUESTED')) return unknown;
    const approved = [...latest.values()].filter(r => r.state === 'APPROVED'
      && r.commit_id === revision && !authors.has(r.user.id));
    const reviewers = approved.filter(r => reviewerIds.includes(r.user.id));
    const owners = approved.filter(r => ownerIds.includes(r.user.id));
    return {
      codeReview: reviewers.length ? 'verified' : 'not_verified',
      ownerApproval: owners.some(owner => reviewers.some(reviewer => reviewer.user.id !== owner.user.id))
        ? 'verified' : 'not_verified',
    };
  } catch { return unknown; }
}
