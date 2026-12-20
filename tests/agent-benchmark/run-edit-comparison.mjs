import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { Script } from "node:vm";
import { pathToFileURL } from "node:url";
import { generateExactEdit, exactEditSchema, generateAnchoredEdit, anchoredEditSchema } from "../../scripts/local-model-edit.mjs";

const workspace = process.env.GITHUB_WORKSPACE;
const sourceRoot = resolve(workspace, "source");
const trialRoot = resolve(workspace, "trial");
const load = name => import(pathToFileURL(resolve(sourceRoot, "scripts", name)));
const { postJson } = await load("local-model-http.mjs");
const { createRequestBudget } = await load("local-model-budget.mjs");
const budget = createRequestBudget({ maxRequests: 6, maxElapsedMs: 42 * 60 * 1000 });
const html = readFileSync(join(sourceRoot, "index.html"), "utf8");
const tasks = [
  { name: "decimals", fn: "normalizeDescriptionForEditor",
    line: '          .replace(/([,;:!?])(?=\\S)/g, "$1 ")',
    test: "tests/agent-benchmark/description-decimals.test.mjs",
    task: 'Preserve decimal commas in listing descriptions. "цена 3,14 руб" must become "Цена 3,14 руб.". Keep ordinary punctuation spacing and line formatting.' },
  { name: "timeago", fn: "timeAgo", line: "    if (!isoOrMs) return '';",
    test: "tests/agent-benchmark/time-ago.test.mjs",
    task: 'timeAgo must return an empty string for invalid, non-finite, null, undefined or empty timestamps. Numeric Unix epoch 0 is valid and must include 1970. Keep existing labels for valid recent dates.' },
  { name: "photo_control", fn: "listingPhotoStatusText", line: '    return labels[status] || "";',
    test: "tests/agent-benchmark/historical-photo-status.test.mjs",
    task: "listingPhotoStatusText must return an empty string for unknown status values, including inherited object properties such as toString, constructor and __proto__. Preserve all existing labels for known statuses." },
];

function functionSource(name) {
  const start = html.indexOf("  function " + name + "(");
  const end = html.indexOf("\n  }", start);
  if (start < 0 || end < 0 || html.indexOf("  function " + name + "(", start + 1) >= 0) {
    throw new Error("Ambiguous function: " + name);
  }
  return html.slice(start, end + 4);
}

function verify(task, diff) {
  const temp = mkdtempSync(join(tmpdir(), "fam-comparison-"));
  try {
    writeFileSync(join(temp, "index.html"), html);
    const target = join(temp, task.test);
    mkdirSync(dirname(target), { recursive: true });
    const trusted = task.name === "timeago" ? sourceRoot : trialRoot;
    copyFileSync(join(trusted, task.test), target);
    if (diff) {
      const applied = spawnSync("git", ["apply", "-"], { cwd: temp, input: diff, encoding: "utf8" });
      if (applied.status !== 0) return "git apply failed: " + applied.stderr.slice(0, 1000);
    }
    const result = spawnSync(process.execPath, ["--test", target], {
      cwd: temp, env: { PATH: process.env.PATH, FAM_TEST_ROOT: temp },
      encoding: "utf8", timeout: 60000, maxBuffer: 65536,
    });
    if (result.status === 0) return "";
    return ((result.stdout || "") + "\n" + (result.stderr || "") || "Test timed out").split("\n")
      .filter(line => /not ok|expected:|actual:|error:|Expected values|[+-] actual|[+-] expected|SyntaxError|ReferenceError|Unexpected|Error:/.test(line))
      .join("\n").slice(0, 1600) || "Independent test failed.";
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

async function ask(messages, schema, tokens) {
  const response = await postJson("http://127.0.0.1:8080/v1/chat/completions", {
    model: process.env.FAM_BENCH_MODEL || "Qwen3.8-27B-IQ2_XS", temperature: 0.1, top_p: 0.9, max_tokens: tokens,
    stream: false, messages,
    response_format: { type: "json_schema", json_schema: {
      name: schema.name, strict: true, schema: schema.schema,
    } },
  }, { timeoutMs: budget.reserve(7 * 60 * 1000) });
  const choice = response?.choices?.[0];
  if (choice?.finish_reason === "length") throw new Error("Model reached its output limit.");
  return JSON.parse(choice?.message?.content || "");
}

for (const task of tasks.filter(task => process.env.FAM_BENCH_CONTROL_ONLY !== "1" || task.name === "photo_control")
  .filter(task => process.env.FAM_BENCH_CONTROL_ONLY === "1" || task.name !== "photo_control")) {
  const context = functionSource(task.fn);
  if (!context.includes(task.line)) throw new Error("Missing baseline line.");
  const baseline = verify(task, "");
  if (!baseline) throw new Error("Baseline unexpectedly passed.");
  for (const mode of process.env.FAM_BENCH_COMPACT === "1" ? ["new"] : ["old", "new"]) {
    const started = performance.now();
    const requestsBefore = budget.metrics().requests;
    let result;
    try {
      if (mode === "old") {
        const schema = { name: "replacement", schema: { type: "object", additionalProperties: false,
          properties: { replacement: { type: "string" } }, required: ["replacement"] } };
        const answer = await ask([
          { role: "system", content: "Return only the requested JSON. Replace exactly one JavaScript line." },
          { role: "user", content: task.task + " Return the complete replacement line in replacement.\n" +
            context.replace(task.line, task.line + " // TARGET") },
        ], schema, 500);
        const replacement = String(answer.replacement || "").trim();
        if (!replacement || /[\r\n\u2028\u2029]/.test(replacement)) throw new Error("Invalid line");
        const edit = { before: task.line, after: " ".repeat(task.line.match(/^ */)[0].length) + replacement };
        const { editToDiff } = await import("../../scripts/local-model-edit.mjs");
        const diff = editToDiff("index.html", html, edit);
        const failure = verify(task, diff);
        result = { reason: failure ? "tests_failed" : "passed", diagnostic: failure };
      } else {
        const anchored = process.env.FAM_BENCH_ANCHORED === "1";
        const generate = anchored ? generateAnchoredEdit : generateExactEdit;
        const generated = await generate({
          task: task.task, path: "index.html", source: html, context,
          ...(anchored ? { anchor: task.line, initialFeedback: baseline } : {}),
          request: messages => ask(messages, anchored ? anchoredEditSchema : exactEditSchema,
            process.env.FAM_BENCH_COMPACT === "1" ? 700 : 1000),
          verify: diff => verify(task, diff),
        });
        result = { reason: generated.reason, attempts: generated.attempts };
        if (generated.diff) {
          console.log("FAM_CANDIDATE_BEGIN " + task.name);
          console.log(Buffer.from(generated.diff).toString("base64"));
          console.log("FAM_CANDIDATE_END " + task.name);
        }
      }
    } catch (error) {
      result = { reason: "error", diagnostic: String(error.message).slice(0, 1000) };
    }
    console.log("FAM_COMPARISON " + JSON.stringify({
      task: task.name, mode, ...result,
      requests: budget.metrics().requests - requestsBefore,
      elapsed_ms: Math.round(performance.now() - started),
    }));
  }
}
console.log("FAM_COMPARISON_TOTAL " + JSON.stringify(budget.metrics()));
