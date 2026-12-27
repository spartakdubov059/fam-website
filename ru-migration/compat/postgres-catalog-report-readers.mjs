// Narrow read-only PostgreSQL adapters for the existing catalog/report exporters.
// Supply a coordinated scoped pool to share the migration snapshot.
function requirePool(pool){if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');}
async function readPage(pool,statement,params){
  let client,begun=false;
  try{
    client=await pool.connect();
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
    const result=await client.query(statement,params);
    if(!Array.isArray(result?.rows))throw Error('invalid source page');
    await client.query('COMMIT');begun=false;
    return result.rows;
  }finally{
    if(begun)try{await client.query('ROLLBACK');}catch{}
    client?.release();
  }
}
const validLimit=n=>Number.isSafeInteger(n)&&n>=1&&n<=500;
const validKey=s=>typeof s==='string'&&s.length>0&&s.length<=128&&!/[\x00-\x1f\x7f]/u.test(s);

export function createPostgresSchoolCatalogPageReader(pool){
  requirePool(pool);
  return async({after=null,limit=250}={})=>{
    if((after!==null&&!validKey(after))||!validLimit(limit))throw new TypeError('invalid school page');
    const data=await readPage(pool,`SELECT id,name,city FROM public.schools
      WHERE ($1::text IS NULL OR id > $1::text) ORDER BY id ASC LIMIT $2`,[after,limit]);
    return {data,error:null};
  };
}

export function createPostgresSchoolAgentReportReader(pool){
  requirePool(pool);
  return Object.freeze({async readSchoolAgentReportPage({columns,after=null,limit=250}={}){
    const fields=['school_id','report_date','generated_at','metrics'];
    if(!Array.isArray(columns)||columns.length!==fields.length||!fields.every((v,i)=>columns[i]===v)
      ||!validLimit(limit)||(after!==null&&(!validKey(after?.school_id)||typeof after?.report_date!=='string'
        ||!/^\d{4}-\d{2}-\d{2}$/.test(after.report_date))))throw new TypeError('invalid report page');
    const rows=await readPage(pool,`SELECT school_id,report_date::text AS report_date,
      to_char(generated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at,metrics
      FROM private.fam_agent_school_daily_reports
      WHERE ($1::text IS NULL OR (school_id,report_date) > ($1::text,$2::date))
      ORDER BY school_id ASC,report_date ASC LIMIT $3`,[after?.school_id??null,after?.report_date??null,limit]);
    return {ok:true,rows};
  }});
}
