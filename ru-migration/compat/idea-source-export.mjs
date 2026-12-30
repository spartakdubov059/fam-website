import { createHash } from 'node:crypto';
import { mapLegacyIdeas } from './idea-migration.mjs';
import { mapLegacyIdeaImages } from './idea-image-migration.mjs';

const FIELDS = Object.freeze(['id','user_id','school_id','text','ai_status','ai_summary','ai_reason',
  'admin_status','created_at','image_paths']);
const fail = code => Object.freeze({ ok:false, code, live_import_authorized:false });
const digest = (label, rows) => createHash('sha256').update(JSON.stringify([label, rows])).digest('hex');
const SOURCE_SQL = `SELECT id,user_id,school_id,text,ai_status,ai_summary,ai_reason,admin_status,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,image_paths
  FROM public.ideas WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const exact = (row, fields) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === fields.length && fields.every(field => Object.hasOwn(row, field));
const sourceError = code => Object.assign(new Error(code), { sourceCode:code });
const validSnapshot = snapshot => exact(snapshot,['ok','ideas','ideasDigest','snapshotDigest'])
  && snapshot.ok === true && Array.isArray(snapshot.ideas)
  && [snapshot.ideasDigest,snapshot.snapshotDigest].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  && snapshot.ideasDigest===digest('fam-ru-public-ideas-v1',snapshot.ideas)
  && snapshot.snapshotDigest===digest('fam-ru-ideas-snapshot-v1',snapshot.ideas);

async function readPages(query,{pageSize,maxRows}) {
  const ideas=[];
  let after=null;
  for (;;) {
    let result;
    try { result=await query(SOURCE_SQL,[after,pageSize]); }
    catch { throw sourceError('IDEA_SOURCE_READ_FAILED'); }
    if (!result || !Array.isArray(result.rows) || result.rows.length>pageSize)
      throw sourceError('IDEA_SOURCE_PAGE_INVALID');
    if (ideas.length+result.rows.length>maxRows) throw sourceError('IDEA_SOURCE_TOO_LARGE');
    if (!result.rows.length) break;
    for (const row of result.rows) {
      if (!exact(row,FIELDS) || typeof row.id!=='string' || (after!==null && row.id<=after)
          || (ideas.length && row.id<=ideas.at(-1).id)) throw sourceError('IDEA_SOURCE_PAGINATION_INVALID');
      ideas.push(row);
    }
    after=ideas.at(-1).id;
    if (result.rows.length<pageSize) break;
  }
  return ideas;
}

// Reads only an explicitly projected, bounded public.ideas snapshot. The caller
// supplies a PostgreSQL pool configured with read-only credentials.
export function createPostgresIdeaSnapshotReader(pool) {
  if (typeof pool?.connect!=='function') throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}) {
    if (!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000) return fail('INVALID_IDEA_EXPORT_CONFIG');
    let client, inTransaction=false;
    try {
      client=await pool.connect();
      if (typeof client?.query!=='function'||typeof client?.release!=='function') return fail('IDEA_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      inTransaction=true;
      const ideas=await readPages(client.query.bind(client),{pageSize,maxRows});
      await client.query('COMMIT');
      inTransaction=false;
      return Object.freeze({ok:true,ideas:Object.freeze(ideas),
        ideasDigest:digest('fam-ru-public-ideas-v1',ideas),
        snapshotDigest:digest('fam-ru-ideas-snapshot-v1',ideas)});
    } catch (error) {
      if (inTransaction) try { await client.query('ROLLBACK'); } catch { /* release still runs */ }
      return fail(error?.sourceCode??'IDEA_SOURCE_READ_FAILED');
    } finally { try { client?.release?.(); } catch { /* connection owner handles discard */ } }
  }});
}

// Produces content and fresh-review media plans from two identical bounded
// snapshots. It never writes YDB or enables a live import.
export async function exportLegacyIdeas({snapshotReader,profiles,pageSize=100,maxRows=10000,
  readSourceObject,mediaStore,maxMediaBytes}={}) {
  if (typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(profiles)
      ||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000) return fail('INVALID_IDEA_EXPORT_CONFIG');
  let first,second;
  try {
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if (!first?.ok) return fail(first?.code??'IDEA_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if (!second?.ok) return fail(second?.code??'IDEA_SOURCE_READ_FAILED');
  } catch { return fail('IDEA_SOURCE_READ_FAILED'); }
  if (!validSnapshot(first)||!validSnapshot(second)) return fail('INVALID_IDEA_SOURCE_SNAPSHOT');
  if (first.snapshotDigest!==second.snapshotDigest||first.ideas.length!==second.ideas.length)
    return fail('IDEA_SOURCE_CHANGED_DURING_EXPORT');
  const content=mapLegacyIdeas(second.ideas,{profiles});
  if (!content.ok) return Object.freeze({...content,live_import_authorized:false});
  const hasImages=second.ideas.some(idea=>idea.image_paths.length>0);
  if (hasImages&&(typeof readSourceObject!=='function'||typeof mediaStore?.put!=='function'
      ||typeof mediaStore?.get!=='function'))
    return fail('IDEA_MEDIA_RECONCILIATION_REQUIRED');
  const sourceForImages=second.ideas.map(idea=>({id:idea.id,user_id:idea.user_id,school_id:idea.school_id,
    created_at:idea.created_at,image_paths:idea.image_paths,...(idea.image_paths.length
      ?{ai_status:idea.ai_status==='rejected'?'rejected':'pending'}:{})}));
  const media=hasImages
    ? await mapLegacyIdeaImages(sourceForImages,{profiles,readSourceObject,mediaStore,maxTotalBytes:maxMediaBytes})
    : Object.freeze({ok:true,code:'IDEA_IMAGE_MAPPING_READY',idea_images:Object.freeze([]),
      pending_media:Object.freeze([]),idea_review_states:Object.freeze([]),image_integrity:Object.freeze([]),
      live_import_authorized:false});
  if (!media.ok) return Object.freeze({...media,live_import_authorized:false});
  // Queue reconciliation must use the same source snapshot as the copied media.
  const queueReferences=second.ideas.map(({id,user_id,school_id,image_paths})=>({
    id,user_id,school_id,image_paths:[...image_paths]}));
  return Object.freeze({ok:true,code:'IDEA_SOURCE_EXPORTED',source_table:'public.ideas',row_count:second.ideas.length,
    source_digest:second.ideasDigest,snapshot_digest:second.snapshotDigest,content,media,
    queue_references:Object.freeze(queueReferences),live_import_authorized:false});
}
