import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { RU_MIGRATION_TABLES, prepareCompleteSyntheticBatchPlan, prepareSyntheticBatchPlan } from './synthetic-batch-migration.mjs';
import { createSyntheticYdbBatchWriter } from './synthetic-ydb-batch-writer.mjs';
import { mapLegacyNotificationReads } from './notification-read-migration.mjs';
import { mapLegacySubmissionQuotas } from './submission-quota-migration.mjs';
import { toYdbSubmissionQuotaTimestamp } from './submission-quota-ydb-import.mjs';

const sourceFixtureRows=Array.from({length:5},(_,index)=>({
  user_id:'edededed-eded-4ded-8ded-edededed0001',
  notification_key:'synthetic-batch-read-'+index,
  read_at:index===2
    ? `2026-11-27T15:00:00.${String(123456+index*1000).padStart(6,'0')}+03:00`
    : `2026-11-27T12:00:00.${String(123456+index*1000).padStart(6,'0')}Z`,
}));
const mapped=mapLegacyNotificationReads(sourceFixtureRows);
assert.equal(mapped.ok,true);
const mappedById=new Map(mapped.rows.map(row=>['synthetic-'+createHash('sha256').update(JSON.stringify(row)).digest('hex').slice(0,32),row]));
const fixtureRows=[...mappedById.keys()].map(id=>({id}));
const userId=mapped.rows[0].user_id;
const quotaUserId='edededed-eded-4ded-8ded-edededed0099';
const notificationKeys=rows=>rows.map(row=>mappedById.get(row.id).notification_key).sort();
const quotaNow=Date.now();
const quotaMapped=mapLegacySubmissionQuotas([
  // Source counters keep increasing after quota denial; the target must retain that
  // exhausted state instead of failing migration or resetting it to the configured cap.
  {user_id:quotaUserId,kind:'listing',window_started_at:new Date(quotaNow-30*60_000).toISOString(),submission_count:6},
  {user_id:quotaUserId,kind:'idea',window_started_at:new Date(quotaNow-20*60_000).toISOString(),submission_count:1},
  {user_id:quotaUserId,kind:'message',window_started_at:new Date(quotaNow-20_000).toISOString(),submission_count:3},
],{now:quotaNow});
assert.equal(quotaMapped.ok,true);
const quotaById=new Map(quotaMapped.rows.map(row=>['synthetic-'+createHash('sha256').update(JSON.stringify(row)).digest('hex').slice(0,32),row]));
const quotaFixtureRows=[...quotaById.keys()].map(id=>({id}));
const chunksCount=(count,size)=>Math.ceil(count/size);
const tableSnapshot = Object.fromEntries(RU_MIGRATION_TABLES.map(table => [table, []]));
tableSnapshot.fam_notification_reads = fixtureRows;
tableSnapshot.fam_submission_quotas = quotaFixtureRows;
const plan = prepareCompleteSyntheticBatchPlan({
  snapshot_id: 'synthetic-ydb-batch-import',
  tables: tableSnapshot,
}, { batchSize: 2 });
assert.equal(plan.ok, true);
assert.equal(plan.table_count, 42);
// Optional port permits a separate disposable loopback database.
const port = Number(process.env.FAM_RU_SYNTHETIC_YDB_PORT || 2136);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid synthetic YDB port');
const driver = new Driver(`grpc://127.0.0.1:${port}/local`);
let sql;
let connected = false;
let failOnce = true;
let failPlanOnce = true;

try {
  await driver.ready();
  const client = query(driver);
  sql = (strings, ...values) => {
    const statement = client(strings, ...values);
    statement.on('error', () => {});
    return statement;
  };
  sql.begin = client.begin.bind(client);
  connected = true;

  const writer = createSyntheticYdbBatchWriter({
    sql,
    beforePlanCommit: async () => {
      if (failPlanOnce) {
        failPlanOnce = false;
        throw new Error('synthetic interruption before plan commit');
      }
    },
    beforeCheckpoint: async ({ offset }) => {
      if (offset === 2 && failOnce) {
        failOnce = false;
        throw new Error('synthetic interruption before batch checkpoint');
      }
    },
  });
  const incomplete=prepareSyntheticBatchPlan({snapshot_id:'synthetic-incomplete-plan',tables:{fam_notification_reads:fixtureRows}},{batchSize:2});
  assert.equal((await writer.initializePlan({plan:incomplete,expectedPlanDigest:incomplete.plan_digest})).code,'INVALID_BATCH_PLAN');
  const unbound = await writer.commitBatch({
    plan, expectedPlanDigest: plan.plan_digest, table: 'fam_notification_reads', offset: 0,
    batchRows: fixtureRows.slice(0, 2), writeRows: async () => {}, verifyRows: async () => true, verifyCommittedBatch:async()=>true,
  });
  assert.equal(unbound.code, 'PLAN_NOT_BOUND', 'target rows cannot be written before the run manifest is committed');
  await assert.rejects(
    () => writer.initializePlan({ plan, expectedPlanDigest: plan.plan_digest }),
    error => error?.cause?.message === 'synthetic interruption before plan commit',
  );
  assert.equal((await sql`SELECT snapshot_id FROM fam_migration_rehearsal_plans
    WHERE snapshot_id = ${plan.snapshot_id};`)[0].length, 0, 'interrupted manifest header rolls back');
  assert.equal((await sql`SELECT table_name FROM fam_migration_rehearsal_plan_tables
    WHERE snapshot_id = ${plan.snapshot_id};`)[0].length, 0, 'interrupted table manifest rolls back');
  assert.equal((await writer.initializePlan({ plan, expectedPlanDigest: plan.plan_digest })).code, 'SYNTHETIC_PLAN_BOUND');
  assert.equal((await writer.initializePlan({ plan, expectedPlanDigest: plan.plan_digest })).code, 'SYNTHETIC_PLAN_REPLAY_VERIFIED');
  const boundTables = (await sql`SELECT table_name, row_count, batch_count, plan_digest
    FROM fam_migration_rehearsal_plan_tables WHERE snapshot_id = ${plan.snapshot_id} ORDER BY table_name;`)[0];
  assert.equal(boundTables.length, 42, 'the manifest explicitly binds every classified target table');
  assert.deepEqual(boundTables.map(row => [row.table_name, Number(row.row_count), Number(row.batch_count)]),
    [...RU_MIGRATION_TABLES].sort().map(table => [table,
      table === 'fam_notification_reads' ? fixtureRows.length : table === 'fam_submission_quotas' ? quotaFixtureRows.length : 0,
      table === 'fam_notification_reads' ? chunksCount(fixtureRows.length,plan.batch_size) : table === 'fam_submission_quotas' ? chunksCount(quotaFixtureRows.length,plan.batch_size) : 0]),
    'the manifest explicitly binds empty and non-empty tables');
  assert.ok(boundTables.every(row => row.plan_digest === plan.plan_digest));
  const substitutedPlan = prepareCompleteSyntheticBatchPlan({
    snapshot_id: plan.snapshot_id,
    tables: { ...tableSnapshot, fam_favorites: [{ id: 'synthetic-changed-row' }] },
  }, { batchSize: 2 });
  assert.equal((await writer.initializePlan({ plan: substitutedPlan, expectedPlanDigest: substitutedPlan.plan_digest })).code,
    'STORED_PLAN_MISMATCH', 'the same snapshot id cannot be rebound to a changed plan');
  const writeRows = async (tx, batchRows, table='fam_notification_reads') => {
    for (const row of batchRows) {
      if(table==='fam_submission_quotas'){
        const mappedRow=quotaById.get(row.id);
        assert.ok(mappedRow,'every quota planner digest must resolve to its mapped synthetic source row');
        assert.equal(row.id,'synthetic-'+createHash('sha256').update(JSON.stringify(mappedRow)).digest('hex').slice(0,32),'mapped quota fields must bind to planner ID');
        const targetTime=toYdbSubmissionQuotaTimestamp(mappedRow.window_start);
        await tx`UPSERT INTO fam_submission_quotas (user_id, action, window_start, submission_count)
          VALUES (${mappedRow.user_id}, ${mappedRow.action}, Unwrap(CAST(${targetTime} AS Timestamp)), Unwrap(CAST(${mappedRow.submission_count} AS Uint32)));`;
        continue;
      }
      const mappedRow=mappedById.get(row.id);
      assert.ok(mappedRow,'every planner digest must resolve to its mapped synthetic source row');
      assert.equal(row.id,'synthetic-'+createHash('sha256').update(JSON.stringify(mappedRow)).digest('hex').slice(0,32),'mapped fields must bind to planner ID');
      await tx`INSERT INTO fam_notification_reads (user_id, notification_key, read_at)
        VALUES (${mappedRow.user_id}, ${mappedRow.notification_key}, Unwrap(CAST(${mappedRow.read_at} AS Timestamp)));`;
    }
  };
  const verifyRows = async (tx, batchRows, table='fam_notification_reads') => {
    for (const row of batchRows) {
      if(table==='fam_submission_quotas'){
        const mappedRow=quotaById.get(row.id);
        if(!mappedRow||row.id!=='synthetic-'+createHash('sha256').update(JSON.stringify(mappedRow)).digest('hex').slice(0,32))return false;
        const targetTime=toYdbSubmissionQuotaTimestamp(mappedRow.window_start);
        const found=await tx`SELECT window_start = CAST(${targetTime} AS Timestamp) AS exact_window,
          submission_count = Unwrap(CAST(${mappedRow.submission_count} AS Uint32)) AS exact_count
          FROM fam_submission_quotas WHERE user_id = ${mappedRow.user_id} AND action = ${mappedRow.action};`;
        if(found[0].length!==1||found[0][0].exact_window!==true||found[0][0].exact_count!==true)return false;
        continue;
      }
      const mappedRow=mappedById.get(row.id);
      if(!mappedRow||row.id!=='synthetic-'+createHash('sha256').update(JSON.stringify(mappedRow)).digest('hex').slice(0,32))return false;
      const found = await tx`SELECT read_at = CAST(${mappedRow.read_at} AS Timestamp) AS exact_timestamp FROM fam_notification_reads
        WHERE user_id = ${mappedRow.user_id} AND notification_key = ${mappedRow.notification_key};`;
      if (found[0].length !== 1 || found[0][0].exact_timestamp !== true) return false;
    }
    return true;
  };
  const chunks = [
    { offset: 0, rows: fixtureRows.slice(0, 2) },
    { offset: 2, rows: fixtureRows.slice(2, 4) },
    { offset: 4, rows: fixtureRows.slice(4) },
  ];
  const quotaChunks=Array.from({length:Math.ceil(quotaFixtureRows.length/plan.batch_size)},(_,index)=>({
    offset:index*plan.batch_size,rows:quotaFixtureRows.slice(index*plan.batch_size,(index+1)*plan.batch_size),
  }));
  const verifyCommittedBatch=async(tx,receipt)=>{
    const tableChunks=receipt.table==='fam_notification_reads'?chunks:receipt.table==='fam_submission_quotas'?quotaChunks:null;
    if(!tableChunks)return false;
    const chunk=tableChunks.find(x=>x.offset===receipt.offset);
    if(!chunk||chunk.rows.length!==receipt.count||createHash('sha256').update(JSON.stringify(chunk.rows)).digest('hex')!==receipt.digest)return false;
    return verifyRows(tx,chunk.rows,receipt.table);
  };
  const commit = (table,chunk) => writer.commitBatch({
    plan,
    expectedPlanDigest: plan.plan_digest,
    table,
    offset: chunk.offset,
    batchRows: chunk.rows,
    writeRows:(tx,rows)=>writeRows(tx,rows,table),
    verifyRows:(tx,rows)=>verifyRows(tx,rows,table), verifyCommittedBatch,
  });

  assert.equal((await commit('fam_notification_reads',chunks[0])).code, 'SYNTHETIC_BATCH_COMMITTED');
  const prior=mappedById.get(chunks[0].rows[0].id);
  const priorReadAt=new Date(prior.read_at);
  await sql`UPDATE fam_notification_reads SET read_at = ${new Date(priorReadAt.getTime()+1000)} WHERE user_id = ${prior.user_id} AND notification_key = ${prior.notification_key};`;
  assert.equal((await commit('fam_notification_reads',chunks[1])).code,'COMMITTED_PREFIX_TARGET_MISMATCH','modified prior target row blocks advancement');
  assert.equal((await commit('fam_notification_reads',chunks[0])).code,'COMMITTED_PREFIX_TARGET_MISMATCH','modified prior target row blocks replay');
  const checkpointBeforeRepair=(await sql`SELECT batch_offset FROM fam_migration_rehearsal_batches WHERE snapshot_id = ${plan.snapshot_id};`)[0];
  assert.deepEqual(checkpointBeforeRepair.map(row=>Number(row.batch_offset)),[0]);
  await sql`UPDATE fam_notification_reads SET read_at = Unwrap(CAST(${prior.read_at} AS Timestamp))
    WHERE user_id = ${prior.user_id} AND notification_key = ${prior.notification_key};`;
  assert.equal((await commit('fam_notification_reads',chunks[0])).code,'SYNTHETIC_BATCH_REPLAY_VERIFIED');
  await sql`DELETE FROM fam_migration_rehearsal_plan_tables
    WHERE snapshot_id = ${plan.snapshot_id} AND table_name = 'fam_favorites';`;
  assert.equal((await commit('fam_notification_reads',chunks[1])).code, 'PLAN_TABLES_NOT_BOUND',
    'a damaged full-table manifest blocks later batch writes');
  const rowsAfterManifestFailure = (await sql`SELECT notification_key FROM fam_notification_reads
    WHERE user_id = ${userId} ORDER BY notification_key;`)[0];
  assert.deepEqual(rowsAfterManifestFailure.map(row => row.notification_key).sort(),
    notificationKeys(chunks[0].rows), 'manifest refusal leaves target rows unchanged');
  assert.equal((await writer.initializePlan({ plan, expectedPlanDigest: plan.plan_digest })).code,
    'STORED_PLAN_TABLES_MISMATCH', 'resume refuses a missing manifest table instead of repairing it silently');
  assert.equal((await writer.repairPlanManifest({ plan, expectedPlanDigest: '0'.repeat(64), verifyCommittedBatch })).code,
    'INVALID_BATCH_PLAN', 'repair requires the exact retained plan digest');
  await sql`UPDATE fam_migration_rehearsal_plan_tables SET row_count = Unwrap(CAST(1 AS Uint32))
    WHERE snapshot_id = ${plan.snapshot_id} AND table_name = 'fam_listings';`;
  assert.equal((await writer.repairPlanManifest({ plan, expectedPlanDigest: plan.plan_digest, verifyCommittedBatch })).code,
    'STORED_PLAN_TABLES_MISMATCH', 'repair refuses to overwrite a contradictory manifest row');
  await sql`UPDATE fam_migration_rehearsal_plan_tables SET row_count = Unwrap(CAST(0 AS Uint32))
    WHERE snapshot_id = ${plan.snapshot_id} AND table_name = 'fam_listings';`;
  await sql`UPDATE fam_notification_reads SET read_at = ${new Date(priorReadAt.getTime()+1000)}
    WHERE user_id = ${prior.user_id} AND notification_key = ${prior.notification_key};`;
  assert.equal((await writer.repairPlanManifest({ plan, expectedPlanDigest: plan.plan_digest, verifyCommittedBatch })).code,
    'COMMITTED_PREFIX_TARGET_MISMATCH', 'repair refuses to restore the manifest around a changed committed row');
  await sql`UPDATE fam_notification_reads SET read_at = Unwrap(CAST(${prior.read_at} AS Timestamp))
    WHERE user_id = ${prior.user_id} AND notification_key = ${prior.notification_key};`;
  assert.deepEqual(await writer.repairPlanManifest({ plan, expectedPlanDigest: plan.plan_digest, verifyCommittedBatch }),
    { ok: true, code: 'SYNTHETIC_PLAN_MANIFEST_REPAIRED', repaired: 1, live_cutover_authorized: false },
    'explicit recovery reconstructs only the missing table manifest from the exact retained plan');
  assert.deepEqual(await writer.repairPlanManifest({ plan, expectedPlanDigest: plan.plan_digest, verifyCommittedBatch }),
    { ok: true, code: 'SYNTHETIC_PLAN_MANIFEST_ALREADY_COMPLETE', repaired: 0, live_cutover_authorized: false },
    'repeating explicit recovery is idempotent');
  await assert.rejects(
    () => commit('fam_notification_reads',chunks[1]),
    error => error?.cause?.message === 'synthetic interruption before batch checkpoint',
  );
  const failedRows = (await sql`SELECT notification_key FROM fam_notification_reads
    WHERE user_id = ${userId} ORDER BY notification_key;`)[0];
  assert.deepEqual(failedRows.map(row => row.notification_key).sort(), notificationKeys(chunks[0].rows));
  const receiptAfterInterruption = (await sql`SELECT batch_offset FROM fam_migration_rehearsal_batches
    WHERE snapshot_id = ${plan.snapshot_id} ORDER BY batch_offset;`)[0];
  assert.deepEqual(receiptAfterInterruption.map(row => Number(row.batch_offset)), [0]);

  assert.equal((await commit('fam_notification_reads',chunks[1])).code, 'SYNTHETIC_BATCH_COMMITTED');
  assert.equal((await commit('fam_notification_reads',chunks[2])).code, 'SYNTHETIC_BATCH_COMMITTED');
  assert.equal((await commit('fam_notification_reads',chunks[0])).code, 'SYNTHETIC_BATCH_REPLAY_VERIFIED');
  assert.equal((await commit('fam_notification_reads',chunks[1])).code, 'SYNTHETIC_BATCH_REPLAY_VERIFIED');
  for(const chunk of quotaChunks){
    assert.equal((await commit('fam_submission_quotas',chunk)).code,'SYNTHETIC_BATCH_COMMITTED');
    assert.equal((await commit('fam_submission_quotas',chunk)).code,'SYNTHETIC_BATCH_REPLAY_VERIFIED');
  }

  const finalRows = (await sql`SELECT notification_key FROM fam_notification_reads
    WHERE user_id = ${userId} ORDER BY notification_key;`)[0];
  assert.deepEqual(finalRows.map(row => row.notification_key).sort(), notificationKeys(fixtureRows));
  const finalQuotas=(await sql`SELECT action, window_start, submission_count FROM fam_submission_quotas
    WHERE user_id = ${quotaUserId} ORDER BY action;`)[0];
  assert.deepEqual(finalQuotas.map(row=>[row.action,Number(row.submission_count)]),
    quotaMapped.rows.map(row=>[row.action,row.submission_count]).sort((a,b)=>a[0].localeCompare(b[0])),
    'the complete rolling quota records are present in YDB');
  await sql`DELETE FROM fam_migration_rehearsal_plan_tables
    WHERE snapshot_id = ${plan.snapshot_id} AND table_name = 'fam_favorites';`;
  assert.equal((await writer.initializePlan({ plan, expectedPlanDigest: plan.plan_digest })).code,
    'STORED_PLAN_TABLES_MISMATCH', 'a partially missing table manifest must fail closed on resume');
  // Simulate loss of both manifest layers while committed rows and receipts survive.
  await sql.begin(async tx => {
    await tx`DELETE FROM fam_migration_rehearsal_plan_tables WHERE snapshot_id = ${plan.snapshot_id};`;
    await tx`DELETE FROM fam_migration_rehearsal_plans WHERE snapshot_id = ${plan.snapshot_id};`;
  });
  assert.equal((await writer.initializePlan({ plan, expectedPlanDigest: plan.plan_digest })).code,
    'ORPHANED_STORED_CHECKPOINTS', 'a lost manifest cannot rebind a partially committed run');
  assert.equal((await sql`SELECT snapshot_id FROM fam_migration_rehearsal_plans
    WHERE snapshot_id = ${plan.snapshot_id};`)[0].length, 0);
  assert.deepEqual((await sql`SELECT notification_key FROM fam_notification_reads
    WHERE user_id = ${userId};`)[0].map(row => row.notification_key).sort(), notificationKeys(fixtureRows));
  console.log('YDB_SYNTHETIC_BATCH_IMPORT_PASS: target rows and checkpoints commit atomically, interruption resumes, exact replay verifies');
} finally {
  try {
    if (connected) await sql.begin(async tx => {
      await tx`DELETE FROM fam_notification_reads WHERE user_id = ${userId};`;
      await tx`DELETE FROM fam_submission_quotas WHERE user_id = ${quotaUserId};`;
      await tx`DELETE FROM fam_migration_rehearsal_batches WHERE snapshot_id = ${plan.snapshot_id};`;
      await tx`DELETE FROM fam_migration_rehearsal_plan_tables WHERE snapshot_id = ${plan.snapshot_id};`;
      await tx`DELETE FROM fam_migration_rehearsal_plans WHERE snapshot_id = ${plan.snapshot_id};`;
    });
  } finally {
    await driver.close();
  }
}
