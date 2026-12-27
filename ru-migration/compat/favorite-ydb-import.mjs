const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const importCodeOf=error=>{
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};

function timestampParameter(value){
  if(value===null)return null;
  const match=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match||!Number.isFinite(Date.parse(value)))throw new TypeError('invalid favorite timestamp');
  const date=new Date(`${match[1]}T00:00:00.000Z`);
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==match[1])throw new TypeError('invalid favorite date');
  const fraction=(match[2]??'').padEnd(6,'0');
  const subMillisecond=Number(fraction.slice(3));
  const epochMilliseconds=Date.parse(value);
  if(epochMilliseconds<0||epochMilliseconds>=Date.UTC(2106,0,1))throw new TypeError('favorite timestamp outside YDB range');
  const iso=new Date(epochMilliseconds).toISOString();
  return `${iso.slice(0,23)}${String(subMillisecond).padStart(3,'0')}Z`;
}

function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','live_import_authorized'])||mapped.ok!==true
      ||mapped.code!=='FAVORITE_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.rows)||mapped.rows.length>10000)
    return fail('INVALID_FAVORITE_IMPORT_PLAN');
  const pairs=new Set(),sourceIds=new Set(),rows=[];
  for(const row of mapped.rows){
    if(!exact(row,['user_id','listing_id','legacy_source_id','created_at'])
        ||typeof row.user_id!=='string'||!UUID.test(row.user_id)
        ||typeof row.listing_id!=='string'||!UUID.test(row.listing_id)
        ||typeof row.legacy_source_id!=='string'||!UUID.test(row.legacy_source_id)
        ||(row.created_at!==null&&typeof row.created_at!=='string'))return fail('INVALID_FAVORITE_IMPORT_ROW');
    try{timestampParameter(row.created_at);}catch{return fail('INVALID_FAVORITE_IMPORT_ROW');}
    const pair=JSON.stringify([row.user_id,row.listing_id]);
    if(pairs.has(pair)||sourceIds.has(row.legacy_source_id))return fail('DUPLICATE_FAVORITE_IMPORT_ROW');
    pairs.add(pair);sourceIds.add(row.legacy_source_id);rows.push(Object.freeze({...row}));
  }
  rows.sort((a,b)=>a.user_id.localeCompare(b.user_id)||a.listing_id.localeCompare(b.listing_id));
  return {ok:true,rows};
}

// Transactional target writer for an offline mapper result. It performs no
// source reads, proves no operator/legal approval, and cannot authorize cutover.
export function createFavoriteYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid favorite query result');return result[0];};
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.rows.length)return fail('EMPTY_FAVORITE_IMPORT');
    const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
    try{
      return await sql.begin(async tx=>{
        let inserted=0,unchanged=0;
        for(const row of plan.rows){
          const users=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 2;`);
          if(users.length!==1)abort('FAVORITE_TARGET_USER_MISSING_OR_AMBIGUOUS');
          const listings=rows(await tx`SELECT id FROM fam_listings WHERE id = ${row.listing_id} LIMIT 2;`);
          if(listings.length!==1)abort('FAVORITE_TARGET_LISTING_MISSING_OR_AMBIGUOUS');
          const existing=rows(await tx`SELECT legacy_source_id FROM fam_favorites
            WHERE user_id = ${row.user_id} AND listing_id = ${row.listing_id} LIMIT 2;`);
          if(existing.length>1)abort('FAVORITE_TARGET_DUPLICATE');
          const targetTime=timestampParameter(row.created_at);
          if(existing.length===1){
            const exactRow=row.created_at===null
              ?rows(await tx`SELECT legacy_source_id = ${row.legacy_source_id} AS exact_source,
                created_at IS NULL AS exact_null_timestamp, created_at IS NULL AS exact_timestamp
                FROM fam_favorites WHERE user_id = ${row.user_id} AND listing_id = ${row.listing_id} LIMIT 2;`)
              :rows(await tx`SELECT legacy_source_id = ${row.legacy_source_id} AS exact_source,
                created_at IS NOT NULL AS exact_null_timestamp,
                created_at = CAST(${targetTime} AS Timestamp) AS exact_timestamp
                FROM fam_favorites WHERE user_id = ${row.user_id} AND listing_id = ${row.listing_id} LIMIT 2;`);
            if(exactRow.length!==1||exactRow[0].exact_source!==true
                ||exactRow[0].exact_null_timestamp!==true||exactRow[0].exact_timestamp!==true)
              abort('FAVORITE_TARGET_CONFLICT');
            unchanged++;continue;
          }
          const sourceIds=rows(await tx`SELECT user_id,listing_id FROM fam_favorites
            WHERE legacy_source_id = ${row.legacy_source_id} LIMIT 2;`);
          if(sourceIds.length)abort('FAVORITE_SOURCE_ID_CONFLICT');
          if(row.created_at===null){
            await tx`INSERT INTO fam_favorites (user_id,listing_id,legacy_source_id,created_at)
              VALUES (${row.user_id},${row.listing_id},${row.legacy_source_id},CAST(NULL AS Timestamp?));`;
          }else{
            await tx`INSERT INTO fam_favorites (user_id,listing_id,legacy_source_id,created_at)
              VALUES (${row.user_id},${row.listing_id},${row.legacy_source_id},Unwrap(CAST(${targetTime} AS Timestamp)));`;
          }
          const confirmed=row.created_at===null
            ?rows(await tx`SELECT legacy_source_id = ${row.legacy_source_id} AS exact_source,
              created_at IS NULL AS exact_null_timestamp, created_at IS NULL AS exact_timestamp
              FROM fam_favorites WHERE user_id = ${row.user_id} AND listing_id = ${row.listing_id} LIMIT 2;`)
            :rows(await tx`SELECT legacy_source_id = ${row.legacy_source_id} AS exact_source,
              created_at IS NOT NULL AS exact_null_timestamp,
              created_at = CAST(${targetTime} AS Timestamp) AS exact_timestamp
              FROM fam_favorites WHERE user_id = ${row.user_id} AND listing_id = ${row.listing_id} LIMIT 2;`);
          if(confirmed.length!==1||confirmed[0].exact_source!==true
              ||confirmed[0].exact_null_timestamp!==true||confirmed[0].exact_timestamp!==true)
            throw Error('favorite import postcondition failed');
          inserted++;
        }
        return {ok:true,code:'FAVORITE_BATCH_IMPORTED',inserted,unchanged,live_import_authorized:false};
      });
    }catch(error){return fail(importCodeOf(error)??'FAVORITE_IMPORT_ROLLED_BACK');}
  }});
}

export {timestampParameter as toYdbFavoriteTimestamp};

export { prepare as validateFavoriteImportPlan };
