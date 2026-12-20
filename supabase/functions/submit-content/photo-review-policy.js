/** Photo review applies to every role, including school administrators. */
export function canSkipListingImageReview(_profile, _taskOrImage) {
  return false;
}
