import { createSafeAgentTaskWorker } from '../../app/backend/services/safe-agent-task-worker.mjs';
import { createYdbAgentTaskQueue } from '../../app/backend/repositories/ydb-agent-task-queue.mjs';

// Local synthetic operator console. No model, external service, or release action.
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
  const page = (res, status, message, enabled = false) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
    res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
      + '<title>Штаб · локальный стенд</title><h1>Штаб · локальный стенд</h1><p>' + escape(message) + '</p>'
      + (enabled ? '<form method="post" action="/local-staff"><button>Запустить проверку очереди</button></form>' : '')
      + '<p><a href="/auth/yandex/start">Выбрать тестовый аккаунт</a> · <a href="/">На главную</a></p></html>');
  };
  return async function handle(req, res) {
    const identity = await authenticate(req);
    if (!identity) return page(res, 401, 'Войдите как тестовый администратор.');
    const actor = await resolveActor(identity);
    if (actor?.role !== 'school_admin') return page(res, 403, 'Доступ только тестовому администратору.');
    if (await repository.getActiveAccountSuspension(actor.school_id, actor.id))
      return page(res, 403, 'Доступ временно ограничен.');
    if (req.method === 'GET') return page(res, 200, 'Безопасная проверка служебной очереди в локальной YDB.', true);
    if (req.method !== 'POST') return page(res, 405, 'Метод недоступен.');
    try {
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
      return page(res, 200, rows[0].result_summary, true);
    } catch { return page(res, 503, 'Проверка очереди недоступна.', true); }
  };
}
