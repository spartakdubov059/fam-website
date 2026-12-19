import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { mapLegacyAgentDailyReports } from './agent-daily-report-migration.mjs';
import { createAgentDailyReportYdbImporter } from './agent-daily-report-ydb-import.mjs';
import { exportAgentDailyReports } from './agent-daily-report-source-export.mjs';

const metrics=(delta=0)=>({
  listings:{active:12+delta,new_24h:2},
  safety:{unreviewed:3,high_unreviewed:1},
  account_requests:{deletion_pending:1,active_suspensions:2},
  ideas:{pending:4,approved:5,rejected:6},
  tasks:{queued:7,completed_24h:8,blocked_24h:9,failed_24h:10},
});
const fixtures=[
  {report_date:'2099-12-27',generated_at:'2099-12-27T15:00:00.654321+03:00',metrics:metrics()},
  {report_date:'2099-12-28',generated_at:'2099-12-28T12:00:00.123456Z',metrics:metrics(1)},
  {report_date:'2099-12-29',generated_at:'2099-12-29T12:00:00.222222Z',metrics:metrics(2)},
  {report_date:'2099-12-30',generated_at:'2099-12-30T12:00:00.333333Z',metrics:metrics(3)},
];

async function run(){
  const driver=new Driver('grpc://127.0.0.1:2136/local');let ready=false,reserved=false;
  try{
    await driver.ready();ready=true;
    const client=query(driver);
    const sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
    sql.begin=client.begin.bind(client);
    for(const fixture of fixtures){
      const prior=await sql`SELECT report_date FROM fam_agent_daily_reports WHERE report_date = ${fixture.report_date} LIMIT 1;`;
      if(prior?.[0]?.length)throw new Error('synthetic report date collision; refusing to alter existing rows');
    }
    reserved=true;
    const importer=createAgentDailyReportYdbImporter(sql);
    const exported=await exportAgentDailyReports({pageSize:1,readPage:async ({after,limit}) =>
      fixtures.slice(0,2).filter(row=>!after||row.report_date>after).slice(0,limit)});
    assert.equal(exported.ok,true);
    const mapped=exported.mapping;
    assert.equal(mapped.ok,true);
    assert.deepEqual(await importer.importBatch(mapped),{
      ok:true,code:'AGENT_DAILY_REPORT_BATCH_IMPORTED',inserted:2,unchanged:0,live_import_authorized:false,
    });
    assert.deepEqual(await importer.importBatch(mapped),{
      ok:true,code:'AGENT_DAILY_REPORT_BATCH_IMPORTED',inserted:0,unchanged:2,live_import_authorized:false,
    });

    const verify=async fixture=>{
      const expected=mapLegacyAgentDailyReports([fixture]).reports[0];
      const rows=(await sql`SELECT generated_at = CAST(${expected.generated_at} AS Timestamp) AS exact_timestamp,
          summary, metrics_json FROM fam_agent_daily_reports WHERE report_date = ${fixture.report_date};`)[0];
      assert.equal(rows.length,1);
      assert.equal(rows[0].exact_timestamp,true);
      assert.equal(rows[0].summary,expected.summary);
      assert.equal(rows[0].metrics_json,expected.metrics_json);
    };
    await verify(fixtures[0]);await verify(fixtures[1]);

    const changed=mapLegacyAgentDailyReports([{...fixtures[0],metrics:metrics(9)}]);
    assert.equal((await importer.importBatch(changed)).code,'AGENT_DAILY_REPORT_TARGET_CONFLICT');
    await verify(fixtures[0]);

    const rollback=mapLegacyAgentDailyReports(fixtures.slice(2));
    const conflict=mapLegacyAgentDailyReports([{...fixtures[3],metrics:metrics(8)}]).reports[0];
    await sql`INSERT INTO fam_agent_daily_reports (report_date,generated_at,summary,metrics_json)
      VALUES (${conflict.report_date},Unwrap(CAST(${conflict.generated_at} AS Timestamp)),${conflict.summary},${conflict.metrics_json});`;
    assert.equal((await importer.importBatch(rollback)).code,'AGENT_DAILY_REPORT_TARGET_CONFLICT');
    const partial=(await sql`SELECT report_date FROM fam_agent_daily_reports WHERE report_date = ${fixtures[2].report_date};`)[0];
    assert.equal(partial.length,0,'a prior row in the failed batch must roll back');
    await verify({...fixtures[3],metrics:metrics(8)});
    console.log('SYNTHETIC_AGENT_DAILY_REPORT_YDB_IMPORT_PASS');
  }finally{
    try{
      if(ready&&reserved){
        const client=query(driver);
        const sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
        for(const fixture of fixtures)await sql`DELETE FROM fam_agent_daily_reports WHERE report_date = ${fixture.report_date};`;
      }
    }finally{await driver.close();}
  }
}

await run();
