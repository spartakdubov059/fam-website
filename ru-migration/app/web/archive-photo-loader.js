// Signed archive URLs expire quickly. Request them when a photo becomes visible.
export function archivePhotoUrl(data, expectedId) {
  if (!data?.ok || data.expires_in_seconds !== 60 || typeof data.url !== 'string') return null;
  if (typeof expectedId === 'string' && /^[a-f0-9]{20}-[a-f0-9]{64}\.(?:jpg|png|webp|gif|avif)$/i.test(expectedId)
      && data.url === '/api/v1/me/archived-event-images/' + expectedId + '?content=1') return data.url;
  try {
    const url = new URL(data.url);
    return url.protocol === 'https:' && url.hostname === 'storage.yandexcloud.net'
      && !url.port && !url.username && !url.password && !url.hash ? url.href : null;
  } catch { return null; }
}

export function mountArchivePhotos({ items, gallery, document, fetchImpl, Observer = globalThis.IntersectionObserver,
  onError = () => {} }) {
  const controller = new AbortController();
  const states = new Map(), queue = [];
  let active = 0, disposed = false;
  const observer = typeof Observer === 'function' ? new Observer(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      observer.unobserve(entry.target);
      enqueue(entry.target);
    }
  }, { rootMargin: '200px' }) : null;

  function pump() {
    while (!disposed && active < 4 && queue.length) {
      const image = queue.shift(), state = states.get(image);
      if (!state) continue;
      active++;
      void load(image, state).finally(() => { active--; pump(); });
    }
  }
  function enqueue(image) {
    const state = states.get(image);
    if (!state || disposed || state.queued) return;
    state.queued = true;
    queue.push(image); pump();
  }
  async function load(image, state) {
    try {
      const response = await fetchImpl('/api/v1/me/archived-event-images/' + state.id, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      const url = response.ok ? archivePhotoUrl(await response.json(), state.id) : null;
      if (disposed) return;
      if (!url) throw Error('archive_photo_unavailable');
      image.src = url;
    } catch {
      if (!disposed) onError();
    } finally { state.queued = false; }
  }
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !/^[a-f0-9]{20}-[a-f0-9]{64}\.(?:jpg|png|webp|gif|avif)$/i.test(item.id)) continue;
    const image = document.createElement('img');
    image.className = 'ru-archive-photo';
    image.alt = 'Архивная фотография мероприятия';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    const state = { id: item.id, queued: false, retried: false };
    states.set(image, state);
    image.addEventListener('error', () => {
      if (disposed) return;
      if (state.retried) { onError(); return; }
      state.retried = true; enqueue(image);
    });
    gallery.append(image);
    if (observer) observer.observe(image); else enqueue(image);
  }
  return () => {
    disposed = true; controller.abort(); observer?.disconnect();
    queue.length = 0; states.clear();
  };
}
