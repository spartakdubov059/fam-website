import { parseMessageCursor } from './message-page-cursor.mjs';

export function parseEventReviewCursor(value) {
  if (typeof value !== 'string') return null;
  const separator = value.lastIndexOf('.');
  if (separator < 0) return null;
  const first = parseMessageCursor(value.slice(0, separator));
  const user = parseMessageCursor('0.' + value.slice(separator + 1));
  return first && user ? { micros: first.micros, eventId: first.id, userId: user.id } : null;
}

export function formatEventReviewCursor(micros, eventId, userId) {
  const value = [micros, eventId, userId].join('.');
  if (!parseEventReviewCursor(value)) throw new TypeError('invalid event review cursor');
  return value;
}
