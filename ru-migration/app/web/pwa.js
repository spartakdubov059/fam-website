// Installation is optional. Private API responses are never stored offline.
if (globalThis.isSecureContext && 'serviceWorker' in navigator) {
  // Modules run after HTML parsing. Register immediately so fast navigation
  // cannot miss the load event and leave offline support unregistered.
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
    // The online application remains available if registration fails.
  });
}
