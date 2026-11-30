export const previewVariants = Object.freeze({
  minimal: Object.freeze({ className: 'variant-minimal', name: 'Тихая зима', kicker: 'Зимний сезон · 2026', headline: 'Тёплые встречи<br>в холодный сезон.', copy: 'Находите школьные события, делитесь идеями и оставайтесь на связи — в спокойном, светлом оформлении.' }),
  modern: Object.freeze({ className: 'variant-modern', name: 'Праздничный свет', kicker: 'Праздничный сезон · 2026', headline: 'Пусть декабрь<br>сияет идеями.', copy: 'Мягкие огни, тонкий снег и знакомые возможности FAM — празднично, но без лишнего шума.' }),
  original: Object.freeze({ className: 'variant-original', name: 'Северная сказка', kicker: 'Истории зимы · 2026', headline: 'Собираемся<br>под северным небом.', copy: 'Чуть больше сказки, немного хвои и тёплый свет встреч — оригинальный сезонный образ FAM.' }),
});

export function isPreviewSeasonActive(now) {
  const localDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return localDate >= new Date(2026, 11, 1) && localDate < new Date(2027, 1, 1);
}
