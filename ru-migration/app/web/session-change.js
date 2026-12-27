// Only a signal is shared between same-origin tabs. No account data is stored.
const KEY = 'famru:session-ended';
const channels = new WeakMap();
const listeners = new WeakMap();

function channelFor(view) {
  if (!view || typeof view.BroadcastChannel !== 'function') return null;
  if (!channels.has(view)) {
    try { channels.set(view, new view.BroadcastChannel(KEY)); } catch { return null; }
  }
  return channels.get(view);
}

export function listenForSessionEnd(view = globalThis.window) {
  if (!view?.addEventListener || listeners.has(view)) return;
  let reloading = false;
  const reload = () => {
    if (reloading) return;
    reloading = true;
    view.location?.reload?.();
  };
  const onStorage = event => { if (event.key === KEY && event.newValue) reload(); };
  view.addEventListener('storage', onStorage);
  const channel = channelFor(view);
  if (channel) channel.onmessage = event => { if (event.data === 'ended') reload(); };
  listeners.set(view, true);
}

export function announceSessionEnd(view = globalThis.window) {
  if (!view) return;
  try { channelFor(view)?.postMessage('ended'); } catch { /* storage remains available as a fallback */ }
  try {
    const marker = view.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    view.localStorage?.setItem(KEY, marker);
  } catch { /* BroadcastChannel may still be available */ }
}
