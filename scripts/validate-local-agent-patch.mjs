import { readFileSync } from "node:fs";

export function extractPatchPaths(patch) {
  // A permitted filename must never become a symlink, executable or submodule.
  // The trusted workflow expects regular files when it applies the patch.
  if (/^(?:old mode|new mode)\s|^(?:new file mode|deleted file mode) (?!100644\s*$)|^index [^\n]*\s(?:120000|160000|100755)\s*$/m.test(patch)) {
    throw new Error("Non-regular file modes are not accepted by the FAM agent.");
  }
  const paths = [];
  for (const match of patch.matchAll(/^diff --git a\/(.+?) b\/(.+?)\s*$/gm)) {
    if (match[1] !== match[2]) {
      throw new Error("Rename patches are not accepted by the FAM agent.");
    }
    paths.push(match[1]);
  }
  if (paths.length === 0) throw new Error("Patch contains no git diff file headers.");
  return [...new Set(paths)];
}

export function isAllowedAgentPath(path, taskKey = "") {
  if (typeof path !== "string" || !/^[A-Za-z0-9_./-]+$/.test(path) ||
      path.split("/").some(part => !part || part === "." || part === "..")) return false;
  // Infrastructure proposals may change only the governance implementation and
  // isolated regression tests. The bridge, workflows and permission controls
  // remain outside the model's authority.
  if (taskKey === "audit_agent_infrastructure") {
    return path === "scripts/fam-agent-governance.mjs" ||
      /^tests\/agent-integration\/[A-Za-z0-9_./-]+\.test\.mjs$/.test(path);
  }
  if (path === "index.html") return true;
  if (/^assets\//.test(path)) {
    // Only inert raster images are permitted; SVG/HTML/JS assets can contain executable content.
    return /\.(?:png|jpe?g|webp|avif|gif)$/i.test(path);
  }
  if (/^tests\/(?:security|moderation|agent-benchmark)\//.test(path)) return false;
  return path.startsWith("css/") ||
    path.startsWith("js/") ||
    path.startsWith("docs/") ||
    path.startsWith("tests/");
}

const CRITICAL_CHANGE_PATTERNS = [
  /account[_ -]?deletion/i,
  /delete[_ -]?(account|user|profile)/i,
  /(?:remove|erase)[_ -]?(?:account|user|personal data)/i,
  /suspend(?:ed|ing)?[_ -]?(?:account|user)/i,
  /ban(?:ned|ning)?[_ -]?(?:account|user)/i,
  /moderation[_ -]?(?:decision|action|policy)/i,
  /auth(?:entication|orization)?/i,
  /jwt|access[_ -]?token|refresh[_ -]?token|session/i,
  /school[_ -]?admin|admin[_ -]?(?:panel|role|access|permission)/i,
  /\b(?:profile|user|users|student|students|account)\b/i,
  /(?:user|profile|account)[_. -]?(?:id|role|permission|delete|remove|block|suspend)/i,
  /(?:role|permission)[_. -]?(?:change|grant|revoke|update)/i,
  /security definer|service_role|\b(?:RLS|GRANT|REVOKE)\b/i,
  /storage[_ -]?polic(?:y|ies)|upload[_ -]?(?:permission|policy)/i,
  /api[_ -]?key|secret[_ -]?key|private[_ -]?key/i,
  /personal[_ -]?data|private[_ -]?(?:message|content|data)/i,
  /(?:messages|chat)[_. -]?(?:read|write|delete|access|permission)/i,
  /\.rpc\s*\(|auth\.users|auth\.uid\s*\(/i,
  /bulk[_ -]?(?:delete|update|migration)/i,
  /irreversible|irreversib(?:le|ility)/i,
];

const HTML_ACTIVE_CONTENT_PATTERNS = [
  /<\s*script\b/i,
  /<\s*iframe\b|<\s*object\b|<\s*embed\b/i,
  /<\s*form\b|<\s*input\b/i,
  /\bon[a-z][a-z0-9_-]*\s*=/i,
  /javascript\s*:/i,
  /<\s*base\b/i,
  /<\s*meta\b[^>]*http-equiv/i,
  /\b(?:src|href)\s*=\s*["']\s*(?:https?:)?\/\//i,
];

const CSS_EXTERNAL_RESOURCE_PATTERNS = [
  /@import\b/i,
  /url\(\s*["']?\s*(?:https?:)?\/\//i,
  /url\(\s*["']?\s*data:text\/html/i,
  /\bexpression\s*\(/i,
  /-moz-binding\b/i,
  /\bbehavior\s*:/i,
];

function changedLinesOnly(patch) {
  return patch
    .split(/\r?\n/)
    .filter((line) => /^[+-](?![+-])/.test(line))
    .join("\n");
}

export function requiresManualApproval(summary, patch) {
  if (!summary || summary.risk !== "low" || summary.requires_approval !== false) return true;

  const paths = extractPatchPaths(patch);
  // Until dynamic browser/security tests exist, executable site logic, markup,
  // and test-suite modifications must receive a human review.
  if (paths.some((path) =>
    path === "index.html" ||
    path.startsWith("js/") ||
    path.startsWith("tests/") ||
    path.startsWith("scripts/") ||
    path.startsWith(".github/workflows/")
  )) return true;

  const changedText = changedLinesOnly(patch);
  if (paths.some((path) => path.startsWith("css/")) &&
      CSS_EXTERNAL_RESOURCE_PATTERNS.some((pattern) => pattern.test(changedText))) {
    return true;
  }
  if (paths.some((path) => path === "index.html") &&
      HTML_ACTIVE_CONTENT_PATTERNS.some((pattern) => pattern.test(changedText))) {
    return true;
  }
  return CRITICAL_CHANGE_PATTERNS.some((pattern) => pattern.test(changedText));
}

export function validateAgentPatch(patch, summary, taskKey = "") {
  const paths = extractPatchPaths(patch);
  const rejected = paths.filter((path) => !isAllowedAgentPath(path, taskKey));
  if (rejected.length) {
    throw new Error("Patch contains paths outside the FAM agent allowlist: " + rejected.join(", "));
  }
  if (taskKey === "audit_agent_infrastructure" &&
      (!paths.includes("scripts/fam-agent-governance.mjs") ||
       !paths.some(path => path.startsWith("tests/agent-integration/")))) {
    throw new Error("Governance changes require an isolated regression test.");
  }
  return {
    paths,
    requires_approval: requiresManualApproval(summary, patch),
  };
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  const [patchPath, summaryPath] = process.argv.slice(2);
  if (!patchPath || !summaryPath) {
    throw new Error("Usage: node scripts/validate-local-agent-patch.mjs <patch> <summary.json>");
  }
  const patch = readFileSync(patchPath, "utf8");
  const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
  const result = validateAgentPatch(patch, summary, process.env.FAM_TASK_KEY || "");
  process.stdout.write(JSON.stringify(result) + "\n");
  if (process.env.GITHUB_OUTPUT) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      "requires_approval=" + String(result.requires_approval) + "\n" +
      "changed_paths=" + result.paths.join(",") + "\n",
    );
  }
}
