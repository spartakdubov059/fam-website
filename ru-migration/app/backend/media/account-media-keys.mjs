const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const userPattern = new RegExp(`^${UUID}$`, 'i');
const pending = new RegExp(`^pending/(${UUID})/${UUID}\\.webp$`, 'i');
const archived = new RegExp(`^legacy-event-images/(${UUID})/[a-f0-9]{20}-[a-f0-9]{64}\\.(?:jpg|png|webp|gif|avif)$`, 'i');

export function isPrivateAccountMediaKey(key, userId) {
  if (typeof key !== 'string') return false;
  const match = pending.exec(key) || archived.exec(key);
  if (!match) return false;
  return userId === undefined || (typeof userId === 'string' && userPattern.test(userId)
    && match[1].toLowerCase() === userId.toLowerCase());
}
