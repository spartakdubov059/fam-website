import { createServer, request } from 'node:http';
import { readFileSync } from 'node:fs';
import { availableParallelism, totalmem, loadavg } from 'node:os';

function read(path) { try { return readFileSync(path, 'utf8'); } catch { return ''; } }
function number(text, key) {
  const match = text.match(new RegExp('^' + key + ':?\\s+(\\d+)', 'm'));
  return match ? Number(match[1]) : null;
}
function sample(pid) {
  const status = read('/proc/' + pid + '/status');
  const mem = read('/proc/meminfo');
  const cpu = read('/sys/fs/cgroup/cpu.stat');
  return {
    rss_kib: number(status, 'VmRSS'), swap_kib: number(status, 'VmSwap'),
    threads: number(status, 'Threads'), available_kib: number(mem, 'MemAvailable'),
    swap_total_kib: number(mem, 'SwapTotal'), swap_free_kib: number(mem, 'SwapFree'),
    cgroup_memory_bytes: Number(read('/sys/fs/cgroup/memory.current')) || null,
    cgroup_swap_bytes: Number(read('/sys/fs/cgroup/memory.swap.current')) || null,
    throttled_usec: number(cpu, 'throttled_usec'), throttle_events: number(cpu, 'nr_throttled'),
    thermal_millic: Number(read('/sys/class/thermal/thermal_zone0/temp')) || null,
    cpu_usage_usec: number(cpu, 'usage_usec'),
    load_1m: loadavg()[0],
  };
}
function numericTimings(t) {
  const out = {};
  for (const k of ['cache_n','prompt_n','prompt_ms','prompt_per_second','predicted_n','predicted_ms','predicted_per_second']) {
    if (Number.isFinite(t?.[k])) out[k] = t[k];
  }
  return out;
}

export async function startTelemetry() {
  let pid = Number(process.env.FAM_LLAMA_PID);
  const resources = { logical_parallelism: availableParallelism(), host_memory_bytes: totalmem(),
    startup_ms: Number(process.env.FAM_LLAMA_STARTUP_MS) || null,
    cgroup_memory_max: /^\d+$/.test(read('/sys/fs/cgroup/memory.max').trim()) ? Number(read('/sys/fs/cgroup/memory.max').trim()) : null,
    cpu_quota: read('/sys/fs/cgroup/cpu.max').trim() || null, samples: 0 };
  let active = null;
  let timer = null;
  function collect() {
    const s = sample(pid);
    resources.samples++;
    if (!resources.first) resources.first = s;
    resources.last = s;
    for (const key of ['rss_kib','swap_kib','threads','load_1m']) {
      if (s[key] !== null) resources['peak_' + key] = Math.max(resources['peak_' + key] || 0, s[key]);
    }
    if (s.available_kib !== null) resources.min_available_kib = Math.min(resources.min_available_kib ?? Infinity, s.available_kib);
  }
  collect();
  timer = setInterval(() => {
    collect();
    if (!active?.length) return;
    const entry = active.at(-1);
    fetch('http://127.0.0.1:8081/slots', { signal: AbortSignal.timeout(1500) })
      .then(r => r.ok ? r.json() : null).then(slots => {
        if (!Array.isArray(slots)) return;
        for (const slot of slots.filter(s => s.is_processing)) {
          const values = { context: slot.n_ctx, prompt_tokens: slot.n_prompt_tokens,
            prompt_processed: slot.n_prompt_tokens_processed, prompt_cached: slot.n_prompt_tokens_cache,
            decoded: slot.next_token?.[0]?.n_decoded };
          entry.slot = entry.slot || {};
          for (const [k,v] of Object.entries(values)) if (Number.isFinite(v)) entry.slot[k] = Math.max(entry.slot[k] || 0, v);
        }
      }).catch(() => {});
  }, 2000);
  const server = createServer((incoming, outgoing) => {
    if (incoming.method !== 'POST' || incoming.url !== '/v1/chat/completions') {
      outgoing.writeHead(404); outgoing.end(); return;
    }
    let body = '';
    incoming.on('data', chunk => { body += chunk; if (body.length > 2_000_000) incoming.destroy(); });
    incoming.on('end', () => {
      const start = performance.now();
      const entry = { first_token_ms: null, first_visible_ms: null, elapsed_ms: null, timings: {}, status: 'interrupted' };
      if (active) active.push(entry);
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        entry.elapsed_ms = Math.round(performance.now() - start);
      };
      try {
        const payload = JSON.parse(body);
        entry.prompt_chars = JSON.stringify(payload.messages || []).length;
        const last = payload.messages?.at(-1)?.content || '';
        entry.retry = /Повтори предыдущий ответ как один корректный JSON|Ты уже подтвердила конкретный|Проверка git apply --check отклонила/.test(last);
        payload.stream = true;
        payload.cache_prompt = false;
        payload.seed = 42;
        const data = JSON.stringify(payload);
        const upstream = request({ hostname: '127.0.0.1', port: 8081, path: incoming.url, method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, response => {
          if (response.statusCode !== 200) {
            entry.status = 'http_' + response.statusCode;
            response.resume(); response.on('end', () => { finish(); outgoing.writeHead(502); outgoing.end(); }); return;
          }
          let pending = '', content = '', reasoning = '';
          response.setEncoding('utf8');
          response.on('data', chunk => {
            pending += chunk.replace(/\r/g, '');
            if (pending.length > 2_000_000) { upstream.destroy(); return; }
            let end;
            while ((end = pending.indexOf('\n\n')) >= 0) {
              const event = pending.slice(0, end); pending = pending.slice(end + 2);
              for (const line of event.split('\n')) {
                if (!line.startsWith('data: ')) continue;
                const raw = line.slice(6);
                if (raw === '[DONE]') continue;
                try {
                  const value = JSON.parse(raw);
                  const delta = value.choices?.[0]?.delta || {};
                  const visible = typeof delta.content === 'string' ? delta.content : '';
                  const thought = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '';
                  if ((visible || thought) && entry.first_token_ms === null) entry.first_token_ms = Math.round(performance.now() - start);
                  if (visible && entry.first_visible_ms === null) entry.first_visible_ms = Math.round(performance.now() - start);
                  content += visible; reasoning += thought;
                  if (content.length + reasoning.length > 8_000_000) { upstream.destroy(); return; }
                  if (value.timings) entry.timings = numericTimings(value.timings);
                } catch { entry.status = 'invalid_event'; }
              }
            }
          });
          response.on('end', () => {
            entry.status = 'completed'; finish();
            if (!outgoing.destroyed) {
              outgoing.writeHead(200, { 'Content-Type': 'application/json' });
              outgoing.end(JSON.stringify({ choices: [{ message: { content, reasoning_content: reasoning } }], timings: entry.timings }));
            }
          });
          response.on('error', () => { finish(); if (!outgoing.destroyed) outgoing.destroy(); });
        });
        outgoing.on('close', () => { if (!outgoing.writableEnded) { finish(); upstream.destroy(); } });
        upstream.on('error', () => { finish(); if (!outgoing.destroyed) { outgoing.writeHead(502); outgoing.end(); } });
        upstream.end(data);
      } catch { entry.status = 'invalid_request'; finish(); outgoing.writeHead(400); outgoing.end(); }
    });
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(8080, '127.0.0.1', ok); });
  return {
    resources,
    setPid(value) { pid = value; },
    begin() { active = []; return active; },
    end() { active = null; collect(); },
    close() { clearInterval(timer); server.close(); },
  };
}
