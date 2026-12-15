export function isRetryableStatus(status) {
  return Number.isInteger(status) && status >= 400;
}
