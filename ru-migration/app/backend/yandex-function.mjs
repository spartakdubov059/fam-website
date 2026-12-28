import { Readable } from 'node:stream';
import { createRequestHandler, SECURITY_HEADERS } from './server.mjs';

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i;
// Match the largest supported upload. Individual API routes enforce smaller
// limits for JSON, avatars and ideas after this transport-level check.
const MAX_EVENT_BODY_BYTES = 5 * 1024 * 1024;
const bodyTooLarge = () => Object.assign(new Error('request_too_large'), { code: 'REQUEST_TOO_LARGE' });

function eventHeaders(event) {
  const result = Object.create(null);
  for (const [name, values] of Object.entries(event?.multiValueHeaders || {})) {
    if (!HEADER_NAME.test(name) || !Array.isArray(values)) continue;
    const normalized = values.filter(value => typeof value === 'string');
    if (normalized.length) result[name.toLowerCase()] = name.toLowerCase() === 'cookie' ? normalized.join('; ') : normalized.join(', ');
  }
  for (const [name, value] of Object.entries(event?.headers || {})) {
    if (!HEADER_NAME.test(name) || typeof value !== 'string' || Object.hasOwn(result, name.toLowerCase())) continue;
    result[name.toLowerCase()] = value;
  }
  return result;
}

function eventUrl(event) {
  const supplied = typeof event?.url === 'string' ? event.url : '';
  const isLocalPath = value => value.startsWith('/') && !value.startsWith('//') && !value.includes('\\');
  const fallback = typeof event?.path === 'string' ? event.path : '';
  const path = isLocalPath(supplied) ? supplied : isLocalPath(fallback) ? fallback : '/';
  // API Gateway may provide the actual path in url and query values separately.
  // Preserve a query already present in the URL without duplicating its values.
  if (path.includes('?')) return path;
  const query = event?.multiValueQueryStringParameters;
  if (query && typeof query === 'object') {
    const params = new URLSearchParams();
    for (const [key, values] of Object.entries(query)) {
      if (Array.isArray(values)) for (const value of values) if (typeof value === 'string') params.append(key, value);
    }
    const serialized = params.toString();
    return serialized ? `${path}?${serialized}` : path;
  }
  const single = event?.queryStringParameters;
  if (single && typeof single === 'object') {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(single)) if (typeof value === 'string') params.append(key, value);
    const serialized = params.toString();
    return serialized ? `${path}?${serialized}` : path;
  }
  return path;
}

function eventBody(event) {
  if (event?.body === undefined || event.body === null || event.body === '') return Buffer.alloc(0);
  if (typeof event.body === 'string') {
    if (event.isBase64Encoded === true) {
      if (event.body.length > 4 * Math.ceil(MAX_EVENT_BODY_BYTES / 3)) throw bodyTooLarge();
      // Avoid repeated groups on multi-megabyte strings in the JS regex engine.
      if (event.body.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(event.body)) {
        throw new TypeError('invalid base64 request body');
      }
      const padding = event.body.endsWith('==') ? 2 : event.body.endsWith('=') ? 1 : 0;
      if (event.body.length / 4 * 3 - padding > MAX_EVENT_BODY_BYTES) throw bodyTooLarge();
      return Buffer.from(event.body, 'base64');
    }
    if (Buffer.byteLength(event.body, 'utf8') > MAX_EVENT_BODY_BYTES) throw bodyTooLarge();
    return Buffer.from(event.body, 'utf8');
  }
  if (typeof event.body === 'object' && event.isBase64Encoded !== true) {
    const body = JSON.stringify(event.body);
    if (Buffer.byteLength(body, 'utf8') > MAX_EVENT_BODY_BYTES) throw bodyTooLarge();
    return Buffer.from(body, 'utf8');
  }
  throw new TypeError('invalid request body');
}

function responseHeaders(headers) {
  const single = Object.create(null);
  const multi = Object.create(null);
  for (const [name, raw] of Object.entries(headers || {})) {
    if (!HEADER_NAME.test(name)) continue;
    const values = (Array.isArray(raw) ? raw : [raw]).filter(value => typeof value === 'string' || typeof value === 'number')
      .map(String);
    if (!values.length) continue;
    if (name.toLowerCase() === 'set-cookie') multi[name] = values;
    else single[name] = values.join(', ');
  }
  return { headers: single, ...(Object.keys(multi).length ? { multiValueHeaders: multi } : {}) };
}

function toFunctionResponse(statusCode, headers, body) {
  const normalized = responseHeaders({ ...(headers || {}), ...SECURITY_HEADERS });
  const bytes = Buffer.isBuffer(body) || body instanceof Uint8Array ? Buffer.from(body) : Buffer.from(body ?? '');
  const contentType = Object.entries(normalized.headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1] || '';
  const binary = /^(?:image\/|application\/octet-stream|application\/pdf)/i.test(contentType);
  return {
    statusCode,
    ...normalized,
    body: binary ? bytes.toString('base64') : bytes.toString('utf8'),
    isBase64Encoded: binary,
  };
}

function gatewayVersionMatches(event, context) {
  const expected = event?.requestContext?.apiGateway?.operationContext?.expectedFunctionVersionId;
  return typeof expected === 'string' && /^[a-z0-9]{20,50}$/.test(expected) && context?.functionVersion === expected;
}
function unverifiedVersion() {
  return toFunctionResponse(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    JSON.stringify({ ok: false, error: 'function_version_unverified' }));
}

export function createYandexFunctionHandler({ requestHandler = createRequestHandler(), requireGatewayVersionBinding = false } = {}) {
  if (typeof requestHandler !== 'function') throw new TypeError('request handler is required');
  return async function handleYandexFunction(event, context = null) {
    // Gateway tags can be reassigned. Compare the platform's actual version
    // with the version pinned in the gateway configuration before handling data.
    if (requireGatewayVersionBinding) {
      if (!gatewayVersionMatches(event, context)) return unverifiedVersion();
    }
    let body;
    try { body = eventBody(event); } catch (error) {
      const oversized = error?.code === 'REQUEST_TOO_LARGE';
      return toFunctionResponse(oversized ? 413 : 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        JSON.stringify({ ok: false, error: oversized ? 'request_too_large' : 'invalid_request_body' }));
    }

    const req = Readable.from(body.length ? [body] : []);
    req.method = typeof event?.httpMethod === 'string' ? event.httpMethod.toUpperCase() : 'GET';
    req.url = eventUrl(event);
    req.headers = eventHeaders(event);

    let statusCode = 200;
    let headers = {};
    let responseBody = Buffer.alloc(0);
    let ended = false;
    const res = {
      writeHead(status, nextHeaders = {}) { statusCode = status; headers = nextHeaders; return this; },
      end(value) {
        if (ended) return this;
        ended = true;
        responseBody = value === undefined ? Buffer.alloc(0)
          : Buffer.isBuffer(value) || value instanceof Uint8Array ? Buffer.from(value) : Buffer.from(String(value));
        return this;
      },
    };

    try {
      await requestHandler(req, res, context);
      if (!ended) return toFunctionResponse(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        JSON.stringify({ ok: false, error: 'empty_backend_response' }));
      const response = toFunctionResponse(statusCode, headers, responseBody);
      // A Node HTTP server suppresses bodies for HEAD and no-content responses.
      // Cloud Functions expects the function to return that behavior explicitly.
      if (req.method === 'HEAD' || [204, 205, 304].includes(statusCode)) response.body = '';
      return response;
    } catch {
      return toFunctionResponse(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        JSON.stringify({ ok: false, error: 'backend_request_failed' }));
    }
  };
}

let productionHandler;
async function getProductionHandler() {
  if (!productionHandler) {
    productionHandler = (async () => {
      const { createRuntime } = await import('./runtime.mjs');
      const runtime = await createRuntime();
      return createYandexFunctionHandler({ requireGatewayVersionBinding: true, requestHandler: createRequestHandler({
        listingsApi: runtime?.listingsApi,
        authApi: runtime?.authApi,
        mediaApi: runtime?.mediaApi,
        coderTaskBridge: runtime?.coderTaskBridge,
        legacyLinkApi: runtime?.legacyLinkApi,
        legacyLinkConfig: runtime?.legacyLinkConfig,
        accountRecoveryApi: runtime?.accountRecoveryApi,
        getReadiness: runtime?.getReadiness,
      }) });
    })().catch(error => { productionHandler = null; throw error; });
  }
  return productionHandler;
}

export async function handler(event, context) {
  // Reject before opening database connections or initializing the runtime.
  if (!gatewayVersionMatches(event, context)) return unverifiedVersion();
  try { return await (await getProductionHandler())(event, context); } catch {
    return toFunctionResponse(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      JSON.stringify({ ok: false, error: 'backend_not_ready' }));
  }
}
