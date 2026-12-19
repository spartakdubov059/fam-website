// Installation is optional. Private API responses are never stored offline.
if (globalThis.isSecureContext && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
      // The online application remains available if registration fails.
    });
  }, { once: true });
}
