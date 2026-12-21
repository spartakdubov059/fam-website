// Keep the distribution private until this participant votes or the poll closes.
export function projectSchoolPollResults({ rows, optionCount, myVote, closesAt, now = Date.now() }) {
  if (!Array.isArray(rows) || !Number.isInteger(optionCount) || optionCount < 2 || optionCount > 8
      || !Number.isFinite(now)) return { totalVotes: 0, counts: null };
  const counts = Array(optionCount).fill(0);
  const seen = new Set();
  for (const row of rows) {
    const index = Number(row?.choice_index), votes = Number(row?.votes);
    if (row?.choice_index == null || row?.votes == null || !Number.isInteger(index) || index < 0 || index >= optionCount
        || !Number.isSafeInteger(votes) || votes < 0 || seen.has(index)) return { totalVotes: 0, counts: null };
    seen.add(index);
    counts[index] = votes;
  }
  const totalVotes = counts.reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(totalVotes)) return { totalVotes: 0, counts: null };
  const voted = (typeof myVote === 'number' || typeof myVote === 'bigint' || typeof myVote === 'string' && /^\d+$/.test(myVote))
    && Number.isInteger(Number(myVote)) && Number(myVote) >= 0 && Number(myVote) < optionCount;
  const closes = closesAt instanceof Date ? closesAt.getTime() : typeof closesAt === 'string' ? Date.parse(closesAt) : NaN;
  const closed = Number.isFinite(closes) && closes <= now;
  return { totalVotes, counts: totalVotes >= 5 && (voted || closed) ? counts : null };
}
