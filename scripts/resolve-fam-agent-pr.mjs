#!/usr/bin/env node
// Resolve exactly one GitHub PR for a deterministic Qwen run branch.
// Reads only public PR metadata; emits the number or an empty string.
import { readFileSync } from "node:fs";

const branch = process.argv[2] ?? "";
if (!/^codex\/fam-run-[1-9][0-9]*$/.test(branch)) {
  throw new Error("Invalid FAM run branch");
}

const rows = JSON.parse(readFileSync(0, "utf8"));
if (!Array.isArray(rows)) throw new Error("Invalid pull request list");
if (rows.length === 0) {
  process.stdout.write("");
} else {
  if (rows.length !== 1) throw new Error("Ambiguous pull request for FAM run branch");
  const [pr] = rows;
  if (pr.headRefName !== branch || pr.baseRefName !== "main" ||
      !Number.isSafeInteger(pr.number) || pr.number < 1 || pr.number > 99999999) {
    throw new Error("Pull request metadata does not match FAM run branch");
  }
  process.stdout.write(String(pr.number));
}
