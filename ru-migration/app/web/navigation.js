const VIEWS = new Set(['board', 'favorites', 'messages', 'profile']);

export function initializeNavigation({ document = globalThis.document } = {}) {
  const navigation = document?.getElementById?.('ruTabbar');
  if (!navigation || typeof navigation.querySelectorAll !== 'function') return;
  const buttons = [...navigation.querySelectorAll('button[data-ru-view]')];
  const activeIndex = buttons.findIndex(button => button.getAttribute('aria-pressed') === 'true');
  const mainContent = document.getElementById('mainContent');
  const indicator = document.getElementById('ruTabIndicator');
  const motion = document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)');
  let drag = null;
  let suppressedClick = null;
  const positionIndicator = button => {
    const icon = button?.querySelector?.('.tab-ico');
    if (!indicator?.style || !icon?.getBoundingClientRect || !navigation.getBoundingClientRect) return;
    const bar = navigation.getBoundingClientRect();
    const rect = icon.getBoundingClientRect();
    const x = rect.left - bar.left - navigation.clientLeft + (rect.width - indicator.offsetWidth) / 2;
    const y = rect.top - bar.top - navigation.clientTop + (rect.height - indicator.offsetHeight) / 2;
    indicator.style.left = '0px';
    indicator.style.top = '0px';
    indicator.style.translate = `${x}px ${y}px`;
    indicator.classList?.remove('idle');
  };
  positionIndicator(buttons[activeIndex]);
  document.defaultView?.addEventListener?.('resize', () => {
    finishDrag();
    positionIndicator(buttons.find(button => button.getAttribute('aria-pressed') === 'true'));
  });
  function followDrag(x) {
    if (!drag) return;
    const center = Math.max(drag.centers[0], Math.min(drag.centers.at(-1), x));
    indicator.style.translate = `${center - drag.origin}px ${drag.y}px`;
    const nearest = drag.centers.reduce((best, value, index) =>
      Math.abs(value - center) < Math.abs(drag.centers[best] - center) ? index : best, 0);
    if (drag.target !== buttons[nearest]) {
      drag.target.classList?.remove('drag-target');
      drag.target = buttons[nearest];
      drag.target.classList?.add('drag-target');
    }
  }
  function finishDrag(event) {
    if (!drag || (event?.pointerId != null && event.pointerId !== drag.id)) return;
    const state = drag;
    const commit = event?.type === 'pointerup' && Math.abs(event.clientY - state.startY) < state.height;
    // Some touch browsers coalesce the last move into pointerup.
    state.moved ||= commit && Math.abs(event.clientX - state.startX) >= 4;
    if (commit && state.moved) followDrag(event.clientX);
    drag = null;
    if (!state.moved) return;
    state.target.classList?.remove('drag-target');
    indicator.classList?.remove('dragging');
    navigation.classList?.remove('tracking');
    suppressedClick = state.source;
    if (commit) state.target.click();
    else positionIndicator(buttons.find(button => button.getAttribute('aria-pressed') === 'true'));
  }
  document.defaultView?.addEventListener?.('blur', finishDrag);
  const viewWindow = document.defaultView;
  let restoringView = false;
  let linkedNotifications = false;
  function closeLinkedNotifications() {
    if (!linkedNotifications) return;
    linkedNotifications = false;
    const open = document.getElementById('ruOpenNotifications');
    if (open?.getAttribute('aria-expanded') === 'true') open.click();
  }
  document.getElementById('ruOpenNotifications')?.addEventListener?.('click', () => {
    const open = document.getElementById('ruOpenNotifications');
    if (linkedNotifications && open?.getAttribute('aria-expanded') === 'false') {
      linkedNotifications = false;
      if (viewWindow?.location?.hash === '#notifications') {
        try { viewWindow.history?.replaceState?.(null, '', '#board'); } catch { /* Navigation still works. */ }
      }
    }
  });
  function scrollLinkedWorkflow() {
    const hash = viewWindow?.location?.hash;
    if (hash === '#propose-idea' && mainContent?.getAttribute('data-ru-active-view') !== 'profile') {
      const profile = buttons.find(item => item.getAttribute('data-ru-view') === 'profile');
      const wasRestoring = restoringView;
      restoringView = true;
      try { profile?.click(); } finally { restoringView = wasRestoring; }
    }
    if (hash === '#create-listing') {
      const form = document.getElementById('ruListingForm');
      if (!form || form.getAttribute('data-ru-listing-ready') !== 'true') return;
      if (form.hidden) document.getElementById('ruCreateListing')?.click();
      else form.scrollIntoView?.({ block: 'center' });
      return;
    }
    const id = hash === '#propose-idea' ? 'ruIdeaForm' : hash === '#moderation' ? 'ruModeration' : null;
    const target = id && document.getElementById(id);
    if (!target || target.hidden || (id === 'ruIdeaForm' && target.parentElement?.hidden)) return;
    target.scrollIntoView?.({ block: 'center', behavior: motion?.matches ? 'instant' : 'smooth' });
  }
  // These sections are created or revealed only after the authenticated response.
  document.addEventListener?.('ru:listing-workflows-ready', scrollLinkedWorkflow);
  document.addEventListener?.('ru:moderation-ready', scrollLinkedWorkflow);
  function restoreLocationView() {
    const hash = viewWindow?.location?.hash;
    if (typeof hash !== 'string') return;
    if (hash !== '#notifications') closeLinkedNotifications();
    if (['#afisha', '#notifications', '#create-listing', '#propose-idea', '#moderation'].includes(hash)) {
      restoringView = true;
      try {
        const desired = hash === '#propose-idea' ? 'profile' : 'board';
        if (mainContent?.getAttribute('data-ru-active-view') !== desired)
          buttons.find(item => item.getAttribute('data-ru-view') === desired)?.click();
        if (hash === '#propose-idea' || hash === '#moderation') {
          scrollLinkedWorkflow();
        } else if (hash === '#create-listing') {
          scrollLinkedWorkflow();
        } else if (hash === '#afisha') {
          const tile = document.querySelector?.('.cat-tile[data-ru-category="Мероприятия"]');
          if (tile && !tile.classList?.contains?.('active')) tile.click();
          else document.getElementById('ruAfishaFeed')?.scrollIntoView?.({ block: 'start' });
        } else {
          const open = document.getElementById('ruOpenNotifications');
          if (open && open.getAttribute('aria-expanded') !== 'true') { open.click(); linkedNotifications = true; }
        }
      } finally { restoringView = false; }
      return;
    }
    const view = hash === '' ? 'board' : hash.slice(1);
    if (!VIEWS.has(view) || mainContent?.getAttribute('data-ru-active-view') === view) return;
    const button = buttons.find(item => item.getAttribute('data-ru-view') === view);
    if (!button) return;
    restoringView = true;
    try { button.click(); } finally { restoringView = false; }
  }
  let externalMessageOpen = false;
  const selectMessages = () => {
    const button = buttons.find(item => item.getAttribute('data-ru-view') === 'messages');
    if (!button || button.getAttribute('aria-pressed') === 'true') return;
    externalMessageOpen = true;
    try { button.click(); } finally { externalMessageOpen = false; }
  };
  document.getElementById('ruOpenMessages')?.addEventListener?.('click', selectMessages);
  document.addEventListener?.('famru:open-message', selectMessages);
  const initialView = buttons[activeIndex]?.getAttribute('data-ru-view');
  mainContent?.setAttribute('data-ru-active-view', VIEWS.has(initialView) ? initialView : 'board');
  navigation.setAttribute('data-active-index', String(Math.max(0, activeIndex)));
  const homeLink = document.querySelector?.('a.logo[data-ru-view="board"]');
  homeLink?.addEventListener?.('click', event => {
    event.preventDefault();
    buttons.find(button => button.getAttribute('data-ru-view') === 'board')?.click();
  });
  for (const button of buttons) {
    const view = button.getAttribute('data-ru-view');
    if (!VIEWS.has(view)) continue;
    button.addEventListener('pointerdown', event => {
      if (!indicator?.style || !event.isPrimary || event.button !== 0 || drag || !button.setPointerCapture) return;
      const icons = buttons.map(item => item.querySelector?.('.tab-ico')?.getBoundingClientRect?.());
      const bar = navigation.getBoundingClientRect?.();
      if (!bar || icons.some(icon => !icon)) return;
      suppressedClick = null;
      drag = { id: event.pointerId, source: button, target: button, moved: false,
        startX: event.clientX, startY: event.clientY, height: bar.height,
        centers: icons.map(icon => icon.left + icon.width / 2),
        origin: bar.left + navigation.clientLeft + indicator.offsetWidth / 2,
        y: icons[0].top + icons[0].height / 2 - bar.top - navigation.clientTop - indicator.offsetHeight / 2 };
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('pointermove', event => {
      if (!drag || drag.id !== event.pointerId) return;
      if (!drag.moved) {
        if (Math.abs(event.clientX - drag.startX) < 4) return;
        drag.moved = true;
        indicator.classList?.add('dragging');
        navigation.classList?.add('tracking');
        drag.target.classList?.add('drag-target');
      }
      followDrag(event.clientX);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(type, finishDrag);
    button.addEventListener('click', event => {
      if (suppressedClick === button && event?.detail > 0) { suppressedClick = null; return; }
      if (!restoringView) closeLinkedNotifications();
      const previous = mainContent?.getAttribute('data-ru-active-view') || 'board';
      const order = ['board', 'messages', 'favorites', 'profile'];
      if (previous !== view) {
        mainContent?.setAttribute('data-ru-direction', order.indexOf(view) > order.indexOf(previous) ? 'forward' : 'back');
      }
      for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
      buttons.forEach(item => item.classList?.toggle?.('active', item === button));
      navigation.setAttribute('data-active-index', String(buttons.indexOf(button)));
      positionIndicator(button);
      mainContent?.setAttribute('data-ru-active-view', view);
      // Only public tab names enter the URL. Never include account or message data.
      const linkedView = ['#afisha', '#notifications', '#create-listing', '#propose-idea', '#moderation'].includes(viewWindow?.location?.hash);
      if ((previous !== view || linkedView) && !restoringView && viewWindow?.location?.hash !== '#' + view) {
        try { viewWindow?.history?.pushState?.(null, '', '#' + view); } catch { /* Navigation still works. */ }
      }
      const EventConstructor = document.defaultView?.Event || globalThis.Event;
      if (typeof EventConstructor === 'function') {
        document.dispatchEvent?.(new EventConstructor('famru:view-changed'));
      }
      let target = null;
      if (view === 'board') {
        target = document.getElementById('publicListings');
        if (target?.getAttribute('data-ru-board-view') === 'favorites') {
          target.setAttribute('data-ru-board-view', 'all');
          document.querySelector?.('#publicListings .ru-board-views button[data-view="all"]')?.click?.();
        }
        target = document.getElementById('boardSection');
        if (typeof document.defaultView?.scrollTo === 'function') {
          document.defaultView.scrollTo({ top: 0, behavior: motion?.matches ? 'instant' : 'smooth' });
          target = null;
        }
      }
      if (view === 'favorites') {
        const listings = document.getElementById('publicListings');
        listings?.setAttribute?.('data-ru-board-view', 'favorites');
        document.querySelector?.('#publicListings .ru-board-views button[data-view="favorites"]')?.click?.();
        target = listings;
      }
      if (view === 'messages') {
        if (!externalMessageOpen) document.getElementById('ruOpenMessages')?.click?.();
        target = document.getElementById('ruMessages');
      }
      if (view === 'profile') {
        const history = document.getElementById('ruIdeaHistory');
        const ownListings = document.getElementById('ruOwnListings');
        target = history && !history.hidden ? history : ownListings && !ownListings.hidden ? ownListings : document.getElementById('ruProfileSettings')
          || document.getElementById('ruAvatarWorkflow')
          || document.getElementById('ruAccountWorkflow')
          || document.getElementById('ruListingForm')
          || document.getElementById('ruSubmitStatus');
      }
      if (previous !== view && view !== 'board' && typeof document.defaultView?.scrollTo === 'function') {
        document.defaultView.scrollTo({ top: 0, behavior: motion?.matches ? 'instant' : 'smooth' });
      } else {
        target?.scrollIntoView?.({ behavior: motion?.matches ? 'instant' : 'smooth', block: 'start' });
      }
    });
  }
  viewWindow?.addEventListener?.('popstate', restoreLocationView);
  viewWindow?.addEventListener?.('hashchange', restoreLocationView);
  restoreLocationView();
}

if (globalThis.document) initializeNavigation();
