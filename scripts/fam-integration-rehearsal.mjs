import { spawnSync } from "node:child_process";

const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// Git creates an in-memory/index-free merge tree. No candidate code is checked
// out or executed. A clean tree is only evidence of textual compatibility.
export function parseMergeTree(status, output) {
  if (status !== 0 && status !== 1 || typeof output !== "string") return { state: "unavailable", files: [] };
  const fields = output.split("\0");
  if (!SHA.test(fields[0] || "")) return { state: "unavailable", files: [] };
  if (status === 0) return { state: "clean", files: [] };
  const end = fields.indexOf("", 1);
  if (end < 1) return { state: "unavailable", files: [] };
  const files = fields.slice(1, end);
  if (!files.length || files.some(path => !/^[\p{L}\p{N}_. /-]{1,240}$/u.test(path) || path.includes(".."))) {
    return { state: "unavailable", files: [] };
  }
  return { state: "conflict", files: files.slice(0, 8) };
}

export function rehearseIntegrationPairs({ pulls = [], disputes = [], repository, token, run = spawnSync } = {}) {
  if (!REPO.test(repository || "") || typeof token !== "string" || token.length < 12) return [];
  const heads = new Map(pulls.filter(p => Number.isSafeInteger(p?.number) && SHA.test(p?.head?.sha || ""))
    .map(p => [p.number, p.head.sha]));
  const pairs = disputes.filter(d => Array.isArray(d?.prs) && d.prs.length === 2 && d.prs[0] !== d.prs[1] &&
    d.prs.every(n => heads.has(n))).sort((a,b) => Number(Boolean(b.highRisk))-Number(Boolean(a.highRisk))).slice(0,3);
  const env = { PATH: process.env.PATH || "/usr/bin:/bin", HOME: process.env.HOME || "/tmp",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  const fetchEnv = { ...env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic " + Buffer.from("x-access-token:" + token).toString("base64") };
  const present = new Set();
  const deadline = Date.now() + 90_000;
  const call = (args, environment) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("rehearsal_budget_exhausted");
    return run("git", args, { env: environment, encoding: "utf8", timeout: Math.min(20_000,remaining),
      maxBuffer: 2_000_000, stdio: ["ignore", "pipe", "pipe"] });
  };
  return pairs.map(pair => {
    const evidence = { prs: [...pair.prs], heads: pair.prs.map(n => heads.get(n)) };
    try {
      for (const number of pair.prs) {
        const sha = heads.get(number);
        if (present.has(sha)) continue;
        let result = call(["cat-file", "-e", sha + "^{commit}"], env);
        if (result.status !== 0) result = call(["fetch", "--no-tags", "--no-write-fetch-head",
          "https://github.com/" + repository + ".git", sha], fetchEnv);
        if (result.status !== 0) return { ...evidence, state: "unavailable", files: [] };
        present.add(sha);
      }
      const result = call(["merge-tree", "--write-tree", "--name-only", "-z", ...pair.prs.map(n => heads.get(n))], env);
      return { ...evidence, ...parseMergeTree(result.status, result.stdout) };
    } catch { return { ...evidence, state: "unavailable", files: [] }; }
  });
}
