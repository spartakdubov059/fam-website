import { createSchoolAgentReports } from '../../app/backend/services/school-agent-reports.mjs';
import { createPreviewStaffQueue } from './staff-queue.mjs';

// Local synthetic reporting only. No model calls, code changes or releases.
export function createPreviewStaff({ authenticate, resolveActor, repository }) {
  const schoolId = 'synthetic-school';
  const refresh = createSchoolAgentReports({ repository, schools: [{ id: schoolId }] });
  const queue = createPreviewStaffQueue();
  const escape = s => String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
  function page(res, status, content) {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
    res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
      + '<title>Штаб · предпросмотр</title><h1>Штаб — тестовая сводка</h1>'
      + '<p>Синтетические данные. Правила аналитики, без внешней модели.</p>' + content + '<p><a href="/">На главную</a></p></html>');
  }
  return async (req, res) => {
    const actor = await resolveActor(await authenticate(req));
    if (!actor?.active || actor.role !== 'school_admin' || actor.school_id !== schoolId)
      return page(res, 403, '<p>Доступ только тестовому администратору.</p>');
    try {
      if (req.method === 'POST') {
        let body = '', bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 512) return page(res, 413, '<p>Слишком большой запрос.</p>');
          body += chunk.toString('utf8');
        }
        const form = new URLSearchParams(body);
        if (form.get('action') === 'refresh') await refresh();
        else if (form.get('action') === 'queue-check') await queue.runHealthCheck();
        else if (form.get('action') === 'review') {
          const decision = form.get('decision'), id = form.get('id');
          if (!/^[a-f0-9]{64}$/.test(id || '') || !['approved','rejected'].includes(decision))
            return page(res, 400, '<p>Некорректное решение.</p>');
          if (!await repository.reviewSchoolAgentIdea({ id, schoolId, reviewerId: actor.id, decision }))
            return page(res, 409, '<p>Предложение уже рассмотрено.</p>');
        } else return page(res, 400, '<p>Неизвестное действие.</p>');
      } else if (req.method !== 'GET') return page(res, 405, '');
      const { report, ideas } = await repository.getSchoolAgentDashboard(schoolId);
      const { history } = queue.snapshot();
      return page(res, 200, '<p>' + escape(report?.summary || 'Сводка ещё не создана.') + '</p>'
        + '<form method="post"><button name="action" value="refresh">Обновить сводку</button></form>'
        + '<h2>Служебная очередь</h2><form method="post"><button name="action" value="queue-check">Проверить очередь</button></form>'
        + (history.length ? '<ul>' + history.map(task => '<li>' + escape(task.status) + ' · '
          + escape(task.summary || 'В обработке') + '</li>').join('') + '</ul>' : '<p>Задач пока нет.</p>')
        + '<h2>Ожидающие предложения</h2>' + (ideas.length ? ideas.map(idea =>
          '<section><h3>' + escape(idea.title) + '</h3><p>' + escape(idea.summary) + '</p>'
          + '<form method="post"><input type="hidden" name="action" value="review"><input type="hidden" name="id" value="' + escape(idea.id)
          + '"><button name="decision" value="approved">Одобрить</button> <button name="decision" value="rejected">Отклонить</button></form></section>').join('') : '<p>Нет предложений.</p>'));
    } catch { return page(res, 503, '<p>Сводка недоступна.</p>'); }
  };
}
