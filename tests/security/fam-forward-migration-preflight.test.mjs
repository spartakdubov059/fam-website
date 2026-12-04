import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateForwardMigrationPlan } from "../../scripts/fam-forward-migration-preflight.mjs";
const read = name => JSON.parse(readFileSync(new URL("../fixtures/"+name,import.meta.url),"utf8"));
const ledger = read("supabase-migration-ledger-2026-11-30.json");
const plan = read("fam-forward-migration-plan-2026-12-01.json");
const reviewPacket = readFileSync(new URL("../../docs/fam-pr223-independent-review.md", import.meta.url), "utf8");
const files = () => [...ledger.applied.map(x=>({filename:x.version+"_"+x.name+".sql"})),
  ...plan.excluded_historical.map(filename=>({filename})), ...structuredClone(plan.pending)];
test("exact ledger and pinned candidates produce a plan, not a release or replay",()=>{
  const result=validateForwardMigrationPlan(plan,ledger,ledger.applied,files());
  assert.equal(result.applied,92);
  assert.equal(result.pending.length,9);
  assert.equal(plan.candidate_head,"21682b4552877a66c7edf931550c91b493770783");
  assert.ok(plan.pending.some(x=>x.filename==="20261202010000_fam_staff_queue_capacity.sql"&&x.blob_sha==="b2d7158dad837a25e822155380cd309eed32c35f"));
  assert.equal(result.excluded,1);
  assert.equal(result.forwardReplay,"not_run");
  assert.equal(result.releaseAuthorized,false);
});
test("review instructions resolve the live PR head and checks instead of pinning a stale review SHA",()=>{
  assert.ok(reviewPacket.includes("gh pr view 223 --repo spartakdubov059/fam-website --json headRefOid,baseRefOid,url"));
  assert.ok(reviewPacket.includes("gh pr checks 223 --repo spartakdubov059/fam-website"));
  const fetchIndex=reviewPacket.indexOf("git fetch origin refs/pull/223/head");
  const checkoutIndex=reviewPacket.indexOf("git checkout --detach FETCH_HEAD");
  const shaIndex=reviewPacket.indexOf("git rev-parse HEAD");
  assert.ok(fetchIndex >= 0 && fetchIndex < checkoutIndex && checkoutIndex < shaIndex);
  assert.ok(!reviewPacket.includes("6ab01ae8efc0a8ef702f1924b91535fdf7edb6b9"));
  assert.ok(!reviewPacket.includes("46612267140"));
});
test("ledger drift or duplicate versions fail closed",()=>{
  assert.throws(()=>validateForwardMigrationPlan(plan,ledger,ledger.applied.slice(1),files()),/ledger drift/);
  assert.throws(()=>validateForwardMigrationPlan(plan,ledger,[...ledger.applied,ledger.applied[0]],files()),/Duplicate/);
});
test("missing, extra or renamed migration fails closed",()=>{
  const xs=files();
  assert.throws(()=>validateForwardMigrationPlan(plan,ledger,ledger.applied,xs.slice(1)),/Unexpected/);
  assert.throws(()=>validateForwardMigrationPlan(plan,ledger,ledger.applied,[...xs,{filename:"20261201000000_unexpected.sql"}]),/Unexpected/);
  assert.throws(()=>validateForwardMigrationPlan(plan,ledger,ledger.applied,[...xs,{filename:plan.pending[0].filename.replace("_fam","_other")}]),/Duplicate/);
});
test("SQL content drift fails even if filename unchanged",()=>{
  const xs=files(); xs.at(-1).blob_sha="0".repeat(40);
  assert.throws(()=>validateForwardMigrationPlan(plan,ledger,ledger.applied,xs),/blob mismatch/);
});
test("historical exclusions and order cannot silently change",()=>{
  const bad=structuredClone(plan); bad.excluded_historical=[];
  assert.throws(()=>validateForwardMigrationPlan(bad,ledger,ledger.applied,files()),/exclusion drift/);
  const reversed=structuredClone(plan); reversed.pending.reverse();
  assert.throws(()=>validateForwardMigrationPlan(reversed,ledger,ledger.applied,files()),/order changed/);
});
