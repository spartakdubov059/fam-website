import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { constants, readdirSync, lstatSync, openSync, readFileSync, writeFileSync, fsyncSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { isRuAgentArtifactDirectory, isValidRuAgentArtifact, readRuAgentArtifact, saveRuAgentArtifact } from './ru-agent-artifact.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const tokenValid = token => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
const equal = (a, b) => tokenValid(a) && tokenValid(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const MAX_BYTES = 130000;
const MAX_ARTIFACTS = 256;
function acknowledged(directory, id, digest) {
  try {
    const stat = lstatSync(join(directory, id + '.ack'));
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error('unsafe_ack');
    if (stat.size !== 64 || readFileSync(join(directory, id + '.ack'), 'utf8') !== digest) throw Error('invalid_ack');
    return true;
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function acknowledge(directory, id, digest) {
  let fd;
  try {
    fd = openSync(join(directory, id + '.ack'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    writeFileSync(fd, digest); fsyncSync(fd); return true;
  } catch (error) { if (error.code === 'EEXIST') return acknowledged(directory, id, digest); throw error; }
  finally { if (fd !== undefined) closeSync(fd); }
}
function artifactIds(directory) {
  return readdirSync(directory).filter(name => name.endsWith('.json') && UUID.test(name.slice(0, -5)))
    .map(name => name.slice(0, -5)).sort();
}

async function readBody(stream) {
  const chunks = []; let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Error('body_too_large');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

// A separate loopback service owns the private directory. Workers receive only
// their own token. It exposes one pending ID to QA and never overwrites, deletes or executes proposals.
export function createRuArtifactBroker({ directory, writerToken, readerToken } = {}) {
  if (!isRuAgentArtifactDirectory(directory) || !tokenValid(writerToken) || !tokenValid(readerToken)
      || equal(writerToken, readerToken)) throw Error('INVALID_ARTIFACT_BROKER_CONFIGURATION');
  return createServer(async (req, res) => {
    const reply = (status, data) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.headers.origin || req.headers['transfer-encoding'] && req.headers['content-length'])
        return reply(403, { ok: false });
      const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
      if (req.url === '/v1/next' && req.method === 'GET') {
        if (!equal(token, readerToken)) return reply(403, { ok: false });
        const id = artifactIds(directory).find(candidate => {
          const artifact = readRuAgentArtifact({ directory, taskId: candidate });
          if (!artifact) throw Error('invalid_stored_artifact');
          return !acknowledged(directory, candidate, artifact.patchSha256);
        });
        return reply(200, { ok: true, task_id: id || null });
      }
      const ack = /^\/v1\/artifacts\/([^/?]+)\/ack$/.exec(req.url || '');
      if (ack && UUID.test(ack[1]) && req.method === 'POST') {
        if (!equal(token, readerToken)) return reply(403, { ok: false });
        if (req.headers['content-type'] !== 'application/json') return reply(400, { ok: false });
        const body = JSON.parse(await readBody(req));
        const artifact = readRuAgentArtifact({ directory, taskId: ack[1] });
        if (!artifact || !body || Object.keys(body).join(',') !== 'patch_sha256'
            || body.patch_sha256 !== artifact.patchSha256) return reply(409, { ok: false });
        return reply(acknowledge(directory, ack[1], artifact.patchSha256) ? 200 : 409, { ok: true });
      }
      const match = /^\/v1\/artifacts\/([^/?]+)$/.exec(req.url || '');
      if (!match || !UUID.test(match[1])) return reply(404, { ok: false });
      const id = match[1];
      if (req.method === 'GET') {
        if (!equal(token, readerToken)) return reply(403, { ok: false });
        const artifact = readRuAgentArtifact({ directory, taskId: id });
        return artifact ? reply(200, artifact) : reply(404, { ok: false });
      }
      if (req.method !== 'PUT' || !equal(token, writerToken)) return reply(403, { ok: false });
      if (req.headers['content-type'] !== 'application/json'
          || Number(req.headers['content-length'] || 0) > MAX_BYTES) return reply(400, { ok: false });
      const artifact = JSON.parse(await readBody(req));
      if (!isValidRuAgentArtifact(artifact) || artifact.taskId !== id) return reply(400, { ok: false });
      const proposal = { patch: artifact.patch, review: { patch_sha256: artifact.patchSha256, paths: artifact.approvedPaths } };
      // Exact retries are safe; any different content remains immutable.
      const existing = readRuAgentArtifact({ directory, taskId: id });
      if (existing) return JSON.stringify(existing) === JSON.stringify(artifact)
        ? reply(200, { ok: true }) : reply(409, { ok: false });
      if (artifactIds(directory).length >= MAX_ARTIFACTS) return reply(507, { ok: false });
      if (saveRuAgentArtifact({ directory, taskId: id, claimToken: artifact.claimToken,
        revision: artifact.revision, proposal })) return reply(201, { ok: true });
      return reply(409, { ok: false });
    } catch { reply(400, { ok: false }); }
  }).on('clientError', (_error, socket) => socket.destroy());
}

export function createRuArtifactClient({ url, token, fetchImpl = globalThis.fetch } = {}) {
  let target;
  try { target = new URL(url); } catch { throw Error('INVALID_ARTIFACT_CLIENT'); }
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port
      || target.pathname !== '/' || target.search || target.hash || target.username || target.password
      || !tokenValid(token) || typeof fetchImpl !== 'function') throw Error('INVALID_ARTIFACT_CLIENT');
  const endpoint = id => {
    if (!UUID.test(id || '')) throw Error('INVALID_ARTIFACT_ID');
    return target.origin + '/v1/artifacts/' + id;
  };
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  return Object.freeze({
    async save({ taskId, claimToken, revision, proposal }) {
      const artifact = { taskId, claimToken, revision, patch: proposal?.patch,
        patchSha256: proposal?.review?.patch_sha256, approvedPaths: proposal?.review?.paths };
      if (!isValidRuAgentArtifact(artifact)) return false;
      const response = await fetchImpl(endpoint(taskId), { method: 'PUT', redirect: 'error',
        signal: AbortSignal.timeout(15000), headers, body: JSON.stringify(artifact) });
      return response.ok;
    },
    async next() {
      const response = await fetchImpl(target.origin + '/v1/next', { redirect: 'error',
        signal: AbortSignal.timeout(15000), headers });
      if (!response.ok) throw Error('ARTIFACT_QUEUE_UNAVAILABLE');
      const result = await response.json();
      if (result?.ok !== true || (result.task_id !== null && !UUID.test(result.task_id || '')))
        throw Error('INVALID_ARTIFACT_QUEUE');
      return result.task_id;
    },
    async acknowledge(taskId, patchSha256) {
      if (!/^[a-f0-9]{64}$/.test(patchSha256 || '')) return false;
      const response = await fetchImpl(endpoint(taskId) + '/ack', { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(15000), headers, body: JSON.stringify({ patch_sha256: patchSha256 }) });
      return response.ok;
    },
    async read(taskId) {
      const response = await fetchImpl(endpoint(taskId), { redirect: 'error', signal: AbortSignal.timeout(15000), headers });
      if (!response.ok || !response.body) return null;
      const chunks = []; let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) throw Error('ARTIFACT_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
      }
      const artifact = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return isValidRuAgentArtifact(artifact) && artifact.taskId === taskId ? artifact : null;
    },
  });
}
