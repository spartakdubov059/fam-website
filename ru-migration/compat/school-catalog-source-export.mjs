import { createHash } from 'node:crypto';
import { mapLegacySchoolCatalog } from './school-catalog-migration.mjs';

const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const digestRows = rows => createHash('sha256')
  .update(JSON.stringify(['fam-ru-public-school-catalog-v1', rows]))
  .digest('hex');

async function readOnce(readPage, { pageSize, maxRows }) {
  const rows = [];
  const ids = new Set();
  let afterId = null;
  for (;;) {
    try {
      const result = await readPage({after:afterId,limit:pageSize});
      if (!result || result.error || !Array.isArray(result.data)) return fail('SCHOOL_CATALOG_SOURCE_READ_FAILED');
      if (result.data.length > pageSize || rows.length + result.data.length > maxRows) {
        return fail('SCHOOL_CATALOG_SOURCE_TOO_LARGE');
      }
      if (!result.data.length) break;
      for (const row of result.data) {
        if (!row || typeof row.id !== 'string' || ids.has(row.id)) {
          return fail('SCHOOL_CATALOG_SOURCE_PAGINATION_INVALID');
        }
        ids.add(row.id);
        rows.push(row);
      }
      afterId = result.data.at(-1).id;
      if (result.data.length < pageSize) break;
    } catch {
      return fail('SCHOOL_CATALOG_SOURCE_READ_FAILED');
    }
  }
  const mapped = mapLegacySchoolCatalog(rows);
  if (!mapped.ok) return fail(mapped.code);
  if (!mapped.rows.length) return fail('EMPTY_SCHOOL_CATALOG_SOURCE');
  return { ok: true, rows: mapped.rows, digest: digestRows(mapped.rows) };
}

// Reads only the reviewed public, three-column school catalogue. Two bounded
// keyset passes must agree before the snapshot is offered to the YDB writer.
// This does not read user rows or authorize a live import.
export async function exportPublicSchoolCatalog({ client, readPage, pageSize = 250, maxRows = 10000 } = {}) {
  if ((typeof client?.from !== 'function' && typeof readPage!=='function') || !Number.isSafeInteger(pageSize) || pageSize < 100 || pageSize > 500
      || !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10000) {
    return fail('INVALID_SCHOOL_CATALOG_EXPORT_CONFIG');
  }
  const page=readPage??(async({after,limit})=>{
    let query=client.from('schools').select('id,name,city').order('id',{ascending:true}).limit(limit);
    if(after!==null)query=query.gt('id',after);
    return await query;
  });
  const first = await readOnce(page, { pageSize, maxRows });
  if (!first.ok) return first;
  const second = await readOnce(page, { pageSize, maxRows });
  if (!second.ok) return second;
  if (first.digest !== second.digest || first.rows.length !== second.rows.length) {
    return fail('SCHOOL_CATALOG_CHANGED_DURING_EXPORT');
  }
  const mapping = Object.freeze({
    ok: true,
    code: 'SCHOOL_CATALOG_MAPPING_READY',
    rows: second.rows,
    live_import_authorized: false,
  });
  return Object.freeze({
    ok: true,
    code: 'SCHOOL_CATALOG_SOURCE_EXPORTED',
    source_table: 'public.schools',
    row_count: second.rows.length,
    source_digest: second.digest,
    mapping,
    live_import_authorized: false,
  });
}

// PostgreSQL adapter for the same reviewed public catalogue. All pages and both
// passes use one read-only snapshot, including when the pool is coordinated.
export async function exportLegacySchoolCatalog({pool,pageSize=250,maxRows=10000}={}) {
  if(typeof pool?.connect!=='function')return fail('INVALID_SCHOOL_CATALOG_EXPORT_CONFIG');
  let client,active=false;
  try {
    client=await pool.connect();
    if(typeof client?.query!=='function'||typeof client?.release!=='function')
      return fail('SCHOOL_CATALOG_SOURCE_READ_FAILED');
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');active=true;
    // Fail if row-level security would silently filter the source.
    await client.query('SET LOCAL row_security = off');
    const result=await exportPublicSchoolCatalog({pageSize,maxRows,readPage:async({after,limit})=>{
      const page=await client.query(
        'SELECT id,name,city FROM public.schools WHERE ($1::text IS NULL OR id > $1) ORDER BY id LIMIT $2',
        [after,limit]);
      return {data:page.rows,error:null};
    }});
    await client.query('COMMIT');active=false;
    return result;
  }catch{return fail('SCHOOL_CATALOG_SOURCE_READ_FAILED');}
  finally {
    if(active)try{await client.query('ROLLBACK');}catch{}
    if(typeof client?.release==='function')client.release();
  }
}
