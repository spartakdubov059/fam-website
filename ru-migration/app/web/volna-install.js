(() => {
  const dialog = document.querySelector('#volnaInstall');
  const buttons = document.querySelectorAll('.volna-install');
  const native = dialog.querySelector('.vi-native');
  const mode = matchMedia('(display-mode: standalone)');
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(navigator.userAgent);
  let pending, installed = false, busy = false;

  const track = document.querySelector('#bannerCarousel');
  const profile = document.querySelector('#ruInstallProfile');
  const original = profile.innerHTML;
  const key = 'volna.install.preference.v1';
  const read = () => { try { return localStorage.getItem(key); } catch { return null; } };
  let preference = read();
  const slide = document.createElement('section');
  slide.className = 'hero-slide install-slide';
  slide.innerHTML = `
    <button type="button" class="install-open">
      <span class="install-logo" aria-hidden="true"><span class="volna-symbol"></span></span>
      <strong>будь на волне</strong>
      <span>Добавь приложение на главный экран за минуту</span>
      <b>Установить Волну</b>
    </button>
    <button type="button" class="install-dismiss" title="Скрыть рекламу установки" aria-label="Скрыть рекламу установки">×</button>`;
  const already = document.createElement('button');
  already.type = 'button';
  already.className = 'install-already';
  already.textContent = 'Уже установлено';
  dialog.append(already);
  function remember(value) {
    preference = value;
    try { localStorage.setItem(key, value); } catch {}
    sync();
  }
  already.onclick = () => { dialog.close(); remember('installed'); };
  slide.querySelector('.install-dismiss').onclick = () => remember('dismissed');
  slide.querySelector('.install-open').onclick = install;
  function light() {
    const hour = new Date().getHours();
    slide.dataset.light = hour >= 20 || hour < 6 ? 'night' : hour >= 17 ? 'sunset' : 'day';
  }
  function positionSlide() {
    const show = !installed && !mode.matches && !navigator.standalone && !preference;
    const first = track.firstElementChild === slide ? slide.nextElementSibling : track.firstElementChild;
    if (show && first && first.nextElementSibling !== slide) {
      first.after(slide);
    } else if (!show && slide.isConnected) {
      const current = track.querySelector('.is-active');
      const target = current === slide ? slide.nextElementSibling || slide.previousElementSibling : current;
      slide.remove();
      if (target) track.scrollTo({left:target.offsetLeft-track.firstElementChild.offsetLeft,behavior:'instant'});
    } else return;
    // The existing seasonal observer rebuilds indicators on a child-list change.
    track.dispatchEvent(new Event('famru:hero-slides-changed'));
    queueMicrotask(() => track.dispatchEvent(new Event('scroll')));
  }
  new MutationObserver(positionSlide).observe(track, {childList:true});
  track.addEventListener('famru:hero-slides-changed', positionSlide);
  document.addEventListener('visibilitychange', light);
  track.addEventListener('scrollend', light);
  window.addEventListener('storage', e => {
    if (e.key === key || !e.key) { preference = read(); sync(); }
  });
  function sync() {
    const standalone = mode.matches || navigator.standalone === true;
    const hide = installed || standalone || !!preference;
    buttons.forEach(button => { button.hidden = hide; });
    if (!standalone && !installed && preference) {
      profile.hidden = false;
      profile.textContent = 'Инструкция по установке';
    } else profile.innerHTML = original;
    if ((standalone || installed || preference === 'installed') && dialog.open) dialog.close();
    light();
    positionSlide();
  }

  const paths = {
    phone:'M7 2h10v20H7z M11 19h2',
    android:'M4 13a8 8 0 0 1 16 0z M8 6 6 3M16 6l2-3 M9 10h.1M15 10h.1 M5 16v4h14v-4',
    windows:'M3 5l8-1v7H3z M14 4l7-1v8h-7z M3 14h8v6l-8-1z M14 14h7v7l-7-1z',
    mac:'M2 4h20v13H2z M12 17v4 M7 21h10',
    share:'M12 15V2m-4 4 4-4 4 4 M7 10H4v12h16V10h-3',
    download:'M4 5H2v14h20v-6 M8 22h8 M15 2v10m-4-4 4 4 4-4',
    dots:'M12 4v1M12 11v1M12 18v1'
  };
  const icon = key => `<svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
  const devices = {
    phone:['iPhone / iPad — iOS','share','Поделиться',[
      'Открой Волну в Safari.',
      'Нажми «Поделиться». Если кнопки нет, открой меню страницы «…».',
      'Выбери «На экран Домой». Если пункт скрыт, нажми «Править действия».',
      'Включи «Открывать как веб-приложение», если есть такой переключатель. Нажми «Добавить».',
      'Найди значок «Волна» на экране «Домой».']],
    android:['Android','dots','Меню Chrome',[
      'Открой Волну в Chrome.',
      'Нажми три точки ⋮ рядом с адресом сайта.',
      'Выбери «Установить и создать ярлык», «Установить приложение» или «Добавить на главный экран».',
      'Нажми «Установить». Если доступен только ярлык, он может открываться в браузере.',
      'Нажми значок «Волна» на главном экране.']],
    windows:['Windows','download','Установить',[
      'Открой Волну в Chrome или Edge.',
      'Нажми значок установки справа от адреса сайта. В Chrome можно открыть ⋮ → «Транслировать, сохранить, поделиться» → «Установить страницу как приложение».',
      'Подтверди установку кнопкой «Установить».',
      'Открой «Пуск» и введи «Волна».',
      'Чтобы оставить значок внизу экрана, нажми на него правой кнопкой и выбери «Закрепить на панели задач».']],
    mac:['macOS','share','Поделиться',[
      'Открой Волну в Safari на Mac.',
      'Нажми «Поделиться» на панели Safari.',
      'Выбери «Добавить в Dock».',
      'Проверь название «Волна» и нажми «Добавить».',
      'Нажми значок Волны в панели Dock.']]
  };
  const local = ios ? 'phone' : android ? 'android' : /Mac/.test(navigator.platform) ? 'mac' : 'windows';
  const find = selector => dialog.querySelector(selector);
  let selected;
  function refreshNative() {
    native.hidden = !(pending && selected === local && !ios && !busy);
  }
  function guide(key) {
    selected = key;
    find('.vi-picker').hidden = !!key;
    find('.vi-guide').hidden = find('.vi-back').hidden = !key;
    dialog.setAttribute('aria-labelledby', key ? 'vi-device' : 'volnaInstallTitle');
    if (key) {
      const [name, symbol, label, steps] = devices[key];
      find('#vi-device').textContent = name;
      find('.vi-action').innerHTML = icon(symbol) + label;
      find('.vi-screen').classList.toggle('wide', key === 'windows' || key === 'mac');
      find('ol').replaceChildren(...steps.map(text => {
        const li = document.createElement('li');
        li.textContent = text;
        return li;
      }));
    }
    refreshNative();
    if (!dialog.open) dialog.showModal();
    find(key ? '.vi-back' : '.vi-devices button').focus({preventScroll:true});
    dialog.scrollTop = 0;
  }
  for (const key of [local, ...Object.keys(devices).filter(k => k !== local)]) {
    const button = document.createElement('button');
    button.dataset.device = key;
    button.innerHTML = icon(key) + devices[key][0] + '<span aria-hidden="true">›</span>';
    button.onclick = () => guide(key);
    find('.vi-devices').append(button);
  }
  find('.vi-back').onclick = () => guide();
  find('.vi-done').onclick = () => dialog.close();

  async function install(click) {
    if (busy) return;
    if (click.currentTarget !== native) return guide();
    if (!pending || native.hidden) return;
    const event = pending;
    pending = null;
    busy = true;
    refreshNative();
    if (dialog.open) dialog.close();
    try {
      await event.prompt();
      await event.userChoice;
    } catch {
      if (!profile.hidden) guide(selected);
    } finally {
      busy = false;
      refreshNative();
    }
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    pending = event;
    refreshNative();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    remember("installed");
    pending = null;
    sync();
  });
  window.addEventListener('pageshow', sync);
  mode.addEventListener?.('change', sync);
  buttons.forEach(button => button.addEventListener('click', install));
  native.addEventListener('click', install);
  dialog.querySelector('form button').addEventListener('click', event => { event.preventDefault(); dialog.close(); });
  sync();
})();
