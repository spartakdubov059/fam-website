const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Preserve the database's microsecond timestamp and use the ID to break ties.
// The cursor only narrows the authenticated, school-scoped query.
export function parseMessageCursor(value) {
  if (typeof value !== 'string') return null;
  const separator = value.indexOf('.');
  if (separator < 1) return null;
  const micros = value.slice(0, separator), id = value.slice(separator + 1);
  if (!/^(0|[1-9][0-9]{0,18})$/.test(micros) || !UUID.test(id)
      || BigInt(micros) > 9223372036854775807n) return null;
  return { micros, id };
}

export function formatMessageCursor(micros, id) {
  const value = typeof micros === 'string' && typeof id === 'string' ? micros + '.' + id : '';
  if (!parseMessageCursor(value)) throw new TypeError('invalid message cursor row');
  return value;
}
