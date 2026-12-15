(() => {
  "use strict";

  const config = window.FAMHolidayConfig || { enabled: false, defaultConcept: null, emergencyOff: true };
  const concepts = {
    fairytale: {
      name: "Новогодняя сказка",
      title: "Новогодняя сказка",
      description: "Таинственный лес, тёплые огни и зимнее чудо в духе «Морозко».",
      art: "./holiday-preview/assets/fairytale-diorama.webp",
      garland: "./holiday-preview/assets/garland.svg",
      caption: "Зимняя сказка"
    },
    soviet: {
      name: "Новый год по-советски",
      title: "Праздник в тёплом свете",
      description: "Ёлочные игрушки, школьные традиции и ожидание чуда.",
      art: "./holiday-preview/assets/soviet-street.webp",
      garland: "./holiday-preview/assets/garland-soviet.svg",
      caption: "Новый год по-советски"
    },
    evening: {
      name: "Зимний вечер",
      title: "Зимний вечер",
      description: "«Буря мглою небо кроет…» — вьюга снаружи, тёплый свет в доме.",
      art: "./holiday-preview/assets/winter-evening.webp",
      garland: "./holiday-preview/assets/garland-winter.svg",
      caption: "Зимний вечер"
    }
  };
  const url = new URL(window.location.href);
  const requestedMode = url.searchParams.get("fam-holiday");
  const queryMode = requestedMode === "cinematic" ? "soviet" : (requestedMode === "youth" ? "evening" : requestedMode);
  // A hosted sandbox is always a preview session; the default URL must show the update,
  // while production remains controlled exclusively by the seasonal config.
  const previewSession = window.FAMPreviewSandbox === true;
  const queryPreview = previewSession && (Object.hasOwn(concepts, queryMode) || queryMode === "off");
  const designPreview = previewSession;
  const demoMode = previewSession && Boolean(window.FAMPreviewDemoData) && new URLSearchParams(window.location.search).get("fam-demo") === "1";
  const initialMode = config.emergencyOff ? "off" : (
    queryPreview ? queryMode : (previewSession ? (Object.hasOwn(concepts, config.defaultConcept) ? config.defaultConcept : "fairytale") : (config.enabled && Object.hasOwn(concepts, config.defaultConcept) ? config.defaultConcept : "off"))
  );
  const season = window.FamHolidaySeason;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let mode = "off";
  let snowEnabled = !reduceMotion.matches;
  let activeController = null;
  let rafId = 0;
  let expiryId = 0;
  let statusTimer = 0;
  let countdownTimer = 0;
  let bannerThemeFrame = 0;
  let countdownEl = null;
  let flakes = [];
  let sparks = [];
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let wind = 0;
  let targetWind = 0;
  let previousFrame = 0, filterDebt = 0, recoveredAt = 0;
  let resizeFrame = 0;
  let snowCanvas = null;
  let snowContext = null;
  let sparkCanvas = null;
  let sparkContext = null;
  let atmosphere = null;
  let worldEventClearTimer = 0;
  let snowDensity = 0;
  let targetSnowDensity = 0;
  let weatherTimer = 0;
  let weatherState = "steady";
  let slowFrameStreak = 0;
  let stableSince = 0;
  let particleLimit = 112;
  let baseParticleLimit = 112;
  let demoPanel = null;
  let timeOverride = null;
  let timeUpdateTimer = 0;
  let daytimeResizeAttached = false;
  const dayParts = ["morning", "day", "evening", "night"];
  const dayPartLabels = { morning: "Утро", day: "День", evening: "Вечер", night: "Ночь" };
  const daytimeArtwork = { fairytale: "fairytale", soviet: "soviet", evening: "evening" };
  const eventAllowList = new Set(["fairy-lights","enchanted-glow","shooting-star","vintage-lights","vintage-shimmer","warm-glow","window-glow","moon-cloud","snow-gust","footprints","chimney-glow"]);
  const snowWeather = {
    fairytale: [
      { name: "light", density: .22, wind: 7, weight: 3 },
      { name: "steady", density: .46, wind: 12, weight: 6 },
      { name: "soft-flurry", density: .66, wind: 22, weight: 2, vortex: .08 },
      { name: "heavy", density: .84, wind: 18, weight: 1, vortex: .12 },
      { name: "quiet", density: .08, wind: 3, weight: 1 }
    ],
    soviet: [
      { name: "light", density: .2, wind: 9, weight: 2 },
      { name: "steady", density: .5, wind: 15, weight: 6 },
      { name: "wind-gust", density: .78, wind: 34, weight: 2 },
      { name: "heavy", density: .9, wind: 19, weight: 1 },
      { name: "quiet", density: .08, wind: 4, weight: 1 }
    ],
    evening: [
      { name: "light", density: .18, wind: 8, weight: 3 },
      { name: "steady", density: .42, wind: 18, weight: 4 },
      { name: "wind-vortex", density: .58, wind: 42, weight: 2, vortex: .22 },
      { name: "heavy", density: .78, wind: 29, weight: 1, vortex: .14 },
      { name: "lull", density: .035, wind: 2, weight: 2 }
    ]
  };

  // Winter Snow Engine: shared states with different wind exposure.
  let swirl = null;
  for (const [theme, states] of Object.entries(snowWeather)) {
    const exposure = theme === "evening" ? 1.15 : theme === "soviet" ? 1 : .72;
    const add = (name,density,wind,weight=1) => states.push({name,density,wind:wind*exposure,weight});
    add("calm",.31,5,2);
    add("spindrift",.42,36);
    add("blizzard",.96,68);
    if (!states.some(s=>s.name==="wind-gust")) add("wind-gust",.56,44);
    if (!states.some(s=>s.name==="wind-vortex")) add("wind-vortex",.62,24);
  }

  function chooseWeatherState() {
    const source = snowWeather[mode] || snowWeather.fairytale;
    const profile = source.length > 1 ? source.filter((item) => item.name !== weatherState) : source;
    const total = profile.reduce((sum, item) => sum + item.weight, 0);
    let pick = Math.random() * total;
    for (const item of profile) {
      pick -= item.weight;
      if (pick <= 0) return item;
    }
    return profile[0];
  }

  function applyWeatherState(state) {
    weatherState = state.name;
    targetSnowDensity = state.density;
    const direction = Math.random() < .5 ? -1 : 1;
    targetWind = direction * random(state.wind * .38, state.wind);
    if (atmosphere) atmosphere.dataset.weather = state.name;
    swirl = state.name === "wind-vortex" ? {
      x:random(.28,.72)*width,y:random(.38,.74)*height,
      radius:Math.min(width,height)*.32,start:performance.now(),direction
    } : null;
    atmosphere?.style.setProperty("--smoke-wind",targetWind*.56+"px");
  }

  function scheduleWeather(delay = random(24_000, 52_000)) {
    window.clearTimeout(weatherTimer);
    if (mode === "off" || document.hidden || reduceMotion.matches) return;
    weatherTimer = window.setTimeout(() => {
      if (mode === "off" || document.hidden || reduceMotion.matches) return;
      applyWeatherState(chooseWeatherState());
      scheduleWeather(weatherState === "blizzard" ? random(6800,10500) : random(15000,31000));
    }, delay);
  }

  function beginWeather() {
    if (mode === "off") return;
    const initial = ({ fairytale: .38, soviet: .46, evening: .34 })[mode] || .38;
    snowDensity = targetSnowDensity = initial;
    wind = 0;
    targetWind = ({ fairytale: 8, soviet: 13, evening: 10 })[mode] || 8;
    swirl = null;
    weatherState = "steady";
    if (atmosphere) atmosphere.dataset.weather = weatherState;
    scheduleWeather(random(4500, 8000));
  }
  function setWorldEvent(name, duration = 7000) {
    if (!atmosphere || mode === "off") return false;
    window.clearTimeout(worldEventClearTimer);
    if (!eventAllowList.has(name)) {
      atmosphere.removeAttribute("data-event");
      atmosphere.removeAttribute("data-weather");
      atmosphere.dataset.weather = weatherState;
      return name == null;
    }
    atmosphere.dataset.event = name;
    const storm = name === "snow-gust";
    if (storm) {
      atmosphere.dataset.weather = "wind-gust";
      targetWind = (Math.random() < .5 ? -1 : 1) * random(30, 48);
      targetSnowDensity = mode === "evening" ? .64 : .82;
      weatherState = "wind-gust";
    } else if (name === "moon-cloud") atmosphere.dataset.weather = "clouded";
    if (duration > 0) worldEventClearTimer = window.setTimeout(() => setWorldEvent(null, 0), duration);
    return true;
  }
  function stopAmbient() {
    clearTimeout(worldEventClearTimer);
    if (atmosphere) { atmosphere.removeAttribute("data-event"); atmosphere.removeAttribute("data-weather"); }
    window.clearTimeout(weatherTimer);
    targetWind = 0;
  }
  let scene = null;
  let carouselObserver = null;
  let feedbackObserver = null;
  let tools = null;
  let modeToggle = null;
  let status = null;
  let selectorSlide = null;

  const countdownTarget = Date.UTC(2026, 11, 31, 21, 0, 0); // 2027-01-01 00:00 Moscow (UTC+3)
  const countdownCopy = {
    fairytale: { lead: "До зимнего чуда" },
    soviet: { lead: "До боя курантов" },
    evening: { lead: "До зимней полуночи" }
  };
  const winterWishes = {
    fairytale: ["Пусть рядом найдётся тот, с кем любая дорога станет доброй сказкой.", "Пусть маленькое чудо сегодня начнётся с твоей улыбки.", "Пусть в новом году у каждой мечты найдётся верный спутник."],
    soviet: ["Пусть в доме будет тепло, за столом — друзья, а впереди — добрый год!", "Счастья, здоровья и побольше радостных встреч в новом году!", "Пусть каждый день приносит хорошие новости и поводы собраться вместе!"],
    evening: ["Пусть зимний вечер принесёт покой, а новый день — светлую надежду.", "Пусть за окном кружится снег, а дома всегда ждут тепло и добрые слова.", "Пусть тихий огонёк вдохновения согревает тебя всю зиму."]
  };
  const getCountdown = (now = Date.now()) => {
    let seconds = Math.max(0, Math.floor((countdownTarget - Number(now)) / 1000));
    const days = Math.floor(seconds / 86400); seconds -= days * 86400;
    const hours = Math.floor(seconds / 3600); seconds -= hours * 3600;
    const minutes = Math.floor(seconds / 60); seconds -= minutes * 60;
    return { days, hours, minutes, seconds, complete: Number(now) >= countdownTarget };
  };

  const seasonActive = () => !season || season.isHolidaySeasonActive(new Date());
  const random = (min, max) => min + Math.random() * (max - min);

  function localDayPart(date = new Date()) {
    const hour = date.getHours();
    if (hour >= 5 && hour < 10) return "morning";
    if (hour >= 10 && hour < 17) return "day";
    if (hour >= 17 && hour < 21) return "evening";
    return "night";
  }

  function setTimeOfDay(value = "auto") {
    timeOverride = dayParts.includes(value) ? value : null;
    const current = timeOverride || localDayPart();
    document.body.dataset.famHolidayTime = current;
    if (atmosphere) atmosphere.dataset.time = current;
    if (scene) scene.dataset.time = current;
    if (current === "night") atmosphere?.style.removeProperty("--holiday-current-wallpaper");
    syncDaytimeArtwork();
    if (demoPanel) {
      demoPanel.querySelectorAll("[data-fam-holiday-time-choice]").forEach((button) => {
        const selected = button.dataset.famHolidayTimeChoice === (timeOverride || "auto");
        button.setAttribute("aria-pressed", String(selected));
      });
      const currentLabel = demoPanel.querySelector(".fam-holiday-time-current");
      if (currentLabel) currentLabel.textContent = `Сейчас: ${dayPartLabels[current]}${timeOverride ? " · вручную" : " · по местному времени"}`;
    }
    if (mode !== "off" && !timeOverride && !timeUpdateTimer) {
      timeUpdateTimer = window.setTimeout(() => {
        timeUpdateTimer = 0;
        setTimeOfDay("auto");
      }, 60_000);
    } else if (timeOverride && timeUpdateTimer) {
      window.clearTimeout(timeUpdateTimer);
      timeUpdateTimer = 0;
    }
    return current;
  }

  function daytimeArtworkSource(concept) {
    if (!daytimeArtwork[concept]) return "";
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    // Keep scene art, window masks and the selected wallpaper on the same
    // composition. Tablet artwork is the active source from 2:3 through 4:3.
    const format = aspect <= 2 / 3 ? "mobile" : (aspect <= 4 / 3 ? "tablet" : "wide");
    return `./holiday-preview/assets/time-of-day/${concept}-day-${format}.webp`;
  }

  function syncDaytimeArtwork() {
    if (!atmosphere || !["morning", "day"].includes(atmosphere.dataset.time) || mode === "off") return;
    const image = atmosphere.querySelector(".fam-holiday-day-art");
    if (!image) return;
    const source = daytimeArtworkSource(mode);
    if (!source) return;
    if (image.dataset.requested === source && image.dataset.asset === source && image.complete && image.naturalWidth > 0) {
      atmosphere.style.setProperty("--holiday-current-wallpaper", `url("${source}")`);
      image.classList.add("is-ready");
      return;
    }
    image.dataset.requested = source;
    atmosphere.style.removeProperty("--holiday-current-wallpaper");
    image.classList.remove("is-ready");
    const preload = new Image();
    preload.onload = () => {
      if (!image.isConnected || image.dataset.requested !== source || !["morning", "day"].includes(atmosphere.dataset.time)) return;
      image.src = source;
      image.dataset.asset = source;
      atmosphere.style.setProperty("--holiday-current-wallpaper", `url("${source}")`);
      requestAnimationFrame(() => image.classList.add("is-ready"));
    };
    preload.onerror = () => { if (image.dataset.requested === source) image.dataset.requested = ""; };
    preload.src = source;
  }

  function ensureCountdown() {
    const hero = document.querySelector("#boardSection .hero-wrap");
    if (!hero) return;
    if (!countdownEl) {
      countdownEl = document.createElement("section");
      countdownEl.className = "fam-holiday-countdown";
      countdownEl.setAttribute("aria-label", "Обратный отсчёт до Нового года");
      countdownEl.innerHTML = '<div class="fam-countdown-heading"><span class="fam-countdown-lead"></span><span class="fam-countdown-note" aria-hidden="true"></span></div><div class="fam-countdown-values" aria-hidden="true"><span><b data-count="days">0</b><i>дн.</i></span><span><b data-count="hours">00</b><i>ч</i></span><span><b data-count="minutes">00</b><i>мин</i></span></div><div class="fam-wish-card" data-open="false"><span class="fam-wish-seal" aria-hidden="true">✦</span><button class="fam-countdown-message" type="button" aria-expanded="false">Открыть зимнее пожелание</button><p class="fam-countdown-expanded" hidden></p></div>';
      countdownEl.querySelector(".fam-countdown-message").addEventListener("click", () => {
        const button = countdownEl.querySelector(".fam-countdown-message");
        const details = countdownEl.querySelector(".fam-countdown-expanded");
        const expanded = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(expanded));
        const card = countdownEl.querySelector(".fam-wish-card");
        card.dataset.open = String(expanded);
        if (expanded) {
          const key = `fam-winter-wish-${mode}`;
          let wish = "";
          try { wish = localStorage.getItem(key) || ""; } catch {}
          if (!wish) {
            const options = winterWishes[mode] || winterWishes.fairytale;
            // Stable per browser, but contains no account or personal information.
            let id = "";
            try { id = localStorage.getItem("fam-winter-wish-id") || ""; if (!id) { id = `${Date.now()}-${Math.random()}`; localStorage.setItem("fam-winter-wish-id", id); } } catch { id = `${Date.now()}`; }
            let hash = 0; for (const char of `${id}:${mode}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
            wish = options[hash % options.length];
            try { localStorage.setItem(key, wish); } catch {}
          }
          details.textContent = wish;
          details.hidden = false;
          button.textContent = "Закрыть открытку";
        } else {
          details.hidden = true;
          details.textContent = "";
          button.textContent = "Открыть зимнее пожелание";
        }
      });
    }
    if (countdownEl.parentNode !== hero) hero.append(countdownEl);
  }

  function updateCountdown() {
    window.clearTimeout(countdownTimer);
    if (mode === "off" || document.hidden) return;
    ensureCountdown();
    if (!countdownEl) return;
    if (countdownEl.dataset.mode && countdownEl.dataset.mode !== mode) {
      countdownEl.querySelector(".fam-countdown-message").setAttribute("aria-expanded", "false");
      countdownEl.querySelector(".fam-countdown-message").textContent = "Открыть зимнее пожелание";
      countdownEl.querySelector(".fam-countdown-expanded").textContent = "";
      countdownEl.querySelector(".fam-countdown-expanded").hidden = true;
      countdownEl.querySelector(".fam-wish-card").dataset.open = "false";
    }
    countdownEl.dataset.mode = mode;
    const copy = countdownCopy[mode];
    countdownEl.querySelector(".fam-countdown-lead").textContent = copy.lead;
    const remaining = getCountdown();
    countdownEl.querySelector('[data-count="days"]').textContent = String(remaining.days);
    countdownEl.querySelector('[data-count="hours"]').textContent = String(remaining.hours).padStart(2, "0");
    countdownEl.querySelector('[data-count="minutes"]').textContent = String(remaining.minutes).padStart(2, "0");
    if (!countdownEl.querySelector(".fam-wish-card")?.dataset.open || countdownEl.querySelector(".fam-wish-card")?.dataset.open === "false")
      countdownEl.querySelector(".fam-countdown-expanded").textContent = "";
    // Stop the clock at the new year and use minute precision before then.
    if (remaining.complete) { countdownTimer = 0; return; }
    countdownTimer = window.setTimeout(updateCountdown, 60_000 - (Date.now() % 60_000));
  }

  function announce(message) {
    if (!status) return;
    status.textContent = message;
    status.hidden = false;
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => { if (status) status.hidden = true; }, 2200);
  }

  function updateBannerTheme(nextMode) {
    const brand = "Волна";
    // The current carousel contains the 11 Volna school campaigns. Give each
    // campaign its own seasonal artwork slot and explanatory line so holiday
    // mode preserves what every school banner is about.
    const volnaCampaigns = {
      "01": { artwork: "banner-original-1", detail: "Сообщество лицея, где каждый находит своих." },
      "02": { artwork: "banner-original-2", detail: "Радиостудия: голос лицея, истории, музыка и интервью." },
      "03": { artwork: "banner-original-3", detail: "Маршруты, прогулки и природа вокруг лицея." },
      "04": { artwork: "banner-original-4", detail: "Ученический совет: идеи учеников становятся общими решениями." },
      "05": { artwork: "banner-original-5", detail: "КиноДумка: смотрим кино и обсуждаем его вместе." },
      "06": { artwork: "banner-original-6", detail: "Лицейский формат: сцена для встреч и школьных событий." },
      "07": { artwork: "banner-clean-1", detail: "Тихая встреча школьного сообщества после уроков." },
      "08": { artwork: "banner-clean-4", detail: "Лига внешкольных достижений: творчество, волонтёрство, наука и спорт." },
      "10": { artwork: "banner-clean-5", detail: "Открывай новое: исследуй школьный двор и мир вокруг." },
      "11": { artwork: "banner-clean-2", detail: "Лицей в объективе: фотоаппарат и кадры школьных историй." },
      "12": { artwork: "banner-clean-6", detail: "Агрегатор счастья: волонтёрский отряд и добрые дела." }
    };
    const campaignCopy = {
      'banner-original-1': [`${brand} ближе, чем кажется`, 'Это не просто сообщество. Это — мы.'],
      'banner-original-2': [`${brand} ближе к медиа`, 'Школьный медиацентр. Снимаем, пишем, создаём.'],
      'banner-original-3': [`${brand} ближе к природе`, 'Походы, новые маршруты, лучшие компании.'],
      'banner-original-4': [`${brand} ближе к знаниям`, 'Учёба, проекты, развитие, которое вдохновляет.'],
      'banner-original-5': [`${brand} ближе к творчеству`, 'Идеи, проекты, люди, которые вдохновляют.'],
      'banner-original-6': [`${brand} ближе к событиям`, 'Концерты, квизы, встречи, мероприятия. Всегда рядом.'],
      'banner-clean-1': ['Найди своих', 'Общайся, обменивайся, создавай вместе.'],
      'banner-clean-2': ['Анонсы и события', 'Мероприятия, активности, жизнь школы.'],
      'banner-clean-3': ['Вещи и услуги', 'Покупай, продавай, обменивайся.'],
      'banner-clean-4': ['Учёба и развитие', 'Материалы, помощь, проекты.'],
      'banner-clean-5': ['Творчество и идеи', 'Делись проектами, находи единомышленников.'],
      'banner-clean-6': ['Ученический совет', 'Инициативы, помощь, развитие школьной жизни.']
    };
    const seasonalTitles = {
      fairytale: ['Там, где дружба зажигает звёзды', 'У каждой истории есть свой огонёк', 'За тропой открывается чудо', 'Открой страницу зимних открытий', 'Из искры рождается сказка', 'Вечер, в котором встречаются чудеса', 'Вместе теплее даже в метель', 'Новости из нашего зимнего мира', 'Пусть нужные вещи находят хозяев', 'Каждое открытие — маленькое волшебство', 'Идеи расправляют снежные крылья', 'Добрые дела освещают путь'],
      soviet: ['В Новый год — с друзьями!', 'Кадр за кадром — к новым историям!', 'В добрый путь, к зимним открытиям!', 'Новый год — новые знания!', 'Мастерская праздничных идей', 'На огонёк! Встречаем праздник вместе', 'Пусть друзей становится больше!', 'Новогодняя школьная афиша', 'Полезные вещи — в добрые руки', 'Учиться, мечтать, открывать!', 'Творческим идеям — зелёный свет!', 'Добрые дела — общая забота'],
      evening: [
        ['Здравствуй, гостья-зима!\nПросим милости к нам', 'И. С. Никитин'],
        ['Мама! глянь-ка из окошка —\nЗнать, вчера недаром кошка', 'А. А. Фет'],
        ['Под голубыми небесами\nВеликолепными коврами,', 'А. С. Пушкин'],
        ['Чудная картина,\nКак ты мне родна:', 'А. А. Фет'],
        ['Буря мглою небо кроет,\nВихри снежные крутя;', 'А. С. Пушкин'],
        ['Серебро, огни и блёстки, —\nЦелый мир из серебра!', 'В. Я. Брюсов'],
        ['Поёт зима — аукает,\nМохнатый лес баюкает', 'С. А. Есенин'],
        ['Чародейкою Зимою\nОколдован, лес стоит —', 'Ф. И. Тютчев'],
        ['Белый снег, пушистый\nВ воздухе кружится', 'И. З. Суриков'],
        ['Сквозь волнистые туманы\nПробирается луна,', 'А. С. Пушкин'],
        ['Белая берёза\nПод моим окном', 'С. А. Есенин'],
        ['На печальные поляны\nЛьет печально свет она.', 'А. С. Пушкин']
      ]
    };
    const campaignOrder = [...Array.from({ length: 6 }, (_, i) => `banner-original-${i + 1}`), ...Array.from({ length: 6 }, (_, i) => `banner-clean-${i + 1}`)];
    const artwork = {
      fairytale: ["./holiday-preview/assets/overlays/fairytale-a.webp", "./holiday-preview/assets/overlays/fairytale-b.webp"],
      soviet: ["./holiday-preview/assets/overlays/soviet-a.webp", "./holiday-preview/assets/overlays/soviet-b.webp"],
      evening: ["./holiday-preview/assets/overlays/evening-a.webp", "./holiday-preview/assets/overlays/evening-b.webp"]
    };
    const banner = document.querySelector("#bannerCarousel");
    if (!banner) return;
    document.body.dataset.famHolidayMode = nextMode;
    const carouselStep = (banner.firstElementChild?.getBoundingClientRect().width || 1) + 14;
    const activeSlideIndex = Math.round(banner.scrollLeft / carouselStep);
    banner.querySelectorAll(":scope > .hero-slide.hero-img").forEach((slide) => {
      const campaignBase = slide.querySelector(':scope > img:not(.fam-holiday-banner-art)');
      if (campaignBase) {
        const original = campaignBase.dataset.famCampaignOriginal || campaignBase.getAttribute('src');
        campaignBase.dataset.famCampaignOriginal = original;
        const legacyName = original.match(/(banner-(?:original|clean)-[1-6])\.webp(?:\?.*)?$/)?.[1];
        const volnaMatch = original.match(/volna-banner-(\d{2})\.jpg(?:\?.*)?$/i);
        const volnaCampaign = volnaMatch ? volnaCampaigns[volnaMatch[1]] : null;
        const name = legacyName || volnaCampaign?.artwork;
        if (name && (campaignCopy[name] || volnaCampaign)) {
          const desiredMode = nextMode;
          slide.dataset.famCampaignRequested = desiredMode;
          const clearCampaign = () => {
            slide.classList.remove('has-fam-campaign');
            slide.querySelector(':scope > .fam-campaign-copy')?.remove();
          };
          if (desiredMode === 'off') {
            clearCampaign();
            if (campaignBase.getAttribute('src') !== original) campaignBase.setAttribute('src', original);
          } else {
            const src = `./holiday-preview/assets/campaign/${desiredMode}-${name}.webp`;
            const slideIndex = Array.prototype.indexOf.call(banner.children, slide);
            if (Math.abs(slideIndex - activeSlideIndex) > 1 && campaignBase.dataset.famCampaignRendered !== desiredMode) {
              slide.dataset.famCampaignLazySource = src;
            } else if ((campaignBase.dataset.famCampaignRendered !== desiredMode || campaignBase.getAttribute("src") !== src) && campaignBase.dataset.famCampaignLoading !== desiredMode) {
            slide.dataset.famCampaignLazySource = "";
            campaignBase.dataset.famCampaignLoading = desiredMode;
            const preload = new Image();
            preload.onload = () => {
              if (!slide.isConnected) return;
              if (slide.dataset.famCampaignRequested !== desiredMode) {
                if (campaignBase.dataset.famCampaignLoading === desiredMode) campaignBase.dataset.famCampaignLoading = "";
                return;
              }
              campaignBase.setAttribute('src', src);
              let copy = slide.querySelector(':scope > .fam-campaign-copy');
              if (!copy) { copy = document.createElement('div'); copy.className = 'fam-campaign-copy'; slide.append(copy); }
              copy.removeAttribute('aria-hidden');
              copy.replaceChildren();
              const index = campaignOrder.indexOf(name);
              const text = seasonalTitles[desiredMode]?.[index];
              slide.dataset.campaignDesign = String(index % 4);
              slide.dataset.campaignNumber = String(index);
              const title = document.createElement('strong'); title.textContent = Array.isArray(text) ? text[0] : (text || campaignCopy[name][0]);
              const detail = document.createElement('span'); detail.textContent = desiredMode === "evening" ? "" : (volnaCampaign?.detail || campaignCopy[name][1]);
              if (Array.isArray(text)) {
                const credit = document.createElement('small'); credit.textContent = text[1]; title.append(credit);
              }
              copy.append(title);
              if (desiredMode !== "evening") copy.append(detail);
              slide.querySelector(':scope > .fam-campaign-media-copy')?.remove();
              const copyRight = desiredMode !== 'soviet' && name !== 'banner-original-2' && name !== 'banner-clean-2' && !(desiredMode === 'evening' && name === 'banner-original-1');
              slide.classList.toggle('fam-campaign-copy-right', copyRight);
              slide.classList.toggle('fam-campaign-light-art', desiredMode === 'evening' && name !== 'banner-original-2');
              slide.classList.add('has-fam-campaign');
              campaignBase.dataset.famCampaignRendered = desiredMode;
              campaignBase.dataset.famCampaignLoading = "";
            };
            preload.onerror = () => {
              if (campaignBase.dataset.famCampaignLoading === desiredMode) campaignBase.dataset.famCampaignLoading = "";
              if (slide.dataset.famCampaignRequested !== desiredMode) return;
              clearCampaign();
              if (campaignBase.getAttribute('src') !== original) campaignBase.setAttribute('src', original);
            };
            preload.src = src;
            }
          }
        }
      }
      const pending = slide.querySelector(":scope > .fam-holiday-banner-art.is-entering");
      if (nextMode !== "off" && pending?.dataset.asset === artwork[nextMode].join("|")) return;
      pending?.remove();
      const current = slide.querySelector(":scope > .fam-holiday-banner-art:not(.is-entering):not(.is-leaving)");
      if (nextMode === "off") {
        slide.querySelectorAll(":scope > .fam-holiday-banner-art").forEach((accent) => accent.remove());
        return;
      }
      const assets = artwork[nextMode];
      const asset = assets.join("|");
      if (current?.dataset.asset === asset) return;
      const incoming = document.createElement("div");
      incoming.className = "fam-holiday-banner-art is-entering";
      incoming.classList.add(`fam-holiday-banner-art--${nextMode}`);
      incoming.dataset.asset = asset;
      incoming.setAttribute("aria-hidden", "true");
      const parts = ["tl", "br"].map((corner) => {
        const image = document.createElement("img");
        image.className = `fam-holiday-banner-art-${corner}`;
        image.alt = "";
        image.decoding = "async";
        image.loading = "lazy";
        return image;
      });
      parts.forEach((image) => incoming.append(image));
      let loaded = 0;
      const finish = () => {
        loaded += 1;
        if (loaded < parts.length) return;
        requestAnimationFrame(() => {
          incoming.classList.remove("is-entering");
          if (current) {
            current.classList.add("is-leaving");
            window.setTimeout(() => current.remove(), reduceMotion.matches ? 0 : 600);
          }
        });
      };
      parts.forEach((image) => {
        image.addEventListener("load", finish, { once: true });
        image.addEventListener("error", finish, { once: true });
      });
      slide.append(incoming);
      parts.forEach((image, index) => { image.src = assets[index]; });
    });
  }

  function svgIcon(name) {
    const paths = {
      star: '<path d="m12 2.8 2.4 6.1 6.6.4-5.1 4.2 1.7 6.4L12 16.4l-5.6 3.5 1.7-6.4L3 9.3l6.6-.4L12 2.8Z"/>',
      ornament: '<path d="M9 5h6M10 3h4v2h-4zM12 5c-4.1 0-7 3.1-7 7s2.9 7 7 7 7-3 7-7-2.9-7-7-7Z"/><path d="M8 12h8M12 8v8"/>',
      crystal: '<path d="M12 2.5v19M3.8 7.2l16.4 9.6M20.2 7.2 3.8 16.8M12 2.5l-2 2m2-2 2 2m-2 17 2-2m-2 2-2-2"/>'
    };
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
  }

  function ensureUI() {
    const hero = document.querySelector("#boardSection .hero-wrap");
    if (!hero) return;
    if (!atmosphere) {
      atmosphere = document.createElement("div");
      atmosphere.className = "fam-holiday-atmosphere";
      atmosphere.setAttribute("aria-hidden", "true");
      document.body.prepend(atmosphere);
    }
    if (!daytimeResizeAttached) {
      window.addEventListener("resize", () => {
        const source = daytimeArtworkSource(mode);
        const image = atmosphere?.querySelector(".fam-holiday-day-art");
        if (image && source !== image.dataset.requested && ["morning", "day"].includes(atmosphere.dataset.time)) syncDaytimeArtwork();
      }, { passive: true });
      daytimeResizeAttached = true;
    }
    if (!atmosphere.querySelector(".fam-holiday-time-layers")) {
      const dayArt = document.createElement("img");
      dayArt.className = "fam-holiday-day-art";
      dayArt.alt = "";
      dayArt.decoding = "async";
      dayArt.setAttribute("aria-hidden", "true");
      atmosphere.append(dayArt);
      const timeLayers = document.createElement("div");
      timeLayers.className = "fam-holiday-time-layers";
      timeLayers.setAttribute("aria-hidden", "true");
      dayParts.forEach((part) => {
        const layer = document.createElement("span");
        layer.className = `fam-holiday-time-layer fam-holiday-time--${part}`;
        timeLayers.append(layer);
      });
      atmosphere.append(timeLayers);
    }
    if (!tools) {
      tools = document.createElement("section");
      tools.className = "fam-holiday-tools";
      tools.hidden = true;
      tools.setAttribute("aria-label", "Выбор новогоднего оформления");
      tools.innerHTML = '<span class="fam-holiday-tools-label">Выберите зимнее оформление</span>' +
        Object.entries(concepts).map(([key, item]) => `<button type="button" class="fam-holiday-choice" data-fam-holiday-mode="${key}" aria-pressed="false">${item.name}</button>`).join("");
      tools.addEventListener("click", (event) => {
        const button = event.target.closest("button");
        if (!button || button.disabled) return;
        setMode(button.dataset.famHolidayMode);
        tools.hidden = true;
        modeToggle?.setAttribute("aria-expanded", "false");
      });
      const actions = document.querySelector(".header-actions");
      if (actions && !modeToggle) {
        modeToggle = document.createElement("button");
        modeToggle.type = "button";
        modeToggle.className = "fam-holiday-mode-toggle";
        modeToggle.setAttribute("aria-label", "Выбрать зимний режим");
        modeToggle.setAttribute("aria-expanded", "false");
        modeToggle.innerHTML = svgIcon("crystal");
        modeToggle.hidden = !(designPreview || config.enabled);
        modeToggle.addEventListener("click", () => {
          tools.hidden = !tools.hidden;
          modeToggle.setAttribute("aria-expanded", String(!tools.hidden));
        });
        actions.prepend(modeToggle);
      }

    }
    if (designPreview) ensureSelectorSlide(hero);
    ensureCountdown();

    if (!scene) {
      scene = document.createElement("section");
      scene.className = "hero-slide fam-holiday-scene";
      scene.setAttribute("aria-labelledby", "famHolidayTitle");
      scene.innerHTML = '<img class="fam-holiday-scene-art" alt="" decoding="async" fetchpriority="low">' +
        '<img class="fam-holiday-garland" src="./holiday-preview/assets/garland.svg" alt="" aria-hidden="true">' +
        '<div class="fam-holiday-scene-copy"><p class="fam-holiday-kicker">Волна · новогодняя история</p><h2 id="famHolidayTitle"></h2><p class="fam-holiday-description"></p></div>' +
        '<div class="fam-holiday-ornaments" role="group" aria-label="Интерактивные праздничные украшения">' +
        `<button type="button" class="fam-holiday-ornament" aria-label="Зажечь звезду" aria-pressed="false">${svgIcon("star")}</button>` +
        `<button type="button" class="fam-holiday-ornament" aria-label="Зажечь ёлочный шар" aria-pressed="false">${svgIcon("ornament")}</button>` +
        `<button type="button" class="fam-holiday-ornament" aria-label="Зажечь снежный кристалл" aria-pressed="false">${svgIcon("crystal")}</button></div>`;
      if (designPreview || config.enabled) document.body.append(tools);
      scene.querySelector(".fam-holiday-kicker").textContent = "Волна · зимняя история";
      scene.addEventListener("pointermove", (event) => {
        if (event.pointerType === "touch" || reduceMotion.matches) return;
        const rect = scene.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width - .5;
        const y = (event.clientY - rect.top) / rect.height - .5;
        scene.style.setProperty("--depth-x", `${(x * -9).toFixed(1)}px`);
        scene.style.setProperty("--depth-y", `${(y * -6).toFixed(1)}px`);
        scene.style.setProperty("--depth-yaw", `${(x * 1.15).toFixed(2)}deg`);
        scene.style.setProperty("--copy-x", `${(x * 3).toFixed(1)}px`);
        scene.style.setProperty("--copy-y", `${(y * 2).toFixed(1)}px`);
      });
      scene.addEventListener("pointerleave", () => {
        scene.style.removeProperty("--depth-x"); scene.style.removeProperty("--depth-y");
        scene.style.removeProperty("--depth-yaw"); scene.style.removeProperty("--copy-x"); scene.style.removeProperty("--copy-y");
      });
      scene.querySelectorAll(".fam-holiday-ornament").forEach((button) => {
        button.addEventListener("click", () => {
          if (mode === "off") return;
          const lit = button.getAttribute("aria-pressed") !== "true";
          const label = button.getAttribute("aria-label").replace(/^(Зажечь|Погасить) /, "");
          button.setAttribute("aria-pressed", String(lit));
          button.setAttribute("aria-label", `${lit ? "Погасить" : "Зажечь"} ${label}`);
          scene.classList.toggle("is-unlit", [...scene.querySelectorAll(".fam-holiday-ornament")].every((item) => item.getAttribute("aria-pressed") === "false"));
          burstAt(button);
          announce(lit ? "Украшение зажглось" : "Огонёк погас");
        });
      });
    }
    if (scene.parentNode !== document.body) document.body.append(scene);
    if (!status) {
      status = document.createElement("div");
      status.className = "fam-holiday-status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.hidden = true;
      document.body.append(status);
    }
    if (demoMode) ensureDemoPanel();
  }

  function ensureSelectorSlide(hero) {
    const carousel = hero.querySelector("#bannerCarousel");
    if (!carousel) return;
    if (!selectorSlide) {
      selectorSlide = document.createElement("section");
      selectorSlide.className = "hero-slide fam-holiday-mode-banner";
      selectorSlide.setAttribute("aria-label", "Выбор зимнего мира");
      const cards = Object.entries(concepts).map(([key, item]) => `<button type="button" class="fam-holiday-mode-card" data-fam-holiday-mode="${key}" aria-pressed="false"><img src="${item.art}" alt="" decoding="async"><span>${item.name}</span></button>`).join("");
      selectorSlide.innerHTML = '<div class="fam-holiday-mode-banner-heading"><p>Волна · ЗИМА 2026/27</p><h3>Выбери свой зимний мир</h3></div><div class="fam-holiday-mode-cards">' + cards + '</div>';
      selectorSlide.addEventListener("click", (event) => {
        const button = event.target.closest("[data-fam-holiday-mode]");
        if (!button || button.disabled) return;
        setMode(button.dataset.famHolidayMode);
      });
    }
    if (selectorSlide.parentNode !== carousel) carousel.append(selectorSlide);
  }

  function ensureDemoPanel() {
    if (demoPanel) return;
    demoPanel = document.createElement("details");
    demoPanel.className = "fam-holiday-demo";
    demoPanel.innerHTML = '<summary>События зимнего мира</summary>' +
      '<div class="fam-holiday-demo-body"><p class="fam-holiday-demo-title">Проверка событий · объявления и профиль синтетические</p><div class="fam-holiday-demo-events" aria-live="polite"></div>' +
      '<fieldset class="fam-holiday-time-picker"><legend>Время зимнего мира</legend><div class="fam-holiday-time-choices">' +
      '<button type="button" data-fam-holiday-time-choice="auto" aria-pressed="true">Авто</button>' +
      dayParts.map((part) => `<button type="button" data-fam-holiday-time-choice="${part}" aria-pressed="false">${dayPartLabels[part]}</button>`).join("") +
      '</div><p class="fam-holiday-time-current" aria-live="polite"></p></fieldset>' +
      '<button type="button" class="fam-holiday-demo-reset">Вернуть естественный ритм</button></div>';
    demoPanel.addEventListener("click", (event) => {
      const timeButton = event.target.closest("[data-fam-holiday-time-choice]");
      if (timeButton) { setTimeOfDay(timeButton.dataset.famHolidayTimeChoice); return; }
      const eventButton = event.target.closest("[data-demo-event]");
      if (eventButton) {
        const eventId = eventButton.dataset.demoEvent;
        if (eventId === "snow-gust") setWorldEvent("snow-gust", 9000);
        else if (eventId === "moon-cloud") setWorldEvent("moon-cloud", 9000);
        else if (eventId === "vintage-lights") setWorldEvent("vintage-lights", 9000);
        else if (eventId === "window-glow") setWorldEvent("window-glow", 9000);
        else if (eventId === "shooting-star") setWorldEvent("shooting-star", 7000);
        else {
          const play = () => window.FAMAmbientWorld?.play(eventId);
          if (!play()) window.setTimeout(play, 120);
        }
        return;
      }
      if (event.target.closest(".fam-holiday-demo-reset")) {
        targetWind = 0;
        targetSnowDensity = ({ fairytale: .38, soviet: .46, evening: .34 })[mode] || .38;
        setWorldEvent(null, 0);
      }
    });
    document.body.append(demoPanel);
    refreshDemoEvents();
    setTimeOfDay(timeOverride || "auto");
  }

  function refreshDemoEvents() {
    if (!demoPanel) return;
    const container = demoPanel.querySelector(".fam-holiday-demo-events");
    const labels = {animal:"Зверёк в лесу",santa_sleigh:"Сани в небе",aurora:"Северное сияние",shooting_star:"Падающая звезда",snow_fall:"Сильный снег",tram:"Проезд трамвая",car:"Ретроавтомобиль",shimmer:"Свет витрин",window_lights:"Окна домов",horse_sleigh:"Конные сани",moon_cloud:"Облако на луне",chimney_glow:"Тёплый свет в доме",footprints:"Следы на снегу",flurry:"Снежный вихрь"};
    const ids = ({fairytale:["animal","santa_sleigh","aurora","shooting_star","snow_fall"],soviet:["tram","car","shimmer","window_lights","snow_fall"],evening:["horse_sleigh","moon_cloud","chimney_glow","footprints","flurry"]})[mode] || [];
    container.replaceChildren(...ids.map((id) => {
      const button = document.createElement("button"); button.type = "button"; button.dataset.demoEvent = id; button.textContent = labels[id]; return button;
    }), ...(["snow-gust","shooting-star","vintage-lights","window-glow","moon-cloud"].filter((id) => (mode === "fairytale" && ["snow-gust","shooting-star"].includes(id)) || (mode === "soviet" && ["snow-gust","vintage-lights"].includes(id)) || (mode === "evening" && ["snow-gust","window-glow","moon-cloud"].includes(id))).map((id) => {
      const button = document.createElement("button"); button.type = "button"; button.dataset.demoEvent = id; button.textContent = id === "snow-gust" ? "Порыв ветра" : id === "shooting-star" ? "Метеорный след" : id === "vintage-lights" ? "Перелив огней" : id === "moon-cloud" ? "Закрыть луну" : "Зажечь окно"; return button;
    })));
  }

  function sizeCanvas(canvas, context) {
    if (!canvas || !context) return { width: 0, height: 0 };
    const rect = canvas.getBoundingClientRect();
    const lowMemory = Number(navigator.deviceMemory || 8) <= 2;
    const lowCoreCount = Number(navigator.hardwareConcurrency || 8) <= 4;
    // Fixed-resolution backing stores avoid high-DPR fill-rate spikes, a common
    // source of heat and uneven frame times on mobile Safari.
    const mobile = window.innerWidth <= 767;
    const ratio = Math.min(lowMemory || lowCoreCount || mobile ? 1 : 1.35, window.devicePixelRatio || 1);
    const backingWidth = Math.max(1, Math.round(rect.width * ratio));
    const backingHeight = Math.max(1, Math.round(rect.height * ratio));
    if (canvas.width !== backingWidth) canvas.width = backingWidth;
    if (canvas.height !== backingHeight) canvas.height = backingHeight;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { width: rect.width, height: rect.height, ratio };
  }

  function newFlake(fromAbove = false) {
    const depth = Math.random();
    const fairy = mode === "fairytale";
    const evening = mode === "evening";
    return { x: random(0, width), y: fromAbove ? random(-height, -4) : random(-height * .08, height), depth,
      activation: Math.random(), radius: .7 + depth * (fairy ? 3 : evening ? 2.45 : 2.8),
      speed: random(evening ? 12 : 16, evening ? 58 : fairy ? 46 : 68) * (.68 + Math.random() * .64),
      sway: random(4, fairy ? 28 : evening ? 18 : 22), phase: random(0, Math.PI * 2),
      alpha: .28 + depth * .58, drift: random(-.8, .8),
      shape: (fairy ? Math.random() < .24 : Math.random() < .14) && depth > .62 ? "crystal" : "soft",
      rotation: random(0, Math.PI), spin: random(-.45, .45), vortex: 0, vortexUntil: 0, vortexPhase: random(0, Math.PI * 2) };
  }

  function resize() {
    if (!snowCanvas || !snowContext || !sparkCanvas || !sparkContext) return;
    const oldWidth = width;
    const oldHeight = height;
    const snowSize = sizeCanvas(snowCanvas, snowContext);
    width = snowSize.width;
    height = snowSize.height;
    pixelRatio = snowSize.ratio;
    const weakDevice = (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) || (navigator.deviceMemory && navigator.deviceMemory <= 2);
    const areaBudget = Math.round((width * height) / 7800);
    const particleCap = weakDevice ? (width <= 767 ? 36 : 58) : (width <= 767 ? 48 : 84);
    baseParticleLimit = Math.min(particleCap, Math.max(28, areaBudget));
    particleLimit = Math.min(particleLimit || baseParticleLimit, baseParticleLimit);
    const scaleX = oldWidth ? width / oldWidth : 1;
    const scaleY = oldHeight ? height / oldHeight : 1;
    for (const flake of flakes) { flake.x *= scaleX; flake.y *= scaleY; }
    if (flakes.length > particleLimit) flakes.length = particleLimit;
    while (flakes.length < particleLimit) flakes.push(newFlake());
  }

  function burstAt(element, style = "light", strength = 13) {
    if (!sparkCanvas || mode === "off" || reduceMotion.matches) return;
    const rect = element.getBoundingClientRect();
    const available = Math.max(0, 40 - sparks.length);
    for (let i = 0; i < Math.min(strength, available); i++) {
      const angle = Math.PI * 2 * i / strength + random(-.15, .15);
      sparks.push({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
        vx: Math.cos(angle) * random(18, style === "snow" ? 46 : 68), vy: Math.sin(angle) * random(18, style === "snow" ? 46 : 68),
        life: random(.35, style === "snow" ? .58 : .72), size: random(1, style === "snow" ? 3.2 : 2.8), style });
    }
    startLoop();
  }

  function watchSuccessfulFeedback() {
    if (!document.body || typeof MutationObserver !== "function") return;
    feedbackObserver = new MutationObserver((records) => {
      if (reduceMotion.matches || mode === "off") return;
      for (const record of records) {
        const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        const liveRegion = node?.closest?.('[role="status"], [role="alert"], [aria-live="polite"]');
        if (!liveRegion || liveRegion === status) continue;
        const message = (liveRegion.textContent || "").trim();
        if (!/(успеш|готово|сохранён|сохранен|отправлен|добавлен|удалён|удален|опубликован|принят|создан)/i.test(message)) continue;
        if (liveRegion._famHolidayFeedbackTimer) window.clearTimeout(liveRegion._famHolidayFeedbackTimer);
        liveRegion.classList.remove("fam-holiday-success");
        void liveRegion.offsetWidth;
        liveRegion.classList.add("fam-holiday-success");
        burstAt(liveRegion, "light", 7);
        liveRegion._famHolidayFeedbackTimer = window.setTimeout(() => {
          liveRegion.classList.remove("fam-holiday-success");
          delete liveRegion._famHolidayFeedbackTimer;
        }, 680);
        break;
      }
    });
    feedbackObserver.observe(document.body, { childList: true, characterData: true, subtree: true });
  }

  const snowRims=[];
  const lowDevice = Number(navigator.hardwareConcurrency || 8) <= 4 || Number(navigator.deviceMemory || 8) <= 2;
  function drawFrame(timestamp) {
    rafId = 0;
    if (mode === "off" || document.hidden) return;
    const frameInterval = lowDevice ? 1000 / 20 : window.innerWidth <= 767 ? 1000 / 24 : 1000 / 30;
    const frameGap = previousFrame ? timestamp - previousFrame : frameInterval;
    if (previousFrame && frameGap < frameInterval - 1) {
      rafId = requestAnimationFrame(drawFrame);
      return;
    }
    const delta = Math.min(.085, Math.max(.001, frameGap / 1000));
    previousFrame = timestamp;
    // Keep optical displacement live even when the compositor can't afford blur.
    filterDebt = Math.min(8,Math.max(0,filterDebt + (frameGap > 82 ? 2 : -1)));
    if (filterDebt >= 6 && !document.body.hasAttribute("data-rim-only")) {
      document.body.setAttribute("data-rim-only","");
    }
    if (frameGap > 62) recoveredAt=0;
    else if (!recoveredAt) recoveredAt=timestamp;
    else if (timestamp-recoveredAt>16000 && document.body.hasAttribute("data-rim-only")) {
      document.body.removeAttribute("data-rim-only");
      recoveredAt=0;
    }
    if (frameGap > frameInterval * 2.8) {
      slowFrameStreak++;
      stableSince = 0;
      if (slowFrameStreak >= 3 && particleLimit > 18) {
        particleLimit = Math.max(18, Math.floor(particleLimit * .82));
        slowFrameStreak = 0;
      }
    } else {
      slowFrameStreak = Math.max(0, slowFrameStreak - 1);
      if (!stableSince) stableSince = timestamp;
      if (timestamp - stableSince > 12_000 && particleLimit < baseParticleLimit) {
        particleLimit = Math.min(baseParticleLimit, particleLimit + 2);
        while (flakes.length < particleLimit) flakes.push(newFlake(true));
        stableSince = timestamp;
      }
    }
    if (snowEnabled) {
      const windBlend = 1 - Math.exp(-delta * 1.05);
      const densityBlend = 1 - Math.exp(-delta * .52);
      wind += (targetWind - wind) * windBlend;
      snowDensity += (targetSnowDensity - snowDensity) * densityBlend;
      snowContext.clearRect(0, 0, width, height);
      const gust = Math.min(1.7, Math.abs(wind) / 52);
      const turnAge=swirl ? (timestamp-swirl.start)/9000 : 1;
      if (turnAge>=1) swirl=null;
      const rotation=swirl ? swirl.direction*Math.sin(Math.PI*turnAge)*delta*3.4 : 0;
      const windStep=wind*delta;
      for (let index = 0; index < particleLimit; index++) {
        const flake = flakes[index];
        if (!flake) continue;
        flake.phase += delta * (.5 + flake.depth);
        flake.rotation += flake.spin * delta;
        flake.y += flake.speed * (1 + gust * .15) * delta;
        flake.x += windStep * (.14 + flake.depth * .62) + ( flake.drift * (4 + gust * 5) + Math.sin(flake.phase) * flake.sway * .18) * delta;
        if (swirl) {
          const dx=flake.x-swirl.x,dy=flake.y-swirl.y;
          const turn=rotation*Math.max(0,1-(dx*dx+dy*dy)/(swirl.radius*swirl.radius));
          flake.x-=dy*turn;
          flake.y+=dx*turn;
        }
        if (flake.x < -24) flake.x += width+48;
        if (flake.x > width+24) flake.x -= width+48;
        if (flake.y > height + 8) {
          flake.y = random(-height * .2, -8);
          flake.x = random(0, width);
        }
        const visibility = Math.max(0, Math.min(1, (snowDensity - flake.activation) * 9 + .12));
        if (!visibility) continue;
        // Refract the far snow plane without sampling the page or changing
        // particle trajectories. Near crystals remain in front of the glass.
        let sx=flake.x, sy=flake.y, transmission=1;
        if(flake.depth<.72) {
          for(const rim of snowRims) {
            const u=sx-rim.cx, v=sy-rim.cy;
            if(Math.abs(u)>rim.hw || Math.abs(v)>rim.hh) continue;
            const a=Math.abs(u)-rim.hw+rim.radius, b=Math.abs(v)-rim.hh+rim.radius;
            const len=a>0 && b>0 ? Math.sqrt(a*a+b*b) : 0;
            const depth=rim.radius-(len||Math.max(a,b));
            if(depth<0) continue;
            transmission=.22+.78*Math.max(0,1-depth/4);
            if(depth<rim.bevel) {
              const bend=rim.bend[Math.round(depth/rim.bevel*64)];
              sx-=Math.sign(u)*bend*(len?a/len:Number(a>b));
              sy-=Math.sign(v)*bend*(len?b/len:Number(b>=a));
            }
            break;
          }
        }
        snowContext.globalAlpha = flake.alpha * visibility * transmission;
        if (flake.shape === "crystal") {
          snowContext.strokeStyle = "#f5fbff";
          snowContext.lineWidth = .65;
          snowContext.lineCap = "round";
          snowContext.beginPath();
          let dx=Math.cos(flake.rotation)*flake.radius,dy=Math.sin(flake.rotation)*flake.radius;
          for (let arm = 0; arm < 3; arm++) {
            snowContext.moveTo(sx - dx, sy - dy);
            snowContext.lineTo(sx + dx, sy + dy);
            const next=dx*.5-dy*.8660254;
            dy=dy*.5+dx*.8660254;
            dx=next;
          }
          snowContext.stroke();
        } else {
          snowContext.fillStyle = flake.depth > .7 ? "#f4faff" : "#ffffff";
          snowContext.beginPath();
          snowContext.ellipse(sx, sy, flake.radius, flake.radius * (.72 + flake.depth * .28), flake.rotation, 0, Math.PI * 2);
          snowContext.fill();
        }
      }
      snowContext.globalAlpha = 1;
    } else {
      snowContext.clearRect(0, 0, width, height);
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const spark = sparks[i];
      spark.life -= delta;
      spark.x += spark.vx * delta;
      spark.y += spark.vy * delta;
      spark.vy += 36 * delta;
      if (spark.life <= 0) { sparks.splice(i, 1); continue; }
      sparkContext.globalAlpha = Math.min(1, spark.life / .72);
      if (spark.style === "snow") {
        sparkContext.strokeStyle = "#e8f7ff";
        sparkContext.lineWidth = Math.max(.7, spark.size * .42);
        sparkContext.lineCap = "round";
        for (let arm = 0; arm < 3; arm++) {
          const angle = arm * Math.PI / 3;
          const dx = Math.cos(angle) * spark.size;
          const dy = Math.sin(angle) * spark.size;
          sparkContext.beginPath();
          sparkContext.moveTo(spark.x - dx, spark.y - dy);
          sparkContext.lineTo(spark.x + dx, spark.y + dy);
          sparkContext.stroke();
        }
      } else {
        sparkContext.fillStyle = "#ffe7a4";
        sparkContext.beginPath();
        sparkContext.arc(spark.x, spark.y, spark.size, 0, Math.PI * 2);
        sparkContext.fill();
      }
    }
    sparkContext.globalAlpha = 1;
    if (snowEnabled || sparks.length) rafId = requestAnimationFrame(drawFrame);
  }

  function startLoop() {
    if (!rafId && mode !== "off" && !document.hidden && !reduceMotion.matches && (snowEnabled || sparks.length)) {
      previousFrame = 0;
      rafId = requestAnimationFrame(drawFrame);
    }
  }

  function clearSnow() {
    if (snowContext) snowContext.clearRect(0, 0, width, height);
    if (rafId && !sparks.length) { cancelAnimationFrame(rafId); rafId = 0; }
  }

  // Share a viewport texture across curved glass rims. Only the small
  // exposed strips are sampled. Scrolling UI and falling snow remain live.
  function mountOptics(signal) {
    const pill=document.querySelector(".search-pill");
    const input=document.getElementById("searchInput");
    if (pill && input) {
      const clear=document.createElement("button");
      clear.type="button"; clear.className="fam-clear-query";
      clear.setAttribute("aria-label","Очистить поиск");
      clear.textContent="×";
      pill.append(clear);
      let focusFrame=0;
      const reveal=()=>{
        if(document.activeElement!==input || focusFrame) return;
        focusFrame=requestAnimationFrame(()=>{
          focusFrame=0;
          if(document.activeElement!==input || signal.aborted) return;
          const rect=pill.getBoundingClientRect();
          const top=window.visualViewport?.offsetTop || 0;
          const bottom=top+(window.visualViewport?.height || innerHeight);
          const dockTop=document.getElementById("tabbar")?.getBoundingClientRect().top || bottom;
          if(rect.top<top+65 || rect.bottom>Math.min(bottom-12,dockTop-30))
            pill.scrollIntoView({block:"center",behavior:"instant"});
        });
      };
      input.addEventListener("focus",reveal,{signal});
      window.addEventListener("resize",reveal,{passive:true,signal});
      window.visualViewport?.addEventListener("resize",reveal,{passive:true,signal});
      signal.addEventListener("abort",()=>cancelAnimationFrame(focusFrame),{once:true});
      const oldHint=input.placeholder;
      input.placeholder="Поиск объявлений";
      clear.addEventListener("pointerdown",e=>e.preventDefault(),{signal});
      clear.addEventListener("click",()=>{
        input.value="";
        input.dispatchEvent(new Event("input",{bubbles:true}));
        input.focus({preventScroll:true});
      },{signal});
      signal.addEventListener("abort",()=>{clear.remove();input.placeholder=oldHint;},{once:true});
    }
    const maps=new Map(), lenses=[];
    const bend=Float32Array.from({length:65},(_,i)=>{
      const sin=.965*(1-i/64);
      return 11*Math.tan(Math.asin(sin)-Math.asin(sin/1.49));
    });
    let frame=0, texture=null, source="", dirty=true;
    const schedule=()=>{
      if (!frame && !signal.aborted && !document.hidden) frame=requestAnimationFrame(draw);
    };
    const refresh=()=>{ dirty=true; schedule(); };
    const theme=new MutationObserver(refresh);
    theme.observe(document.body,{attributes:true,attributeFilter:["class","data-fam-holiday-time"]});
    const observer=new ResizeObserver(refresh);
    window.addEventListener("resize",refresh,{signal,passive:true});
    document.addEventListener("visibilitychange",refresh,{signal});
    document.addEventListener("scroll",schedule,{capture:true,passive:true,signal});
    signal.addEventListener("abort",()=>{
      observer.disconnect(); theme.disconnect(); cancelAnimationFrame(frame);
      lenses.forEach(({lens})=>lens.remove());
      maps.clear(); snowRims.length=0; texture=null;
    },{once:true});
    // Nested controls (wish and active tab) share their parent's optical surface.
    document.querySelectorAll("#tabbar,.search-pill,.cat-tile,#fabBtn,.fam-holiday-countdown,.fam-holiday-mode-toggle,.icon-round,.notif-panel").forEach(dock=>{
      const lens=document.createElement("canvas");
      lens.className="fam-optical-lens";
      lens.setAttribute("aria-hidden","true");
      dock.append(lens);
      lenses.push({dock,lens,ctx:lens.getContext("2d"),fixed:dock.matches("#tabbar,#fabBtn,.fam-holiday-mode-toggle")});
      observer.observe(dock);
    });
    schedule();
    document.addEventListener("pointerdown",event=>{
      if(reduceMotion.matches) return;
      const control=event.target.closest?.("#fabBtn,#tabbar,.search-pill,.fam-holiday-mode-toggle,.fam-holiday-tools,.cat-tile,.icon-round,.fam-wish-card");
      if(!control) return;
      const box=control.getBoundingClientRect();
      control.style.setProperty("--shine",100*(event.clientX-box.left)/box.width+"%");
    },{passive:true,signal});
    // Decode once per artwork. No asynchronous work or canvas readback on scroll.
    function prepare(){
      const url=["day","morning"].includes(atmosphere.dataset.time) ? daytimeArtworkSource(mode) :
        getComputedStyle(atmosphere).backgroundImage.match(/url\(["']?([^"')]+)/)?.[1];
      if (!url) return;
      const key=[url,innerWidth,innerHeight,devicePixelRatio].join("|");
      if(key===source) return;
      source=key;
      const img=new Image();
      img.src=url;
      img.decode().then(()=>{
        if(signal.aborted || source!==key) return;
        const d=Math.min(devicePixelRatio||1,2,Math.sqrt(2400000/(innerWidth*innerHeight)));
        const canvas=document.createElement("canvas");
        const width=canvas.width=Math.ceil(innerWidth*d), height=canvas.height=Math.ceil(innerHeight*d);
        const scale=Math.max(width/img.width,height/img.height);
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        ctx.drawImage(img,(width-img.width*scale)/2,(height-img.height*scale)/2,img.width*scale,img.height*scale);
        texture={d,width,height,data:ctx.getImageData(0,0,width,height).data};
        canvas.width=0;
        refresh();
      }).catch(()=>{if(source===key) source="";});
    }
    function draw(){
      frame=0;
      if(document.hidden || !atmosphere || signal.aborted) return;
      if(dirty) prepare();
      if(!texture) return;
      const {d,width,height,data:src}=texture;
      const pending=[];
      snowRims.length=0;
      // Complete layout reads before touching any canvas backing store.
      for(const item of lenses){
        const {dock,fixed}=item;
        const r=dock.getBoundingClientRect();
        if(!r.width || !r.height || r.bottom<=0 || r.top>=innerHeight || r.right<=0 || r.left>=innerWidth) continue;
        const x=Math.round(r.x*d),y=Math.round(r.y*d);
        const w=Math.round(dock.offsetWidth*d), h=Math.round(dock.offsetHeight*d);
        if(!w || !h) continue;
        if(dirty || !item.map || item.w!==w || item.h!==h){
          const css=getComputedStyle(dock).borderTopLeftRadius;
          const radius=Math.min(w/2,h/2,parseFloat(css)*(css.endsWith("%")?Math.min(w,h)/100:d))||0;
          const bevel=Math.min(radius,(fixed?15:10)*d);
          item.rim={hw:w/(2*d),hh:h/(2*d),radius:radius/d,bevel:bevel/d,bend};
          const mapKey=[w,h,radius,bevel,d].join("/");
          item.map=maps.get(mapKey)||buildMap(w,h,radius,bevel,d,mapKey);
        }
        item.rim.cx=r.x+r.width/2; item.rim.cy=r.y+r.height/2;
        snowRims.push(item.rim);
        if(!dirty && item.x===x && item.y===y && item.w===w && item.h===h) continue;
        Object.assign(item,{x,y,w,h});
        pending.push(item);
      }
      dirty=false;
      for(const item of pending){
        const {lens,ctx,x,y,w,h,map}=item;
        if(!item.out || lens.width!==w || lens.height!==h){
          lens.width=w; lens.height=h;
          item.out=ctx.createImageData(w,h);
        }
        const pixels=item.out.data;
        for(let n=0;n<map.length;n+=5){
          const i=map[n],sx=x+map[n+1],sy=y+map[n+2];
          if(sx<0 || sx>=width || sy<0 || sy>=height){pixels[i+3]=0;continue;}
          const j=(sy*width+sx)*4;
          const ry=y+h-1-map[n+2],k=ry<0||ry>=height?j:(ry*width+sx)*4;
          const reflect=map[n+3];
          const transmit=1-reflect;
          pixels[i]=src[j]*transmit+(src[k]+62)*reflect;
          pixels[i+1]=src[j+1]*transmit+(src[k+1]+62)*reflect;
          pixels[i+2]=src[j+2]*transmit+(src[k+2]+62)*reflect;
          pixels[i+3]=map[n+4];
        }
        ctx.putImageData(item.out,0,0);
      }
    }
    function buildMap(w,h,radius,bevel,d,mapKey){
        const samples=[];
        // Rounded rectangle normal, Snell's law (air to glass), Fresnel reflection.
        for(let y=0;y<h;y++) for(let x=0;x<w;x++){
          if (w>2*radius+2 && x===Math.ceil(radius) && y>bevel && y<h-bevel) x=w-Math.ceil(radius);
          const u=x+.5-w/2,v=y+.5-h/2;
          const a=Math.abs(u)-w/2+radius,b=Math.abs(v)-h/2+radius;
          const len=a>0&&b>0?Math.sqrt(a*a+b*b):0;
          const depth=radius-(len||Math.max(a,b));
          if(depth<0 || depth>bevel) continue;
          const nx=Math.sign(u)*(len?a/len:Number(a>b));
          const ny=Math.sign(v)*(len?b/len:Number(b>=a));
          const sin=.965*(1-depth/bevel),cos=Math.sqrt(1-sin*sin);
          const offset=d*bend[Math.round(depth/bevel*64)];
          const sx=Math.max(0,Math.min(w-1,x-offset*nx));
          const sy=Math.max(0,Math.min(h-1,y-offset*ny));
          const reflect=.05+.95*(1-cos)**5;
          samples.push((y*w+x)*4,Math.round(sx),Math.round(sy),reflect,165*sin*sin*(3-2*sin));
        }
        const map=new Float32Array(samples);
        if(maps.size>=12) maps.delete(maps.keys().next().value);
        maps.set(mapKey,map);
        return map;
    }
  }

  function mountFestoon(signal) {
    const header = document.querySelector(".header-inner");
    if (!header) return;
    const trim = document.createElement("span");
    trim.className = "winter-festoon";
    const lights=document.createElement("span"); trim.append(lights);
    trim.setAttribute("aria-hidden","true");
    const bulbs = {
      fairytale:[[16,51],[21,31],[36,52],[43,45],[57,54],[64,53],[73,33],[84,53]],
      soviet:[[8,50],[13,48],[26,51],[30,35],[42,50],[58,52],[72,51],[87,49],[92,55]],
      evening:[[12,27],[30,29],[51,23],[71,28],[88,28]]
    };
    for (const [theme, points] of Object.entries(bulbs)) {
      points.forEach(([x,y], i)=>{
        const glow = document.createElement("i");
        glow.className = "bulb-"+theme;
        glow.style.left = x+"%";
        glow.style.top = y+"%";
        glow.style.animationDuration = (3.4+(i*1.37)%3)+"s";
        glow.style.animationDelay = (-i*1.83)+"s";
        lights.append(glow);
      });
    }
    header.querySelector(".logo")?.after(trim);
    const sync=()=>trim.classList.toggle("sleep",document.hidden);
    document.addEventListener("visibilitychange",sync,{signal});
    sync();
    signal.addEventListener("abort",()=>trim.remove(),{once:true});
  }

  function mountEffects() {
    snowCanvas = document.createElement("canvas");
    snowCanvas.className = "fam-holiday-overlay";
    snowCanvas.setAttribute("aria-hidden", "true");
    sparkCanvas = snowCanvas;
    document.body.append(snowCanvas);
    snowContext = snowCanvas.getContext("2d", { alpha: true });
    sparkContext = snowContext;
    snowEnabled = !reduceMotion.matches;
    activeController = new AbortController();
    mountOptics(activeController.signal);
    mountFestoon(activeController.signal);
    window.addEventListener("resize", () => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; resize(); });
    }, { passive: true, signal: activeController.signal });
    document.addEventListener("click", (event) => {
      const control = event.target?.closest?.(".cat-tile, .tab-btn, .tab-plus");
      if (!control || control.disabled) return;
      if (mode === "fairytale") burstAt(control,"light",6);
      else if (control.matches(".cat-tile")) burstAt(control, "snow", 8);
      else if (control.matches(".tab-btn")) burstAt(control, "snow", 6);
      else burstAt(control, "light", 7);
    }, { passive: true, signal: activeController.signal });
    document.addEventListener("visibilitychange", () => {
      document.body.classList.toggle("fam-holiday-hidden", document.hidden);
      if (document.hidden && rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      else if (!document.hidden) { beginWeather(); startLoop(); updateCountdown(); }
      if (document.hidden) { stopAmbient(); window.clearTimeout(countdownTimer); }
    }, { signal: activeController.signal });
    resize();
    watchSuccessfulFeedback();
    startLoop();
  }

  function removeEffects() {
    filterDebt=recoveredAt=0;
    document.body.removeAttribute("data-rim-only");
    stopAmbient();
    window.clearTimeout(weatherTimer);
    weatherTimer = 0;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    window.clearTimeout(expiryId);
    expiryId = 0;
    activeController?.abort();
    activeController = null;
    feedbackObserver?.disconnect();
    feedbackObserver = null;
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = 0;
    if (snowCanvas) { snowCanvas.width = 1; snowCanvas.height = 1; }
    if (sparkCanvas) { sparkCanvas.width = 1; sparkCanvas.height = 1; }
    snowCanvas?.remove();
    sparkCanvas?.remove();
    snowCanvas = snowContext = sparkCanvas = sparkContext = null;
    flakes = [];
    sparks = [];
    width = height = 0;
  }

  function applyMode(nextMode, updateUrl = false) {
    if (config.emergencyOff || !seasonActive() || !Object.hasOwn(concepts, nextMode)) nextMode = "off";
    const wasActive = mode !== "off";
    mode = nextMode;
    updateBannerTheme(mode);
    if (mode !== "off") targetWind = random(-16, 16);
    document.body.classList.remove("fam-holiday-enabled", "fam-holiday--fairytale", "fam-holiday--soviet", "fam-holiday--cinematic", "fam-holiday--youth", "fam-holiday--evening", "fam-holiday-season-off");
    document.body.classList.toggle("fam-holiday-preview-ui", designPreview);
    document.body.classList.toggle("fam-winter-literary", mode === "evening");
    document.body.classList.toggle("fam-winter-active", mode !== "off");
    document.body.classList.toggle("fam-holiday-motion-off", reduceMotion.matches);
    if (mode !== "off") {
      document.body.classList.add("fam-holiday-enabled", `fam-holiday--${mode}`);
      ensureUI();
      updateCountdown();
      setTimeOfDay(timeOverride || "auto");
      if (!wasActive) {
        mountEffects();
      }
      const item = concepts[mode];
      const image = scene.querySelector(".fam-holiday-scene-art");
      image.src = item.art;
      scene.querySelector(".fam-holiday-garland").src = item.garland;
      scene.className = `hero-slide fam-holiday-scene fam-holiday-scene--${mode}`;
      scene.querySelector("h2").textContent = item.title;
      scene.querySelector(".fam-holiday-description").textContent = item.description;
      beginWeather();
      tools.querySelectorAll("[data-fam-holiday-mode]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.famHolidayMode === mode));
        button.disabled = config.emergencyOff || !seasonActive();
      });
      selectorSlide?.querySelectorAll("[data-fam-holiday-mode]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.famHolidayMode === mode)));
      syncSeasonalDots();
      window.setTimeout(refreshDemoEvents, 90);
      if (snowEnabled) startLoop();
    } else {
      window.clearTimeout(timeUpdateTimer);
      window.clearTimeout(countdownTimer);
      timeUpdateTimer = 0;
      countdownTimer = 0;
      removeEffects();
      atmosphere?.remove(); atmosphere = null;
      scene?.remove();
      countdownEl?.remove();
      syncSeasonalDots();
      scene?.classList.remove("is-unlit");
      scene?.querySelectorAll(".fam-holiday-ornament").forEach((button) => {
        button.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-label", button.getAttribute("aria-label").replace(/^Погасить /, "Зажечь "));
      });
      tools?.querySelectorAll("[data-fam-holiday-mode]").forEach((button) => {
        button.setAttribute("aria-pressed", "false");
        button.disabled = config.emergencyOff || !seasonActive();
      });
      document.body.classList.add("fam-holiday-season-off");
      window.clearTimeout(statusTimer);
      if (!previewSession) {
        scene?.remove(); scene = null;
        tools?.remove(); tools = null;
        status?.remove(); status = null;
      }
    }
    if (updateUrl) {
      const next = new URL(window.location.href);
      next.searchParams.set("fam-holiday", mode);
      history.replaceState(history.state, "", next);
    }
    document.dispatchEvent(new CustomEvent("fam-holiday-mode-change", { detail: { mode } }));
  }

  function setMode(nextMode) {
    if (nextMode !== "off" && !Object.hasOwn(concepts, nextMode)) return;
    if (config.emergencyOff || !seasonActive()) {
      announce(config.emergencyOff ? "Сезонное оформление аварийно отключено" : "Сезонный режим завершён");
      applyMode("off", true);
      return;
    }
    applyMode(nextMode, true);
    if (mode !== "off") scheduleExpiryCheck();
    if (nextMode !== "off") announce(`Включена концепция «${concepts[nextMode].name}»`);
  }

  function scheduleExpiryCheck() {
    window.clearTimeout(expiryId);
    const remaining = Date.parse("2027-01-31T21:00:00.000Z") - Date.now();
    if (mode === "off") return;
    if (remaining <= 0) { applyMode("off", true); return; }
    expiryId = window.setTimeout(scheduleExpiryCheck, Math.min(remaining, 2_147_000_000));
  }

  window.FAMHoliday = Object.freeze({ setMode, disable: () => setMode("off"), getMode: () => mode, getTime: () => document.body.dataset.famHolidayTime || localDayPart(), setWorldEvent });
  if (demoMode) window.FAMHolidayDebug = Object.freeze({
    getSnowDiagnostics: () => ({ snowEnabled, flakes: flakes.length, particleLimit, weather: weatherState, density: snowDensity, targetDensity: targetSnowDensity, wind, targetWind, width, height, sample: flakes.slice(0, 5).map(({x,y,speed}) => ({x,y,speed})) }),
    trigger: (name) => setWorldEvent(name, 0),
    setTime: (value) => setTimeOfDay(value),
    reset: () => { targetWind = 0; targetSnowDensity = ({ fairytale: .38, soviet: .46, evening: .34 })[mode] || .38; setWorldEvent(null, 0); },
    getCountdown
  });
  function syncSeasonalDots() {
    const carousel = document.getElementById("bannerCarousel");
    const dots = document.getElementById("heroDots");
    if (designPreview) {
      const hero = document.querySelector("#boardSection .hero-wrap");
      if (hero) ensureSelectorSlide(hero);
    }
    if (!carousel || !dots || dots.children.length === carousel.children.length) return;
    const cardWidth = (carousel.firstElementChild?.offsetWidth || 1) + 14;
    const active = Math.round(carousel.scrollLeft / cardWidth);
    dots.replaceChildren(...Array.from(carousel.children, (_, i) => {
      const dot = document.createElement("button");
      dot.className = `hero-dot${i === active ? " active" : ""}`;
      dot.dataset.action = "scroll-to-slide"; dot.dataset.idx = String(i);
      dot.setAttribute("aria-label", `Слайд ${i + 1}`);
      return dot;
    }));
  }
  const carousel = document.getElementById("bannerCarousel");
  if (carousel) {
    carousel.addEventListener("scroll", () => {
      if (mode === "off" || bannerThemeFrame) return;
      bannerThemeFrame = requestAnimationFrame(() => { bannerThemeFrame = 0; updateBannerTheme(mode); });
    }, { passive: true });
    carouselObserver = new MutationObserver((records) => {
      syncSeasonalDots();
      if (mode !== "off" && records.some(record => [...record.addedNodes].some(node => node.nodeType === 1 && node.matches('.hero-slide.hero-img')))) updateBannerTheme(mode);
    });
    carouselObserver.observe(carousel, { childList: true });
  }
  if (queryPreview || initialMode !== "off") ensureUI();
  applyMode(initialMode, false);
  if (mode !== "off") scheduleExpiryCheck();
  window.addEventListener("pageshow", scheduleExpiryCheck);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleExpiryCheck();
  });
  reduceMotion.addEventListener?.("change", (event) => {
    document.body.classList.toggle("fam-holiday-motion-off", event.matches);
    if (event.matches && mode !== "off") {
      stopAmbient();
      snowEnabled = false;
      sparks = [];
      clearSnow();
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (sparkContext && snowCanvas) sparkContext.clearRect(0, 0, snowCanvas.width / pixelRatio, snowCanvas.height / pixelRatio);
    } else if (mode !== "off") {
      snowEnabled = true;
      beginWeather();
      startLoop();
    }
  });
})();
