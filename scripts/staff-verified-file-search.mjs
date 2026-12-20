import { posix } from "node:path";
import {
  buildFileSearch, searchFiles, tracked, readBlobs, findTestLinks,
} from "./staff-file-search.mjs";

const extensions = "mjs|cjs|js|ts|html|css|yml|yaml|sql|toml|svg|webmanifest|md";
const generic = new Set(["fam", "index", "script", "module", "file", "test", "agent", "workflow", "javascript", "typescript"]);
const typeWords = new Set(["html", "css", "sql", "yaml", "yml", "md", "mjs", "js", "ts", "toml"]);
function namedPaths(query) {
  const pattern = new RegExp("(?<![\\w/.-])(?:\\.\\/)?(?:[\\w.-]+\\/)*[\\w.-]+\\.(?:" + extensions + ")(?![\\w]|\\.[\\w])", "gi");
  const matches = String(query).replace(/https?:\/\/\S+/gi, " ").matchAll(pattern);
  return [...new Set([...matches].map(m => m[0].replace(/^\.\//, "")))];
}
function creationRequest(query, includeTest = false) {
  const verb = /^\s*(?:(?:add|create|introduce)\b|добав|созда|введ)/i.test(query);
  const object = /\b(?:file|module|script|migration|workflow)\b|файл|модул|скрипт|миграц|воркфлоу/i.test(query) ||
    (includeTest && /\btests?\b|тест/i.test(query));
  return verb && object;
}
function multiFileRequest(query) {
  return /\b(?:across|throughout|multi.file)\b|во всех|нескольк\w* файл/i.test(query) ||
    /\b(?:workflow|pipeline)\b.{0,80}\b(?:documentation|docs)\b|воркфлоу.{0,80}документац/i.test(query);
}

// Restrict only explicit format requests. Multiple formats require manual review.
function requestedTypes(query) {
  const groups = [
    [/\b(?:css|stylesheet|styling)\b/i, ["css"]],
    [/\bhtml\b/i, ["html"]],
    [/\bsql\b/i, ["sql"]],
    [/\b(?:yaml|yml|workflow)\b/i, ["yml", "yaml"]],
    [/\b(?:markdown|documentation|docs)\b/i, ["md"]],
    [/\bmanifest\b/i, ["webmanifest"]],
  ];
  return groups.filter(([pattern]) => pattern.test(query)).map(([, types]) => types);
}

export function buildGuardedSearch(root = process.cwd(), revision = "HEAD") {
  const index = buildFileSearch(root, revision);
  const paths = tracked(root, revision);
  const known = new Set(paths);
  const byBase = new Map();
  for (const path of paths) {
    const base = posix.basename(path);
    byBase.set(base, [...(byBase.get(base) || []), path]);
  }
  // Read only source-like files to resolve static links. No commands or tests are run.
  const graphPaths = paths.filter(p => /\.(?:mjs|cjs|js|ts|html|css)$/i.test(p) &&
    !/(^|\/)(?:node_modules|\.git)(?:\/|$)/i.test(p));
  const graph = findTestLinks(readBlobs(root, revision, graphPaths), known);
  return { ...index, known, byBase, graph };
}

export function guardedSearch(query, index, { typeAware = true } = {}) {
  const result = (status, reason, evidence = [], files = []) => ({ status, reason, evidence, files });
  const named = namedPaths(query);
  if (named.length > 1) return result("manual_review", "multiple_named_paths", named);
  if (named.length === 1) {
    const requested = named[0];
    const matches = requested.includes("/") ? (index.known.has(requested) ? [requested] : [])
      : (index.byBase.get(requested) || []);
    if (!matches.length) return result("not_found", "named_path_absent_in_snapshot", [requested]);
    if (matches.length > 1) return result("manual_review", "ambiguous_basename", matches);
    const path = matches[0];
    if (!index.documents.some(d => d.path === path)) return result("manual_review", "outside_search_scope", [path]);
    if (creationRequest(query, typeAware)) return result("manual_review", "named_file_already_exists", [path]);
    return result("suggestion", "exact_tracked_path", [path], [{ path, evidence: ["tracked_path"] }]);
  }
  if (creationRequest(query, typeAware)) return result("manual_review", "new_file_without_exact_path");
  if (multiFileRequest(query)) return result("manual_review", "multiple_file_scope");
  const types = typeAware ? requestedTypes(query) : [];
  if (types.length > 1) return result("manual_review", "multiple_file_types");
  const candidates = searchFiles(query, index, { extensions: types[0] || null });
  if (!candidates.length) return result("manual_review", "insufficient_evidence");
  const first = candidates[0];
  const anchor = first.evidence.filter(e => e.in === "filename" && !generic.has(e.term) && (!typeAware || !typeWords.has(e.term)));
  const sourceSupport = first.evidence.filter(e => e.in === "source" && !generic.has(e.term));
  const typedSupport = types.length === 1 && sourceSupport.length >= 2 && candidates.length === 1;
  if (!anchor.length && !typedSupport) return result("manual_review", "no_filename_support", first.evidence);
  if (candidates.length > 1) return result("manual_review", "similar_candidates", candidates.map(c => ({
    path: c.path, evidence: c.evidence, score: c.score,
  })));
  return result("suggestion", typedSupport ? "file_type_and_source_terms" : "filename_and_source_terms", first.evidence, [first]);
}

// Static links are possible relationships, never proof of test coverage.
export function guardedRelatedTests(files, index, maxDepth = 3) {
  const targets = new Set(files.map(f => typeof f === "string" ? f : f.path));
  const linked = [], unverified = [];
  for (const test of index.testFiles) {
    const queue = [{ path: test, chain: [] }];
    const visited = new Set([test]);
    let found = null;
    for (let i = 0; i < queue.length && !found; i++) {
      const current = queue[i];
      if (current.chain.length >= maxDepth) continue;
      for (const [to, kind] of index.graph.get(current.path) || []) {
        // After the first hop follow imports only. References in source can be examples.
        if (current.chain.length && kind !== "import") continue;
        const chain = [...current.chain, { from: current.path, to, kind }];
        if (targets.has(to)) { found = chain; break; }
        if (!visited.has(to) && index.graph.has(to)) {
          visited.add(to);
          queue.push({ path: to, chain });
        }
      }
    }
    if (found) linked.push({ path: test, relation: found.length === 1 ? "direct" : "indirect", evidence: found });
    else unverified.push(test);
  }
  return { linked, unverified, coverage: "partial", mandatory_ci_unchanged: true };
}
