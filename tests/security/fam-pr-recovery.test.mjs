import test from "node:test";
import assert from "node:assert/strict";
import { verifyExistingBranch, existingDraftPr } from "../../scripts/fam-pr-recovery.mjs";
const base = "a".repeat(40), tree = "b".repeat(40), head = "c".repeat(40);
const repository = "example/repository", branch = "codex/fam-run-123";
const pull = { state: "open", draft: true, number: 42, html_url: "https://github.com/example/repository/pull/42",
  head: { ref: branch, sha: head, repo: { full_name: repository } },
  base: { ref: "main", repo: { full_name: repository } } };
test("branch reuse requires exact independently tested tree and single original parent", () => {
  const valid = { commit: head, parents: [base], tree, expectedTree: tree, base };
  assert.equal(verifyExistingBranch(valid), head);
  for (const bad of [{ parents: [] }, { parents: [base, head] }, { tree: head }, { commit: "bad" }]) {
    assert.throws(() => verifyExistingBranch({ ...valid, ...bad }));
  }
});
test("only the exact open draft can be reused; closed or changed PRs never reopen", () => {
  const input = { repository, branch, head };
  assert.equal(existingDraftPr({ ...input, pulls: [] }), null);
  assert.equal(existingDraftPr({ ...input, pulls: [pull] }), pull.html_url);
  for (const bad of [{ state: "closed" }, { draft: false }, { head: { ...pull.head, sha: base } },
    { base: { ...pull.base, ref: "other" } }, { html_url: "https://example.invalid" }]) {
    assert.throws(() => existingDraftPr({ ...input, pulls: [{ ...pull, ...bad }] }));
  }
  assert.throws(() => existingDraftPr({ ...input, pulls: [pull, pull] }));
});
