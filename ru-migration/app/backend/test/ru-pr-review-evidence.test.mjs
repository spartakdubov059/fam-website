import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectRuPrReviews, parseTrustedReviewIds } from '../services/ru-pr-review-evidence.mjs';

const revision = 'a'.repeat(40);
function fixture(reviews, extra = {}) {
  const commits = [{ sha: revision, author: { id: 2 }, committer: { id: 3 } }];
  return { number: 167, revision, pull: { user: { id: 1 }, commits: 1 },
    reviewerIds: [4], ownerIds: [5],
    get: async path => path.includes('/commits?') ? commits : reviews, ...extra };
}
const review = (id, user, state = 'APPROVED', commit_id = revision) => ({ id, user: { id: user }, state, commit_id });
test('requires separate trusted reviewers and owner on the exact revision', async () => {
  assert.deepEqual(await inspectRuPrReviews(fixture([review(1,4),review(2,5)])),
    {codeReview:'verified',ownerApproval:'verified'});
  assert.deepEqual(await inspectRuPrReviews(fixture([review(1,4)], {ownerIds:[4]})),
    {codeReview:'verified',ownerApproval:'not_verified'});
});
test('rejects authors, stale and dismissed reviews, changes requested and incomplete evidence', async () => {
  const unknown = {codeReview:'not_verified',ownerApproval:'not_verified'};
  for (const input of [
    fixture([review(1,2),review(2,3)], {reviewerIds:[2],ownerIds:[3]}),
    fixture([review(1,4,'APPROVED','b'.repeat(40)),review(2,5,'DISMISSED')]),
    fixture([review(1,4),review(2,5),review(3,4,'DISMISSED')]),
    fixture([review(1,4),review(2,5),review(3,6,'CHANGES_REQUESTED')]),
    fixture([review(1,4)], {pull:{user:{id:1},commits:2}}),
    fixture([], {get:async()=>{throw Error('unavailable');}}),
  ]) assert.deepEqual(await inspectRuPrReviews(input), unknown);
});

test('trust configuration rejects malformed and duplicate IDs', () => {
  assert.deepEqual(parseTrustedReviewIds('123,456'), [123,456]);
  for (const value of [undefined, '', '12,12', '0', '1, 2', '9007199254740992'])
    assert.deepEqual(parseTrustedReviewIds(value), []);
});
