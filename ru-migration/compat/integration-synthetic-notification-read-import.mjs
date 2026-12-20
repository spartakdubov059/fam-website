import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportLegacyNotificationReads} from './notification-read-source-export.mjs';
import {verifyStagingInstance,ydbPort} from './local-staging/staging-config.mjs';
import {importLinkedRowBatches} from './linked-row-batches.mjs';
import {createNotificationReadYdbImporter,toYdbTimestamp} from './notification-read-ydb-import.mjs';

const user=randomUUID(),issuer='https://synthetic-notification-'+randomUUID()+'.invalid';
const goodRows=[
  {user_id:user,notification_key:'synthetic:migration:notice-1',read_at:'2026-11-27T12:00:00.123456Z'},
  {user_id:user,notification_key:'synthetic:migration:notice-2',read_at:'2026-11-27T15:00:00.654321+03:00'},
];
const rollbackRows=[
  {user_id:user,notification_key:'synthetic:migration:rollback-1',read_at:'2026-11-27T12:01:00.111111Z'},
  {user_id:user,notification_key:'synthetic:migration:rollback-2',read_at:'2026-11-27T12:02:00.222222Z'},
];
const keys=[...goodRows,...rollbackRows].map(row=>row.notification_key);
const fixtureKeySet=new Set(keys);
const digest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
async function exportRows(rows){
  const snapshot={ok:true,rows,sourceDigest:digest('fam-ru-public-notification-reads-v1',rows),
    snapshotDigest:digest('fam-ru-notification-reads-snapshot-v1',rows)};
  const result=await exportLegacyNotificationReads({snapshotReader:{async readSnapshot(){return structuredClone(snapshot);}}});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.source_table,'public.notification_reads');
  assert.equal(result.live_import_authorized,false);return result.mapping;
}

async function run(){
  // Non-default ports require proof that this is our disposable local runner.
  if(ydbPort!==2136)await verifyStagingInstance();
  const driver=new Driver('grpc://127.0.0.1:'+ydbPort+'/local',{'ydb.sdk.enable_discovery':false});let ready=false,reserved=false,profileCreated=false;
  try{
    await driver.ready();ready=true;
    const client=query(driver);
    const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
    sql.begin=client.begin.bind(client);
    for(const key of keys){
      if((await sql`SELECT user_id FROM fam_notification_reads WHERE user_id = ${user} AND notification_key = ${key} LIMIT 1;`)[0].length)
        throw new Error('synthetic notification-read fixture collision; refusing to alter existing rows');
    }
    reserved=true;
    const importer=createNotificationReadYdbImporter(sql);
    const mapped=await exportRows(goodRows);
    assert.equal(mapped.ok,true);
    assert.equal((await importer.importBatch(mapped)).code,'NOTIFICATION_READ_TARGET_USER_MISSING_OR_AMBIGUOUS');
    await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES (${issuer},${user},${user},'synthetic-notification-school','student',true);`;
    profileCreated=true;
    assert.deepEqual(await importer.importBatch(mapped),{
      ok:true,code:'NOTIFICATION_READ_BATCH_IMPORTED',inserted:2,unchanged:0,live_import_authorized:false,
    });
    const verifyExact=async expected=>{
      const actual=(await sql`SELECT notification_key FROM fam_notification_reads WHERE user_id = ${user};`)[0]
        .map(row=>row.notification_key).filter(key=>fixtureKeySet.has(key)).sort();
      const expectedKeys=expected.map(row=>row.notification_key).sort();
      assert.deepEqual(actual,expectedKeys);
      for(const row of expected){
        const check=(await sql`SELECT read_at = CAST(${toYdbTimestamp(row.read_at)} AS Timestamp) AS exact_timestamp
          FROM fam_notification_reads WHERE user_id = ${user} AND notification_key = ${row.notification_key};`)[0];
        assert.equal(check.length,1);assert.equal(check[0].exact_timestamp,true,`timestamp mismatch: ${row.notification_key}`);
      }
    };
    await verifyExact(goodRows);
    assert.deepEqual(await importer.importBatch(mapped),{
      ok:true,code:'NOTIFICATION_READ_BATCH_IMPORTED',inserted:0,unchanged:2,live_import_authorized:false,
    });

    const rollback=await exportRows(rollbackRows);
    assert.equal(rollback.ok,true);
    const conflict=rollbackRows[1];
    await sql`INSERT INTO fam_notification_reads (user_id,notification_key,read_at)
      VALUES (${user},${conflict.notification_key},Unwrap(CAST('2026-11-27T12:03:00.333333Z' AS Timestamp)));`;
    const refused=await importer.importBatch(rollback);
    assert.equal(refused.code,'NOTIFICATION_READ_TARGET_CONFLICT');
    const after=(await sql`SELECT notification_key FROM fam_notification_reads WHERE user_id = ${user}
      AND notification_key IN (${rollbackRows[0].notification_key},${rollbackRows[1].notification_key});`)[0];
    assert.deepEqual(after.map(row=>row.notification_key),[conflict.notification_key]);
    const conflictUnchanged=(await sql`SELECT read_at = CAST('2026-11-27T12:03:00.333333Z' AS Timestamp) AS exact_timestamp
      FROM fam_notification_reads WHERE user_id = ${user} AND notification_key = ${conflict.notification_key};`)[0];
    assert.equal(conflictUnchanged[0].exact_timestamp,true);
    // More than the former 500-row rehearsal limit. Interrupt after a real
    // committed chunk, then verify exact idempotent resumption in YDB.
    const largeRows=Array.from({length:501},(_,i)=>({user_id:user,
      notification_key:'synthetic:migration:large-'+i,read_at:'2026-11-27T12:00:00.123456Z'}));
    for(const row of largeRows){
      const existing=(await sql`SELECT user_id FROM fam_notification_reads WHERE user_id=${user}
        AND notification_key=${row.notification_key} LIMIT 1;`)[0];
      assert.equal(existing.length,0,'synthetic large fixture collision');
      keys.push(row.notification_key);
    }
    const large=await exportRows(largeRows);
    let chunks=0;
    const interrupted=await importLinkedRowBatches('notification_reads',{async importBatch(batch){
      if(++chunks===2)throw Error('synthetic interruption');
      return importer.importBatch(batch);
    }},large);
    assert.equal(interrupted.code,'LINKED_ROW_BATCH_UNAVAILABLE');
    const resumed=await importLinkedRowBatches('notification_reads',importer,large);
    assert.deepEqual([resumed.inserted,resumed.unchanged],[251,250]);
    const replay=await importLinkedRowBatches('notification_reads',importer,large);
    assert.deepEqual([replay.inserted,replay.unchanged],[0,501]);
    console.log('SYNTHETIC_NOTIFICATION_READ_LARGE_RESUME_PASS: 501 rows');
    console.log('SYNTHETIC_NOTIFICATION_READ_YDB_IMPORT_PASS');
  }finally{
    try{
      if(ready&&reserved){
        const client=query(driver);
        const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
        for(const key of keys)await sql`DELETE FROM fam_notification_reads WHERE user_id = ${user} AND notification_key = ${key};`;
        if(profileCreated)await sql`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${user};`;
      }
    }finally{await driver.close();}
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
