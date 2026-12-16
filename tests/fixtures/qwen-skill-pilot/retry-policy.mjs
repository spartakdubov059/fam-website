// Intentionally faulty benchmark fixture; never use as a production retry policy.
export function isRetryableStatus(status) {
  return Number.isInteger(status) && status >= 400;
}
