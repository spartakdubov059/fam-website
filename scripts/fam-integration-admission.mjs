import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SHA = /^[a-f0-9]{40}$/i;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const validPath = p => typeof p === "string" && p.length > 0 && p.length <= 512 &&
  !p.startsWith("/") && !p.includes("\\") && !/[\x00-\x1f]/.test(p) &&
  p.split("/").every(x => x && x !== "." && x !== "..");
const deny = (reason, prs = []) => Object.freeze({ allowed: false, reason, prs });
const overlap = (a,b) => a===b || a.startsWith(b+"/") || b.startsWith(a+"/");

// This guard executes before the existing Qwen workflow creates a branch or PR.
// It is not a repository-wide lock: external writers must use the same policy.
export function evaluateProposalAdmission({ pulls, files, taskId, branch, expectedBase, remoteBase,
  targetBase = "main", complete = false } = {}) {
  if (complete !== true || !Array.isArray(pulls) || pulls.length > 200 ||
      !Array.isArray(files) || !files.length || !files.every(validPath) ||
      !UUID.test(taskId || "") || !/^codex\/fam-run-\d+$/.test(branch || "") ||
      !SHA.test(expectedBase || "") || !SHA.test(remoteBase || "")) return deny("evidence_incomplete");
  if (targetBase !== "main") return deny("automated_pr_must_target_main");
  if (expectedBase !== remoteBase) return deny("base_changed");
  const seen = new Set(), conflicts = [], duplicates = [];
  let automated = 0;
  for (const pr of pulls) {
    if (!Number.isSafeInteger(pr?.number) || pr.number <= 0 || seen.has(pr.number) ||
        typeof pr.head !== "string" || !SHA.test(pr.head_sha || "") ||
        typeof pr.author !== "string" || !Array.isArray(pr.files) ||
        !pr.files.every(validPath) || typeof pr.body !== "string") return deny("evidence_incomplete");
    seen.add(pr.number);
    if (pr.author === "github-actions[bot]" && /^codex\/fam-run-\d+$/.test(pr.head)) automated++;
    if (pr.head === branch || pr.body.includes("FAM task ID: `" + taskId + "`")) duplicates.push(pr.number);
    if (pr.files.some(existing=>files.some(proposed=>overlap(existing,proposed)))) conflicts.push(pr.number);
  }
  if (duplicates.length) return deny("existing_task_or_branch", duplicates);
  if (conflicts.length) return deny("existing_conflicting_pr", conflicts);
  if (automated >= 3) return deny("automated_pr_backlog_limit");
  return Object.freeze({ allowed: true, reason: "admitted_to_main_base", prs: [] });
}

// Bounded, fail-closed read. No credentials, source contents or PR text in logs.
function readPages(api, url, maxPages) {
  const out=[];
  for(let page=1; page<=maxPages; page++) {
    const list=api(url+(url.includes("?")?"&":"?")+"per_page=100&page="+page);
    if(!Array.isArray(list)||list.length>100)throw Error("incomplete GitHub evidence");
    out.push(...list);
    if(list.length<100)return out;
  }
  throw Error("GitHub evidence exceeds safe pagination bound");
}
export function readProposalEvidence(api, repository) {
  if(typeof api!=="function"||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || ""))throw Error("invalid repository evidence source");
  const root="/repos/"+repository;
  const list=readPages(api,root+"/pulls?state=open",3);
  if(list.length>200)throw Error("too many open PRs for complete admission check");
  const seen=new Set(), pulls=[];
  for(const pr of list) {
    if(!Number.isSafeInteger(pr?.number)||pr.number<=0||seen.has(pr.number)||
        pr.state!=="open"||!SHA.test(pr.head?.sha || "")||
        typeof pr.head?.ref!=="string"||typeof pr.user?.login!=="string")throw Error("malformed PR evidence");
    seen.add(pr.number);
    const files=readPages(api,root+"/pulls/"+pr.number+"/files",4);
    if(files.some(f=>!validPath(f?.filename)||(f.previous_filename!==undefined&&!validPath(f.previous_filename))))throw Error("malformed file evidence");
    // Include both ends of a rename so a stale or renamed path cannot bypass the guard.
    const paths=[...new Set(files.flatMap(f=>f.previous_filename?[f.filename,f.previous_filename]:[f.filename]))];
    const current=api(root+"/pulls/"+pr.number);
    if(current?.state!=="open"||current?.head?.sha!==pr.head.sha||
        current?.base?.sha!==pr.base?.sha||!Number.isSafeInteger(current.changed_files)||
        current.changed_files!==files.length)throw Error("PR changed during evidence collection");
    pulls.push({number:pr.number,head:pr.head.ref,head_sha:pr.head.sha,author:pr.user.login,
      body:typeof pr.body==="string"?pr.body:"",files:paths});
  }
  const last=readPages(api,root+"/pulls?state=open",3);
  const identity=items=>JSON.stringify(items.map(pr=>[pr.number,pr.head?.sha,pr.base?.sha]).sort((a,b)=>a[0]-b[0]));
  if(identity(last)!==identity(list))throw Error("PR queue changed during admission");
  const main=api(root+"/git/ref/heads/main")?.object?.sha;
  if(!SHA.test(main||""))throw Error("main evidence unavailable");
  return {pulls,remoteBase:main,complete:true};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [expectedBase,branch,...files]=process.argv.slice(2);
    const api=path=>JSON.parse(execFileSync("gh",["api",path],{encoding:"utf8",timeout:20000,maxBuffer:8*1024*1024,stdio:["ignore","pipe","pipe"]}));
    const evidence=readProposalEvidence(api,process.env.GITHUB_REPOSITORY);
    const result=evaluateProposalAdmission({...evidence,expectedBase,branch,files,taskId:process.env.FAM_CODER_TASK_ID});
    console.log("FAM proposal admission: "+result.reason+(result.prs.length?" existing PRs: "+result.prs.join(","):""));
    if(!result.allowed)process.exitCode=1;
  } catch {
    console.error("FAM proposal admission blocked: incomplete or changed GitHub evidence.");
    process.exitCode=1;
  }
}
