/** Per-process limits shared by planning, patch generation and repairs. */
export function createRequestBudget({ maxRequests = 6, maxElapsedMs = 120 * 60 * 1000, now = () => performance.now() } = {}) {
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || !Number.isFinite(maxElapsedMs) || maxElapsedMs < 1) {
    throw new RangeError("Invalid inference budget.");
  }
  const started = now();
  let requests = 0;
  return {
    reserve(perRequestMs) {
      if (!Number.isFinite(perRequestMs) || perRequestMs < 1) throw new RangeError("Invalid request timeout.");
      const remaining = Math.floor(maxElapsedMs - (now() - started));
      if (requests >= maxRequests || remaining < 1) throw new Error("Inference budget exhausted.");
      requests += 1;
      return Math.min(perRequestMs, remaining);
    },
    metrics() {
      return { requests, elapsed_ms: Math.max(0, Math.round(now() - started)) };
    },
  };
}

export function isRetryableModelFormatError(error) {
  // Parsing and schema validation happen after transport has succeeded.
  return error?.modelFormatError === true;
}

export function modelFormatError(error) {
  const wrapped = new Error("Model response does not match the required format.", { cause: error });
  wrapped.modelFormatError = true;
  return wrapped;
}
