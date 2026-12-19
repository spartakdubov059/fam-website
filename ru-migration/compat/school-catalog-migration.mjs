const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const exact = (row, fields) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === fields.length && fields.every(field => Object.hasOwn(row, field));
const validText = (value, max) => typeof value === 'string' && value.trim() === value
  && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);

// Maps only the reviewed public.schools catalogue shape. It does not read the
// source database or authorize an import of real rows.
export function mapLegacySchoolCatalog(sourceRows) {
  if (!Array.isArray(sourceRows) || sourceRows.length > 10000) return fail('INVALID_SCHOOL_CATALOG_ROWS');
  const seen = new Set();
  const rows = [];
  for (const row of sourceRows) {
    if (!exact(row, ['id', 'name', 'city']) || !validText(row.id, 128)
        || !validText(row.name, 240) || !(row.city === null || validText(row.city, 160))) {
      return fail('INVALID_SCHOOL_CATALOG_ROW');
    }
    if (seen.has(row.id)) return fail('DUPLICATE_SCHOOL_CATALOG_ID');
    seen.add(row.id);
    rows.push(Object.freeze({ id: row.id, name: row.name, city: row.city }));
  }
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return Object.freeze({ ok: true, code: 'SCHOOL_CATALOG_MAPPING_READY', rows: Object.freeze(rows), live_import_authorized: false });
}
