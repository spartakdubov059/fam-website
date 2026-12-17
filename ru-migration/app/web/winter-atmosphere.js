// Local, decorative layer. No network, storage or account access.
export const WINTER_END = Date.parse('2027-01-31T21:00:00.000Z');
export function winterTime(date) {
  const hour = date.getHours();
  return hour >= 5 && hour < 10 ? 'morning' : hour >= 10 && hour < 17 ? 'day'
    : hour >= 17 && hour < 21 ? 'evening' : 'night';
}
export function winterActive(date) {
  return Number.isFinite(date.getTime()) && date.getTime() < WINTER_END;
}

export function mountWinterAtmosphere({ document = globalThis.document, window = globalThis.window } = {}) {
  if (!document?.body || !window?.matchMedia || !winterActive(new Date())) return () => {};
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const layer = document.createElement('div');
  layer.className = 'ru-winter-atmosphere';
  layer.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  canvas.className = 'ru-winter-snow';
  layer.append(canvas);
  document.body.prepend(layer);
  document.body.classList.add('ru-winter-active');
  const context = canvas.getContext('2d');
  let frame = 0, last = 0, timer = 0, width = 0, height = 0, flakes = [];
  function resize() {
    width = window.innerWidth; height = window.innerHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    const count = Math.min(112, Math.max(24, Math.round(width * height / 11000)));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * width, y: Math.random() * height, depth: Math.random(),
      phase: Math.random() * Math.PI * 2,
    }));
  }
  function stop() {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0; last = 0;
    context?.clearRect(0, 0, width, height);
  }
  function draw(time) {
    frame = 0;
    if (document.hidden || motion.matches || !context || !layer.isConnected) return;
    frame = window.requestAnimationFrame(draw);
    if (last && time - last < 1000 / 24) return;
    const delta = last ? Math.min((time - last) / 1000, .1) : 0;
    last = time;
    context.clearRect(0, 0, width, height);
    for (const flake of flakes) {
      flake.phase += delta * (.5 + flake.depth);
      flake.x += delta * (5 + 13 * flake.depth + Math.sin(flake.phase) * 8);
      flake.y += delta * (12 + 35 * flake.depth);
      if (flake.y > height + 4) { flake.y = -4; flake.x = Math.random() * width; }
      if (flake.x > width + 4) flake.x = -4;
      context.globalAlpha = .18 + .5 * flake.depth;
      context.fillStyle = '#f4faff';
      context.beginPath();
      const radius = .6 + 1.7 * flake.depth;
      context.ellipse(flake.x, flake.y, radius, radius * (.72 + .28 * flake.depth), 0, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  }
  function syncMotion() {
    stop();
    if (!document.hidden && !motion.matches && context) frame = window.requestAnimationFrame(draw);
  }
  function dispose() {
    stop(); window.clearTimeout(timer);
    window.removeEventListener('resize', resize);
    document.removeEventListener('visibilitychange', syncMotion);
    motion.removeEventListener?.('change', syncMotion);
    layer.remove(); document.body.classList.remove('ru-winter-active');
  }
  function updateTime() {
    const now = new Date();
    if (!winterActive(now)) { dispose(); return; }
    layer.dataset.time = winterTime(now);
    document.body.dataset.winterTime = layer.dataset.time;
    timer = window.setTimeout(updateTime, 60000);
  }
  resize(); updateTime(); syncMotion();
  window.addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', syncMotion);
  motion.addEventListener?.('change', syncMotion);
  return dispose;
}
