// These two entries are a reviewed bootstrap label fixture only. The public
// directory is loaded from fam_schools; this list must never validate signups.
export const SCHOOL_CATALOG = Object.freeze([
  Object.freeze({ id: 'lyceum_3', name: 'Лицей № 3' }),
  Object.freeze({ id: 'gymnasium_4', name: 'Гимназия № 4' }),
]);

const CLASS_NAME = /^(?:[5-9]|1[01])[АБВГК]$/u;

export function isSchoolClassName(value) {
  return typeof value === 'string' && CLASS_NAME.test(value);
}

// Operator-approved initial provisioning is separate from the public directory.
// Imported schools remain sealed even when listed here.
export function isSchoolCatalogId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
    && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
}

export function parseInitialAdminSchoolIds(value) {
  const ids = value === undefined ? SCHOOL_CATALOG.map(school => school.id) : JSON.parse(value);
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000
      || ids.some(id => !isSchoolCatalogId(id)) || new Set(ids).size !== ids.length) {
    throw new TypeError('invalid initial administrator school allowlist');
  }
  return Object.freeze([...ids]);
}
