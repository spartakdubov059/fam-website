// Process-local protection for the disposable preview. Not a billing limit.
export function createPreviewRequestBudget({ requestsPerMinute = 1200, concurrent = 12, now = Date.now } = {}) {
  if (!Number.isSafeInteger(requestsPerMinute) || requestsPerMinute < 1
      || !Number.isSafeInteger(concurrent) || concurrent < 1 || typeof now !== 'function') {
    throw new TypeError('invalid preview request budget');
  }
  let windowStart = now(), count = 0, active = 0;
  return function admit() {
    const time = now();
    if (time < windowStart || time - windowStart >= 60000) {
      windowStart = time;
      count = 0;
    }
    if (active >= concurrent || count >= requestsPerMinute) return null;
    count++;
    active++;
    let released = false;
    return () => {
      if (!released) { released = true; active--; }
    };
  };
}
