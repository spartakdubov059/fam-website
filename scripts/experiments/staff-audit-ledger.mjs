import { DatabaseSync } from "node:sqlite";
import { openSync, closeSync, lstatSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { verifyStaffAuditIndependently } from "./staff-audit-independent-qa.mjs";
import { verifyStaffSafeAudit, buildStaffAuditReport } from "./staff-safe-audit-qa.mjs";

// Local experimental ledger only. No Supabase credentials or network access.
const KEYS = new Set(["audit_accessibility","audit_client_resilience","audit_frontend_runtime"]);
const SHA = /^[0-9a-f]{40}$/;
const TOKEN = /^[0-9a-f-]{36}$/;
const keyFor = (task, revision) => createHash("sha256").update(revision+":"+task).digest("hex");
export class StaffAuditLedger {
  constructor(file, {verifyIndependently=verifyStaffAuditIndependently}={}) {
    this.verifyIndependently=verifyIndependently;
    if (file!==":memory:") {
      try { closeSync(openSync(file,"wx",0o600)); }
      catch (e) { if (e.code!=="EEXIST") throw e; }
      const stat=lstatSync(file);
      if (!stat.isFile() || (stat.mode & 0o077)!==0) throw Error("unsafe_ledger_file");
    }
    this.db=new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, task TEXT NOT NULL, revision TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued','running','completed','failed')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 2),
        token TEXT, expires INTEGER, result TEXT, qa_receipt TEXT
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL,
        kind TEXT NOT NULL, attempt INTEGER NOT NULL, UNIQUE(run_id,kind,attempt)
      );`);
    // Older experimental journals have no independent receipt. Never infer one.
    if (!this.db.prepare("PRAGMA table_info(runs)").all().some(c=>c.name==="qa_receipt"))
      this.db.exec("ALTER TABLE runs ADD COLUMN qa_receipt TEXT");
  }
  close() { this.db.close(); }
  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r=fn(); this.db.exec("COMMIT"); return r; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  event(id,kind,attempt) {
    this.db.prepare("INSERT OR IGNORE INTO events(run_id,kind,attempt) VALUES(?,?,?)").run(id,kind,attempt);
  }
  enqueue(task,revision) {
    if (!KEYS.has(task) || !SHA.test(revision||"")) throw Error("invalid_audit_assignment");
    const id=keyFor(task,revision);
    return this.transaction(()=>{
      const inserted=this.db.prepare("INSERT OR IGNORE INTO runs(id,task,revision,state) VALUES(?,?,?,'queued')")
        .run(id,task,revision);
      if (inserted.changes) this.event(id,"queued",0);
      return id;
    });
  }
  claim(id,now=Date.now(),leaseMs=60000) {
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(leaseMs) || leaseMs<1000 || leaseMs>300000)
      throw Error("invalid_audit_lease");
    return this.transaction(()=>{
      let row=this.db.prepare("SELECT * FROM runs WHERE id=?").get(id);
      if (!row) return null;
      if (row.state==="running" && row.expires<=now) {
        const exhausted=row.attempts>=2;
        this.db.prepare("UPDATE runs SET state=?,token=NULL,expires=NULL WHERE id=?")
          .run(exhausted?"failed":"queued",id);
        this.event(id,exhausted?"attempts_exhausted":"retry_scheduled",row.attempts);
        row=this.db.prepare("SELECT * FROM runs WHERE id=?").get(id);
      }
      if (row.state!=="queued" || row.attempts>=2) return null;
      const token=randomUUID(), attempt=row.attempts+1;
      this.db.prepare("UPDATE runs SET state='running',attempts=?,token=?,expires=? WHERE id=?")
        .run(attempt,token,now+leaseMs,id);
      this.event(id,"running",attempt);
      return {id,task:row.task,revision:row.revision,token,attempt};
    });
  }
  finish(id,token,result,now=Date.now()) {
    if (!TOKEN.test(token||"") || !Number.isSafeInteger(now)) throw Error("invalid_audit_finish");
    // Check eligibility before spending resources. Recheck under the write lock
    // after the independent process returns, including lease expiry.
    const started=Date.now();
    const before=this.db.prepare("SELECT * FROM runs WHERE id=?").get(id);
    if (!before || before.token!==token) return false;
    if (before.state==="completed" || before.state==="failed") return before.result===JSON.stringify(result);
    if (before.state!=="running" || before.expires<=now || result?.task_key!==before.task) return false;
    verifyStaffSafeAudit(result,before.revision);
    const receipt=this.verifyIndependently(result,before.revision);
    if (receipt?.status!=="independently_reproduced" || receipt.revision!==before.revision ||
        receipt.task_key!==before.task) throw Error("independent_audit_qa_unconfirmed");
    return this.transaction(()=>{
      const row=this.db.prepare("SELECT * FROM runs WHERE id=?").get(id);
      if (!row || row.token!==token) return false;
      const encoded=JSON.stringify(result);
      if (row.state==="completed" || row.state==="failed") return row.result===encoded;
      if (row.state!=="running" || row.expires<=now + (Date.now()-started) || result?.task_key!==row.task) return false;
      const qa=verifyStaffSafeAudit(result,row.revision);
      const state=qa.outcome==="checks_passed"?"completed":"failed";
      this.db.prepare("UPDATE runs SET state=?,result=?,qa_receipt=?,expires=NULL WHERE id=?").run(state,encoded,JSON.stringify(receipt),id);
      this.event(id,"qa_passed",row.attempts);
      this.event(id,state,row.attempts);
      return true;
    });
  }
  report(id) {
    const row=this.db.prepare("SELECT * FROM runs WHERE id=?").get(id);
    if (!row) return null;
    const history=this.db.prepare("SELECT kind,attempt FROM events WHERE run_id=? ORDER BY seq").all(id);
    const result=row.result?JSON.parse(row.result):null;
    return {id,task:row.task,revision:row.revision,state:row.state,attempts:row.attempts,
      history:history.map(x=>({kind:x.kind,attempt:x.attempt})),
      result_counts:result?.counts ?? null,
      independent_qa:row.qa_receipt ? JSON.parse(row.qa_receipt) : null,
      blocking_reason:row.state==="failed" && !result ? "attempts_exhausted" : null,
      boss_report:result?buildStaffAuditReport(result,row.revision):null};
  }
}
