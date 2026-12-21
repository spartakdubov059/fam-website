import { createYdbAgentTaskQueue } from '../../app/backend/repositories/ydb-agent-task-queue.mjs';
import { createSafeAgentTaskWorker } from '../../app/backend/services/safe-agent-task-worker.mjs';
import { createScheduledSafeAgentRunner } from '../../app/backend/services/scheduled-safe-agent-runner.mjs';
import { createOrchestratorDailyDigest } from '../../app/backend/services/orchestrator-daily-digest.mjs';
import { createSiteErrorDigest } from '../../app/backend/services/site-error-digest.mjs';

// Only for the disposable loopback staging server. No model or release tools.
export function createLocalStaffScheduler({sql,repository,now=Date.now,intervalMs=60000}={}) {
  if(typeof sql!=='function'||!repository||!Number.isSafeInteger(intervalMs)||intervalMs<1000)
    throw new TypeError('local scheduler dependencies required');
  const queue=createYdbAgentTaskQueue(sql);
  const date=()=>new Date(now());
  const daily=createOrchestratorDailyDigest({repository,now:date});
  const errors=createSiteErrorDigest({repository,now:date});
  const worker=createSafeAgentTaskWorker({queue,handlers:{
    queue_health_check:async()=>{
      const health=await queue.getSafeTaskQueueHealth();
      if(health.content_read!==false)throw Error('unsafe_health');
      return 'Проверка служебной очереди завершена. Пользовательское содержимое не читалось.';
    },
    system_health_check:async()=>{
      // Check the actual local database, without claiming cloud or systemd health.
      const [profiles,tasks,health]=await Promise.all([
        sql`SELECT user_id FROM fam_user_profiles LIMIT 0;`,
        sql`SELECT id FROM fam_agent_tasks LIMIT 0;`,
        queue.getSafeTaskQueueHealth(),
      ]);
      if(!Array.isArray(profiles?.[0])||!Array.isArray(tasks?.[0])||health.content_read!==false)
        throw Error('local_health_unavailable');
      return 'Локальная YDB и служебная очередь доступны. Облачные сервисы не проверялись.';
    },
    daily_report_digest:async()=>{
      const result=await daily();
      return `Операционная сводка за ${result.date}: ${result.processed?'обработана':'уже обработана или ожидает повторения'}. Использованы агрегаты.`;
    },
    site_error_digest:async()=>{
      const result=await errors();
      return `Сводка ошибок за слот ${result.slot}: обработано ${result.processed_count}. Использованы агрегаты.`;
    },
  }});
  const run=createScheduledSafeAgentRunner({queue,worker,now:date});
  let timer=null,inFlight=null,stopped=true,last=null;
  function tick(){
    if(stopped||inFlight)return inFlight;
    inFlight=Promise.resolve().then(run).then(result=>{
      last={ok:result.failed===0&&result.blocked===0,checked_at:date().toISOString(),
        completed:result.completed,failed:result.failed,blocked:result.blocked};
    }).catch(()=>{last={ok:false,checked_at:date().toISOString()};}).finally(()=>{inFlight=null;});
    return inFlight;
  }
  return Object.freeze({
    start(){if(!stopped)return;stopped=false;void tick();timer=setInterval(tick,intervalMs);timer.unref?.();},
    async stop(){stopped=true;if(timer!==null)clearInterval(timer);timer=null;await inFlight;},
    status(){return {running:!stopped,in_flight:!!inFlight,last:last?{...last}:null};},
  });
}
