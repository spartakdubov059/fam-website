import { execFileSync, spawnSync } from "node:child_process";
import { posix } from "node:path";
import { buildFunctionIndex } from "./qwen-function-search.mjs";

const stop = new Set("the a an and or to for of in on with from is are when while into by only must should it its as find function that this after before without use add update implement get where how new file files".split(" "));
function terms(text) {
  return [...new Set(String(text).replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase().match(/[a-z0-9]+/g)
    ?.filter(w => w.length > 2 && !stop.has(w))
    .map(w => w.length > 4 && /[^su]s$/.test(w) ? w.slice(0, -1) : w) || [])];
}
const aliases = {
  js: "javascript", mjs: "javascript module", ts: "typescript module", html: "page markup",
  css: "style styling stylesheet", yml: "yaml workflow", yaml: "workflow",
  sql: "database migration", toml: "configuration config", svg: "vector artwork",
  webmanifest: "manifest installation web app",
};
function git(root, args, input) {
  const result = spawnSync("git", args, { cwd: root, input, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error("Cannot read the tracked source snapshot.");
  return result.stdout;
}
export function readBlobs(root, revision, paths) {
  if (!paths.length) return new Map();
  const output = git(root, ["cat-file", "--batch"], paths.map(p => revision + ":" + p).join("\n") + "\n");
  const blobs = new Map();
  let offset = 0;
  for (const path of paths) {
    const end = output.indexOf(10, offset);
    const header = output.subarray(offset, end).toString().split(" ");
    const size = Number(header[2]);
    if (end < 0 || header[1] !== "blob" || !Number.isSafeInteger(size)) throw new Error("Invalid source blob.");
    blobs.set(path, output.subarray(end + 1, end + 1 + size).toString("utf8"));
    offset = end + size + 2;
  }
  return blobs;
}
export function tracked(root, revision) {
  return git(root, ["ls-tree", "-r", "-z", "--name-only", revision]).toString().split("\0").filter(Boolean);
}
function isSource(path) {
  if (/(^|\/)(?:tests?|fixtures|node_modules|\.git)(?:\/|$)/i.test(path)) return false;
  if (/^(?:scripts\/staff-(?:file-search|find-files|verified-file-search|find-verified-files)|docs\/STAFF_(?:FILE_SEARCH|VERIFIED_FILE_SEARCH))/i.test(path)) return false;
  return /\.(?:js|mjs|ts|html|css|yml|yaml|sql|toml|svg|webmanifest|md)$/i.test(path);
}
function identifiers(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ")
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, " ")
    .match(/[A-Za-z_$][\w$]*/g)?.join(" ") || "";
}
export function testPath(path) {
  return /^tests\//.test(path) && /(?:\.test\.(?:mjs|cjs|js|ts|sql)|_test\.(?:ts|sql))$/i.test(path);
}
function resolveReference(specifier, from, known) {
  if (!specifier || /[?#]/.test(specifier) || /^(?:[a-z]+:|\/)/i.test(specifier)) return null;
  const candidates = specifier.startsWith(".")
    ? [posix.normalize(posix.join(posix.dirname(from), specifier))]
    : [posix.normalize(specifier)];
  for (const candidate of candidates) {
    for (const path of [candidate, candidate + ".mjs", candidate + ".js", candidate + ".ts", candidate + "/index.js"]) {
      if (known.has(path)) return path;
    }
  }
  return null;
}
export function findTestLinks(testSources, known) {
  const links = new Map();
  for (const [test, source] of testSources) {
    const found = new Map();
    const imports = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"'\n]+)["']/g;
    for (const match of source.matchAll(imports)) {
      const path = resolveReference(match[1], test, known);
      if (path) found.set(path, "import");
    }
    const refs = /["'`]((?:\.{1,2}\/|(?:scripts|tests|supabase|docs|\.github)\/|[\w-]+\.)[^"'\`\s]*?\.(?:mjs|cjs|js|ts|html|css|sql|yml|yaml|toml|svg|webmanifest|md))["'`]/g;
    for (const match of source.matchAll(refs)) {
      const path = resolveReference(match[1], test, known);
      if (path && !found.has(path)) found.set(path, "reference");
    }
    links.set(test, found);
  }
  return links;
}

export function buildFileSearch(root = process.cwd(), revision = "HEAD") {
  const paths = tracked(root, revision);
  const known = new Set(paths);
  const sources = paths.filter(isSource);
  const functions = buildFunctionIndex(root, revision);
  const symbols = new Map();
  for (const fn of functions) {
    if (!symbols.has(fn.path)) symbols.set(fn.path, []);
    symbols.get(fn.path).push(fn.name + " " + fn.body);
  }
  const codePaths = sources.filter(p => /\.(?:js|mjs|ts|css)$/i.test(p) && p !== "index.html");
  const code = readBlobs(root, revision, codePaths);
  const documents = sources.map(path => {
    const ext = path.split(".").at(-1).toLowerCase();
    let body = (symbols.get(path) || []).join(" ");
    if (code.has(path)) {
      const source = code.get(path);
      if (ext === "css") body += " " + [...source.matchAll(/([^{};]+)\{/g)].map(m => m[1]).join(" ");
      else body += " " + identifiers(source);
    }
    return { path, pathTerms: terms(path + " " + (aliases[ext] || "")),
      nameTerms: terms(posix.basename(path)), bodyTerms: terms(body) };
  });
  // Keep unconventional test helpers visible even when their links cannot be resolved.
  const testFiles = paths.filter(p => /^tests\/.*\.(?:mjs|cjs|js|ts|sql)$/i.test(p));
  const links = findTestLinks(readBlobs(root, revision, testFiles.filter(testPath)), known);
  const frequency = new Map();
  for (const doc of documents) {
    for (const word of new Set([...doc.pathTerms, ...doc.bodyTerms])) {
      frequency.set(word, (frequency.get(word) || 0) + 1);
    }
  }
  return { documents, frequency, links, testFiles };
}

// Thresholds fixed before the historical comparison.
export function searchFiles(query, index, { extensions = null } = {}) {
  const words = terms(query);
  const docs = extensions
    ? index.documents.filter(doc => extensions.includes(doc.path.split(".").at(-1).toLowerCase()))
    : index.documents;
  const ranked = docs.map(doc => {
    const path = new Set(doc.pathTerms), name = new Set(doc.nameTerms), body = new Set(doc.bodyTerms);
    const matched = words.filter(w => path.has(w) || body.has(w));
    const score = matched.reduce((sum, w) => {
      const idf = Math.log(1 + (index.documents.length + 1) / (1 + (index.frequency.get(w) || 0)));
      return sum + idf * (name.has(w) ? 5 : path.has(w) ? 3 : 1);
    }, 0);
    return { path: doc.path, score, matched, evidence: matched.map(word => ({
      term: word, in: name.has(word) ? "filename" : path.has(word) ? "path_or_type" : "source",
    })) };
  }).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const first = ranked[0], second = ranked[1];
  if (!first || first.matched.length < 2 || first.score < 7) return [];
  return [first, ...(second && second.matched.length >= 2 && second.score >= first.score * 0.75 ? [second] : [])]
    .map(row => ({ path: row.path, score: Math.round(row.score * 100) / 100, evidence: row.evidence }));
}

export function relatedTests(files, index) {
  const selected = new Set(files.map(f => typeof f === "string" ? f : f.path));
  const linked = [], unverified = [];
  for (const test of index.testFiles) {
    const matches = [...(index.links.get(test) || [])]
      .filter(([path]) => selected.has(path)).map(([path, kind]) => ({ path, kind }));
    if (matches.length) linked.push({ path: test, evidence: matches });
    else unverified.push(test);
  }
  return { linked, unverified, coverage: "partial", mandatory_ci_unchanged: true };
}
