import { createHash } from 'node:crypto';

// A change detector, never an authentication token.
export function profileIdentityRevision(profile) {
  const values = ['profile-identity-v2', profile?.id ?? profile?.user_id ?? null,
    profile?.first_name ?? null, profile?.last_name ?? null, profile?.class_name ?? null,
    profile?.person_type ?? 'student', profile?.staff_position ?? null,
    profile?.staff_verification_status ?? 'not_required'];
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
