Traceback (most recent call last):
  File "<string>", line 1, in <module>
UnicodeDecodeError: 'utf-8' codec can't decode byte 0xd0 in position 3999: unexpected end of data
Traceback (most recent call last):
  File "<string>", line 1, in <module>
UnicodeDecodeError: 'utf-8' codec can't decode byte 0xb0 in position 0: invalid start byte
/external|api-client|integration|webhook/.test(value)) risks.push("external_processing");
  if (value.startsWith("supabase/migrations/")) risks.push("database_change");
  return [...new Set(risks)];
}

function validBranchRef(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 200 ||
      value.startsWith("/") || value.endsWith("/") || value.includes("//") ||
      value.includes("..") || value.includes("@{") || /[~^:?*[\\\x00-\x20\x7f]/.test(value)) return false;
  return value.split("/").every((part) => BRANCH_COMPONENT.test(part) && !part.endsWith(".lock"));
}

function assessPlannedFeature(feature, { scope, branch, revision, versionScopes }) {
  if (feature === undefined || feature === null) return null;
  if (!feature || typeof feature !== "object" || Array.isArray(feature) ||
      Object.keys(feature).sort().join(",") !== "featureKey,riskFlags") {
    throw new Error("Planned feature must contain only an allowlisted feature key and fixed risk flags.");
  }
  if (!FEATURE_KEYS.has(feature.featureKey)) {
    throw new Error("Planned feature key is not allowlisted.");
  }
  if (!feature.riskFlags || typeof feature.riskFlags !== "object" || Array.isArray(feature.riskFlags) ||
      Object.keys(feature.riskFlags).sort().join(",") !== Object.keys(FEATURE_RISK_FLAGS).sort().join(",")) {
    throw new Error("Planned feature must provide every fixed risk flag.");
  }
  for (const value of Object.values(feature.riskFlags)) {
    if (typeof value !== "boolean") throw new Error("Planned feature risk flags must be boolean.");
  }
  const riskCategories = [...new Set(Object.entries(FEATURE_RISK_FLAGS)
    .filter(([flag]) => feature.riskFlags[flag])
    .map(([, category]) => category))].sort();
  const scopeAssessments = versionScopes.map((versionScope) => Object.freeze({
    scope: versionScope,
    status: "human_review_pending",
    release_gate: "feature_review_pending_for_affected_scope",
    applicable_criteria: null,
    verified_criteria: 0,
    readiness_percent: null,
  }));
  return Object.freeze({
    status: "preliminary_technical_risk_screen_only",
    feature_key: feature.featureKey,
    scope,
    branch,
    revision,
    risk_categories: riskCategories,
    risk_flags: Object.freeze({ ...feature.riskFlags }),
    scope_assessments: scopeAssessments,
    qa_acceptance_checks: riskCategories.map((category) => FEATURE_QA_CHECKS[category]),
    legal_opinion: false,
    release_authority: false,
    independent_human_review: "pending_human_review",
    source_verification: "not_performed",
  });
}

export function buildLegalConsultation({ scope, branch, revision, changedFiles = [], taskKey, plannedFeature } = {}) {
  if (!SCOPES.has(scope)) throw new Error("Legal consultation requires an explicit product scope.");
  if (!validBranchRef(branch)) throw new Error("Legal consultation requires an exact safe branch ref.");
  if (typeof revision !== "string" || !SHA.test(revision)) {
    throw new Error("Legal consultation requires an exact 40-character revision.");
  }
  if (!Array.isArray(changedFiles) || changedFiles.length > 200 ||
      changedFiles.some((path) => typeof path !== "string" || path.length > 240 || path.startsWith("/") || path.includes(".."))) {
    throw new Error("Invalid changed-file evidence.");
  }
  if (taskKey !== undefined && !Object.hasOwn(TASK_RISK_TOPICS, taskKey)) {
    throw new Error("Legal consultation requires an allowlisted task key.");
  }

  const riskCounts = new Map();
  for (const risk of taskKey ? TASK_RISK_TOPICS[taskKey] : []) {
    riskCounts.set(risk, (riskCounts.get(risk) || 0) + 1);
  }
  for (const path of changedFiles) {
    for (const risk of classifyPath(path)) riskCounts.set(risk, (riskCounts.get(risk) || 0) + 1);
  }
  if (plannedFeature !== undefined && plannedFeature !== null) {
    const featureKeys = plannedFeature && typeof plannedFeature === "object" &&
      !Array.isArray(plannedFeature) && plannedFeature.riskFlags &&
      typeof plannedFeature.riskFlags === "object" && !Array.isArray(plannedFeature.riskFlags)
      ? Object.entries(FEATURE_RISK_FLAGS).filter(([flag]) => plannedFeature.riskFlags[flag] === true)
      : [];
    for (const [, category] of featureKeys) riskCounts.set(category, (riskCounts.get(category) || 0) + 1);
  }
  const riskCategories = [...riskCounts.keys()].sort();
  const versionScopes = scope === "SHARED" ? ["FAM_CURRENT", "FAM_RU"] : [scope];
  const featureAssessment = assessPlannedFeature(plannedFeature, { scope, branch, revision, versionScopes });
  const reviewRequired = riskCategories.length > 0 || scope !== "FAM_CURRENT" || featureAssessment !== null;
  const checks = [
    "Проверить минимизацию данных и отсутствие персональных данных школьников в запросах и журналах.",
    "Не менять Auth, RLS, роли и модерацию без отдельного обоснования и независимой проверки.",
    "Не подключать платные или внешние сервисы без отдельного согласования.",
    "QA должна проверить заявленные границы, отрицательные сценарии и отсутствие обхода ограничений.",
  ];
  if (scope === "FAM_RU" || scope === "SHARED") {
    checks.push("Для FAM_RU отдельно проверить доказательства миграции; этот статус не блокирует несвязанные безопасные изменения FAM_CURRENT.");
  }

  const scopeAssessments = versionScopes.map((versionScope) => {
    const ruEvidencePending = versionScope === "FAM_RU";
    const pathReviewPending = riskCategories.length > 0 || featureAssessment !== null;
    return Object.freeze({
      scope: versionScope,
      status: pathReviewPending || ruEvidencePending ? "human_review_pending" : "not_assessed",
      applicable_criteria: null,
      verified_criteria: 0,
      readiness_percent: null,
      release_gate: featureAssessment ? "feature_review_pending_for_affected_scope" :
        pathReviewPending ? "review_required_for_affected_scope" :
        ruEvidencePending ? "migration_evidence_pending_for_ru_only" : "no_path_trigger_detected_not_approval",
    });
  });
  const riskOptions = riskCategories.map((category) => Object.freeze({
    category,
    signal_status: taskKey && TASK_RISK_TOPICS[taskKey].includes(category)
      ? "allowlisted_task_scope_signal" : "declared_path_signal",
    priority: "unassessed",
    technical_triage_priority: "significant",
    source_status: "not_verified",
    recommendation: RISK_OPTIONS[category].recommendation,
    alternatives: RISK_OPTIONS[category].alternatives,
    qa_acceptance_check: RISK_OPTIONS[category].qa,
  }));

  return Object.freeze({
    schema_version: 1,
    role: "LEGAL",
    scope,
    branch,
    version_scopes: versionScopes,
    revision,
    risk_categories: riskCategories,
    provisional_priority: riskCategories.length ? "significant" : "advisory",
    priority_basis: riskCategories.length
      ? "Технический triage: allowlisted задача, флаги функции или пути затрагивают чувствительную область. Юридический приоритет остаётся unassessed до проверки источника и применимости человеком."
      : "Не обнаружено allowlisted технических сигналов риска; это рекомендация, а не правовая оценка или подтверждение отсутствия риска.",
    priority_assessment: Object.freeze({
      technical_triage_priority: riskCategories.length ? "significant" : "advisory",
      legal_priority: "unassessed",
      recommended_action: riskCategories.length
        ? "Передать Боссу на ограниченную оценку срочности и составить QA-критерии; автоматически задачу не создавать."
        : "Оставить рекомендацией без блокировки; отсутствие сигналов не подтверждает правовую готовность.",
      critical_rule: "Критический правовой приоритет требует точных доказательств для scope и revision, подтверждённого официального источника и отдельной проверки квалифицированным юристом; пути, хеши и недоступность источника недостаточны.",
      release_authority: false,
    }),
    status: reviewRequired ? "advisory_review_pending" : "no_trigger_detected_not_legal_approval",
    human_review_required: reviewRequired,
    legal_opinion: false,
    release_authority: false,
    source_verification: { status: "not_performed", sources: [], checked_at: null },
    unresolved_questions: [
      "Какие действующие редакции официальных актов применимы к затронутой функции и контуру?",
      "Подтвердили ли вывод ответственный оператор и, если требуется, квалифицированный юрист?",
    ],
    scope_assessments: scopeAssessments,
    planned_feature_assessment: featureAssessment,
    independent_review: reviewRequired ? "pending_human_review" : "not_triggered_by_path_signal",
    evidence: {
      changed_file_count: changedFiles.length,
      task_key: taskKey ?? null,
      signal_source: taskKey ? "allowlisted_task_scope_and_declared_paths" : "declared_paths",
      risk_counts: Object.fromEntries([...riskCounts].sort(([a], [b]) => a.localeCompare(b))),
    },
    risk_options: riskOptions,
    qwen_guidance: {
      goal: "Учитывать перечисленные технические риски и не выходить за согласованный scope.",
      priority_assessment: Object.freeze({
        technical_triage_priority: riskCategories.length ? "significant" : "advisory",
        legal_priority: "unassessed",
        recommended_action: riskCategories.length
          ? "Передать Боссу на ограниченную оценку срочности и составить QA-критерии; автоматически задачу не создавать."
          : "Оставить рекомендацией без блокировки; отсутствие сигналов не подтверждает правовую готовность.",
        critical_rule: "Не назначать critical по путям, хешам или непроверенным данным.",
      }),
      restrictions: ["Не включать реальные данные школьников или секреты.", "Не менять Auth, RLS, роли или production-модерацию без отдельного согласования."],
      qa_acceptance_checks: checks,
      alternatives: riskOptions,
      planned_feature_assessment: featureAssessment,
      human_decision_required_before_release: reviewRequired,
    },
  });
}
