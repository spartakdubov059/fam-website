// Preserve source favorite identity and timestamp while validating both links.
// Cross-school favorites are valid; source reads and target writes are external.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TIMESTAMP=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));

function validTimestamp(value){
  if(typeof value!=='string')return false;
  const match=TIMESTAMP.exec(value);
  if(!match)return false;
  const midnight=new Date(`${match[1]}T00:00:00.000Z`),millis=Date.parse(value);
  return Number.isFinite(millis)&&Number.isFinite(midnight.getTime())&&midnight.toISOString().slice(0,10)===match[1];
}

export function mapLegacyFavorites(sourceRows,{profiles,listings}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles)||!Array.isArray(listings))return fail('INVALID_FAVORITE_INPUT');
  const users=new Set(),listingIds=new Set();
  for(const row of profiles){
    if(!exact(row,['user_id'])||typeof row.user_id!=='string'||!UUID.test(row.user_id)||users.has(row.user_id))return fail('INVALID_FAVORITE_PROFILES');
    users.add(row.user_id);
  }
  for(const row of listings){
    if(!exact(row,['listing_id'])||typeof row.listing_id!=='string'||!UUID.test(row.listing_id)||listingIds.has(row.listing_id))return fail('INVALID_FAVORITE_LISTINGS');
    listingIds.add(row.listing_id);
  }
  const sourceIds=new Set(),pairs=new Set(),rows=[];
  for(let index=0;index<sourceRows.length;index++){
    const source=sourceRows[index];
    if(!exact(source,['id','user_id','listing_id','created_at'])
      ||typeof source.id!=='string'||!UUID.test(source.id)
      ||typeof source.user_id!=='string'||!UUID.test(source.user_id)
      ||typeof source.listing_id!=='string'||!UUID.test(source.listing_id)
      ||(source.created_at!==null&&!validTimestamp(source.created_at)))return {...fail('INVALID_FAVORITE_ROW'),row_index:index};
    if(!users.has(source.user_id)||!listingIds.has(source.listing_id))return {...fail('FAVORITE_LINK_MISMATCH'),row_index:index};
    if(sourceIds.has(source.id))return {...fail('DUPLICATE_FAVORITE_ID'),row_index:index};
    const pair=JSON.stringify([source.user_id,source.listing_id]);
    if(pairs.has(pair))return {...fail('DUPLICATE_FAVORITE_LINK'),row_index:index};
    sourceIds.add(source.id);pairs.add(pair);
    rows.push(Object.freeze({user_id:source.user_id,listing_id:source.listing_id,legacy_source_id:source.id,created_at:source.created_at}));
  }
  rows.sort((a,b)=>a.user_id.localeCompare(b.user_id)||a.listing_id.localeCompare(b.listing_id));
  return Object.freeze({ok:true,code:'FAVORITE_MAPPING_READY',rows:Object.freeze(rows),live_import_authorized:false});
}
