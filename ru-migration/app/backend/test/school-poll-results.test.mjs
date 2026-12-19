import test from 'node:test';
import assert from 'node:assert/strict';
import { projectSchoolPollResults } from '../policies/school-poll-results.mjs';

const now = Date.parse('2026-12-19T12:00:00Z');
const base = { rows: [{ choice_index: 0, votes: 4 }, { choice_index: 1, votes: 1 }],
  optionCount: 2, closesAt: '2026-12-20T12:00:00Z', now };

test('open polls hide the distribution until the current participant votes', () => {
  assert.deepEqual(projectSchoolPollResults(base), { totalVotes: 5, counts: null });
  assert.deepEqual(projectSchoolPollResults({ ...base, myVote: 0 }), { totalVotes: 5, counts: [4, 1] });
  assert.deepEqual(projectSchoolPollResults({ ...base, closesAt: new Date(now) }), { totalVotes: 5, counts: [4, 1] });
  for (const myVote of [null, '', -1, 2, false]) {
    assert.equal(projectSchoolPollResults({ ...base, myVote, closesAt: 'invalid' }).counts, null);
  }
});

test('small or inconsistent aggregates never reveal a distribution', () => {
  assert.equal(projectSchoolPollResults({ ...base, rows: [{ choice_index: 1, votes: 4 }], myVote: 1 }).counts, null);
  for (const rows of [[{ choice_index: 2, votes: 5 }], [{ choice_index: 0, votes: -1 }],
    [{ choice_index: 0, votes: 0 }, { choice_index: 0, votes: 5 }]]) {
    assert.deepEqual(projectSchoolPollResults({ ...base, rows, myVote: 0 }), { totalVotes: 0, counts: null });
  }
});
