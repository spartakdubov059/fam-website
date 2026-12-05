import { toYdbTimestamp } from './notification-read-ydb-import.mjs';
import { mapLegacyAgentDailyReports } from './agent-daily-report-migration.mjs';

const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const fail=code=>({ok:false,code,live_import_authorized:false});
const failWithCode=code=>{const error=new Error(code);error.importCode=code;throw error;};

function importCodeOf(error){
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
}

function prepare(mapped){
  if(!exact(mapped,['ok','code','reports','live_import_authorized'])||mapped.ok!==true
      ||mapped.code!=='AGENT_DAILY_REPORT_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.reports)||mapped.reports.length>10000)return fail('INVALID_AGENT_DAILY_REPORT_IMPORT_PLAN');
  const dates=new Set(),reports=[];
  for(const report of mapped.reports){
    if(!exact(report,['report_date','generated_at','summary','metrics_json'])
        ||typeof report.report_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(report.report_date)
        ||typeof report.summary!=='string'||report.summary.length<1||report.summary.length>2000
        ||typeof report.metrics_json!=='string'||report.metrics_json.length>4000)return fail('INVALID_AGENT_DAILY_REPORT_IMPORT_ROW');
    let generatedAt,metrics;
    try{generatedAt=toYdbTimestamp(report.generated_at);metrics=JSON.parse(report.metrics_json);}catch{return fail('INVALID_AGENT_DAILY_REPORT_IMPORT_ROW');}
    if(generatedAt!==report.generated_at||!metrics||typeof metrics!=='object'||Array.isArray(metrics)
        ||dates.has(report.report_date))return fail('INVALID_AGENT_DAILY_REPORT_IMPORT_ROW');
    const regenerated=mapLegacyAgentDailyReports([{report_date:report.report_date,generated_at:report.generated_at,metrics}]);
    if(!regenerated.ok||regenerated.reports.length!==1
        ||regenerated.reports[0].summary!==report.summary
        ||regenerated.reports[0].metrics_json!==report.metrics_json)
      return fail('INVALID_AGENT_DAILY_REPORT_IMPORT_ROW');
    dates.add(report.report_date);
    reports.push(Object.freeze({...report}));
  }
  return {ok:true,reports};
}

// Append-only for migration safety: exact replay is accepted, any existing
// different report for the same day aborts the complete transaction.
export function createAgentDailyReportYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid report query result');return result[0];};
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.reports.length)return fail('EMPTY_AGENT_DAILY_REPORT_IMPORT');
    try{
      return await sql.begin(async tx=>{
        let inserted=0,unchanged=0;
        for(const report of plan.reports){
          const existing=rows(await tx`SELECT report_date FROM fam_agent_daily_reports
            WHERE report_date = ${report.report_date} LIMIT 2;`);
          if(existing.length>1)failWithCode('AGENT_DAILY_REPORT_TARGET_DUPLICATE');
          if(existing.length===1){
            const matches=rows(await tx`SELECT generated_at = CAST(${report.generated_at} AS Timestamp) AS exact_timestamp,
                summary = ${report.summary} AS exact_summary, metrics_json = ${report.metrics_json} AS exact_metrics
              FROM fam_agent_daily_reports WHERE report_date = ${report.report_date} LIMIT 2;`);
            if(matches.length!==1||matches[0].exact_timestamp!==true||matches[0].exact_summary!==true||matches[0].exact_metrics!==true)
              failWithCode('AGENT_DAILY_REPORT_TARGET_CONFLICT');
            unchanged++;continue;
          }
          await tx`INSERT INTO fam_agent_daily_reports (report_date,generated_at,summary,metrics_json)
            VALUES (${report.report_date},Unwrap(CAST(${report.generated_at} AS Timestamp)),${report.summary},${report.metrics_json});`;
          const stored=rows(await tx`SELECT generated_at = CAST(${report.generated_at} AS Timestamp) AS exact_timestamp,
              summary = ${report.summary} AS exact_summary, metrics_json = ${report.metrics_json} AS exact_metrics
            FROM fam_agent_daily_reports WHERE report_date = ${report.report_date} LIMIT 2;`);
          if(stored.length!==1||stored[0].exact_timestamp!==true||stored[0].exact_summary!==true||stored[0].exact_metrics!==true)
            throw Error('agent daily report postcondition failed');
          inserted++;
        }
        return {ok:true,code:'AGENT_DAILY_REPORT_BATCH_IMPORTED',inserted,unchanged,live_import_authorized:false};
      });
    }catch(error){return fail(importCodeOf(error)??'AGENT_DAILY_REPORT_IMPORT_ROLLED_BACK');}
  }});
}
