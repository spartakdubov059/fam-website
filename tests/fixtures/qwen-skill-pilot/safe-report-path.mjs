import { resolve } from "node:path";

export function resolveReportPath(root, requestedName) {
  return resolve(root, requestedName);
}
