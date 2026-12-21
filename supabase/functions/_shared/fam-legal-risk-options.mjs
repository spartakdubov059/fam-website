// Fixed preliminary guidance. These are technical options for human review, not legal conclusions.
export const RISK_OPTIONS = Object.freeze({
  access_control: Object.freeze({
    recommendation: "Сохранить действующие серверные проверки; сузить изменение до необходимого доступа.",
    alternatives: Object.freeze([
      "Оставить текущую политику и добавить тесты отказа для неразрешённых ролей.",
      "Если изменение обязательно, изменить только нужное правило и приложить матрицу ролей и сценарии отказа.",
    ]),
    qa: "Проверить разрешённые и запрещённые роли на чтение и изменение; доказать, что доступ не расширился случайно.",
  }),
  content_moderation: Object.freeze({
    recommendation: "Сохранить все действующие защитные проверки и не ослаблять правила модерации.",
    alternatives: Object.freeze([
      "Исправить ошибку в обработке после модерации без изменения порогов и правил.",
      "Если меняется логика проверки, сравнить синтетические безопасные и запрещённые примеры независимым QA.",
    ]),
    qa: "Проверить сохранение обнаружения травли, угроз и запрещённых контактов; не использовать реальные сообщения учеников.",
  }),
  student_data_handling: Object.freeze({
    recommendation: "Не собирать дополнительные сведения; исключить пользовательские данные из prompt, логов и артефактов.",
    alternatives: Object.freeze([
      "Использовать только синтетический пример или подтверждённый агрегат.",
      "Если данные необходимы функции, сначала описать минимальный набор полей и получить проверку ответственного оператора.",
    ]),
    qa: "Проверить отсутствие ФИО, контактов и иных пользовательских данных в запросах, логах и тестовых артефактах.",
  }),
  file_and_media_handling: Object.freeze({
    recommendation: "Сохранить закрытый доступ к файлам и выдавать только временный доступ по действующим правилам.",
    alternatives: Object.freeze([
      "Передавать проверяющему безопасный идентификатор или агрегат вместо ссылки на файл.",
      "Если нужен файл, оставить хранилище закрытым и ограничить доступ конкретной операцией.",
    ]),
    qa: "Проверить закрытый bucket, срок действия ссылок и запрет постоянных URL в журналах.",
  }),
  external_processing: Object.freeze({
    recommendation: "Предпочесть локальную обработку; не отправлять данные внешнему сервису без отдельной проверки и решения владельца.",
    alternatives: Object.freeze([
      "Выполнить обработку локально на существующей бесплатной инфраструктуре.",
      "Если внешний сервис необходим, сначала описать данные, цель, хранение и получателя; решение остаётся за оператором.",
    ]),
    qa: "Проверить список полей, сетевые адреса, журналы, срок хранения и отсутствие секретов до любого разрешённого вызова.",
  }),
  database_change: Object.freeze({
    recommendation: "Не применять миграцию автоматически; подготовить изолированный прогон, проверенный откат и сохранение журнала.",
    alternatives: Object.freeze([
      "Оставить схему без изменений и решить задачу в существующем контракте.",
      "Если миграция нужна, добавить узкую миграцию с одноразовым тестом прямого применения, отката и повторного применения.",
    ]),
    qa: "Проверить права RPC, отрицательные переходы, повторные вызовы, сохранность строк и журналов.",
  }),
});

const OWNER_TOPICS = Object.freeze({
  personal_data: "student_data_handling",
  access_control: "access_control",
  external_processing: "external_processing",
  moderation: "content_moderation",
});

// Accept only the fixed topic codes validated by the owner adapter.
export function ownerLegalGuidance(topics) {
  return Object.freeze(topics.map(topic => {
    if (topic === "general_review") return Object.freeze({
      topic,
      recommendation: "Уточнить затронутую функцию, данные и цель обработки перед правовой оценкой.",
      alternatives: Object.freeze(["Сохранить текущий процесс до уточнения требований.",
        "Подготовить обезличенный пример и передать его ответственному специалисту."]),
      qa_check: "Проверить границы доступа и отсутствие персональных данных в примере.",
    });
    const category = Object.hasOwn(OWNER_TOPICS, topic) ? OWNER_TOPICS[topic] : null;
    if (!category) throw new Error("invalid_legal_topic");
    const option = RISK_OPTIONS[category];
    return Object.freeze({topic, recommendation: option.recommendation,
      alternatives: option.alternatives, qa_check: option.qa});
  }));
}
