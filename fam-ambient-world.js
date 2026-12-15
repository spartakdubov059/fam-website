/* Independent decorative world; never intercepts input or accesses user data. */
(() => {
  'use strict';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const query = new URLSearchParams(location.search);
  const test = window.FAMPreviewSandbox === true && (query.get('fam-ambient-test') === '1' || query.get('fam-demo') === '1');
  const assets = './holiday-preview/assets/ambient/';
  const catalogue = {
    fairytale: {
      animal: { asset: 'animal.webp', motion: 'cross', group: 'traveller', time: 16000, tier: 'rare' },
      santa_sleigh: { asset: 'santa-sleigh-sprite.webp', sprite: true, motion: 'fly', group: 'traveller', time: 23000, tier: 'rare' },
      aurora: { motion: 'aurora', group: 'weather', time: 14000, tier: 'periodic' },
      shooting_star: { motion: 'shooting-star', group: 'sky', time: 7200, tier: 'periodic' },
      snow_fall: { motion: 'snow-fall', group: 'weather', time: 9000, tier: 'periodic' }
    },
    soviet: {
      tram: { asset: 'tram.webp', motion: 'cross', group: 'traveller', time: 26000, tier: 'rare' },
      car: { asset: 'car.webp', motion: 'cross', group: 'traveller', time: 16000, tier: 'rare' },
      shimmer: { motion: 'shimmer', group: 'light', time: 12000, tier: 'periodic' },
      window_lights: { motion: 'window-lights', group: 'light', time: 10000, tier: 'periodic' },
      snow_fall: { motion: 'snow-fall', group: 'weather', time: 9000, tier: 'periodic' }
    },
    evening: {
      horse_sleigh: { asset: 'horse-sleigh.webp', motion: 'cross', group: 'traveller', time: 22000, tier: 'rare' },
      moon_cloud: { motion: 'moon-cloud', group: 'weather', time: 18000, tier: 'periodic' },
      chimney_glow: { motion: 'chimney-glow', group: 'light', time: 11000, tier: 'periodic' },
      footprints: { motion: 'footprints', group: 'ground', time: 12000, tier: 'periodic' },
      flurry: { motion: 'flurry', group: 'weather', time: 12000, tier: 'periodic' },
      snow_fall: { motion: 'snow-fall', group: 'weather', time: 9000, tier: 'periodic' }
    }
  };
  const sceneEvents = {
    animal: 'enchanted-glow', santa_sleigh: 'enchanted-glow', aurora: 'enchanted-glow', shooting_star: 'shooting-star', snow_fall: 'snow-gust',
    tram: 'vintage-shimmer', car: 'vintage-lights', shimmer: 'vintage-shimmer', window_lights: 'vintage-lights',
    horse_sleigh: 'snow-gust', moon_cloud: 'moon-cloud', chimney_glow: 'chimney-glow', footprints: 'footprints', flurry: 'snow-gust'
  };
  let mode = 'off', world = null, timers = new Set(), active = new Map(), generation = 0, pointerController = null, lastByTier = new Map();
  const random = (a, b) => a + Math.random() * (b - a);
  function later(fn, ms) { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); }
  function clear() {
    generation++;
    lastByTier.clear();
    pointerController?.abort(); pointerController = null;
    timers.forEach(clearTimeout); timers.clear();
    active.forEach(({node, timer}) => { clearTimeout(timer); node.remove(); }); active.clear();
    window.FAMHoliday?.setWorldEvent(null, 0);
    world?.remove(); world = null;
  }
  function syncSceneEvent() {
    const current = [...active.keys()].reverse().find(id => sceneEvents[id]);
    window.FAMHoliday?.setWorldEvent(current ? sceneEvents[current] : null, 0);
  }
  function available() { return world && !document.hidden && !reduced.matches && mode !== 'off'; }
  function play(id) {
    const spec = catalogue[mode]?.[id];
    if (!available() || !spec || active.has(id) || active.size >= 2 || [...active.values()].some(item => item.group === spec.group)) return false;
    const node = document.createElement(spec.asset && !spec.sprite ? 'img' : 'span');
    node.className = `fam-ambient-object fam-ambient-${spec.motion} fam-ambient-${id}`;
    node.dataset.event = id;
    node.setAttribute('aria-hidden', 'true');
    if (spec.sprite) {
      node.style.setProperty('--ambient-sprite', `url("${assets + spec.asset}")`);
      node.setAttribute('role', 'presentation');
    } else if (spec.asset) { node.alt = ''; node.decoding = 'async'; node.src = assets + spec.asset; }
    node.style.setProperty('--ambient-duration', `${spec.time}ms`);
    world.append(node);
    const timer = setTimeout(() => { node.remove(); active.delete(id); syncSceneEvent(); }, spec.time);
    active.set(id, { node, timer, group: spec.group });
    syncSceneEvent();
    return true;
  }
  // Winter Atmosphere Engine. Two slots, with one active effect per group.
  for (const theme of Object.keys(catalogue)) {
    const motion = {fairytale:"fireflies", soviet:"frost", evening:"mist"}[theme];
    catalogue[theme][motion]={motion,group:"detail",time:4700,tier:"small"};
    catalogue[theme].meteor={motion:"shooting-star",group:"sky",time:5300,tier:"rare"};
  }
  function loop(tier) {
    const token = generation;
    const delay = tier==="small" ? random(4000,mode==="fairytale"?9000:12000)
      : tier==="rare" ? random(40000,90000) : random(15000,35000);
    later(() => {
      if (token !== generation || !available()) return;
      // Travellers have no scene-specific path or occlusion yet. Keep them out of
      // automatic playback until their routes can be matched to the artwork.
      const time = document.body.dataset.famHolidayTime || 'night';
      const options = Object.keys(catalogue[mode]).filter(id => {
        const event = catalogue[mode][id];
        if (event.tier !== tier || (event.group === 'traveller' && id !== 'santa_sleigh')) return false;
        if (id === 'shooting_star' || id === 'aurora' || id === 'moon_cloud') return time === 'night';
        if (id === 'window_lights' || id === 'shimmer' || id === 'chimney_glow') return time === 'evening' || time === 'night';
        if (id === 'footprints') return time === 'morning' || time === 'day';
        return true;
      });
      if (!options.length) { loop(tier); return; }
      const candidates = options.length > 1 ? options.filter(id => id !== lastByTier.get(tier)) : options;
      const choice = candidates[Math.floor(Math.random() * candidates.length)];
      if (play(choice)) lastByTier.set(tier, choice);
      loop(tier);
    }, delay);
  }
  function setMode(next) {
    if (next === mode && world && !document.hidden && !reduced.matches) return;
    clear(); mode = catalogue[next] ? next : 'off';
    if (mode === 'off' || document.hidden || reduced.matches) return;
    const parent = document.querySelector('.fam-holiday-atmosphere');
    if (!parent) return;
    world = document.createElement('div'); world.className = `fam-ambient-world fam-ambient-world--${mode}`;
    world.setAttribute('aria-hidden', 'true');
    const artwork = document.createElement('div'); artwork.className = 'fam-ambient-artwork';
    const branch = document.createElement('img');
    branch.className = 'fam-ambient-branch'; branch.alt = ''; branch.decoding = 'async';
    branch.src = './holiday-preview/assets/trim/branch-' + mode + '.webp'; branch.setAttribute('aria-hidden', 'true');
    world.append(branch);
    const cloud = document.createElement('span'); cloud.className = 'fam-ambient-clouds'; cloud.setAttribute('aria-hidden', 'true');
    artwork.append(cloud);
    for (let i=0; i<3; i++) { const light=document.createElement('span'); light.className=`fam-ambient-house-light fam-ambient-house-light--${i+1}`; artwork.append(light); }
    const smoke = document.createElement('span'); smoke.className = 'fam-ambient-smoke';
    for (let i=0; i<4; i++) {
      const plume=document.createElement('i');
      plume.style.setProperty('--plume', i);
      plume.style.setProperty('--plume-x', `${(i - 1.5) * 2}px`);
      smoke.append(plume);
    }
    artwork.append(smoke); world.append(artwork);
    parent.append(world);
    setTimeOfDay(document.body.dataset.famHolidayTime || 'night');
    pointerController = new AbortController();
    document.addEventListener('pointermove', (event) => {
      if (!available() || event.pointerType === 'touch' || reduced.matches) return;
      if (event.clientX < 4 || event.clientY < 4 || event.clientX > innerWidth - 4 || event.clientY > innerHeight - 4) {
        parent.style.removeProperty('--depth-x'); parent.style.removeProperty('--depth-y'); return;
      }
      const x = (event.clientX / Math.max(1, innerWidth) - .5) * -16;
      const y = (event.clientY / Math.max(1, innerHeight) - .5) * -10;
      parent.style.setProperty('--depth-x', `${x.toFixed(1)}px`);
      parent.style.setProperty('--depth-y', `${y.toFixed(1)}px`);
    }, { passive: true, signal: pointerController.signal });
    loop('small'); loop('periodic'); loop('rare');
  }
  function sync() {
    const body = document.body;
    const next = ['fairytale', 'soviet', 'evening'].find(key => body.classList.contains(`fam-holiday--${key}`)) || 'off';
    setTimeOfDay(body.dataset.famHolidayTime || 'night');
    setMode(next);
  }
  const observer = new MutationObserver(sync);
  function setTimeOfDay(value) {
    if (world) world.dataset.time = value;
  }
  function start() {
    observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-fam-holiday-time'] });
    sync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once:true}); else start();
  document.addEventListener('visibilitychange', () => { const saved = mode; clear(); mode = 'off'; if (!document.hidden) setMode(saved); });
  reduced.addEventListener?.('change', () => { const saved = mode; clear(); mode = 'off'; if (!reduced.matches) setMode(saved); });
  if (test) window.FAMAmbientWorld = Object.freeze({
    play,
    list: () => Object.keys(catalogue[mode] || {}),
    reset: () => { const saved = mode; clear(); mode = 'off'; setMode(saved); },
    destroy: () => { clear(); mode = 'off'; }
  });
})();
