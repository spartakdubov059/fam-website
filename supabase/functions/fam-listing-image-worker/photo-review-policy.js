/** Photo review applies to every role, including school administrators. */
export function canSkipTrustedSchoolPhotoReview(_profile, _taskOrImage) {
  return false;
}
