import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { StaffAuditLedger } from "./staff-audit-ledger.mjs";
import { runStaffSafeAudit } from "./staff-safe-audit.mjs";

const revision=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
const directory=mkdtempSync(join(tmpdir(),"fam-staff-audit-ledger-"));
const file=join(directory,"ledger.sqlite");
let ledger=new StaffAuditLedger(file);
const ids=[];
try {
  for (const task of ["audit_accessibility","audit_client_resilience","audit_frontend_runtime"]) {
    const id=ledger.enqueue(task,revision);
    if (ledger.enqueue(task,revision)!==id) throw Error("dedupe_failed");
    const lease=ledger.claim(id);
    if (!lease) throw Error("claim_failed");
    const audit=runStaffSafeAudit(task);
    if (!ledger.finish(id,lease.token,audit.result) || !ledger.finish(id,lease.token,audit.result))
      throw Error("finish_failed");
    ids.push(id);
  }
  ledger.close();
  ledger=new StaffAuditLedger(file);
  const reports=ids.map(id=>ledger.report(id));
  if (reports.some(r=>r?.state!=="completed" || r.boss_report?.release_authorized!==false))
    throw Error("report_unconfirmed");
  console.log(JSON.stringify({scope:"local_experiment",ledger:file,reports},null,2));
} finally { ledger.close(); }
