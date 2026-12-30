import { Script } from "node:vm";

function escapePattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Return a bounded, line-aligned function range, or decline ambiguous input.
export function locateFocusedFunction(source, name) {
  if (typeof source !== "string" || typeof name !== "string" || !/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  const lines = source.split(/\r?\n/);
  const declaration = new RegExp("^([ \\t]*)function\\s+" + escapePattern(name) + "\\s*\\(");
  const matches = lines.map((line, index) => declaration.exec(line) ? index : -1).filter((index) => index >= 0);
  if (matches.length !== 1) return null;
  const start = matches[0];
  const indent = declaration.exec(lines[start])[1];
  const end = lines.findIndex((line, index) => index > start && line === indent + "}");
  if (end < 0 || end - start > 100) return null;
  const body = lines.slice(start, end + 1).join("\n");
  try { new Script("(" + body + "\n)"); } catch { return null; }
  return { lines, start, end, indent, body };
}

// Accept a single plain function. Unsupported lexical forms fail closed.
function isSinglePlainFunction(text) {
  const opening = text.indexOf("(");
  if (opening < 0) return false;
  let parens = 1;
  let body = -1;
  for (let i = opening + 1; i < text.length; i++) {
    if (text[i] === "(") parens++;
    else if (text[i] === ")" && --parens === 0) {
      body = i + 1;
      break;
    }
  }
  if (body < 0) return false;
  while (/\s/.test(text[body] || "")) body++;
  if (text[body] !== "{") return false;
  let depth = 0;
  let quote = "";
  for (let i = body; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === "\\") { i++; continue; }
      if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"') { quote = char; continue; }
    if (char === "`") return false;
    if (char === "/") {
      // Only a simple numeric divisor is accepted outside strings.
      if (!/[A-Za-z0-9_)\]]$/.test(text.slice(0, i).trimEnd()) || !/^\s*[0-9]/.test(text.slice(i + 1))) return false;
    }
    if (char === "{") depth++;
    if (char === "}" && --depth === 0) return !text.slice(i + 1).trim();
  }
  return false;
}

export function buildFocusedFunctionPatch(path, source, name, replacement) {
  if (typeof path !== "string" || !/^(?:index\.html|(?:js|css)\/[A-Za-z0-9._/-]+)$/.test(path) ||
      path.split("/").some((part) => part === "." || part === "..") ||
      typeof replacement !== "string" || replacement.length > 12000 || /<\/script\b/i.test(replacement)) return "";
  const range = locateFocusedFunction(source, name);
  if (!range) return "";
  const { lines, start, end, indent, body } = range;
  let next = replacement.replace(/\r\n?/g, "\n").trimEnd();
  if (indent && next.startsWith("function ")) {
    if (next.endsWith("\n}")) next = next.split("\n").map((line) => indent + line).join("\n");
    else next = indent + next;
  }
  const declaration = new RegExp("^" + escapePattern(indent) + "function\\s+" + escapePattern(name) + "\\s*\\(");
  if (!declaration.test(next) || !next.endsWith("\n" + indent + "}") || next === body || !isSinglePlainFunction(next)) return "";
  const nextLines = next.split("\n");
  if (nextLines.slice(1, -1).some((line) => line === indent + "}")) return "";
  try { new Script("(" + next + "\n)"); } catch { return ""; }
  const first = Math.max(0, start - 2);
  const last = Math.min(lines.length - (lines.at(-1) === "" ? 1 : 0), end + 3);
  const before = lines.slice(first, start).map((line) => " " + line);
  const after = lines.slice(end + 1, last).map((line) => " " + line);
  const oldLines = lines.slice(start, end + 1).map((line) => "-" + line);
  const newLines = nextLines.map((line) => "+" + line);
  const oldCount = last - first;
  const newCount = before.length + newLines.length + after.length;
  return ["diff --git a/" + path + " b/" + path, "--- a/" + path, "+++ b/" + path,
    "@@ -" + (first + 1) + "," + oldCount + " +" + (first + 1) + "," + newCount + " @@",
    ...before, ...oldLines, ...newLines, ...after].join("\n") + "\n";
}

// Apply one exact, bounded edit inside the named function. Model text never
// supplies a diff header or chooses a filesystem path.
export function buildFocusedEditPatch(path, source, name, oldText, newText) {
  if (typeof oldText !== "string" || typeof newText !== "string" ||
      oldText.length < 8 || oldText.length > 600 || newText.length > 600 ||
      oldText === newText || oldText.split("\n").length > 5 || newText.split("\n").length > 5) return null;
  const range = locateFocusedFunction(source, name);
  if (!range) return null;
  const index = range.body.indexOf(oldText);
  if (index < 0 || range.body.indexOf(oldText, index + 1) !== -1) return null;
  const replacement = range.body.slice(0, index) + newText + range.body.slice(index + oldText.length);
  const patch = buildFocusedFunctionPatch(path, source, name, replacement);
  if (!patch) return null;
  const lineOffset = range.body.slice(0, index).split("\n").length - 1;
  const line = range.lines[range.start + lineOffset];
  if (!line?.trim()) return null;
  return { patch, candidateFunction: replacement, evidence: path + ":" + (range.start + lineOffset + 1) + ": " + line.trim() };
}

// Distinguish an intentional refusal from an unusable proposed edit. Only the
// latter merits one bounded format repair. Never trust model-supplied paths.
export function evaluateFocusedEdit(path, source, name, response) {
  if (!response || typeof response.old_text !== "string" || typeof response.new_text !== "string") {
    return { state: "invalid", edit: null };
  }
  if (response.old_text === "" && response.new_text === "") {
    return { state: "declined", edit: null };
  }
  const edit = buildFocusedEditPatch(path, source, name, response.old_text, response.new_text);
  return { state: edit ? "ready" : "invalid", edit };
}


// A bounded fallback can replace one whole function without requiring the
// model to reproduce a unique source substring. Paths remain caller-owned.
export function evaluateFocusedFunction(path, source, name, response) {
  const replacement = response?.replacement_function;
  if (typeof replacement !== "string") return { state: "invalid", edit: null };
  if (!replacement.trim()) return { state: "declined", edit: null };
  const range = locateFocusedFunction(source, name);
  if (!range) return { state: "invalid", edit: null };
  const patch = buildFocusedFunctionPatch(path, source, name, replacement);
  if (!patch) return { state: "invalid", edit: null };
  return { state: "ready", edit: {
    patch, candidateFunction: replacement, evidence: path + ":" + (range.start + 1) + ": " + range.lines[range.start].trim(),
  } };
}
