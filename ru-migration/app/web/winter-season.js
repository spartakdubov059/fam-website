import { mountWinterAtmosphere, winterActive, WINTER_TIME_CHOICES } from './winter-atmosphere.js';
import './winter-world.js';

export const WINTER_MODES = Object.freeze({
  fairytale: 'Новогодняя сказка',
  soviet: 'Новый год по-советски',
  evening: 'Зимний вечер',
});
export const CAMPAIGN_KEYS = Object.freeze(['original-1','original-2','original-3','original-4','original-5','original-6',
  'clean-1','clean-4','clean-5','clean-2','clean-6']);
const titles = {
  fairytale: ['Там, где дружба зажигает звёзды','У каждой истории есть свой огонёк','За тропой открывается чудо','Пусть твою идею услышат','Из искры рождается сказка','Вечер, в котором встречаются чудеса','Вместе теплее даже в метель','Каждое открытие — маленькое волшебство','Идеи расправляют снежные крылья','Новости из нашего зимнего мира','Добрые дела освещают путь'],
  soviet: ['В Новый год — с друзьями!','В эфире — «Голос лицея»!','В добрый путь, друзья!','Новый год — новые идеи!','Мастерская праздничных идей','Приходите на огонёк!','Пусть друзей становится больше!','Учиться, мечтать, открывать!','Творческим идеям — зелёный свет!','Новогодняя школьная афиша','Добрые дела — общая забота'],
  evening: ['Здравствуй, гостья-зима!','Мама! глянь-ка из окошка —','Под голубыми небесами','Чудная картина,','Буря мглою небо кроет,','Серебро, огни и блёстки, —','Поёт зима — аукает,','Чародейкою Зимою','Белый снег, пушистый','Сквозь волнистые туманы','На печальные поляны'],
};
const details = ['Сообщество лицея, где каждый находит своих.','Музыка, истории и интервью в радиостудии.',
  'Маршруты, прогулки и природа вокруг лицея.','Предложи свою идею ученическому совету.',
  'КиноДумка: смотрим кино и обсуждаем его вместе.','«Лицейский формат» приглашает на встречу.',
  'Встречаемся после уроков.','Наука, спорт и творчество в Лиге внешкольных достижений.',
  'Исследуй школьный двор и мир вокруг.','Праздничные кадры «Лицея в объективе».','Волонтёры «Агрегатора счастья».'];
const credits = ['И. С. Никитин','А. А. Фет','А. С. Пушкин','А. А. Фет','А. С. Пушкин','В. Я. Брюсов',
  'С. А. Есенин','Ф. И. Тютчев','И. З. Суриков','А. С. Пушкин','А. С. Пушкин'];
export function winterCountdown(now = Date.now()) {
  let minutes = Math.max(0, Math.floor((Date.UTC(2026, 11, 31, 21) - now) / 60000));
  const days = Math.floor(minutes / 1440); minutes %= 1440;
  return { days, hours: Math.floor(minutes / 60), minutes: minutes % 60 };
}
export function campaignAsset(mode, index) {
  return Object.hasOwn(WINTER_MODES, mode) && CAMPAIGN_KEYS[index]
    ? '/assets/winter/' + mode + '-banner-' + CAMPAIGN_KEYS[index] + '.webp' : null;
}

// Keep the ordinary artwork unloaded while a seasonal image is available.
export function loadBaseArtwork(slide) {
  const image = slide?.querySelector?.('img[data-base-src]');
  if (image?.dataset.baseSrc && !image.getAttribute('src')) image.src = image.dataset.baseSrc;
}

export function loadAllBaseArtwork(document) {
  document?.querySelectorAll?.('#bannerCarousel > .hero-img').forEach(loadBaseArtwork);
}

export function mountWinterSeason(document, window) {
  if (!winterActive(new Date())) { loadAllBaseArtwork(document); return () => {}; }
  const actions = document.querySelector('.header-actions');
  const track = document.querySelector('#bannerCarousel');
  const hero = document.querySelector('#boardSection');
  if (!actions || !track || !hero) { loadAllBaseArtwork(document); return () => {}; }
  let disposeAtmosphere = mountWinterAtmosphere({ document, window });
  let mode = 'fairytale';
  let timeChoice = 'auto';
  const toggle = document.createElement('button');
  toggle.type = 'button'; toggle.className = 'winter-mode-toggle button button-secondary button-small';
  // The inactive state uses the original crystal outline. The seasonal
  // surface supplies the matching artwork through CSS.
  toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5v19M3.8 7.2l16.4 9.6M20.2 7.2 3.8 16.8M12 2.5l-2 2m2-2 2 2m-2 17 2-2m-2 2-2-2-2-2"/></svg>';
  toggle.setAttribute('aria-label', 'Выбрать зимний режим');
  toggle.setAttribute('aria-expanded', 'false');
  const panel = document.createElement('div');
  panel.className = 'winter-mode-panel'; panel.hidden = true;
  panel.setAttribute('role', 'group'); panel.setAttribute('aria-label', 'Зимнее оформление');
  for (const [key, label] of [...Object.entries(WINTER_MODES), ['off', 'Обычное оформление']]) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'button button-secondary'; button.textContent = label;
    button.dataset.winterChoice = key;
    button.addEventListener('click', () => { setMode(key); close(); toggle.focus(); });
    panel.append(button);
  }
  const timePicker = document.createElement('fieldset');
  timePicker.className = 'winter-time-picker';
  const legend = document.createElement('legend'); legend.textContent = 'Время зимнего мира'; timePicker.append(legend);
  const timeButtons = new Map();
  for (const [key, label] of Object.entries(WINTER_TIME_CHOICES)) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'button button-secondary';
    button.textContent = label; button.setAttribute('aria-pressed', String(key === timeChoice));
    button.addEventListener('click', () => {
      timeChoice = key; disposeAtmosphere?.setTimeChoice?.(key);
      for (const [choice, control] of timeButtons) control.setAttribute('aria-pressed', String(choice === key));
    });
    timeButtons.set(key, button); timePicker.append(button);
  }
  panel.append(timePicker);
  actions.prepend(toggle); actions.append(panel);
  const selector = document.createElement('section');
  selector.className = 'hero-slide winter-selector';
  selector.setAttribute('aria-label', 'Выбор зимнего мира');
  const heading = document.createElement('div');
  const kicker = document.createElement('p'); kicker.textContent = 'Волна · ЗИМА 2026/27';
  const headingText = document.createElement('h3'); headingText.textContent = 'Выбери свой зимний мир';
  heading.append(kicker, headingText);
  const cards = document.createElement('div'); cards.className = 'winter-selector-cards';
  const cardArt = {fairytale:'fairytale-diorama.webp', soviet:'soviet-street.webp', evening:'winter-evening.webp'};
  for (const [key, label] of Object.entries(WINTER_MODES)) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'winter-selector-card';
    button.dataset.winterChoice = key;
    const image = document.createElement('img'); image.alt = ''; image.src = '/assets/winter/' + cardArt[key]; image.decoding = 'async';
    const name = document.createElement('span'); name.textContent = label;
    button.append(image, name); button.addEventListener('click', () => setMode(key)); cards.append(button);
  }
  selector.append(heading, cards);
  function syncSelector(enabled) {
    if (enabled && !selector.isConnected) {
      track.prepend(selector);
      track.dispatchEvent(new window.Event('famru:hero-slides-changed'));
      track.scrollTo({ left: 0, behavior: 'instant' });
      track.dispatchEvent(new window.Event('scroll'));
    } else if (!enabled && selector.isConnected) {
      selector.remove();
      track.dispatchEvent(new window.Event('famru:hero-slides-changed'));
    }
  }
  const countdown = document.createElement('section');
  countdown.className = 'winter-countdown'; countdown.setAttribute('aria-label', 'Обратный отсчёт до Нового года');
  const lead = document.createElement('strong');
  const values = document.createElement('span');
  const wish = document.createElement('button');
  wish.type = 'button'; wish.className = 'button button-secondary'; wish.textContent = 'Открыть зимнее пожелание';
  wish.setAttribute('aria-expanded', 'false');
  const message = document.createElement('p'); message.hidden = true;
  const wishes = {fairytale:'Пусть маленькое чудо сегодня начнётся с твоей улыбки.',
    soviet:'Пусть в новом году у каждой мечты найдётся верный спутник.',
    evening:'Пусть рядом найдётся тот, с кем любая дорога станет доброй сказкой.'};
  wish.addEventListener('click', () => {
    message.hidden = !message.hidden;
    message.textContent = message.hidden ? '' : wishes[mode];
    wish.textContent = message.hidden ? 'Открыть зимнее пожелание' : 'Закрыть открытку';
    wish.setAttribute('aria-expanded', String(!message.hidden));
  });
  countdown.append(lead, values, wish, message); hero.append(countdown);
  function close() { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); }
  toggle.addEventListener('click', () => {
    panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden));
  });
  const keydown = event => { if (event.key === 'Escape' && !panel.hidden) { close(); toggle.focus(); } };
  document.addEventListener('keydown', keydown);
  function updateClock() {
    const t = winterCountdown();
    values.textContent = t.days + ' дн. · ' + String(t.hours).padStart(2,'0') + ' ч · ' + String(t.minutes).padStart(2,'0') + ' мин';
  }
  function setMode(next) {
    if (next !== 'off' && !Object.hasOwn(WINTER_MODES, next)) return;
    mode = next;
    if (next === 'off') { disposeAtmosphere?.(); disposeAtmosphere = null; }
    else if (!document.querySelector('.ru-winter-atmosphere')) disposeAtmosphere = mountWinterAtmosphere({ document, window });
    document.body.dataset.winterMode = next;
    if (next !== 'off') disposeAtmosphere?.setTimeChoice?.(timeChoice);
    timePicker.hidden = next === 'off';
    document.body.classList.toggle('ru-winter-active', next !== 'off');
    const layer = document.querySelector('.ru-winter-atmosphere');
    if (layer) layer.hidden = next === 'off';
    countdown.hidden = next === 'off';
    syncSelector(next !== 'off');
    cards.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.winterChoice === next)));
    lead.textContent = 'До зимнего чуда';
    message.hidden = true; message.textContent = ''; wish.setAttribute('aria-expanded','false');
    wish.textContent = 'Открыть зимнее пожелание';
    panel.querySelectorAll('[data-winter-choice]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.winterChoice === next)));
    [...track.querySelectorAll(':scope > .hero-img')].forEach((slide, index) => {
      slide.querySelector('.winter-campaign')?.remove();
      if (next === 'off') delete slide.dataset.campaignDesign;
      else slide.dataset.campaignDesign = String(index % 4);
      slide.classList.toggle('winter-copy-right', next !== 'soviet' && index !== 1 && index !== 9 && !(next === 'evening' && index === 0));
      slide.classList.toggle('has-winter-campaign', next !== 'off' && Boolean(campaignAsset(next,index)));
      if (next === 'off' || !campaignAsset(next,index)) { loadBaseArtwork(slide); return; }
      const overlay = document.createElement('div'); overlay.className = 'winter-campaign';
      const img = document.createElement('img'); img.alt = ''; img.loading = index === 0 ? 'eager' : 'lazy'; img.decoding = 'async';
      if (index === 0) img.fetchPriority = 'high';
      img.addEventListener('error', () => { overlay.remove(); slide.classList.remove('has-winter-campaign'); loadBaseArtwork(slide); }, {once:true});
      img.src = campaignAsset(next,index);
      const copy = document.createElement('div'); copy.className = 'winter-campaign-copy';
      const title = document.createElement('strong'); title.textContent = titles[next][index];
      const detail = document.createElement('span'); detail.textContent = next === 'evening' ? credits[index] : details[index];
      copy.append(title, detail); overlay.append(img, copy); slide.append(overlay);
    });
    updateClock();
  }
  setMode(mode);
  const timer = window.setInterval(updateClock, 60000);
  const expiry = window.setInterval(() => { if (!winterActive(new Date())) dispose(); }, 60000);
  function dispose() {
    window.clearInterval(timer); window.clearInterval(expiry); disposeAtmosphere?.();
    document.removeEventListener('keydown', keydown);
    toggle.remove(); panel.remove(); countdown.remove(); syncSelector(false);
    track.querySelectorAll('.winter-campaign').forEach(el => { el.parentElement.classList.remove('has-winter-campaign'); el.remove(); });
    delete document.body.dataset.winterMode; loadAllBaseArtwork(document);
  }
  return dispose;
}
if (globalThis.document) mountWinterSeason(globalThis.document, globalThis.window);
