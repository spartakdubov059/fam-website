(() => {
  "use strict";

  const config = window.FAMHolidayConfig || { enabled: false, defaultConcept: null, emergencyOff: true };
  const concepts = {
    fairytale: {
      name: "Сказочный Новый год",
      title: "Тёплый свет в зимнем лесу",
      description: "Мягкое золото, тихий снег и маленькие огни рядом.",
      art: "./holiday-preview/assets/fairytale-winter.webp",
      caption: "Сказка · свет в окнах"
    },
    cinematic: {
      name: "Кинематографическая зима",
      title: "Глубина северной ночи",
      description: "Холодное сияние, просторная зимняя сцена и свет далёких окон.",
      art: "./holiday-preview/assets/cinematic-aurora.webp",
      caption: "Кинозима · северное сияние"
    },
    youth: {
      name: "Молодёжный Новый год",
      title: "Ночь, которая собирает всех",
      description: "Цветной свет, общие планы и зимняя площадка FAM.",
      art: "./holiday-preview/assets/youth-night.webp",
      caption: "Молодёжная · зимняя площадка"
    }
  };
  const url = new URL(window.location.href);
  const queryMode = url.searchParams.get("fam-holiday");
  const queryPreview = Object.hasOwn(concepts, queryMode) || queryMode === "off";
  const previewSession = queryMode !== null;
  const initialMode = config.emergencyOff ? "off" : (
    queryPreview ? queryMode : (config.enabled && Object.hasOwn(concepts, config.defaultConcept) ? config.defaultConcept : "off")
  );
  const season = window.FamHolidaySeason;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let mode = "off";
  let snowEnabled = !reduceMotion.matches;
  let activeController = null;
  let rafId = 0;
  let expiryId = 0;
  let statusTimer = 0;
  let flakes = [];
  let sparks = [];
  let accumulation = new Float32Array(0);
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let wind = 0;
  let targetWind = 0;
  let previousFrame = 0;
  let lastBankPaint = 0;
  let snowCanvas = null;
  let snowContext = null;
  let sparkCanvas = null;
  let sparkContext = null;
  let bankCanvas = null;
  let bankContext = null;
  let scene = null;
  let tools = null;
  let status = null;

  const seasonActive = () => !season || season.isHolidaySeasonActive(new Date());
  const random = (min, max) => min + Math.random() * (max - min);

  function announce(message) {
    if (!status) return;
    status.textContent = message;
    status.hidden = false;
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => { if (status) status.hidden = true; }, 2200);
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
    if (!tools) {
      tools = document.createElement("section");
      tools.className = "fam-holiday-tools";
      tools.setAttribute("aria-label", "Предпросмотр новогоднего оформления");
      tools.innerHTML = '<span class="fam-holiday-tools-label">Выбери зимний режим</span>' +
        Object.entries(concepts).map(([key, item]) => `<button type="button" class="fam-holiday-choice" data-fam-holiday-mode="${key}" aria-pressed="false">${item.name}</button>`).join("") +
        '<button type="button" class="fam-holiday-choice fam-holiday-action" data-fam-holiday-mode="off" aria-pressed="false">Обычный вид</button>' +
        '<button type="button" class="fam-holiday-choice" data-fam-holiday-snow aria-pressed="false">Включить снег</button>';
      hero.parentNode.insertBefore(tools, hero);
      tools.addEventListener("click", (event) => {
        const button = event.target.closest("button");
        if (!button || button.disabled) return;
        if (button.hasAttribute("data-fam-holiday-snow")) {
          if (reduceMotion.matches || mode === "off") return;
          snowEnabled = !snowEnabled;
          button.textContent = snowEnabled ? "Отключить снег" : "Включить снег";
          button.setAttribute("aria-pressed", String(snowEnabled));
          if (snowEnabled) startLoop(); else clearSnow();
          announce(snowEnabled ? "Снегопад включён" : "Снегопад остановлен");
        } else {
          setMode(button.dataset.famHolidayMode);
        }
      });
    }

    if (!scene) {
      scene = document.createElement("section");
      scene.className = "fam-holiday-scene";
      scene.setAttribute("aria-labelledby", "famHolidayTitle");
      scene.innerHTML = '<img class="fam-holiday-scene-art" alt="" decoding="async" fetchpriority="low">' +
        '<img class="fam-holiday-garland" src="./holiday-preview/assets/garland.svg" alt="" aria-hidden="true">' +
        '<div class="fam-holiday-scene-copy"><p class="fam-holiday-kicker">FAM · зимний режим</p><h2 id="famHolidayTitle"></h2><p class="fam-holiday-description"></p></div>' +
        '<div class="fam-holiday-art-note"></div>' +
        '<div class="fam-holiday-ornaments" role="group" aria-label="Интерактивные праздничные украшения">' +
        `<button type="button" class="fam-holiday-ornament" aria-label="Зажечь звезду" aria-pressed="false">${svgIcon("star")}</button>` +
        `<button type="button" class="fam-holiday-ornament" aria-label="Зажечь ёлочный шар" aria-pressed="false">${svgIcon("ornament")}</button>` +
        `<button type="button" class="fam-holiday-ornament" aria-label="Зажечь снежный кристалл" aria-pressed="false">${svgIcon("crystal")}</button></div>`;
      hero.insertAdjacentElement("afterend", scene);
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
    ensureBankCanvas();
    if (!status) {
      status = document.createElement("div");
      status.className = "fam-holiday-status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.hidden = true;
      document.body.append(status);
    }
  }

  function ensureBankCanvas() {
    if (!scene) return;
    bankCanvas = scene.querySelector(".fam-holiday-snowbank");
    if (!bankCanvas) {
      bankCanvas = document.createElement("canvas");
      bankCanvas.className = "fam-holiday-snowbank";
      bankCanvas.setAttribute("aria-hidden", "true");
      scene.append(bankCanvas);
    }
    bankContext = bankCanvas.getContext("2d", { alpha: true });
  }

  function sizeCanvas(canvas, context) {
    if (!canvas || !context) return { width: 0, height: 0 };
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.min(1.5, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { width: rect.width, height: rect.height, ratio };
  }

  function newFlake(fromAbove = false) {
    const depth = Math.random();
    return { x: random(0, width), y: fromAbove ? random(-height, -4) : random(-height, height), depth,
      radius: .55 + depth * 2.2, speed: 20 + depth * 62, sway: random(4, 22), phase: random(0, Math.PI * 2),
      alpha: .14 + depth * .55 };
  }

  function paintBank() {
    if (!bankContext || !scene) return;
    const rect = scene.getBoundingClientRect();
    const w = rect.width;
    const h = bankCanvas.getBoundingClientRect().height;
    if (!w || !h) return;
    bankContext.clearRect(0, 0, w, h);
    if (!accumulation.length) return;
    const base = h + 8;
    bankContext.beginPath();
    bankContext.moveTo(0, base);
    for (let i = 0; i < accumulation.length; i++) {
      const x = i / Math.max(1, accumulation.length - 1) * w;
      const drift = Math.sin(i * .12) * 1.5 + Math.sin(i * .035) * 1.6;
      bankContext.lineTo(x, base - Math.min(h, accumulation[i] + drift));
    }
    bankContext.lineTo(w, base);
    bankContext.closePath();
    const gradient = bankContext.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, "rgba(255,255,255,.92)");
    gradient.addColorStop(1, "rgba(197,222,238,.77)");
    bankContext.fillStyle = gradient;
    bankContext.shadowColor = "rgba(224,246,255,.35)";
    bankContext.shadowBlur = 8;
    bankContext.fill();
    bankContext.shadowBlur = 0;
    bankContext.strokeStyle = "rgba(255,255,255,.9)";
    bankContext.lineWidth = 1.5;
    bankContext.stroke();
  }

  function resize() {
    if (!snowCanvas || !snowContext || !sparkCanvas || !sparkContext) return;
    const snowSize = sizeCanvas(snowCanvas, snowContext);
    width = snowSize.width;
    height = snowSize.height;
    pixelRatio = snowSize.ratio;
    sizeCanvas(sparkCanvas, sparkContext);
    const bankSize = sizeCanvas(bankCanvas, bankContext);
    const points = Math.max(2, Math.ceil(bankSize.width / 4));
    const old = accumulation;
    accumulation = new Float32Array(points);
    for (let i = 0; i < points; i++) {
      const src = Math.round(i / Math.max(1, points - 1) * Math.max(0, old.length - 1));
      accumulation[i] = old[src] || (2 + Math.sin(i * .1));
    }
    flakes = Array.from({ length: Math.min(145, Math.max(42, Math.round(width / 10))) }, () => newFlake(true));
    paintBank();
  }

  function burstAt(element) {
    if (!sparkCanvas) return;
    const rect = element.getBoundingClientRect();
    for (let i = 0; i < 13; i++) {
      const angle = Math.PI * 2 * i / 13 + random(-.15, .15);
      sparks.push({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
        vx: Math.cos(angle) * random(18, 68), vy: Math.sin(angle) * random(18, 68), life: random(.35, .72), size: random(1, 2.8) });
    }
    startLoop();
  }

  function drawFrame(timestamp) {
    rafId = 0;
    if (mode === "off" || document.hidden) return;
    const delta = Math.min(.04, Math.max(.001, (timestamp - (previousFrame || timestamp)) / 1000));
    previousFrame = timestamp;
    if (snowEnabled) {
      wind += (targetWind - wind) * .025;
      snowContext.clearRect(0, 0, width, height);
      const sceneRect = scene.getBoundingClientRect();
      const bankTop = sceneRect.top + sceneRect.height - 16;
      for (const flake of flakes) {
        flake.phase += delta * (.5 + flake.depth);
        flake.y += flake.speed * delta;
        flake.x += (wind * (.15 + flake.depth * .4) + Math.sin(flake.phase) * flake.sway * .18) * delta;
        if (sceneRect.width > 0 && flake.y >= bankTop && flake.y < sceneRect.bottom + 5 && flake.x >= sceneRect.left && flake.x <= sceneRect.right) {
          const slot = Math.min(accumulation.length - 1, Math.floor((flake.x - sceneRect.left) / sceneRect.width * accumulation.length));
          accumulation[slot] = Math.min(21, accumulation[slot] + .025 + flake.depth * .06);
          flake.y = random(-height * .2, -8);
          flake.x = random(0, width);
        } else if (flake.y > height + 8 || flake.x < -24 || flake.x > width + 24) {
          flake.y = random(-height * .2, -8);
          flake.x = random(0, width);
        }
        snowContext.globalAlpha = flake.alpha;
        snowContext.fillStyle = "#fff";
        snowContext.beginPath();
        snowContext.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
        snowContext.fill();
      }
      snowContext.globalAlpha = 1;
      if (timestamp - lastBankPaint > 220) { paintBank(); lastBankPaint = timestamp; }
    } else {
      snowContext.clearRect(0, 0, width, height);
    }
    sparkContext.clearRect(0, 0, sparkCanvas.width / pixelRatio, sparkCanvas.height / pixelRatio);
    for (let i = sparks.length - 1; i >= 0; i--) {
      const spark = sparks[i];
      spark.life -= delta;
      spark.x += spark.vx * delta;
      spark.y += spark.vy * delta;
      spark.vy += 36 * delta;
      if (spark.life <= 0) { sparks.splice(i, 1); continue; }
      sparkContext.globalAlpha = Math.min(1, spark.life / .72);
      sparkContext.fillStyle = "#ffe7a4";
      sparkContext.beginPath();
      sparkContext.arc(spark.x, spark.y, spark.size, 0, Math.PI * 2);
      sparkContext.fill();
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

  function mountEffects() {
    ensureBankCanvas();
    snowCanvas = document.createElement("canvas");
    snowCanvas.className = "fam-holiday-overlay";
    snowCanvas.setAttribute("aria-hidden", "true");
    sparkCanvas = document.createElement("canvas");
    sparkCanvas.className = "fam-holiday-overlay fam-holiday-sparks";
    sparkCanvas.setAttribute("aria-hidden", "true");
    document.body.append(snowCanvas, sparkCanvas);
    snowContext = snowCanvas.getContext("2d", { alpha: true });
    sparkContext = sparkCanvas.getContext("2d", { alpha: true });
    snowEnabled = !reduceMotion.matches;
    const toggle = tools.querySelector("[data-fam-holiday-snow]");
    toggle.disabled = reduceMotion.matches;
    toggle.textContent = reduceMotion.matches ? "Снег выключен: reduced motion" : (snowEnabled ? "Отключить снег" : "Включить снег");
    toggle.setAttribute("aria-pressed", String(snowEnabled));
    activeController = new AbortController();
    window.addEventListener("resize", resize, { passive: true, signal: activeController.signal });
    document.addEventListener("pointermove", (event) => {
      targetWind = ((event.clientX / Math.max(1, width)) - .5) * 22;
    }, { passive: true, signal: activeController.signal });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      else if (!document.hidden) startLoop();
    }, { signal: activeController.signal });
    resize();
    startLoop();
  }

  function removeEffects() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    window.clearTimeout(expiryId);
    expiryId = 0;
    activeController?.abort();
    activeController = null;
    if (snowCanvas) { snowCanvas.width = 1; snowCanvas.height = 1; }
    if (sparkCanvas) { sparkCanvas.width = 1; sparkCanvas.height = 1; }
    snowCanvas?.remove();
    sparkCanvas?.remove();
    snowCanvas = snowContext = sparkCanvas = sparkContext = null;
    flakes = [];
    sparks = [];
    accumulation = new Float32Array(0);
    width = height = 0;
    if (bankContext && bankCanvas) bankContext.clearRect(0, 0, bankCanvas.width, bankCanvas.height);
    if (bankCanvas) { bankCanvas.width = 1; bankCanvas.height = 1; bankCanvas.remove(); }
    bankCanvas = bankContext = null;
  }

  function applyMode(nextMode, updateUrl = false) {
    if (config.emergencyOff || !seasonActive() || !Object.hasOwn(concepts, nextMode)) nextMode = "off";
    const wasActive = mode !== "off";
    mode = nextMode;
    document.body.classList.remove("fam-holiday-enabled", "fam-holiday--fairytale", "fam-holiday--cinematic", "fam-holiday--youth", "fam-holiday-season-off");
    document.body.classList.toggle("fam-holiday-motion-off", reduceMotion.matches);
    if (mode !== "off") {
      document.body.classList.add("fam-holiday-enabled", `fam-holiday--${mode}`);
      ensureUI();
      if (!wasActive) {
        ensureBankCanvas();
        mountEffects();
      }
      const item = concepts[mode];
      const image = scene.querySelector(".fam-holiday-scene-art");
      image.src = item.art;
      scene.className = `fam-holiday-scene fam-holiday-scene--${mode}`;
      scene.querySelector("h2").textContent = item.title;
      scene.querySelector(".fam-holiday-description").textContent = item.description;
      scene.querySelector(".fam-holiday-art-note").textContent = item.caption;
      tools.querySelectorAll("[data-fam-holiday-mode]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.famHolidayMode === mode));
        button.disabled = button.dataset.famHolidayMode !== "off" && (config.emergencyOff || !seasonActive());
      });
      const snowToggle = tools.querySelector("[data-fam-holiday-snow]");
      snowToggle.disabled = reduceMotion.matches;
      snowToggle.textContent = reduceMotion.matches ? "Снег выключен: reduced motion" : (snowEnabled ? "Отключить снег" : "Включить снег");
      snowToggle.setAttribute("aria-pressed", String(snowEnabled));
      if (bankCanvas && bankContext) { sizeCanvas(bankCanvas, bankContext); paintBank(); }
      if (snowEnabled) startLoop();
    } else {
      removeEffects();
      scene?.classList.remove("is-unlit");
      scene?.querySelectorAll(".fam-holiday-ornament").forEach((button) => {
        button.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-label", button.getAttribute("aria-label").replace(/^Погасить /, "Зажечь "));
      });
      tools?.querySelectorAll("[data-fam-holiday-mode]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.famHolidayMode === "off"));
        button.disabled = button.dataset.famHolidayMode !== "off" && (config.emergencyOff || !seasonActive());
      });
      const snowToggle = tools?.querySelector("[data-fam-holiday-snow]");
      if (snowToggle) { snowToggle.disabled = true; snowToggle.textContent = "Снег выключен"; snowToggle.setAttribute("aria-pressed", "false"); }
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
  }

  function setMode(nextMode) {
    if (nextMode !== "off" && !Object.hasOwn(concepts, nextMode)) return;
    if (config.emergencyOff || !seasonActive()) {
      announce(config.emergencyOff ? "Сезонное оформление аварийно отключено" : "Сезонный режим завершён");
      applyMode("off", true);
      return;
    }
    applyMode(nextMode, true);
    if (nextMode !== "off") announce(`Включена концепция «${concepts[nextMode].name}»`);
  }

  function scheduleExpiryCheck() {
    window.clearTimeout(expiryId);
    const remaining = Date.parse("2027-01-31T21:00:00.000Z") - Date.now();
    if (mode === "off") return;
    if (remaining <= 0) { applyMode("off", true); return; }
    expiryId = window.setTimeout(scheduleExpiryCheck, Math.min(remaining, 2_147_000_000));
  }

  window.FAMHoliday = Object.freeze({ setMode, disable: () => setMode("off"), getMode: () => mode });
  if (queryPreview || initialMode !== "off") ensureUI();
  applyMode(initialMode, false);
  if (mode !== "off") expiryId = window.setTimeout(scheduleExpiryCheck, 60_000);
  reduceMotion.addEventListener?.("change", (event) => {
    document.body.classList.toggle("fam-holiday-motion-off", event.matches);
    if (event.matches && mode !== "off") {
      snowEnabled = false;
      clearSnow();
      const toggle = tools?.querySelector("[data-fam-holiday-snow]");
      if (toggle) { toggle.disabled = true; toggle.textContent = "Снег выключен: reduced motion"; toggle.setAttribute("aria-pressed", "false"); }
    }
  });
})();
