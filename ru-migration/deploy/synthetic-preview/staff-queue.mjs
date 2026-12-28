import { randomUUID } from 'node:crypto';
import { createSafeAgentTaskWorker } from '../../app/backend/services/safe-agent-task-worker.mjs';

// Ephemeral adapter for the real restricted worker. No model or release access.
export function createPreviewStaffQueue({ now = Date.now } = {}) {
  const tasks = new Map(), slots = new Map();
  const statuses = ['queued', 'claimed', 'completed', 'blocked', 'failed'];
  function health() {
    const counts = Object.fromEntries(statuses.map(status => [status, 0]));
    for (const task of tasks.values()) counts[task.status]++;
    return { statuses: counts, content_read: false };
  }
  const queue = {
    async claimSafeTasks(limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 5) throw Error('invalid_limit');
      const claimed = [];
      for (const task of tasks.values()) {
        if (claimed.length >= limit) break;
        if (task.status !== 'queued') continue;
        task.status = 'claimed'; task.claim_token = randomUUID();
        claimed.push({ id: task.id, task_type: task.task_type, claim_token: task.claim_token });
      }
      return claimed;
    },
    async finishSafeTask({ id, claimToken, status, summary }) {
      if (!['completed', 'blocked', 'failed'].includes(status) || typeof summary !== 'string'
          || !summary.trim() || summary.length > 1000) throw Error('invalid_result');
      const task = tasks.get(id);
      if (!task || task.status !== 'claimed' || task.claim_token !== claimToken) return false;
      task.status = status; task.summary = summary; task.claim_token = null; task.finished_at = new Date(now()).toISOString();
      return true;
    },
  };
  const worker = createSafeAgentTaskWorker({ queue, handlers: {
    queue_health_check: async () => {
      const result = health();
      if (result.content_read !== false) throw Error('invalid_health');
      return 'Служебная очередь проверена. Ожидают: ' + result.statuses.queued + '. Содержимое сообщений не читалось.';
    },
  } });
  return Object.freeze({
    async runHealthCheck() {
      const slot = new Date(now()).toISOString().slice(0, 16);
      if (!slots.has(slot)) {
        if (tasks.size >= 100) throw Error('queue_full');
        const id = randomUUID();
        tasks.set(id, { id, slot, task_type: 'queue_health_check', status: 'queued' });
        slots.set(slot, id);
      }
      return worker(3);
    },
    snapshot() {
      return { ...health(), history: [...tasks.values()].reverse().slice(0, 10)
        .map(({ id, status, summary, finished_at }) => ({ id, status, summary, finished_at })) };
    },
  });
}
