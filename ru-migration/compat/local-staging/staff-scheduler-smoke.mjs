import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {createYdbListingsRepository} from '../../app/backend/repositories/ydb-listings.mjs';
import {createLocalStaffScheduler} from './staff-scheduler.mjs';
import {ydbPort,verifyStagingInstance} from './staging-config.mjs';

await verifyStagingInstance();
const driver=new Driver(`grpc://127.0.0.1:${ydbPort}/local`,{'ydb.sdk.enable_discovery':false});
try{
  await driver.ready();
  const sql=query(driver),repository=createYdbListingsRepository(sql);
  for(const [time,type] of [
    ['2037-01-02T03:40:00Z','system_health_check'],
    ['2037-01-02T04:00:00Z','daily_report_digest'],
    ['2037-01-02T04:30:00Z','site_error_digest'],
  ]){
    const scheduler=createLocalStaffScheduler({sql,repository,now:()=>Date.parse(time)});
    try{
      scheduler.start();
      for(let i=0;i<200&&!scheduler.status().last;i++)await delay(100);
      assert.equal(scheduler.status().last?.ok,true,JSON.stringify(scheduler.status()));
      assert.equal(scheduler.status().last.completed,1);
    }finally{await scheduler.stop();}
    const [tasks]=await sql`SELECT id,status FROM fam_agent_tasks WHERE task_type=${type} AND source='scheduled_audit';`;
    const completed=tasks.filter(task=>task.status==='completed');
    assert.ok(completed.length>0,type+' must complete');
    const [events]=await sql`SELECT event_type FROM fam_agent_task_events WHERE task_id=${completed.at(-1).id};`;
    assert.deepEqual(events.map(event=>event.event_type).sort(),['claimed','completed','created']);
  }
  console.log('LOCAL_STAFF_SCHEDULER_PASS: scheduled health, daily digest and error digest with persisted task history');
}finally{await driver.close();}
