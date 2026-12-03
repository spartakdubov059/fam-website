import { toYdbTimestamp } from './notification-read-ydb-import.mjs';

const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const COUNT_MAX=2_147_483_647;
const METRIC_SHAPE=Object.freeze({
  listings:['active','new_24h'],
  safety:['unreviewed','high_unreviewed'],
  account_requests:['deletion_pending','active_suspensions'],
  ideas:['pending','approved','rejected'],
  tasks:['queued','completed_24h','blocked_24h','failed_24h'],
});

function validDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const parsed=new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}

function cleanMetrics(value){
  if(!exact(value,Object.keys(METRIC_SHAPE)))return null;
  const result={};
  for(const [section,keys] of Object.entries(METRIC_SHAPE)){
    if(!exact(value[section],keys))return null;
    result[section]={};
    for(const key of keys){
      const count=value[section][key];
      if(!Number.isSafeInteger(count)||count<0||count>COUNT_MAX)return null;
      result[section][key]=count;
    }
  }
  if(result.safety.high_unreviewed>result.safety.unreviewed)return null;
  return result;
}

function safeSummary(reportDate,metrics){
  const date=`${reportDate.slice(8,10)}.${reportDate.slice(5,7)}.${reportDate.slice(0,4)}`;
  return `FAM — сводка за ${date}: активных объявлений ${metrics.listings.active}, новых за сутки ${metrics.listings.new_24h}; непроверенных сигналов безопасности ${metrics.safety.unreviewed}, из них высокого уровня ${metrics.safety.high_unreviewed}; запросов на удаление ${metrics.account_requests.deletion_pending}; идей ждут решения ${metrics.ideas.pending}; задач в очереди ${metrics.tasks.queued}; задач выполнено за сутки ${metrics.tasks.completed_24h}.`;
}

// Accept only the aggregate projection (report_date, generated_at, metrics).
// The legacy summary column is deliberately not read or imported: target text
// is regenerated from bounded integer metrics so arbitrary source text cannot cross.
export function mapLegacyAgentDailyReports(sourceRows){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000)return fail('INVALID_AGENT_DAILY_REPORT_ROWS');
  const dates=new Set(),reports=[];
  for(let index=0;index<sourceRows.length;index++){
    const row=sourceRows[index];
    if(!exact(row,['report_date','generated_at','metrics'])||!validDate(row.report_date))
      return Object.freeze({...fail('INVALID_AGENT_DAILY_REPORT_ROW'),row_index:index});
    let generatedAt;
    try{generatedAt=toYdbTimestamp(row.generated_at);}catch{
      return Object.freeze({...fail('INVALID_AGENT_DAILY_REPORT_ROW'),row_index:index});
    }
    const metrics=cleanMetrics(row.metrics);
    if(!metrics)return Object.freeze({...fail('INVALID_AGENT_DAILY_REPORT_METRICS'),row_index:index});
    if(dates.has(row.report_date))return Object.freeze({...fail('DUPLICATE_AGENT_DAILY_REPORT_DATE'),row_index:index});
    dates.add(row.report_date);
    reports.push(Object.freeze({report_date:row.report_date,generated_at:generatedAt,
      summary:safeSummary(row.report_date,metrics),metrics_json:JSON.stringify(metrics)}));
  }
  reports.sort((a,b)=>a.report_date.localeCompare(b.report_date));
  return Object.freeze({ok:true,code:'AGENT_DAILY_REPORT_MAPPING_READY',reports:Object.freeze(reports),live_import_authorized:false});
}
