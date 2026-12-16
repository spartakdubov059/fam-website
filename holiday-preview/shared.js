(() => {
  "use strict";

  const body = document.body;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const forcedDate = new URLSearchParams(location.search).get("demoDate");
  const now = forcedDate ? new Date(`${forcedDate}T00:00:00`) : new Date();
  const seasonActive = window.FamHolidaySeason?.isHolidaySeasonActive(now) ?? true;
  const toast = document.querySelector("[data-toast]");
  const snowCanvas = document.querySelector(".snowfall");
  const bankCanvas = document.querySelector(".snow-bank");
  const sparksCanvas = document.querySelector(".spark-canvas");
  let toastTimer = 0;
  let snowEnabled = seasonActive && !reducedMotion;
  let lightsEnabled = true;

  if (!seasonActive) {
    body.classList.add("season-disabled");
  }
  if (reducedMotion) {
    body.classList.add("motion-off");
    document.querySelectorAll("[data-snow-toggle]").forEach((button) => {
      button.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-label", "Снег отключён настройкой уменьшения движения");
    });
  }
  if (seasonActive && !reducedMotion) {
    document.querySelectorAll("[data-snow-toggle]").forEach((button) => {
      button.setAttribute("aria-pressed", "true");
      button.setAttribute("aria-label", "Выключить снег");
    });
  }

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    requestAnimationFrame(() => toast.classList.add("is-visible"));
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.classList.remove("is-visible");
      window.setTimeout(() => { toast.hidden = true; }, 280);
    }, 2400);
  }

  document.querySelectorAll("[data-demo-action]").forEach((button) => {
    button.addEventListener("click", () => showToast(button.dataset.demoAction));
  });

  document.querySelectorAll("[data-surprise]").forEach((button) => {
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", () => {
      const note = document.querySelector("[data-surprise-note]");
      if (!note) {
        showToast("Секрет найден в зимнем лобби!");
        return;
      }
      const open = !note.classList.contains("is-open");
      note.classList.toggle("is-open", open);
      button.setAttribute("aria-expanded", String(open));
      showToast(open ? "Ты нашёл скрытую зимнюю записку" : "Записка спрятана");
    });
  });

  document.querySelectorAll("[data-light]").forEach((button) => {
    button.addEventListener("click", () => {
      const on = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(on));
      const allOff = [...document.querySelectorAll("[data-light]")].every((item) => item.getAttribute("aria-pressed") === "false");
      body.classList.toggle("garland-off", allOff);
      showToast(on ? "Огонёк зажёгся" : "Огонёк погас");
      burstAt(button);
    });
  });

  document.querySelectorAll("[data-ornament]").forEach((button) => {
    button.addEventListener("click", () => {
      const on = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(on));
      button.classList.toggle("is-lit", on);
      showToast(on ? "Украшение поймало свет" : "Украшение мягко погасло");
      burstAt(button);
    });
  });

  document.querySelectorAll("[data-snow-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!seasonActive) return;
      if (reducedMotion) {
        showToast("Анимация отключена настройкой «Уменьшить движение»");
        return;
      }
      snowEnabled = !snowEnabled;
      button.setAttribute("aria-pressed", String(snowEnabled));
      button.setAttribute("aria-label", snowEnabled ? "Выключить снег" : "Включить снег");
      if (!snowEnabled && bankCanvas) bankCanvas.style.opacity = "0.28";
      if (snowEnabled && bankCanvas) bankCanvas.style.opacity = "1";
      if (!snowEnabled) snowContext?.clearRect(0, 0, width, height);
      else startAnimation();
      showToast(snowEnabled ? "Снегопад включён" : "Снегопад остановлен");
    });
  });

  document.querySelectorAll("[data-carousel]").forEach((button) => {
    button.addEventListener("click", () => {
      const track = document.querySelector(`[data-carousel-track="${button.dataset.carousel}"]`);
      if (!track) return;
      const card = track.querySelector(".event-card");
      const distance = card ? card.getBoundingClientRect().width + 14 : track.clientWidth * 0.8;
      track.scrollBy({ left: Number(button.dataset.direction) * distance, behavior: reducedMotion ? "auto" : "smooth" });
    });
  });

  document.querySelectorAll("[data-countdown]").forEach((output) => {
    const renderCountdown = () => {
      const current = new Date();
      const target = new Date(current.getFullYear() + 1, 0, 1);
      const remaining = Math.max(0, target.getTime() - current.getTime());
      const days = Math.floor(remaining / 86400000);
      const hours = Math.floor(remaining / 3600000) % 24;
      output.textContent = `До каникул осталось: ${days} д ${String(hours).padStart(2, "0")} ч`;
    };
    renderCountdown();
    window.setInterval(renderCountdown, 60000);
  });

  if (!seasonActive || reducedMotion || !snowCanvas || !bankCanvas) return;

  const snowContext = snowCanvas.getContext("2d", { alpha: true });
  const bankContext = bankCanvas.getContext("2d", { alpha: true });
  const sparkContext = sparksCanvas?.getContext("2d", { alpha: true });
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let bankWidth = 0;
  let bankHeight = 0;
  let accumulation = new Float32Array(0);
  let wind = 0;
  let desiredWind = 0;
  let lastFrame = 0;
  let lastBankPaint = 0;
  let frameHandle = 0;
  const flakes = [];
  const bursts = [];
  const random = (min, max) => min + Math.random() * (max - min);

  function sizeCanvas(canvas, context) {
    if (!canvas || !context) return { width: 0, height: 0 };
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.min(1.5, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { width: rect.width, height: rect.height, ratio };
  }

  function createFlake(spawnAbove = false) {
    const depth = Math.random();
    return {
      x: random(0, width), y: spawnAbove ? random(-height, -5) : random(-24, height),
      depth, radius: 0.65 + depth * 2.45, speed: 21 + depth * 73,
      sway: random(4, 26), phase: random(0, Math.PI * 2), spin: random(-1, 1), alpha: 0.18 + depth * 0.65,
    };
  }

  function resize() {
    const dimensions = sizeCanvas(snowCanvas, snowContext);
    width = dimensions.width;
    height = dimensions.height;
    const bankDimensions = sizeCanvas(bankCanvas, bankContext);
    bankWidth = bankDimensions.width;
    bankHeight = bankDimensions.height;
    const points = Math.max(2, Math.ceil(bankWidth / 3));
    if (accumulation.length !== points) {
      const previous = accumulation;
      accumulation = new Float32Array(points);
      for (let i = 0; i < points; i++) {
        const source = Math.round(i / Math.max(1, points - 1) * Math.max(0, previous.length - 1));
        accumulation[i] = previous[source] || (12 + Math.sin(i * 0.12) * 3);
      }
    }
    if (sparksCanvas && sparkContext) sizeCanvas(sparksCanvas, sparkContext);
    const count = Math.min(155, Math.max(52, Math.round(width / 9)));
    flakes.length = 0;
    for (let i = 0; i < count; i++) flakes.push(createFlake(true));
    paintBank();
  }

  function paintBank() {
    if (!bankContext || !bankWidth || !bankHeight) return;
    bankContext.clearRect(0, 0, bankWidth, bankHeight);
    const softened = new Float32Array(accumulation.length);
    for (let i = 0; i < accumulation.length; i++) {
      const before = accumulation[Math.max(0, i - 1)];
      const after = accumulation[Math.min(accumulation.length - 1, i + 1)];
      softened[i] = (before + accumulation[i] * 2 + after) / 4;
    }
    const base = bankHeight - 1;
    const shape = (i) => Math.min(bankHeight * 0.58, softened[i] + 3 + Math.sin(i * 0.065) * 2.3 + Math.sin(i * 0.021) * 1.8);
    bankContext.beginPath();
    bankContext.moveTo(0, base);
    for (let i = 0; i < softened.length; i++) {
      const x = i / Math.max(1, softened.length - 1) * bankWidth;
      bankContext.lineTo(x, base - shape(i));
    }
    bankContext.lineTo(bankWidth, base);
    bankContext.closePath();
    const gradient = bankContext.createLinearGradient(0, bankHeight * 0.38, 0, bankHeight);
    gradient.addColorStop(0, "rgba(255,255,255,.92)");
    gradient.addColorStop(0.35, "rgba(232,244,249,.93)");
    gradient.addColorStop(1, "rgba(199,220,232,.86)");
    bankContext.fillStyle = gradient;
    bankContext.shadowColor = "rgba(220,242,250,.3)";
    bankContext.shadowBlur = 12;
    bankContext.fill();
    bankContext.shadowBlur = 0;
    bankContext.beginPath();
    for (let i = 0; i < softened.length; i++) {
      const x = i / Math.max(1, softened.length - 1) * bankWidth;
      const y = base - shape(i) + 1;
      if (i === 0) bankContext.moveTo(x, y); else bankContext.lineTo(x, y);
    }
    bankContext.strokeStyle = "rgba(255,255,255,.93)";
    bankContext.lineWidth = 2;
    bankContext.stroke();
  }

  function burstAt(element) {
    if (!sparksCanvas || !sparkContext) return;
    const rect = element.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    for (let i = 0; i < 15; i++) {
      const angle = Math.PI * 2 * i / 15 + random(-0.15, 0.15);
      bursts.push({ x: cx, y: cy, vx: Math.cos(angle) * random(18, 75), vy: Math.sin(angle) * random(18, 75), life: random(0.36, 0.8), max: 0.8, size: random(1, 3.2) });
    }
    startAnimation();
  }

  function startAnimation() {
    if (!frameHandle && document.visibilityState !== "hidden" && (snowEnabled || bursts.length)) {
      lastFrame = 0;
      frameHandle = requestAnimationFrame(frame);
    }
  }

  document.addEventListener("pointermove", (event) => {
    desiredWind = ((event.clientX / Math.max(1, width)) - 0.5) * 25;
  }, { passive: true });

  function frame(timestamp) {
    frameHandle = 0;
    if (document.visibilityState === "hidden") return;
    const delta = Math.min(0.04, Math.max(0.001, (timestamp - (lastFrame || timestamp)) / 1000));
    lastFrame = timestamp;
    if (snowEnabled) {
      wind += (desiredWind - wind) * 0.025;
      snowContext.clearRect(0, 0, width, height);
      const landing = bankCanvas.getBoundingClientRect();
      const bankThreshold = landing.top + landing.height * 0.29;

      for (const flake of flakes) {
      flake.phase += delta * (0.5 + flake.depth);
      flake.y += flake.speed * delta;
      flake.x += (wind * (0.15 + flake.depth * 0.42) + Math.sin(flake.phase) * flake.sway * 0.19) * delta;
      if (landing.width > 0 && flake.y >= bankThreshold && flake.y < landing.bottom + 5 && flake.x >= landing.left && flake.x <= landing.right) {
        const local = Math.max(0, Math.min(accumulation.length - 1, Math.floor((flake.x - landing.left) / landing.width * accumulation.length)));
        const weight = 0.025 + flake.depth * 0.072;
        accumulation[local] = Math.min(bankHeight * 0.48, accumulation[local] + weight);
        flake.y = random(-height * 0.2, -8);
        flake.x = random(0, width);
      } else if (flake.y > height + 10 || flake.x < -25 || flake.x > width + 25) {
        flake.y = random(-height * 0.25, -5);
        flake.x = random(0, width);
      }
      snowContext.globalAlpha = flake.alpha;
      snowContext.fillStyle = "#fff";
      snowContext.beginPath();
      snowContext.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      snowContext.fill();
      if (flake.depth > 0.82) {
        snowContext.globalAlpha = flake.alpha * 0.28;
        snowContext.beginPath();
        snowContext.ellipse(flake.x - 1.5, flake.y - 1.5, flake.radius * 1.2, flake.radius * 0.45, -0.5, 0, Math.PI * 2);
        snowContext.fill();
      }
      }
      snowContext.globalAlpha = 1;

      if (timestamp - lastBankPaint > 220) {
        paintBank();
        lastBankPaint = timestamp;
      }
    }
    if (sparkContext && sparksCanvas) {
      const ratio = Math.min(1.5, window.devicePixelRatio || 1);
      sparkContext.clearRect(0, 0, sparksCanvas.width / ratio, sparksCanvas.height / ratio);
      for (let i = bursts.length - 1; i >= 0; i--) {
        const spark = bursts[i];
        spark.life -= delta;
        spark.x += spark.vx * delta;
        spark.y += spark.vy * delta;
        spark.vy += 36 * delta;
        if (spark.life <= 0) { bursts.splice(i, 1); continue; }
        sparkContext.globalAlpha = Math.min(1, spark.life / spark.max);
        sparkContext.fillStyle = "#ffe7a4";
        sparkContext.beginPath();
        sparkContext.arc(spark.x, spark.y, spark.size, 0, Math.PI * 2);
        sparkContext.fill();
      }
      sparkContext.globalAlpha = 1;
    }
    if (snowEnabled || bursts.length) frameHandle = requestAnimationFrame(frame);
  }

  window.addEventListener("resize", resize, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") startAnimation();
    else if (frameHandle) {
      cancelAnimationFrame(frameHandle);
      frameHandle = 0;
    }
  });
  resize();
  startAnimation();
})();
