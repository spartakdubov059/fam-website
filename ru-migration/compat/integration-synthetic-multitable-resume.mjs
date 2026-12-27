import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { RU_MIGRATION_TABLES, prepareCompleteSyntheticBatchPlan } from './synthetic-batch-migration.mjs';
import { runSyntheticBatchRehearsal } from './synthetic-batch-runner.mjs';
import { createSyntheticYdbBatchWriter } from './synthetic-ydb-batch-writer.mjs';
import { toYdbTimestamp } from './notification-read-ydb-import.mjs';

// Two real YDB target tables; no source DB, credentials, or live data.
const user = 'synthetic-multitable-resume-user';
const snapshot = 'synthetic-multitable-resume-v1';
// Preserve PostgreSQL microseconds, including values within the same millisecond.
const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, '.123456Z');
const driftStamp = stamp.replace('.123456Z', '.123457Z');
const keys = ['fam_favorites', 'fam_notification_reads'];
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const rows = new Map(keys.map(table => [table, Array.from({length:3},(_,i) => {
  const domain = {table,user,key:'synthetic-multitable-'+i,stamp};
  return {id:'synthetic-'+hash(domain).slice(0,32),domain};
})]));
const tableRows = table => rows.get(table).map(({id})=>({id}));
const catalog = Object.fromEntries(RU_MIGRATION_TABLES.map(table=>[table,rows.has(table)?tableRows(table):[]]));
const plan = prepareCompleteSyntheticBatchPlan({snapshot_id:snapshot,tables:catalog},{batchSize:2});
assert.equal(plan.ok,true);
assert.equal(plan.table_count,42);
assert.equal(plan.batch_count,4);
const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT || 'grpc://127.0.0.1:2136/local';
assert.match(endpoint, /^grpc:\/\/127\.0\.0\.1:(2136|2236)\/local$/);
const driver1 = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const driver2 = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
function client(driver) {
  const q=query(driver);
  const sql=(strings,...values)=>{
    const statement=q(strings,...values);
    statement.on('error',()=>{});
    return statement;
  };
  sql.begin=q.begin.bind(q);
  return sql;
}
const chunk=(table,offset)=>tableRows(table).slice(offset,offset+2);
function resolve(table,id){
  const found=rows.get(table)?.find(x=>x.id===id);
  if(!found||found.id!=='synthetic-'+hash(found.domain).slice(0,32))throw new Error('unbound synthetic row');
  return found.domain;
}
async function write(tx,table,items) {
  for (const {id} of items) {
    const d=resolve(table,id);
    if(table==='fam_favorites')await tx`INSERT INTO fam_favorites(user_id,listing_id,created_at)
      VALUES (${d.user},${d.key},Unwrap(CAST(${toYdbTimestamp(d.stamp)} AS Timestamp)));`;
    else if(table==='fam_notification_reads')await tx`INSERT INTO fam_notification_reads(user_id,notification_key,read_at)
      VALUES (${d.user},${d.key},Unwrap(CAST(${toYdbTimestamp(d.stamp)} AS Timestamp)));`;
    else throw new Error('unexpected fixture table');
  }
}
async function verify(tx,table,items) {
  for(const {id} of items) {
    const d=resolve(table,id);
    const result=table==='fam_favorites'
      ? await tx`SELECT created_at = CAST(${toYdbTimestamp(d.stamp)} AS Timestamp) AS exact_timestamp FROM fam_favorites WHERE user_id=${d.user} AND listing_id=${d.key};`
      : await tx`SELECT read_at = CAST(${toYdbTimestamp(d.stamp)} AS Timestamp) AS exact_timestamp FROM fam_notification_reads WHERE user_id=${d.user} AND notification_key=${d.key};`;
    if(result[0].length!==1) {
      console.error("Synthetic target row count mismatch",table,result[0].length);
      return false;
    }
    if (result[0][0].exact_timestamp !== true) return false;
  }
  return true;
}
async function verifyCommittedBatch(tx,receipt) {
  if(!keys.includes(receipt.table))return false;
  const items=chunk(receipt.table,receipt.offset);
  return items.length===receipt.count&&hash(items)===receipt.digest&&await verify(tx,receipt.table,items);
}
const commit=(writer,table,offset)=>writer.commitBatch({plan,expectedPlanDigest:plan.plan_digest,table,offset,
  batchRows:chunk(table,offset),writeRows:(tx,items)=>write(tx,table,items),
  verifyRows:(tx,items)=>verify(tx,table,items),verifyCommittedBatch});
const bind=writer=>writer.initializePlan({plan,expectedPlanDigest:plan.plan_digest});

try {
  await driver1.ready();
  const sql1=client(driver1);
  const writer1=createSyntheticYdbBatchWriter({sql:sql1});
  assert.equal((await bind(writer1)).code,'SYNTHETIC_PLAN_BOUND');
  assert.equal((await commit(writer1,keys[1],0)).code,'BATCH_ORDER_MISMATCH');
  assert.equal((await commit(writer1,keys[0],0)).code,'SYNTHETIC_BATCH_COMMITTED');
  assert.equal((await commit(writer1,keys[0],2)).code,'SYNTHETIC_BATCH_COMMITTED');

  // A new connection resumes the stored manifest, not in-memory state.
  await driver2.ready();
  const sql2=client(driver2);
  const writer2=createSyntheticYdbBatchWriter({sql:sql2});
  assert.equal((await bind(writer2)).code,'SYNTHETIC_PLAN_REPLAY_VERIFIED');
  const first=resolve(keys[0],chunk(keys[0],0)[0].id);
  await sql2`UPDATE fam_favorites SET created_at=CAST(${toYdbTimestamp(driftStamp)} AS Timestamp) WHERE user_id=${first.user} AND listing_id=${first.key};`;
  assert.equal((await commit(writer2,keys[1],0)).code,'COMMITTED_PREFIX_TARGET_MISMATCH');
  assert.equal((await sql2`SELECT notification_key FROM fam_notification_reads WHERE user_id=${user};`)[0].length,0);
  await sql2`UPDATE fam_favorites SET created_at=CAST(${toYdbTimestamp(stamp)} AS Timestamp) WHERE user_id=${first.user} AND listing_id=${first.key};`;
  // Two independent sessions attempt the same checkpoint. Reconcile from durable
  // evidence; an aborted competing transaction is never counted as a commit.
  const competing=await Promise.allSettled([commit(writer1,keys[1],0),commit(writer2,keys[1],0)]);
  const accepted=competing.filter(x=>x.status==='fulfilled').map(x=>x.value);
  assert.ok(accepted.some(x=>x.code==='SYNTHETIC_BATCH_COMMITTED'||x.code==='SYNTHETIC_BATCH_REPLAY_VERIFIED'));
  assert.ok(accepted.every(x=>x.ok&&x.live_cutover_authorized===false));
  assert.equal((await commit(writer2,keys[1],0)).code,'SYNTHETIC_BATCH_REPLAY_VERIFIED');
  assert.equal((await commit(writer2,keys[1],2)).code,'SYNTHETIC_BATCH_COMMITTED');
  const receipts=(await sql2`SELECT table_name,batch_offset,row_count,batch_digest FROM fam_migration_rehearsal_batches WHERE snapshot_id=${snapshot};`)[0];
  const actual=receipts.map(x=>[x.table_name,Number(x.batch_offset),Number(x.row_count),x.batch_digest]).sort((a,b)=>a[0].localeCompare(b[0])||a[1]-b[1]);
  assert.deepEqual(actual,plan.batches.map(x=>[x.table,x.offset,x.count,x.digest]));
  for(const table of keys)assert.equal(await sql2.begin(tx=>verify(tx,table,tableRows(table))),true);
  assert.equal((await sql2`SELECT listing_id FROM fam_favorites WHERE user_id=${user};`)[0].length,3);
  assert.equal((await sql2`SELECT notification_key FROM fam_notification_reads WHERE user_id=${user};`)[0].length,3);
  const adapters = Object.fromEntries(keys.map(table => [table, {
    writeRows: (tx, items) => write(tx, table, items),
    verifyRows: (tx, items) => verify(tx, table, items),
  }]));
  const replay = await runSyntheticBatchRehearsal({
    snapshot: { snapshot_id: snapshot, tables: catalog }, plan, expectedPlanDigest: plan.plan_digest,
    writer: writer2, adapters,
  });
  assert.deepEqual([replay.ok, replay.committed, replay.replayed, replay.tables], [true, 0, 4, 42]);
  console.log('YDB_MULTITABLE_RESUME_PASS: two target tables, six rows, four exact checkpoints; cross-table drift refused; concurrent resume reconciled');
  await sql2.begin(async tx=>{
    await tx`DELETE FROM fam_favorites WHERE user_id=${user};`;
    await tx`DELETE FROM fam_notification_reads WHERE user_id=${user};`;
    await tx`DELETE FROM fam_migration_rehearsal_batches WHERE snapshot_id=${snapshot};`;
    await tx`DELETE FROM fam_migration_rehearsal_plan_tables WHERE snapshot_id=${snapshot};`;
    await tx`DELETE FROM fam_migration_rehearsal_plans WHERE snapshot_id=${snapshot};`;
  });
} finally {
  await Promise.allSettled([driver1.close(),driver2.close()]);
}
