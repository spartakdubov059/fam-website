import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const meta = /<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi;
const header = /Content-Security-Policy\s*=\s*"([^"]+)"/g;
const hash = body => "sha256-" + createHash("sha256").update(body).digest("base64");

function singleMatch(text, pattern) {
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) throw new Error("ambiguous_csp_policy");
  return matches[0];
}

function scripts(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .map(([, attributes, body]) => ({ attributes, body }));
}

// Derive only an existing hash from a changed inline script. Never accept a
// policy, source list, or hash supplied by the model.
export function refreshInlineCsp(before, after, originalConfig, currentConfig) {
  if (originalConfig !== currentConfig) throw new Error("config_changed_before_csp_refresh");
  const oldMeta = singleMatch(before, meta)[0];
  const newMeta = singleMatch(after, meta)[0];
  if (oldMeta !== newMeta) throw new Error("csp_policy_changed");
  const policy = singleMatch(currentConfig, header);
  const oldScripts = scripts(before);
  const newScripts = scripts(after);
  if (oldScripts.length !== newScripts.length ||
      oldScripts.some((script, i) => script.attributes !== newScripts[i].attributes)) {
    throw new Error("script_structure_changed");
  }
  const changed = oldScripts.map((script, i) => ({ ...script, next: newScripts[i].body }))
    .filter(script => script.body !== script.next);
  if (!changed.length) return { html: after, config: currentConfig };
  if (changed.length !== 1 || /\bsrc\s*=/i.test(changed[0].attributes) || !changed[0].body.trim()) {
    throw new Error("unsupported_inline_script_change");
  }
  const oldHash = "'" + hash(changed[0].body) + "'";
  const newHash = "'" + hash(changed[0].next) + "'";
  const oldPolicy = policy[1];
  if (oldMeta.split(oldHash).length !== 2 || oldPolicy.split(oldHash).length !== 2 ||
      oldScripts.filter(script => hash(script.body) === hash(changed[0].body)).length !== 1) {
    throw new Error("existing_hash_not_unique");
  }
  return {
    html: after.replace(newMeta, newMeta.replace(oldHash, newHash)),
    config: currentConfig.replace(policy[0], policy[0].replace(oldHash, newHash)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const original = path => execFileSync("git", ["show", "HEAD:" + path], { encoding: "utf8" });
  const result = refreshInlineCsp(original("index.html"), readFileSync("index.html", "utf8"),
    original("netlify.toml"), readFileSync("netlify.toml", "utf8"));
  writeFileSync("index.html", result.html);
  writeFileSync("netlify.toml", result.config);
}
