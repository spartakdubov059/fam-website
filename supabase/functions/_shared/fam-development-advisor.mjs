const MAX_ROWS = 14;
const REQUIRED_DAYS = 6;
const MAX_AGE_MS = 48 * 60 * 60 * 1000;
const IDEA_BANDS = new Set(["unknown", "none", "suppressed", "5_9", "10_24", "25_plus"]);
const IDEA_BAND_RANK = Object.freeze({ none: 0, "5_9": 1, "10_24": 2, "25_plus": 3 });
const LISTING_BANDS = new Set(["unknown", "suppressed", "5_9", "10_24", "25_plus"]);
const LISTING_BAND_RANK = Object.freeze({ suppressed: 1, "5_9": 2, "10_24": 3, "25_plus": 4 });

function validDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

function validateRows(rows) {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return [];
  const safe = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || !validDate(row.report_date) || seen.has(row.report_date) ||
        !LISTING_BANDS.has(row.active_listings_band) ||
        !LISTING_BANDS.has(row.new_listings_24h_band) ||
        !IDEA_BANDS.has(row.pending_council_ideas_band) ||
        typeof row.generated_at !== "string" || !Number.isFinite(Date.parse(row.generated_at))) continue;
    seen.add(row.report_date);
    safe.push({
      report_date: row.report_date,
      generated_at: new Date(row.generated_at).toISOString(),
      active_listings_band: row.active_listings_band,
      new_listings_24h_band: row.new_listings_24h_band,
      pending_council_ideas_band: row.pending_council_ideas_band,
    });
  }
  return safe.sort((a, b) => b.report_date.localeCompare(a.report_date)).slice(0, MAX_ROWS);
}

const averageNumbers = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const averageRank = (rows, key) => rows.reduce((sum, row) => sum + LISTING_BAND_RANK[row[key]], 0) / rows.length;

// Fixed, advisory-only briefs. The same catalogue is used in daily reports and
// owner-facing status; no free text or user records are accepted as input.
export const developmentBriefs = Object.freeze({
  review_listing_discovery: Object.freeze({
    title: "Проверить, насколько заметен и понятен раздел объявлений",
    hypothesis: "Снижение агрегатов может быть связано с заметностью или понятностью раздела; причина этими счётчиками не устанавливается.",
    expected_benefit: "Потенциально упростить поиск и размещение объявлений; пользу нужно проверить отдельно, до изменения продукта она не подтверждена.",
    next_step: "Предложить владельцу проверку сценария просмотра и добавления объявления; не менять продукт автоматически.",
    design_brief: Object.freeze({
      status: "proposal_only",
      user_scenario: "Ученик с действующей сессией хочет быстро найти объявления и понять, как посмотреть детали или добавить своё.",
      options: Object.freeze([
        "Проверить заметность входа в раздел на мобильном и настольном экране.",
        "Проверить пустое состояние, загрузку и ошибку: понятно ли, что происходит и какой безопасный следующий шаг доступен.",
        "Сравнить текущий сценарий с одним упрощённым макетом до разработки; не менять Auth и роли.",
      ]),
      acceptance_checks: Object.freeze([
        "Синтетический проход на узком и широком экране находит раздел без поиска по странице.",
        "При пустом результате и ошибке видны разные понятные состояния.",
        "Клавиатурный фокус и подписи элементов остаются доступными.",
        "Любое изменение интерфейса проходит независимую QA и отдельное решение владельца.",
      ]),
      risks: Object.freeze([
        "Счётчики не объясняют причину снижения и не подтверждают проблемы интерфейса.",
        "Нельзя делать выводы о поведении отдельных учеников или малых групп.",
      ]),
      cost: "Только проектная проверка без нового сервиса; трудоёмкость реализации не оценивалась.",
      priority: "advisory",
    }),
    authority: "recommendation_only",
  }),
  review_idea_feedback_loop: Object.freeze({
    title: "Проверить очередь идей и обратную связь Совета",
    hypothesis: "Рост диапазона ожидающих идей может означать, что участники дольше ждут решения; агрегаты не устанавливают причину.",
    expected_benefit: "Потенциально сделать состояние идеи и ожидаемый следующий шаг понятнее; влияние на работу Совета требует отдельной проверки.",
    next_step: "Предложить владельцу проверить понятность статусов идеи и порядок обратной связи; не читать тексты идей и не менять продукт автоматически.",
    design_brief: Object.freeze({
      status: "proposal_only",
      user_scenario: "Участник школы предлагает идею и хочет понимать, что происходит после отправки.",
      options: Object.freeze([
        "Проверить, виден ли понятный текущий статус и безопасный следующий шаг.",
        "Проверить на синтетических сценариях состояния ожидания, принятия и отклонения.",
        "Сравнить один вариант краткого объяснения процесса до разработки; не читать пользовательские предложения.",
      ]),
      acceptance_checks: Object.freeze([
        "Синтетический пользователь понимает статус и ожидаемый следующий шаг.",
        "Пустое состояние отличается от ожидания решения.",
        "Доступность клавиатуры и мобильный сценарий проверены независимо.",
        "Любое изменение проходит независимую QA и отдельное решение владельца.",
      ]),
      risks: Object.freeze([
        "Диапазоны не раскрывают точные значения и подавляют сигнал при малом числе школ.",
        "Рост очереди не доказывает проблему интерфейса или задержку конкретного сотрудника.",
      ]),
      cost: "Проверка гипотезы и макета без нового сервиса; трудоёмкость реализации не оценивалась.",
      priority: "advisory",
    }),
    authority: "recommendation_only",
  }),
});

export function getDevelopmentBrief(key) {
  return typeof key === "string" && Object.hasOwn(developmentBriefs, key) ? developmentBriefs[key] : null;
}

export function buildDevelopmentAdvisor(rows = [], { now = Date.now() } = {}) {
  const snapshots = validateRows(rows);
  const empty = (reason) => Object.freeze({
    state: "no_data", reason, snapshot_count: snapshots.length,
    latest_report_date: snapshots[0]?.report_date || null,
    latest_generated_at: snapshots[0]?.generated_at || null,
    proposals: Object.freeze([]),
  });
  if (snapshots.length < REQUIRED_DAYS) return empty("insufficient_history");

  const newestMs = Date.parse(snapshots[0].generated_at);
  const reportMs = Date.parse(snapshots[0].report_date + "T00:00:00Z");
  if (newestMs > now + 5 * 60_000 || now - newestMs > MAX_AGE_MS ||
      reportMs > now + 86400_000 || now - reportMs > 3 * 86400_000) return empty("stale_snapshot");
  // Reports are generated for their UTC date. A fresh newest row cannot
  // establish that the comparison rows belong to their stated dates.
  if (snapshots.slice(0, REQUIRED_DAYS).some(row =>
    row.generated_at.slice(0, 10) !== row.report_date || Date.parse(row.generated_at) > now + 5 * 60_000)) {
    return empty("inconsistent_snapshot_dates");
  }
  for (let index = 1; index < REQUIRED_DAYS; index++) {
    const expectedPrevious = new Date(Date.parse(snapshots[index - 1].report_date + "T00:00:00Z") - 86_400_000)
      .toISOString().slice(0, 10);
    if (snapshots[index].report_date !== expectedPrevious) return empty("gapped_history");
  }
  if (snapshots.slice(0, REQUIRED_DAYS).some((row) =>
    row.active_listings_band === "unknown" || row.new_listings_24h_band === "unknown")) {
    return empty("incomplete_aggregate");
  }

  const recent = snapshots.slice(0, 3);
  const previous = snapshots.slice(3, 6);
  const previousActive = averageRank(previous, "active_listings_band");
  const recentActive = averageRank(recent, "active_listings_band");
  const previousNew = averageRank(previous, "new_listings_24h_band");
  const recentNew = averageRank(recent, "new_listings_24h_band");
  const activeDrop = previousActive >= 3 && recentActive <= previousActive - 0.75;
  const newListingDrop = previousNew >= 2 && recentNew <= 1;
  const proposals = [];
  if (activeDrop || newListingDrop) proposals.push(Object.freeze({
    key: "review_listing_discovery",
    scope: "FAM_CURRENT",
    ...developmentBriefs.review_listing_discovery,
    evidence: Object.freeze({
      snapshots: REQUIRED_DAYS,
      previous_active_listings_bands: [...new Set(previous.map((row) => row.active_listings_band))],
      recent_active_listings_bands: [...new Set(recent.map((row) => row.active_listings_band))],
      previous_new_listings_24h_bands: [...new Set(previous.map((row) => row.new_listings_24h_band))],
      recent_new_listings_24h_bands: [...new Set(recent.map((row) => row.new_listings_24h_band))],
      privacy_threshold: "точные показатели меньше пяти скрываются; остальные передаются диапазонами",
    }),

  }));

  const priorIdeaRanks = previous.map((row) => IDEA_BAND_RANK[row.pending_council_ideas_band]);
  const recentIdeaRanks = recent.map((row) => IDEA_BAND_RANK[row.pending_council_ideas_band]);
  const hasCompleteIdeaBands = [...priorIdeaRanks, ...recentIdeaRanks].every(Number.isFinite);
  const ideaBacklogRising = hasCompleteIdeaBands &&
    averageNumbers(priorIdeaRanks) < 2 && averageNumbers(recentIdeaRanks) >= 2;
  if (ideaBacklogRising) proposals.push(Object.freeze({
    key: "review_idea_feedback_loop",
    scope: "FAM_CURRENT",
    ...developmentBriefs.review_idea_feedback_loop,
    evidence: Object.freeze({
      snapshots: REQUIRED_DAYS,
      previous_pending_ideas_bands: [...new Set(previous.map((row) => row.pending_council_ideas_band))],
      recent_pending_ideas_bands: [...new Set(recent.map((row) => row.pending_council_ideas_band))],
      privacy_threshold: "не менее пяти школ с сигналом; вклад каждой школы ограничен пятью",
    }),

  }));

  return Object.freeze({
    state: proposals.length ? "confirmed" : hasCompleteIdeaBands ? "checked_no_signal" : "partial_data",
    reason: proposals.length ? "aggregate_change_detected" : hasCompleteIdeaBands ? "no_threshold_crossed" : "insufficient_idea_aggregate",
    idea_data_state: hasCompleteIdeaBands ? "complete" : "partial",
    snapshot_count: REQUIRED_DAYS,
    latest_report_date: snapshots[0].report_date,
    latest_generated_at: snapshots[0].generated_at,
    proposals: Object.freeze(proposals),
  });
}

export function renderDevelopmentAdvisor(result) {
  const labels = {
    confirmed: "есть предложение по проверяемой гипотезе",
    checked_no_signal: "пороговые изменения не обнаружены",
    partial_data: "часть агрегированных данных недоступна или скрыта",
    no_data: "недостаточно свежих агрегированных данных",
  };
  const lines = [
    "## Советник по развитию — агрегированные сигналы",
    "Состояние: " + (labels[result?.state] || labels.no_data) + ".",
  ];
  if (result?.latest_report_date) lines.push("Последняя сводка: " + result.latest_report_date + "; дней в проверке: " + result.snapshot_count + ".");
  if (result?.reason === "inconsistent_snapshot_dates") lines.push("Даты создания сводок не совпадают с датами отчётов UTC. Сравнение остановлено.");
  if (result?.idea_data_state === "partial") {
    lines.push("Данные очереди идей: недостаточно, отсутствуют, некорректны или скрыты порогом приватности; гипотеза по этому направлению не подтверждается.");
  }
  if (!result?.proposals?.length) {
    lines.push(result?.state === "partial_data"
      ? "Гипотезы по очереди идей не строились: сводки отсутствуют, некорректны или скрыты порогом приватности. Это не считается подтверждённым отсутствием сигнала."
      : "Регистрации и просмотры отдельных функций не анализируются; диапазон очереди идей подавлен при недостаточной агрегированной выборке.");
  }
  for (const proposal of result?.proposals || []) {
    const evidenceLine = proposal.key === "review_listing_discovery"
      ? "  Диапазоны объявлений: активные — " + proposal.evidence.previous_active_listings_bands.join(", ") +
        " → " + proposal.evidence.recent_active_listings_bands.join(", ") +
        "; новые за сутки — " + proposal.evidence.previous_new_listings_24h_bands.join(", ") +
        " → " + proposal.evidence.recent_new_listings_24h_bands.join(", ") +
        "; " + proposal.evidence.privacy_threshold + "."
      : "  Агрегированные диапазоны ожидающих идей: " + proposal.evidence.previous_pending_ideas_bands.join(", ") +
        " → " + proposal.evidence.recent_pending_ideas_bands.join(", ") +
        "; применён порог: " + proposal.evidence.privacy_threshold + ".";
    lines.push(
      "- **" + proposal.title + "** (гипотеза, не установленная причина). " + proposal.hypothesis,
      evidenceLine,
      "  Ожидаемая польза (не подтверждённая): " + proposal.expected_benefit,
      "  Затраты: " + proposal.design_brief.cost,
      "  Следующий шаг: " + proposal.next_step,
      "  UX-задание: " + proposal.design_brief.options.join(" "),
      "  Критерии: " + proposal.design_brief.acceptance_checks.join(" "),
      "  Риски: " + proposal.design_brief.risks.join(" "),
    );
  }
  lines.push("Используются только дневные счётчики объявлений и диапазоны очереди идей с порогом пяти школ. Нет доступа к профилям, регистрациям, перепискам или текстам идей; Советник только рекомендует и не создаёт задачи автоматически.");
  return lines.join("\n");
}
