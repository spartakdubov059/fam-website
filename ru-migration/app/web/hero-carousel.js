function node(document, label, index) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hero-dot';
  button.setAttribute('aria-label', `Показать баннер ${index + 1}: ${label}`);
  button.setAttribute('aria-pressed', String(index === 0));
  return button;
}

export function heroDelayFor(slide, document) {
  if (!document.body?.classList?.contains('ru-winter-active')) return 4200;
  if (slide?.classList?.contains?.('hero-pulse-slide')) return 12000;
  const quote = slide?.querySelector?.('.winter-campaign-copy strong');
  if (!quote || document.body.dataset?.winterTime !== 'evening') return 7000;
  const characters = (quote.textContent || '').trim().length;
  return Math.max(12000, Math.min(20000, 10000 + Math.max(0, characters - 32) * 145));
}

export function initializeHeroCarousel({ document = globalThis.document, timerApi = globalThis } = {}) {
  const track = document?.getElementById?.('bannerCarousel');
  const dots = document?.getElementById?.('ruHeroDots');
  if (!track || !dots || !Array.isArray(track.children) && typeof track.children?.[Symbol.iterator] !== 'function') return;
  let slides = [...track.children];
  if (!slides.length) return;
  let active = 0;
  const rotation = document.getElementById('ruHeroRotation');
  const reducedMotion = document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)');
  let rotationEnabled = Boolean(rotation && slides.length > 1 && !reducedMotion?.matches);
  let rotationExplicitlyRequested = false;
  let keyboardFocus = false;
  let activePointer = null;
  let rotationTimer = null;
  let dotButtons = [];
  const rebuildDots = () => {
    dotButtons = slides.map((slide, index) => {
      const image = slide.querySelector?.('img');
      const heading = slide.querySelector?.('h3');
      const button = node(document, image?.alt || heading?.textContent || 'Баннер Волны', index);
      button.addEventListener('click', () => { goTo(index); syncRotationTimer(); });
      return button;
    });
    dots.replaceChildren(...dotButtons);
  };
  const update = () => {
    if (!slides.length) return;
    const origin = Number(slides[0].offsetLeft) || 0;
    const measured = slides.map(slide => Math.abs((Number(slide.offsetLeft) || 0) - origin - (Number(track.scrollLeft) || 0)));
    const next = measured.indexOf(Math.min(...measured));
    // Only change the active slide when it actually changes, so scrolling
    // does not restart the seasonal lettering animation on every frame.
    slides.forEach((slide, index) => {
      if (index === next && !slide.classList?.contains?.('is-active')) slide.classList?.add?.('is-active');
      else if (index !== next) slide.classList?.remove?.('is-active');
    });
    active = next;
    dotButtons.forEach((button, index) => {
      button.classList?.toggle?.('active', index === active);
      button.setAttribute('aria-pressed', String(index === active));
    });
  };
  const goTo = index => {
    if (!slides.length) return;
    const next = (index + slides.length) % slides.length;
    const left = (Number(slides[next].offsetLeft) || 0) - (Number(slides[0].offsetLeft) || 0);
    if (typeof track.scrollTo === 'function') track.scrollTo({ left, behavior: reducedMotion?.matches ? 'instant' : 'smooth' });
    else track.scrollLeft = left;
    update();
  };
  const clearRotationTimer = () => {
    if (rotationTimer !== null) timerApi.clearTimeout?.(rotationTimer);
    rotationTimer = null;
  };
  const syncRotationControl = () => {
    if (!rotation) return;
    rotation.textContent = rotationEnabled ? 'Пауза' : 'Автопрокрутка';
    rotation.setAttribute('aria-label', rotationEnabled ? 'Остановить автопрокрутку' : 'Включить автопрокрутку');
    rotation.setAttribute('aria-pressed', String(rotationEnabled));
  };
  const syncRotationTimer = () => {
    clearRotationTimer();
    const view = document.getElementById('mainContent')?.getAttribute('data-ru-active-view') || 'board';
    if (!rotationEnabled || slides.length < 2 || document.hidden || keyboardFocus || activePointer !== null || (reducedMotion?.matches && !rotationExplicitlyRequested)
        || view !== 'board' || typeof timerApi.setTimeout !== 'function') return;
    rotationTimer = timerApi.setTimeout(() => {
      rotationTimer = null;
      const currentView = document.getElementById('mainContent')?.getAttribute('data-ru-active-view') || 'board';
      if (document.hidden || keyboardFocus || activePointer !== null || currentView !== 'board'
          || (reducedMotion?.matches && !rotationExplicitlyRequested)) return;
      const focused = track.querySelector?.(':focus-visible, input:focus, textarea:focus, [contenteditable]:focus');
      if (!focused) goTo(active + 1);
      syncRotationTimer();
    }, heroDelayFor(slides[active], document));
  };
  const stopRotationForInteraction = () => {
    rotationEnabled = false;
    rotationExplicitlyRequested = false;
    clearRotationTimer();
    syncRotationControl();
  };
  rotation?.addEventListener('click', () => {
    rotationEnabled = !rotationEnabled;
    rotationExplicitlyRequested = rotationEnabled;
    syncRotationControl();
    syncRotationTimer();
  });
  track.addEventListener?.('pointerdown', event => {
    if (event.isPrimary === false) return;
    activePointer = event.pointerId ?? 0;
    syncRotationTimer();
  }, { passive: true });
  const releasePointer = event => {
    if (activePointer === null || (event.pointerId != null && event.pointerId !== activePointer)) return;
    activePointer = null;
    syncRotationTimer();
  };
  for (const type of ['pointerup', 'pointercancel', 'blur']) {
    document.defaultView?.addEventListener?.(type, releasePointer, { passive: true });
  }
  for (const control of [track, dots, document.getElementById('ruHeroPrevious'), document.getElementById('ruHeroNext')]) {
    control?.addEventListener?.('focusin', event => {
      // Touch browsers can retain focus after a tap. Keyboard focus still pauses rotation.
      if (event?.target?.matches && !event.target.matches(':focus-visible')) return;
      keyboardFocus = true;
      syncRotationTimer();
    });
    control?.addEventListener?.('focusout', () => {
      queueMicrotask(() => {
        const focused = document.activeElement;
        const controls = [track, dots, document.getElementById('ruHeroPrevious'), document.getElementById('ruHeroNext')];
        keyboardFocus = Boolean(focused?.matches?.(':focus-visible') && controls.some(item => item === focused || item?.contains?.(focused)));
        syncRotationTimer();
      });
    });
  }
  document.addEventListener?.('visibilitychange', syncRotationTimer);
  document.addEventListener?.('famru:view-changed', syncRotationTimer);
  reducedMotion?.addEventListener?.('change', event => {
    if (event.matches) stopRotationForInteraction();
    else syncRotationTimer();
  });
  syncRotationControl();
  rebuildDots();
  track.addEventListener?.('famru:hero-slides-changed', () => {
    const previous = slides[active];
    slides = [...track.children];
    rebuildDots();
    const preserved = previous ? slides.indexOf(previous) : -1;
    if (slides.length) goTo(preserved >= 0 ? preserved : Math.min(active, slides.length - 1));
    else dots.replaceChildren?.();
    syncRotationTimer();
  });
  document.getElementById('ruHeroPrevious')?.addEventListener('click', () => { goTo(active - 1); syncRotationTimer(); });
  document.getElementById('ruHeroNext')?.addEventListener('click', () => { goTo(active + 1); syncRotationTimer(); });
  track.addEventListener?.('scroll', update, { passive: true });
  track.addEventListener?.('scrollend', syncRotationTimer, { passive: true });
  for (const slide of slides) {
    const image = slide.querySelector?.('img');
    image?.addEventListener?.('error', () => {
      slide.remove?.();
      slides = [...track.children];
      rebuildDots();
      if (slides.length) update(); else dots.replaceChildren?.();
      syncRotationTimer();
    }, { once: true });
  }
  update();
  syncRotationTimer();
}

if (globalThis.document) initializeHeroCarousel();
