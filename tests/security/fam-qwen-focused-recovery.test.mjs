import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, execFileSync } from "node:child_process";

const root = resolve(import.meta.dirname, "../..");

async function runScenario(t, proposals, regressionCases = [[{ args_json: "[0]", expected_json: "1" }]], photoFixture = false) {
  // All files are synthetic and the copied runner can only contact this loopback server.
  const dir = mkdtempSync(join(tmpdir(), "fam-focused-test-"));
  const calls = [];
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const request = JSON.parse(body);
      const schema = request.response_format?.json_schema?.name;
      calls.push(schema);
      requests.push(request);
      const answer = schema === "fam_file_plan"
        ? { finding_status: "issue_found", files: ["index.html"], plan: "Fix value" }
        : schema === "fam_focused_regression"
          ? { cases: regressionCases.shift() }
          : proposals.shift();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
    });
  });
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  const port = server.address().port;
  cpSync(join(root, "scripts"), join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "supabase/functions/_shared"), { recursive: true });
  cpSync(join(root, "supabase/functions/_shared/fam-legal-risk-options.mjs"),
    join(dir, "supabase/functions/_shared/fam-legal-risk-options.mjs"));
  mkdirSync(join(dir, ".github/prompts"), { recursive: true });
  mkdirSync(join(dir, "docs"));
  cpSync(join(root, ".github/prompts/fam-codex-developer.md"), join(dir, ".github/prompts/fam-codex-developer.md"));
  cpSync(join(root, "docs/FAM_QWEN_TECHNICAL_MEMORY.json"), join(dir, "docs/FAM_QWEN_TECHNICAL_MEMORY.json"));
  writeFileSync(join(dir, "index.html"), photoFixture
    ? `function listingPhotoStatusText(value) {
  const labels = { pending: "Фото скрыто до завершения проверки", manual_review: "Фото ждёт дополнительной проверки", rejected: "Фото не прошло проверку", failed: "Фото нужно загрузить повторно" };
  return labels[value] || "";
}
`
    : "function value(n) {\n  return n/60;\n}\n");
  const runner = join(dir, "scripts/run-local-coder.mjs");
  const script = readFileSync(runner, "utf8");
  const endpoint = '"http://127.0.0.1:8080/v1/chat/completions"';
  assert.ok(script.includes(endpoint));
  writeFileSync(runner, script.replace(endpoint, JSON.stringify(`http://127.0.0.1:${port}/v1/chat/completions`)));
  const env = {
    PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GITHUB_WORKSPACE: dir, RUNNER_TEMP: dir, FAM_TASK: photoFixture ? "Исправь listingPhotoStatusText в index.html" : "Исправь функцию value в index.html",
    FAM_MODEL_ID: "synthetic-test", FAM_TASK_KEY: "audit_accessibility",
  };
  const git = (...args) => execFileSync("git", args, { cwd: dir, env, stdio: "pipe" });
  git("init", "-q");
  git("add", "index.html");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "synthetic fixture");
  let output = "";
  let diagnostic = "";
  const exit = await new Promise((ok, fail) => {
    const child = spawn(process.execPath, [runner], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { diagnostic += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    child.once("error", fail);
    child.once("close", (code) => { clearTimeout(timer); ok(code); });
  });
  assert.equal(exit, 0, "Synthetic runner failed: " + diagnostic.slice(0, 3000));
  const patchPath = join(dir, "fam-agent/fam-agent.patch");
  const patch = existsSync(patchPath);
  let qaPassed = false;
  if (patch) {
    git("apply", "--index", patchPath);
    execFileSync(process.execPath, ["scripts/fam-verify-proposed-tests.mjs"], {
      cwd: dir, env, stdio: "pipe", timeout: 20000,
    });
    qaPassed = true;
  }
  return { calls, requests, output, exit, patch, qaPassed };
}

test("focused regression retries once when vectors already pass on baseline", async (t) => {
  const result = await runScenario(t, [
    { old_text: "return n/60;", new_text: "return n === 0 ? 1 : n/60;", root_cause: "test" },
  ], [[{ args_json: "[60]", expected_json: "1" }], [{ args_json: "[0]", expected_json: "1" }]]);
  assert.deepEqual(result.calls, ["fam_focused_edit", "fam_focused_regression", "fam_focused_regression"]);
  assert.equal(result.patch, true);
  assert.equal(result.qaPassed, true);
});

test("repeated non-distinguishing vectors stop without a patch", async (t) => {
  const same = [{ args_json: "[60]", expected_json: "1" }];
  const result = await runScenario(t, [
    { old_text: "return n/60;", new_text: "return n === 0 ? 1 : n/60;", root_cause: "test" },
  ], [same, same]);
  assert.deepEqual(result.calls, ["fam_focused_edit", "fam_focused_regression", "fam_focused_regression"]);
  assert.equal(result.patch, false);
});

test("one invalid focused edit is repaired and produces a checked patch", async (t) => {
  const result = await runScenario(t, [
    { old_text: "not in source", new_text: "return 0;", root_cause: "test" },
    { replacement_function: "function value(n) {\n  return n === 0 ? 1 : n/60;\n}", root_cause: "test" },
  ]);
  assert.equal(result.exit, 0);
  assert.deepEqual(result.calls, ["fam_focused_edit", "fam_focused_function", "fam_focused_regression"]);
  assert.equal(result.patch, true);
  assert.equal(result.qaPassed, true);
  const guidance = JSON.parse(result.requests[0].messages[1].content).legal_guidance;
  assert.equal(guidance.role, "LEGAL");
  assert.equal(guidance.scope, "FAM_CURRENT");
  assert.equal(guidance.source_verification, "not_performed");
  assert.equal(guidance.release_authority, false);
  assert.equal(Object.hasOwn(guidance, "revision"), false);
  assert.match(result.output, /FAM_QWEN_EDIT=invalid/);
  assert.match(result.output, /FAM_QWEN_EDIT=ready/);
});

test("repeated invalid edits stop without a patch", async (t) => {
  const invalid = { old_text: "not in source", new_text: "return 0;", root_cause: "test" };
  const result = await runScenario(t, [
    { ...invalid },
    { replacement_function: "function other() { return 0; }", root_cause: "invalid" },
  ]);
  assert.equal(result.exit, 0);
  assert.equal(result.calls.length, 2);
  assert.equal(result.patch, false);
});

test("an intentional decline does not trigger a repair", async (t) => {
  const result = await runScenario(t, [{ old_text: "", new_text: "", root_cause: "no safe edit" }]);
  assert.equal(result.exit, 0);
  assert.deepEqual(result.calls, ["fam_focused_edit"]);
  assert.equal(result.patch, false);
});

test("JSON fallback repeats the exact required focused schema", async (t) => {
  const result = await runScenario(t, [
    { summary: "wrong shape" },
    { old_text: "return n/60;", new_text: "return n === 0 ? 1 : n/60;", root_cause: "test" },
  ]);
  assert.equal(result.exit, 0);
  assert.equal(result.patch, true);
  assert.equal(result.requests[1].response_format.type, "json_object");
  const retry = result.requests[1].messages.at(-1).content;
  for (const field of ["old_text", "new_text", "root_cause"]) assert.ok(retry.includes(field));
  assert.ok(retry.includes('"required"'));
});

test("reviewed type failure requests one repair before generating a patch", async (t) => {
  const result = await runScenario(t, [
    { old_text: 'return labels[value] || "";', new_text: 'return String(value) in labels ? labels[String(value)] : "";', root_cause: "coercion" },
    { replacement_function: `function listingPhotoStatusText(value) {
  const labels = { pending: "Фото скрыто до завершения проверки", manual_review: "Фото ждёт дополнительной проверки", rejected: "Фото не прошло проверку", failed: "Фото нужно загрузить повторно" };
  if (typeof value !== "string" || !Object.hasOwn(labels, value)) return "";
  return labels[value];
}`, root_cause: "type boundary" },
  ], undefined, true);
  assert.deepEqual(result.calls, ["fam_focused_edit", "fam_focused_function"]);
  assert.match(result.output, /FAM_QWEN_REVIEWED_CHECK=failed/);
  assert.match(result.output, /FAM_QWEN_REVIEWED_CHECK=passed/);
  const repair = result.requests[1].messages.at(-1).content;
  assert.match(repair, /Не прошли утверждённые примеры/);
  assert.match(repair, /pending/);
  assert.equal(result.patch, true);
  assert.equal(result.qaPassed, true);
  const context = JSON.parse(result.requests[0].messages[1].content);
  assert.equal(context.reviewed_type_cases.length, 3);
});
