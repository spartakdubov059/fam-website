// Explicit field disposition for the catalogued public.profiles source shape.
// This is an audit contract only; it does not read or transfer source records.
export const SOURCE_PROFILE_FIELD_DISPOSITION = Object.freeze({
  id: 'preserve_as_user_id',
  email: 'not_migrated_destination_and_reverification_rule_unresolved',
  avatar_url: 'preserve_only_after_private_media_reconciliation',
  created_at: 'unmapped_target_retention_decision_required',
  city: 'preserve',
  school_id: 'preserve_after_school_mapping_review',
  role: 'preserve_after_authority_review',
  first_name: 'preserve',
  last_name: 'preserve',
  class_name: 'preserve',
  pending_avatar_request_id: 'discard_old_request_and_restart_review',
  person_type: 'preserve_after_staff_provenance_review',
  staff_position: 'preserve_after_staff_provenance_review',
  staff_verification_status: 'preserve_as_review_state_not_authority',
});

export const SOURCE_PROFILE_AUTH_DISPOSITION = Object.freeze({
  active: 'requires_separate_auth_users_status_source',
});

export function validateSourceProfileFieldDisposition(fields) {
  if (!Array.isArray(fields) || fields.length === 0 || fields.some(field => typeof field !== 'string')
      || new Set(fields).size !== fields.length) return { ok: false, code: 'INVALID_SOURCE_PROFILE_FIELDS' };
  const expected = Object.keys(SOURCE_PROFILE_FIELD_DISPOSITION).sort();
  const actual = [...fields].sort();
  if (actual.some(field => !Object.hasOwn(SOURCE_PROFILE_FIELD_DISPOSITION, field))) {
    return { ok: false, code: 'UNCLASSIFIED_SOURCE_PROFILE_FIELD' };
  }
  if (actual.length !== expected.length || actual.some((field, index) => field !== expected[index])) {
    return { ok: false, code: 'SOURCE_PROFILE_FIELD_INVENTORY_MISMATCH' };
  }
  return { ok: true, code: 'SOURCE_PROFILE_FIELDS_CLASSIFIED', count: actual.length };
}
