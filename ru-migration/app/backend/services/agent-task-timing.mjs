// Only database timestamps are used. Missing or reversed times remain unknown.
// This measures recorded task intervals, never review, release or time saved.
const micros = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value) ? BigInt(value) : null;

export function summarizeAgentTaskTimings(rows) {
  if (!Array.isArray(rows) || rows.length > 101) throw new TypeError('invalid task timing rows');
  const sample = rows.slice(0, 100);
  const interval = (from, to) => {
    let count = 0, total = 0n;
    for (const row of sample) {
      const start = micros(row?.[from]), end = micros(row?.[to]);
      if (start === null || end === null || end < start) continue;
      total += end - start;
      count++;
    }
    const average = count ? Number(total / BigInt(count) / 1000n) : null;
    return { count, average_ms: Number.isSafeInteger(average) ? average : null };
  };
  return { sampled: sample.length, truncated: rows.length > 100,
    created_to_start: interval('created_micros', 'started_micros'),
    start_to_finish: interval('started_micros', 'finished_micros') };
}

export function validAgentTaskTimings(value) {
  if (!value || !Number.isSafeInteger(value.sampled) || value.sampled < 0 || value.sampled > 100
      || typeof value.truncated !== 'boolean' || (value.truncated && value.sampled !== 100)) return false;
  return ['created_to_start', 'start_to_finish'].every(key => {
    const item = value[key];
    return item && Number.isSafeInteger(item.count) && item.count >= 0 && item.count <= value.sampled
      && (item.count === 0 ? item.average_ms === null : Number.isSafeInteger(item.average_ms) && item.average_ms >= 0);
  });
}
