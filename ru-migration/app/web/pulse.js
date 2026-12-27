import { openNotifiedListing } from './public-board.js';

function node(document, tag, className = '', text = '') {
  const value = document.createElement(tag);
  if (className) value.className = className;
  if (text !== undefined) value.textContent = text;
  return value;
}

async function json(response) { try { return await response.json(); } catch { return null; } }

function notifyAfishaUpdated(document) {
  const EventConstructor = document?.defaultView?.Event || globalThis.Event;
  if (typeof document?.dispatchEvent === 'function' && typeof EventConstructor === 'function') {
    document.dispatchEvent(new EventConstructor('famru:pulse-updated'));
  }
}

export async function initializeSchoolPulse({ document = globalThis.document, fetchImpl = globalThis.fetch, location = globalThis.location,
  openListing = openNotifiedListing } = {}) {
  const root = document?.getElementById?.('ruPulse');
  if (!root || typeof fetchImpl !== 'function') return;
  const heading = node(document, 'h2', '', 'Новости и опросы школы');
  const status = node(document, 'p', 'ru-pulse-status', 'Загружаем школьную ленту…');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const feed = node(document, 'div', 'ru-pulse-feed');
  root.replaceChildren(heading, status, feed);
  let featuredCards = [];
  let generation = 0, suspended = false, pollPagesToRestore = 0;
  let activeViewer = null;
  const confirmedVotes = new Map();
  const current = ticket => !suspended && ticket === generation;

  const request = async (path, init = {}) => {
    const response = await fetchImpl(path, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json', ...(init.headers || {}) }, ...init });
    return { response, result: await json(response) };
  };
  const login = () => {
    const link = node(document, 'a', 'ru-auth-link', 'Войти через Яндекс ID');
    link.href = '/auth/yandex/start'; feed.replaceChildren(link);
  };

  function publishFeaturedPulseCards() {
    const track = document.getElementById('bannerCarousel');
    if (!track || typeof track.replaceChildren !== 'function') return;
    const slides = featuredCards.map(({ type, item }, index) => {
      const slide = node(document, 'div', `hero-slide hero-pulse-slide hero-pulse-${type} ru-pulse-generated`);
      slide.setAttribute('role', 'group');
      slide.setAttribute('aria-roledescription', 'слайд');
      slide.setAttribute('aria-label', `Школьная лента, слайд ${index + 1}`);
      if (type === 'poll') renderPoll(item, slide);
      else renderAnnouncement(item, slide);
      return slide;
    });
    const permanentSlides = [...track.children].filter(slide => !String(slide.className || '').split(/\s+/).includes('ru-pulse-generated'));
    track.replaceChildren(...slides, ...permanentSlides);
    const EventConstructor = document.defaultView?.Event || globalThis.Event;
    if (typeof track.dispatchEvent === 'function' && typeof EventConstructor === 'function') {
      track.dispatchEvent(new EventConstructor('famru:hero-slides-changed'));
    }
  }

  async function loadGuestEvents(ticket) {
    try {
      const response = await request('/api/v1/listings', { credentials: 'omit' });
      if (!current(ticket)) return false;
      const listings = response.result?.listings;
      if (!response.response.ok || !Array.isArray(listings) || listings.length > 100) return false;
      const today = new Date().toISOString().slice(0, 10);
      const events = listings.filter(item => item && item.is_event === true
        && Number(item.max_seats || 0) === 0
        && (!item.event_date || (typeof item.event_date === 'string' && item.event_date >= today)))
        .slice(0, 6);
      featuredCards = events.map(event => ({ type: 'event', item: {
        title: event.title, listing_id: event.id,
        body: event.description,
        kind: 'open_event',
        event_starts_at: event.event_date && event.event_time
          ? `${event.event_date}T${event.event_time}` : event.event_date || null,
      } }));
      for (const { item } of featuredCards) renderAnnouncement(item);
      return true;
    } catch { return false; }
  }

  async function load() {
    if (suspended) return;
    const ticket = ++generation;
    const restoreCount = pollPagesToRestore;
    pollPagesToRestore = 0;
    // The board can move cards into the chronological event feed. Return them
    // before refreshing so old cards cannot survive a vote or a reload.
    for (const card of root.querySelectorAll?.('.ru-pulse-card') || []) {
      if (card.parentNode === root) feed.append(card);
    }
    status.textContent = 'Загружаем школьную ленту…'; feed.replaceChildren(); featuredCards = [];
    try {
      const me = await request('/api/v1/me');
      if (!current(ticket)) return;
      if (me.response.status === 401) {
        activeViewer = null; confirmedVotes.clear();
        const loaded = await loadGuestEvents(ticket);
        if (!current(ticket)) return;
        status.textContent = loaded
          ? 'Открытые мероприятия без записи доступны всем. Войдите через Яндекс ID, чтобы открыть новости и опросы своей школы.'
          : 'Не удалось загрузить открытые мероприятия. Войдите через Яндекс ID, чтобы открыть новости и опросы своей школы.';
        if (!loaded || feed.children.length === 0) login();
        publishFeaturedPulseCards();
        notifyAfishaUpdated(document);
        return;
      }
      if (!me.response.ok || !me.result?.profile?.school_id) {
        activeViewer = null; confirmedVotes.clear();
        status.textContent = 'Для школьной ленты сначала получите подтверждённый профиль школы.'; return;
      }
      const viewer = me.result.profile.id || null;
      if (viewer !== activeViewer) confirmedVotes.clear();
      activeViewer = viewer;
      const pulse = await request('/api/v1/pulse');
      if (!current(ticket)) return;
      if (!pulse.response.ok || !Array.isArray(pulse.result?.announcements) || !Array.isArray(pulse.result?.polls)) throw new Error('pulse_unavailable');
      status.textContent = '';
      if (!pulse.result.announcements.length && !pulse.result.polls.length) feed.append(node(document, 'p', 'ru-pulse-empty', 'В ленте пока нет новостей и опросов.'));
      featuredCards = [
        ...pulse.result.announcements.map(item => ({ type: item.kind === 'important' ? 'important' : item.kind === 'open_event' ? 'event' : 'news', item })),
        ...pulse.result.polls.map(item => ({ type: 'poll', item })),
      ];
      const priority = { important: 0, event: 1, poll: 2, news: 3 };
      featuredCards.sort((left, right) => priority[left.type] - priority[right.type]);
      for (const { type, item } of featuredCards) {
        if (type === 'poll') renderPoll(item);
        else renderAnnouncement(item);
      }
      let pollCursor = pulse.result.polls_next_cursor;
      if (typeof pollCursor === 'string' && pollCursor) {
        const more = node(document, 'button', 'ru-button', 'Показать предыдущие опросы');
        more.type = 'button';
        const notice = node(document, 'p', 'ru-note', '');
        notice.setAttribute('role', 'status');
        const cursors = new Set([pollCursor]);
        const seen = new Set(pulse.result.polls.map(poll => poll.id));
        const loadPollPage = async () => {
          if (more.disabled || !current(ticket)) return;
          more.disabled = true; notice.textContent = 'Загружаем опросы…';
          try {
            const page = await request('/api/v1/pulse/polls?before=' + encodeURIComponent(pollCursor));
            if (!current(ticket)) return;
            const next = page.result?.next_cursor;
            if (!page.response.ok || !Array.isArray(page.result?.polls)
                || (next !== null && (typeof next !== 'string' || !next || cursors.has(next)))) throw Error('invalid_poll_page');
            for (const poll of page.result.polls) {
              if (!poll || seen.has(poll.id)) continue;
              seen.add(poll.id);
              const container = node(document, 'div', 'ru-pulse-poll-page');
              renderPoll(poll, container, false);
              feed.insertBefore(container, more);
            }
            pollCursor = next;
            if (next) cursors.add(next);
            pollPagesToRestore++;
            more.hidden = !next; notice.textContent = next ? '' : 'Все доступные опросы загружены.';
          } catch { if (current(ticket)) notice.textContent = 'Не удалось загрузить опросы. Попробуйте ещё раз.'; }
          finally { more.disabled = false; }
        };
        more.addEventListener('click', () => { void loadPollPage(); });
        feed.append(more, notice);
        for (let i = 0; i < restoreCount && !more.hidden && current(ticket); i++) {
          const previousCursor = pollCursor;
          await loadPollPage();
          if (pollCursor === previousCursor) break;
        }
      }
      if (!current(ticket)) return;
      if (['school_admin', 'council_member'].includes(me.result.profile.role)) renderPublishForms();
      publishFeaturedPulseCards();
      notifyAfishaUpdated(document);
    } catch {
      if (!current(ticket)) return;
      status.textContent = 'Не удалось загрузить школьную ленту. Проверьте подключение и попробуйте ещё раз.';
      const retry = node(document, 'button', 'ru-button', 'Повторить'); retry.type = 'button'; retry.addEventListener('click', () => { void load(); }); feed.append(retry);
      notifyAfishaUpdated(document);
    }
  }

  function featuredOverline(label, symbol, dateValue) {
    const line = node(document, 'div', 'pulse-card-overline');
    line.append(node(document, 'span', 'pulse-symbol', symbol), node(document, 'span', '', label.toLocaleUpperCase('ru-RU')));
    if (typeof dateValue === 'string') {
      const date = new Date(dateValue);
      if (!Number.isNaN(date.getTime())) line.append(node(document, 'time', 'pulse-date', date.toLocaleString('ru-RU')));
    }
    return line;
  }

  function renderAnnouncement(item, target = feed) {
    if (!item || typeof item.title !== 'string' || typeof item.body !== 'string') return;
    const featured = target !== feed;
    const card = node(document, 'article', featured ? 'pulse-card pulse-announcement' : `ru-pulse-card ru-pulse-${item.kind === 'important' ? 'important' : item.kind === 'open_event' ? 'event' : 'news'}`);
    card.setAttribute('data-search', `${item.title} ${item.body}`.toLocaleLowerCase('ru-RU'));
    card.setAttribute('data-sort-date', item.event_starts_at || item.published_at || '');
    const label = item.kind === 'important' ? 'Важно' : item.kind === 'open_event' ? 'Открытое мероприятие' : 'Новости школы';
    if (featured) card.append(featuredOverline(label, item.kind === 'open_event' ? '↗' : item.kind === 'important' ? '✦' : '◈', item.event_starts_at || item.event_date || item.published_at));
    else card.append(node(document, 'p', 'ru-pulse-kind', label));
    card.append(node(document, 'h3', '', item.title), node(document, 'p', 'ru-pulse-body', item.body));
    if (item.kind === 'open_event' && typeof item.listing_id === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.listing_id)) {
      const details = node(document, 'button', 'ru-button', 'Подробнее о мероприятии'); details.type = 'button';
      const detailStatus = node(document, 'span', 'ru-note', ''); detailStatus.setAttribute('role', 'status');
      details.addEventListener('click', async () => {
        if (details.disabled) return;
        details.disabled = true; detailStatus.textContent = '';
        try { await openListing({ id: item.listing_id, document, fetchImpl, trigger: details }); }
        catch { detailStatus.textContent = 'Мероприятие недоступно. Обновите школьную ленту.'; }
        finally { details.disabled = false; }
      });
      const find = node(document, 'button', 'ru-button', 'Найти на доске'); find.type = 'button';
      find.addEventListener('click', () => {
        const EventConstructor = document.defaultView?.CustomEvent || globalThis.CustomEvent;
        if (typeof EventConstructor !== 'function') return;
        document.querySelector?.('button[data-ru-view="board"]')?.click();
        document.dispatchEvent?.(new EventConstructor('famru:board-query', { detail: { search: item.title.slice(0, 120), category: 'Все' } }));
        document.getElementById('publicListings')?.scrollIntoView?.({ block: 'start' });
      });
      if (featured) {
        const foot = node(document, 'div', 'pulse-open-foot');
        foot.append(node(document, 'span', 'pulse-open-label', 'Открыто для школы'), details, find, detailStatus); card.append(foot);
      } else card.append(details, find, detailStatus);
    }
    // Board events carry a calendar date and local time separately. Their
    // publication timestamp is not the event time.
    if (featured) { target.append(card); return; }
    if (item.kind === 'open_event' && typeof item.event_date === 'string'
        && /^\d{4}-\d{2}-\d{2}$/.test(item.event_date)) {
      const date = new Date(item.event_date + 'T12:00:00');
      if (!Number.isNaN(date.getTime())) {
        const time = typeof item.event_time === 'string' && /^\d{2}:\d{2}$/.test(item.event_time) ? ' · ' + item.event_time : '';
        card.append(node(document, 'time', 'ru-pulse-date', date.toLocaleDateString('ru-RU') + time));
      }
      target.append(card); return;
    }
    const dateValue = item.event_starts_at || item.published_at;
    if (typeof dateValue === 'string') {
      const date = new Date(dateValue);
      if (!Number.isNaN(date.getTime())) card.append(node(document, 'time', 'ru-pulse-date', date.toLocaleString('ru-RU')));
    }
    target.append(card);
  }

  function renderPoll(poll, target = feed, featured = target !== feed) {
    if (!poll || typeof poll.id !== 'string' || typeof poll.question !== 'string' || !Array.isArray(poll.options)) return;
    const card = node(document, 'article', featured ? 'pulse-card pulse-poll' : 'ru-pulse-card ru-pulse-poll');
    card.setAttribute('data-poll-id', poll.id);
    card.setAttribute('data-search', poll.question.toLocaleLowerCase('ru-RU'));
    card.setAttribute('data-sort-date', poll.closes_at || poll.published_at || '');
    card.append(featured ? featuredOverline('Опрос', '✧', poll.closes_at) : node(document, 'p', 'ru-pulse-kind', 'Опрос'),
      node(document, 'h3', '', poll.question));
    const closes = new Date(poll.closes_at);
    const closed = !Number.isFinite(closes.getTime()) || closes.getTime() <= Date.now();
    const totalVotes = Number.isSafeInteger(poll.total_votes) ? Math.max(0, poll.total_votes) : 0;
    const viewer = activeViewer;
    const confirmed = viewer ? confirmedVotes.get(poll.id) : undefined;
    const myVote = Number.isInteger(poll.my_vote) ? poll.my_vote : confirmed;
    if (Number.isInteger(poll.my_vote)) confirmedVotes.delete(poll.id);
    const voted = Number.isInteger(myVote) && myVote >= 0 && myVote < poll.options.length;
    const countsValid = Array.isArray(poll.counts) && poll.counts.length === poll.options.length
      && poll.counts.every(count => Number.isSafeInteger(count) && count >= 0)
      && poll.counts.reduce((sum, count) => sum + count, 0) === totalVotes;
    const showResults = countsValid && (voted || closed) && totalVotes >= 5;
    const options = node(document, 'div', featured ? 'pulse-options' : 'ru-pulse-options');
    for (const [index, label] of poll.options.slice(0, 8).entries()) {
      if (typeof label !== 'string') continue;
      const option = node(document, 'div', featured && showResults ? 'pulse-result' : 'ru-pulse-option');
      const selected = voted && myVote === index;
      if (showResults) {
        const percent = totalVotes ? Math.round(100 * poll.counts[index] / totalVotes) : 0;
        option.append(node(document, 'span', selected ? 'ru-pulse-vote-label is-selected' : 'ru-pulse-vote-label',
          selected ? `Ваш выбор: ${label}` : label));
        option.append(node(document, 'span', 'ru-pulse-vote-count', `${percent}%`));
        if (featured) { const fill = node(document, 'div', 'pulse-result-fill'); fill.style.width = percent + '%'; option.append(fill); }
      } else {
        const vote = node(document, 'button', featured ? 'pulse-option' : 'ru-pulse-vote', label); vote.type = 'button';
        vote.disabled = closed || voted;
        vote.setAttribute('aria-pressed', String(selected));
        if (selected) vote.textContent = `Ваш выбор: ${label}`;
        vote.addEventListener('click', async () => {
          vote.disabled = true;
          try {
            const sent = await request(`/api/v1/pulse/polls/${poll.id}/votes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice_index: index }) });
            if (!sent.response.ok || sent.result?.voted !== true) {
              status.textContent = sent.result?.error === 'already_voted' ? 'Голос уже учтён.'
                : sent.result?.error === 'poll_closed' ? 'Опрос уже закрыт.' : 'Не удалось сохранить голос.';
              vote.disabled = false; return;
            }
            if (viewer && activeViewer === viewer) confirmedVotes.set(poll.id, index);
            await load();
          } catch { status.textContent = 'Нет связи с сервером. Голос не подтверждён.'; vote.disabled = false; }
        });
        option.append(vote);
      }
      options.append(option);
    }
    card.append(options);
    const message = closed ? 'Опрос завершён'
      : voted ? (showResults ? 'Спасибо за голос!' : 'Спасибо! Итоги появятся после 5 голосов')
        : 'Один голос от одного участника';
    if (featured) {
      const foot = node(document, 'div', 'pulse-poll-foot');
      foot.append(node(document, 'span', '', message), node(document, 'span', '', `Всего голосов: ${totalVotes}`));
      card.append(foot); target.append(card); return;
    }
    card.append(node(document, 'p', 'ru-pulse-poll-foot', message));
    if (Number.isSafeInteger(poll.total_votes)) card.append(node(document, 'p', 'ru-pulse-total', `Всего голосов: ${totalVotes}`));
    if (Number.isFinite(closes.getTime())) card.append(node(document, 'time', 'ru-pulse-date', `До ${closes.toLocaleString('ru-RU')}`));
    target.append(card);
  }

  function renderPublishForms() {
    const panel = node(document, 'section', 'ru-pulse-publish');
    panel.append(node(document, 'h3', '', 'Опубликовать для своей школы'));
    const announcement = document.createElement('form'); announcement.className = 'ru-pulse-form';
    const title = node(document, 'input'); title.name = 'title'; title.required = true; title.minLength = 4; title.maxLength = 90; title.placeholder = 'Заголовок';
    const body = node(document, 'textarea'); body.name = 'body'; body.required = true; body.minLength = 4; body.maxLength = 450; body.placeholder = 'Текст объявления';
    const kind = document.createElement('select'); kind.name = 'kind';
    for (const [value, label] of [['news', 'Новость'], ['important', 'Важное объявление'], ['open_event', 'Открытое мероприятие']]) { const option = node(document, 'option', '', label); option.value = value; kind.append(option); }
    const starts = node(document, 'input'); starts.type = 'datetime-local'; starts.name = 'event_starts_at'; starts.hidden = true;
    kind.addEventListener('change', () => { starts.hidden = kind.value !== 'open_event'; starts.required = !starts.hidden; });
    const announceStatus = node(document, 'p', 'ru-pulse-form-status', ''); announceStatus.setAttribute('role', 'status');
    const announceSubmit = node(document, 'button', 'ru-button', 'Опубликовать новость'); announceSubmit.type = 'submit';
    announcement.append(title, body, kind, starts, announceSubmit, announceStatus);
    announcement.addEventListener('submit', async event => {
      event.preventDefault(); announceSubmit.disabled = true; announceStatus.textContent = 'Публикуем…';
      const eventStartsAt = starts.value ? new Date(starts.value).toISOString() : null;
      try {
        const sent = await request('/api/v1/pulse/announcements', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: title.value, body: body.value, kind: kind.value, event_starts_at: eventStartsAt }) });
        if (!sent.response.ok) { announceStatus.textContent = sent.result?.error === 'daily_announcement_limit' ? 'Достигнут дневной лимит новостей.' : 'Проверьте текст: он не должен содержать контакты или небезопасные сведения.'; return; }
        await load();
      } catch { announceStatus.textContent = 'Не удалось опубликовать новость.'; }
      finally { announceSubmit.disabled = false; }
    });

    const pollForm = document.createElement('form'); pollForm.className = 'ru-pulse-form';
    const question = node(document, 'input'); question.name = 'question'; question.required = true; question.minLength = 8; question.maxLength = 140; question.placeholder = 'Вопрос для опроса';
    const choices = [];
    for (let index = 0; index < 8; index++) { const choice = node(document, 'input'); choice.name = `option_${index}`; choice.maxLength = 70; choice.required = index < 2; choice.placeholder = `Вариант ${index + 1}`; choices.push(choice); }
    const pollStatus = node(document, 'p', 'ru-pulse-form-status', ''); pollStatus.setAttribute('role', 'status');
    const closeLabel = node(document, 'label', '', 'Окончание опроса (необязательно, по умолчанию через 7 дней)');
    const closes = document.createElement('input'); closes.type = 'datetime-local'; closes.name = 'closes_at';
    closeLabel.append(closes);
    const pollSubmit = node(document, 'button', 'ru-button', 'Создать опрос'); pollSubmit.type = 'submit';
    pollForm.append(question, ...choices, closeLabel, pollSubmit, pollStatus);
    pollForm.addEventListener('submit', async event => {
      event.preventDefault(); pollSubmit.disabled = true; pollStatus.textContent = 'Создаём опрос…';
      const options = choices.map(choice => choice.value.trim()).filter(Boolean);
      try {
        const closesAt = closes.value ? new Date(closes.value).toISOString() : undefined;
        const sent = await request('/api/v1/pulse/polls', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: question.value, options, closes_at: closesAt }) });
        if (!sent.response.ok) { pollStatus.textContent = sent.result?.error === 'daily_poll_limit' ? 'Достигнут дневной лимит опросов.'
          : sent.result?.error === 'invalid_poll_close' ? 'Укажите время в пределах следующих 14 дней.' : 'Проверьте вопрос и варианты ответов.'; return; }
        await load();
      } catch { pollStatus.textContent = 'Не удалось создать опрос.'; }
      finally { pollSubmit.disabled = false; }
    });
    panel.append(announcement, pollForm); feed.append(panel);
  }

  // The school feed and its hero slides are scoped to the current session.
  // Discard them before browser history can restore this page under another account.
  const view = document.defaultView;
  view?.addEventListener?.('pagehide', () => {
    suspended = true; generation++;
    activeViewer = null; confirmedVotes.clear();
    pollPagesToRestore = 0;
    featuredCards = []; feed.replaceChildren();
    status.textContent = 'Загружаем школьную ленту…';
    publishFeaturedPulseCards();
  });
  view?.addEventListener?.('pageshow', () => {
    if (!suspended) return;
    suspended = false;
    void load();
  });
  await load();
}

if (globalThis.document) void initializeSchoolPulse();
