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
