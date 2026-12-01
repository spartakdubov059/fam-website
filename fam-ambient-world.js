/* Independent decorative world; never intercepts input or accesses user data. */
(() => {
  'use strict';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const test = window.FAMPreviewSandbox === true && new URLSearchParams(location.search).get('fam-ambient-test') === '1';
  const assets = './holiday-preview/assets/ambient/';
  const catalogue = {
    fairytale: {
      animal: { asset: 'animal.webp', motion: 'cross', group: 'traveller', time: 16000, tier: 'rare' },
      santa_sleigh: { asset: 'santa-sleigh.webp', motion: 'fly', group: 'traveller', time: 19000, tier: 'rare' },
      aurora: { motion: 'aurora', group: 'weather', time: 14000, tier: 'periodic' },
      snow_fall: { motion: 'snow-fall', group: 'weather', time: 9000, tier: 'periodic' }
    },
    soviet: {
      tram: { asset: 'tram.webp', motion: 'cross', group: 'traveller', time: 26000, tier: 'rare' },
      car: { asset: 'car.webp', motion: 'cross', group: 'traveller', time: 16000, tier: 'rare' },
      shimmer: { motion: 'shimmer', group: 'light', time: 12000, tier: 'periodic' },
      snow_fall: { motion: 'snow-fall', group: 'weather', time: 9000, tier: 'periodic' }
    },
    evening: {
      horse_sleigh: { asset: 'horse-sleigh.webp', motion: 'cross', group: 'traveller', time: 22000, tier: 'rare' },
      moon_cloud: { motion: 'moon-cloud', group: 'weather', time: 18000, tier: 'periodic' },
      flurry: { motion: 'flurry', group: 'weather', time: 12000, tier: 'periodic' },
      snow_fall: { motion: 'snow-fall', group: 'weather', time: 9000, tier: 'periodic' }
    }
  };
  let mode = 'off', world = null, timers = new Set(), active = new Map(), generation = 0;
  const random = (a, b) => a + Math.random() * (b - a);
  function later(fn, ms) { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); }
  function clear() {
    generation++;
    timers.forEach(clearTimeout); timers.clear();
    active.forEach(({node, timer}) => { clearTimeout(timer); node.remove(); }); active.clear();
    world?.remove(); world = null;
  }
  function available() { return world && !document.hidden && !reduced.matches && mode !== 'off'; }
  function play(id) {
    const spec = catalogue[mode]?.[id];
    if (!available() || !spec || active.has(id) || active.size >= 2 || [...active.values()].some(item => item.group === spec.group)) return false;
    const node = document.createElement(spec.asset ? 'img' : 'span');
    node.className = `fam-ambient-object fam-ambient-${spec.motion} fam-ambient-${id}`;
    node.dataset.event = id;
    node.setAttribute('aria-hidden', 'true');
    if (spec.asset) { node.alt = ''; node.decoding = 'async'; node.src = assets + spec.asset; }
    node.style.setProperty('--ambient-duration', `${spec.time}ms`);
    world.append(node);
    const timer = setTimeout(() => { node.remove(); active.delete(id); }, spec.time);
    active.set(id, { node, timer, group: spec.group });
    return true;
  }
  function loop(tier) {
    const token = generation;
    const delay = tier === 'rare' ? random(45000, 105000) : random(14000, 30000);
    later(() => {
      if (token !== generation || !available()) return;
      const options = Object.keys(catalogue[mode]).filter(id => catalogue[mode][id].tier === tier);
      play(options[Math.floor(Math.random() * options.length)]);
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
    const branch = document.createElement('img'); branch.className = 'fam-ambient-branch'; branch.src = assets + 'branch.webp'; branch.alt = ''; branch.decoding = 'async'; world.append(branch);
    if (mode !== 'soviet') {
      const smoke = document.createElement('span'); smoke.className = 'fam-ambient-smoke';
      for (let i=0; i<4; i++) { const plume=document.createElement('i'); plume.style.setProperty('--plume', i); smoke.append(plume); }
      world.append(smoke);
    }
    parent.append(world);
    loop('periodic'); loop('rare');
  }
  function sync() {
    const body = document.body;
    const next = ['fairytale', 'soviet', 'evening'].find(key => body.classList.contains(`fam-holiday--${key}`)) || 'off';
    setMode(next);
  }
  const observer = new MutationObserver(sync);
  function start() { observer.observe(document.body, { attributes: true, attributeFilter: ['class'] }); sync(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once:true}); else start();
  document.addEventListener('visibilitychange', () => { const saved = mode; clear(); mode = 'off'; if (!document.hidden) setMode(saved); });
  reduced.addEventListener?.('change', () => { const saved = mode; clear(); mode = 'off'; if (!reduced.matches) setMode(saved); });
  if (test) window.FAMAmbientWorld = Object.freeze({ play, list: () => Object.keys(catalogue[mode] || {}), destroy: () => { clear(); mode = 'off'; } });
})();
