const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const exact = (row, fields) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === fields.length && fields.every(field => Object.hasOwn(row, field));
const validText = (value, max) => typeof value === 'string' && value.trim() === value
  && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const importCodeOf = error => {
  const seen = new Set(); let current = error;
  for (let depth = 0; depth < 8 && current && !seen.has(current); depth++, current = current.cause) {
    seen.add(current); if (typeof current.importCode === 'string') return current.importCode;
  }
  return null;
};

function prepare(mapped) {
  if (!exact(mapped, ['ok', 'code', 'rows', 'live_import_authorized']) || mapped.ok !== true
      || mapped.code !== 'SCHOOL_CATALOG_MAPPING_READY' || mapped.live_import_authorized !== false
      || !Array.isArray(mapped.rows) || mapped.rows.length > 10000) return fail('INVALID_SCHOOL_CATALOG_IMPORT_PLAN');
  const ids = new Set();
  for (const row of mapped.rows) {
    if (!exact(row, ['id', 'name', 'city']) || !validText(row.id, 128) || !validText(row.name, 240)
        || !(row.city === null || validText(row.city, 160))) return fail('INVALID_SCHOOL_CATALOG_IMPORT_ROW');
    if (ids.has(row.id)) return fail('DUPLICATE_SCHOOL_CATALOG_IMPORT_ROW');
    ids.add(row.id);
  }
  return { ok: true, rows: [...mapped.rows].sort((a, b) => a.id.localeCompare(b.id)) };
}

// Inserts a reviewed catalogue snapshot atomically. Existing rows must match
// exactly; changes require a fresh reviewed snapshot and explicit reconciliation.
export function createSchoolCatalogYdbImporter(sql) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function') throw new TypeError('transactional query client required');
  const rows = result => {
    if (!Array.isArray(result) || !Array.isArray(result[0])) throw new Error('invalid query result');
    return result[0];
  };
  return Object.freeze({ async importBatch(mapped) {
    const plan = prepare(mapped);
    if (!plan.ok) return plan;
    if (!plan.rows.length) return fail('EMPTY_SCHOOL_CATALOG_IMPORT');
    const abort = code => { const error = new Error(code); error.importCode = code; throw error; };
    try {
      return await sql.begin(async tx => {
        let inserted = 0, unchanged = 0;
        for (const row of plan.rows) {
          const existing = rows(await tx`SELECT name, city FROM fam_schools WHERE id = ${row.id} LIMIT 2;`);
          if (existing.length > 1) abort('SCHOOL_CATALOG_TARGET_DUPLICATE');
          if (existing.length === 1) {
            if (existing[0].name !== row.name || existing[0].city !== row.city) abort('SCHOOL_CATALOG_TARGET_CONFLICT');
            unchanged++; continue;
          }
          await tx`INSERT INTO fam_schools (id, name, city)
            VALUES (${row.id}, ${row.name}, IF(${row.city === null}, CAST(NULL AS Utf8?), CAST(${row.city ?? ''} AS Utf8?)));`;
          const confirmed = rows(await tx`SELECT name, city FROM fam_schools WHERE id = ${row.id} LIMIT 2;`);
          if (confirmed.length !== 1 || confirmed[0].name !== row.name || confirmed[0].city !== row.city) {
            abort('SCHOOL_CATALOG_POSTCONDITION_FAILED');
          }
          inserted++;
        }
        const complete = rows(await tx`SELECT id, name, city FROM fam_schools ORDER BY id LIMIT 10001;`);
        if (complete.length > 10000 || complete.length !== plan.rows.length) abort('SCHOOL_CATALOG_TARGET_SET_MISMATCH');
        const expected = new Map(plan.rows.map(row => [row.id, row]));
        for (const row of complete) {
          const planned = expected.get(row.id);
          if (!planned || planned.name !== row.name || planned.city !== row.city) abort('SCHOOL_CATALOG_TARGET_SET_MISMATCH');
          expected.delete(row.id);
        }
        if (expected.size) abort('SCHOOL_CATALOG_TARGET_SET_MISMATCH');
        // A legacy school is never eligible for a new first-admin grant.
        // Seal in the same transaction as the catalog, including exact retries.
        for (const row of plan.rows) {
          const bootstrap = rows(await tx`SELECT school_id FROM fam_initial_school_admin_bootstrap WHERE school_id = ${row.id} LIMIT 2;`);
          if (bootstrap.length) abort('SCHOOL_CATALOG_BOOTSTRAP_CONFLICT');
          const seals = rows(await tx`SELECT school_id FROM fam_school_bootstrap_seals WHERE school_id = ${row.id} LIMIT 2;`);
          if (seals.length > 1) abort('SCHOOL_CATALOG_SEAL_CONFLICT');
          if (!seals.length) {
            await tx`INSERT INTO fam_school_bootstrap_seals (school_id, sealed_at) VALUES (${row.id}, CurrentUtcTimestamp());`;
          }
          const confirmed = rows(await tx`SELECT school_id FROM fam_school_bootstrap_seals WHERE school_id = ${row.id} LIMIT 2;`);
          if (confirmed.length !== 1 || confirmed[0].school_id !== row.id) abort('SCHOOL_CATALOG_SEAL_CONFLICT');
        }
        return { ok: true, code: 'SCHOOL_CATALOG_BATCH_IMPORTED', inserted, unchanged, live_import_authorized: false };
      });
    } catch (error) { return fail(importCodeOf(error) ?? 'SCHOOL_CATALOG_IMPORT_ROLLED_BACK'); }
  } });
}
