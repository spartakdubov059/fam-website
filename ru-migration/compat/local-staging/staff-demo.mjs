import { createSafeAgentTaskWorker } from '../../app/backend/services/safe-agent-task-worker.mjs';
import { createYdbAgentTaskQueue } from '../../app/backend/repositories/ydb-agent-task-queue.mjs';

// Local synthetic operator console. No external model, release action or user content.
export function createLocalStaffDemo({ sql, authenticate, resolveActor, repository, now = Date.now }) {
  const queue = createYdbAgentTaskQueue(sql);
  const handlers = {
    queue_health_check: async () => {
      const health = await queue.getSafeTaskQueueHealth();
      if (health.content_read !== false) throw Error('unsafe_health');
      return `Проверка очереди завершена. Ожидают: ${health.statuses.queued}; просроченных аренд: ${health.expired_leases}. Пользовательское содержимое не читалось.`;
    },
  };
  const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const page = (res, status, message, enabled = false, details = '') => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
    res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
      + '<title>Штаб · локальный стенд</title><style>body{font:16px system-ui;background:#101827;color:#eef3ff;margin:0;padding:24px}main{max-width:760px;margin:auto}section{background:#1d2940;padding:18px;border-radius:16px;margin:16px 0}a{color:#a7d6ff}button{background:#a7d6ff;color:#101827;border:0;border-radius:10px;padding:12px;font:inherit;cursor:pointer}li{margin:8px 0}small{color:#bdcce1}</style>'
      + '<main><h1>Штаб · локальный стенд</h1><p>' + escape(message) + '</p>'
      + (enabled ? '<form method="post" action="/local-staff"><button>Запустить проверку очереди</button></form>' : '')
      + details + '<p><a href="/auth/yandex/start">Выбрать тестовый аккаунт</a> · <a href="/">На главную</a></p></main></html>');
  };
  async function dashboard() {
    const [health, metrics, [events]] = await Promise.all([
      queue.getSafeTaskQueueHealth(), repository.getAgentDailyDigestMetrics(),
      sql`SELECT e.event_type AS event_type, e.created_at AS created_at
        FROM fam_agent_task_events AS e INNER JOIN fam_agent_tasks AS t ON e.task_id=t.id
        WHERE t.task_type='queue_health_check' AND e.actor='fam-ru-safe-worker-v1'
        ORDER BY e.created_at DESC LIMIT 10;`,
    ]);
    const counts = [metrics.active_listings, metrics.new_listings_24h, metrics.pending_ideas,
      health.statuses.queued, health.expired_leases];
    if (health.content_read !== false || counts.some(n => !Number.isSafeInteger(n) || n < 0)) throw Error('invalid metrics');
    const history = events.map(event => '<li>' + escape(event.event_type) + ' · ' + escape(event.created_at) + '</li>').join('');
    return '<section><h2>Рабочие показатели</h2><ul><li>Активных объявлений — ' + counts[0]
      + '</li><li>Новых за сутки — ' + counts[1] + '</li><li>Идей ожидают решения — ' + counts[2]
      + '</li><li>Служебных задач в очереди — ' + counts[3] + '</li><li>Просроченных аренд — ' + counts[4]
      + '</li></ul><small>Показаны агрегаты локальной базы.</small></section>'
      + '<section><h2>История проверки очереди</h2>' + (history ? '<ul>' + history + '</ul>' : '<p>Проверок пока нет.</p>') + '</section>';
  }
  return async function handle(req, res) {
    const identity = await authenticate(req);
    if (!identity) return page(res, 401, 'Войдите как тестовый администратор.');
    const actor = await resolveActor(identity);
    if (actor?.role !== 'school_admin') return page(res, 403, 'Доступ только тестовому администратору.');
    if (await repository.getActiveAccountSuspension(actor.school_id, actor.id))
      return page(res, 403, 'Доступ временно ограничен.');
    if (!['GET', 'POST'].includes(req.method)) return page(res, 405, 'Метод недоступен.');
    try {
      if (req.method === 'GET') return page(res, 200, 'Безопасная проверка служебной очереди в локальной YDB.', true, await dashboard());
      const date = new Date(now());
      date.setUTCMinutes(Math.floor(date.getUTCMinutes() / 15) * 15, 0, 0);
      const task = await queue.enqueueSafeTask('queue_health_check', date.toISOString().slice(0, 16));
      if (task.created) {
        const worker = createSafeAgentTaskWorker({ queue: {
          claimSafeTasks: limit => queue.claimSafeTasks(limit, { onlyId: task.id }),
          finishSafeTask: input => queue.finishSafeTask(input),
        }, handlers });
        await worker(1);
      }
      const [rows] = await sql`SELECT status,result_summary FROM fam_agent_tasks WHERE id=${task.id} AND task_type='queue_health_check' LIMIT 1;`;
      const [events] = await sql`SELECT event_type FROM fam_agent_task_events WHERE task_id=${task.id};`;
      if (rows.length !== 1 || rows[0].status !== 'completed'
          || !['created','claimed','completed'].every(type => events.some(event => event.event_type === type)))
        return page(res, 503, 'Завершение задачи не подтверждено. Повторите позже.', true);
      return page(res, 200, rows[0].result_summary, true, await dashboard());
    } catch { return page(res, 503, 'Проверка очереди недоступна.', true); }
  };
}
