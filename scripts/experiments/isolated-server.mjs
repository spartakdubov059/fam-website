import { spawn } from 'node:child_process';
import { once } from 'node:events';

export async function startIsolatedServer() {
  const started = performance.now();
  const child = spawn(process.env.FAM_LLAMA_BIN, [
    '-m', process.env.FAM_LLAMA_MODEL, '--host', '127.0.0.1', '--port', '8081',
    '-c', '16384', '-t', '4', '-np', '1', '--reasoning', 'off',
  ], { env: { PATH: process.env.PATH, HOME: '/tmp' }, stdio: 'ignore' });
  let failed = false;
  child.on('error', () => { failed = true; });
  async function stop() {
    if (failed || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').catch(() => {});
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    await exited;
    clearTimeout(timer);
  }
  for (let i = 0; i < 90; i++) {
    if (failed || child.exitCode !== null || child.signalCode !== null) break;
    try {
      const r = await fetch('http://127.0.0.1:8081/health', { signal: AbortSignal.timeout(1000) });
      if (r.ok) return { pid: child.pid, startup_ms: Math.round(performance.now() - started), stop };
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  await stop();
  throw new Error('inference_start_failed');
}
