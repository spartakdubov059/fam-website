// Local, decorative layer. No network, storage or account access.
export const WINTER_END = Date.parse('2027-01-31T21:00:00.000Z');
export function winterTime(date) {
  const hour = date.getHours();
  return hour >= 5 && hour < 10 ? 'morning' : hour >= 10 && hour < 17 ? 'day'
    : hour >= 17 && hour < 21 ? 'evening' : 'night';
}
export const WINTER_TIME_CHOICES = Object.freeze({ auto: 'Авто', morning: 'Утро', day: 'День', evening: 'Вечер', night: 'Ночь' });
export function resolveWinterTime(date, choice = 'auto') {
  return choice !== 'auto' && Object.hasOwn(WINTER_TIME_CHOICES, choice) ? choice : winterTime(date);
}
export function winterActive(date) {
  return Number.isFinite(date.getTime()) && date.getTime() < WINTER_END;
}

// Match the seasonal interface's device budgets and recover gradually after
// sustained slow frames. No device information leaves the browser.
export function winterParticleBudget(width, height, weak = false) {
  const cap = weak ? (width <= 767 ? 36 : 58) : (width <= 767 ? 48 : 84);
  return Math.min(cap, Math.max(28, Math.round(width * height / 7800)));
}

export function adaptWinterLoad(state, gap, interval, timestamp) {
  const next = { ...state };
  next.debt = Math.min(8, Math.max(0, next.debt + (gap > 82 ? 2 : -1)));
  if (next.debt >= 6) next.rimOnly = true;
  if (gap > 62) next.recoveredAt = 0;
  else if (!next.recoveredAt) next.recoveredAt = timestamp;
  else if (timestamp - next.recoveredAt > 16000) { next.rimOnly = false; next.recoveredAt = 0; }
  if (gap > interval * 2.8) {
    next.slow++; next.stableSince = 0;
    if (next.slow >= 3 && next.limit > 18) {
      next.limit = Math.max(18, Math.floor(next.limit * .82)); next.slow = 0;
    }
  } else {
    next.slow = Math.max(0, next.slow - 1);
    if (!next.stableSince) next.stableSince = timestamp;
    if (timestamp - next.stableSince > 12000 && next.limit < next.base) {
      next.limit = Math.min(next.base, next.limit + 2); next.stableSince = timestamp;
    }
  }
  return next;
}

// Weather profiles follow the seasonal settings of the original interface.
const WEATHER = {
  fairytale: [['light', .22, 7, 3], ['steady', .46, 12, 6], ['soft-flurry', .66, 22, 2],
    ['heavy', .84, 18, 1], ['quiet', .08, 3, 1]],
  soviet: [['light', .2, 9, 2], ['steady', .5, 15, 6], ['wind-gust', .78, 34, 2],
    ['heavy', .9, 19, 1], ['quiet', .08, 4, 1]],
  evening: [['light', .18, 8, 3], ['steady', .42, 18, 4], ['wind-vortex', .58, 42, 2],
    ['heavy', .78, 29, 1], ['lull', .035, 2, 2]],
};
export function chooseWinterWeather(mode, previous, random = Math.random) {
  const exposure = mode === 'evening' ? 1.15 : mode === 'soviet' ? 1 : .72;
  const extra = [['calm', .31, 5 * exposure, 2], ['spindrift', .42, 36 * exposure, 1],
    ['blizzard', .96, 68 * exposure, 1]];
  if (mode !== 'soviet') extra.push(['wind-gust', .56, 44 * exposure, 1]);
  if (mode !== 'evening') extra.push(['wind-vortex', .62, 24 * exposure, 1]);
  const options = [...(WEATHER[mode] || WEATHER.fairytale), ...extra].filter(([name]) => name !== previous);
  let pick = random() * options.reduce((sum, item) => sum + item[3], 0);
  for (const [name, density, wind, weight] of options) {
    pick -= weight;
    if (pick < 0) return { name, density, wind };
  }
  const [name, density, wind] = options.at(-1);
  return { name, density, wind };
}

// Temporary scene effects blend into the existing weather and expire with the scene.
export function resolveWinterSceneEffect(name, mode, random = Math.random) {
  const allowed = ['enchanted-glow', 'shooting-star', 'snow-gust', 'vintage-shimmer',
    'vintage-lights', 'moon-cloud', 'chimney-glow', 'footprints'];
  if (!allowed.includes(name)) return null;
  if (name === 'snow-gust') return { name, wind: (random() < .5 ? -1 : 1) * (30 + 18 * random()),
    density: mode === 'evening' ? .64 : .82 };
  return { name, wind: null, density: null };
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
  let frame = 0, last = 0, timer = 0, width = 0, height = 0, flakes = [], timeChoice = 'auto';
  let weatherTimer = 0, mode = '', weather = 'steady', density = .38, targetDensity = .38;
  let wind = 0, targetWind = 0, swirl = null, scene = null;
  let load = { base: 0, limit: 0, debt: 0, rimOnly: false, recoveredAt: 0, slow: 0, stableSince: 0 };
  let frameInterval = 1000 / 30;
  const random = (a, b) => a + Math.random() * (b - a);
  function scheduleWeather(delay = random(15000, 31000)) {
    window.clearTimeout(weatherTimer);
    if (document.hidden || motion.matches || !mode) return;
    weatherTimer = window.setTimeout(() => {
      const state = chooseWinterWeather(mode, weather);
      weather = state.name; targetDensity = state.density;
      const direction = Math.random() < .5 ? -1 : 1;
      targetWind = direction * random(state.wind * .38, state.wind);
      swirl = weather === 'wind-vortex' ? { x: random(.28, .72) * width, y: random(.38, .74) * height,
        radius: Math.min(width, height) * .32, start: window.performance.now(), direction } : null;
      layer.dataset.weather = weather;
      layer.style.setProperty('--smoke-wind', `${targetWind * .56}px`);
      scheduleWeather(weather === 'blizzard' ? random(6800, 10500) : random(15000, 31000));
    }, delay);
  }
  function syncTheme() {
    const next = document.body.dataset.winterMode;
    const valid = Object.hasOwn(WEATHER, next) ? next : 'fairytale';
    if (mode === valid) return;
    mode = valid; weather = 'steady'; swirl = null; wind = 0; scene = null; delete layer.dataset.event;
    density = targetDensity = { fairytale: .38, soviet: .46, evening: .34 }[mode];
    targetWind = { fairytale: 8, soviet: 13, evening: 10 }[mode];
    layer.dataset.weather = weather;
    scheduleWeather(random(4500, 8000));
  }
  function resize() {
    const oldWidth = width, oldHeight = height;
    width = window.innerWidth; height = window.innerHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    const weak = (window.navigator?.hardwareConcurrency > 0 && window.navigator.hardwareConcurrency <= 4)
      || (window.navigator?.deviceMemory > 0 && window.navigator.deviceMemory <= 2);
    frameInterval = 1000 / (weak ? 20 : width <= 767 ? 24 : 30);
    const base = winterParticleBudget(width, height, weak);
    load = { ...load, base, limit: Math.min(load.limit || base, base) };
    for (const flake of flakes) { if (oldWidth) flake.x *= width / oldWidth; if (oldHeight) flake.y *= height / oldHeight; }
    if (flakes.length > load.limit) flakes.length = load.limit;
    while (flakes.length < load.limit) flakes.push({
      x: Math.random() * width, y: Math.random() * height, depth: Math.random(),
      phase: Math.random() * Math.PI * 2, activation: Math.random(),
    });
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
    const gap = last ? time - last : frameInterval;
    if (last && gap < frameInterval - 1) return;
    load = adaptWinterLoad(load, gap, frameInterval, time);
    document.body.toggleAttribute?.('data-rim-only', load.rimOnly);
    if (flakes.length > load.limit) flakes.length = load.limit;
    while (flakes.length < load.limit) flakes.push({
      x: Math.random() * width, y: -4, depth: Math.random(),
      phase: Math.random() * Math.PI * 2, activation: Math.random(),
    });
    const delta = last ? Math.min(gap / 1000, .1) : 0;
    last = time;
    const blend = 1 - Math.exp(-delta * .7);
    wind += ((scene?.wind ?? targetWind) - wind) * blend; density += ((scene?.density ?? targetDensity) - density) * blend;
    const turnAge = swirl ? (time - swirl.start) / 9000 : 1;
    if (turnAge >= 1) swirl = null;
    const rotation = swirl ? swirl.direction * Math.sin(Math.PI * turnAge) * delta * 3.4 : 0;
    context.clearRect(0, 0, width, height);
    for (const flake of flakes) {
      flake.phase += delta * (.5 + flake.depth);
      flake.x += delta * (wind * (.35 + flake.depth) + Math.sin(flake.phase) * 8);
      flake.y += delta * (12 + 35 * flake.depth);
      if (swirl) {
        const dx = flake.x - swirl.x, dy = flake.y - swirl.y;
        const turn = rotation * Math.max(0, 1 - (dx * dx + dy * dy) / (swirl.radius * swirl.radius));
        flake.x -= dy * turn; flake.y += dx * turn;
      }
      if (flake.y > height + 4) { flake.y = -4; flake.x = Math.random() * width; }
      if (flake.x > width + 4) flake.x = -4;
      if (flake.x < -4) flake.x = width + 4;
      const visibility = Math.max(0, Math.min(1, (density - flake.activation) * 9 + .12));
      if (!visibility) continue;
      context.globalAlpha = (.18 + .5 * flake.depth) * visibility;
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
    window.clearTimeout(weatherTimer);
    if (!document.hidden && !motion.matches && context) {
      scheduleWeather(random(4500, 8000));
      frame = window.requestAnimationFrame(draw);
    }
  }
  const observer = typeof window.MutationObserver === 'function' ? new window.MutationObserver(syncTheme) : null;
  observer?.observe(document.body, { attributes: true, attributeFilter: ['data-winter-mode'] });
  function onSceneEvent(event) {
    scene = resolveWinterSceneEffect(event.detail?.name, mode);
    if (scene) layer.dataset.event = scene.name;
    else delete layer.dataset.event;
  }
  document.addEventListener('famru:winter-world-event', onSceneEvent);
  function dispose() {
    document.body.removeAttribute?.('data-rim-only');
    document.removeEventListener('famru:winter-world-event', onSceneEvent);
    stop(); window.clearTimeout(timer); window.clearTimeout(weatherTimer); observer?.disconnect();
    window.removeEventListener('resize', resize);
    document.removeEventListener('visibilitychange', syncMotion);
    motion.removeEventListener?.('change', syncMotion);
    layer.remove(); document.body.classList.remove('ru-winter-active');
  }
  function updateTime() {
    window.clearTimeout(timer);
    const now = new Date();
    if (!winterActive(now)) { dispose(); return; }
    layer.dataset.time = resolveWinterTime(now, timeChoice);
    document.body.dataset.winterTime = layer.dataset.time;
    if (timeChoice === 'auto') timer = window.setTimeout(updateTime, 60000);
  }
  resize(); updateTime(); syncTheme(); syncMotion();
  window.addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', syncMotion);
  motion.addEventListener?.('change', syncMotion);
  dispose.setTimeChoice = choice => {
    timeChoice = Object.hasOwn(WINTER_TIME_CHOICES, choice) ? choice : 'auto';
    updateTime();
  };
  return dispose;
}
