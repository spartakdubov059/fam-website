// Copying into private pending storage grants no role and publishes no image.
// Accounts outside the supported linking paths require a separate disposition.
export function canTransferLegacyAvatar(profile, auth) {
  if (!profile || !auth || auth.deletedAt !== null || auth.isAnonymous !== false
      || !Number.isSafeInteger(auth.checkedAt) || auth.checkedAt < 0
      || (auth.bannedUntil !== null && (typeof auth.bannedUntil !== 'string'
        || !Number.isFinite(Date.parse(auth.bannedUntil)) || Date.parse(auth.bannedUntil) > auth.checkedAt * 1000))) return false;
  const ordinary = profile.person_type === 'student' && profile.staff_verification_status === 'not_required'
    && (profile.staff_position === null || profile.staff_position === '')
    && ['student','council_member','school_admin'].includes(profile.role);
  const staff = profile.person_type === 'school_staff' && profile.staff_verification_status === 'approved'
    && typeof profile.staff_position === 'string' && profile.staff_position.trim().length > 0
    && ['student','school_admin'].includes(profile.role);
  return ordinary || staff;
}
