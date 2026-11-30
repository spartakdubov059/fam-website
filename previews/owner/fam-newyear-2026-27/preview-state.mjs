export const previewVariants = Object.freeze({
  minimal: Object.freeze({ className: 'variant-minimal', name: 'Тихая зима', kicker: 'Зимний сезон · 2026', headline: 'Тёплые встречи<br>в холодный сезон.', copy: 'Находите школьные события, делитесь идеями и оставайтесь на связи — в спокойном, светлом оформлении.' }),
  modern: Object.freeze({ className: 'variant-modern', name: 'Праздничный свет', kicker: 'Праздничный сезон · 2026', headline: 'Пусть декабрь<br>сияет идеями.', copy: 'Мягкие огни, тонкий снег и знакомые возможности FAM — празднично, но без лишнего шума.' }),
  original: Object.freeze({ className: 'variant-original', name: 'Северная сказка', kicker: 'Истории зимы · 2026', headline: 'Собираемся<br>под северным небом.', copy: 'Чуть больше сказки, немного хвои и тёплый свет встреч — оригинальный сезонный образ FAM.' }),
});

export function isPreviewSeasonActive(now) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return false;

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const date = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const moscowDate = `${date.year}-${date.month}-${date.day}`;
  return moscowDate >= '2026-12-01' && moscowDate < '2027-02-01';
}
