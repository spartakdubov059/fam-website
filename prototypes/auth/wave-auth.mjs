const upstream = 'https://tfacqpljrvfpcrhdovbu.supabase.co/auth/v1/';
const origins = new Set(['https://spartakdubov059.github.io','https://famru.netlify.app']);
const methods = { settings: ['GET'], signup: ['POST'], token: ['POST'], user: ['GET','PUT'], logout: ['POST'] };
const allowedHeaders = new Set(['apikey','authorization','content-type','x-client-info','x-supabase-api-version']);
const redirectTargets = new Set(['https://famru.netlify.app/','https://spartakdubov059.github.io/fam-website/']);
const maxBytes = 65536;
export const config = { path: '/wave-auth/:operation' };
export function createHandler(fetchImpl = fetch, timeout = 10000) {
  return async request => {
    const origin = request.headers.get('origin');
    const headers = new Headers({'Cache-Control':'no-store, private','Pragma':'no-cache','X-Content-Type-Options':'nosniff','Vary':'Origin'});
    if (origin && origins.has(origin)) headers.set('Access-Control-Allow-Origin',origin);
    const answer = (status, body = null) => new Response(body, {status, headers});
    if (origin && !origins.has(origin)) return answer(403);
    const url = new URL(request.url);
    const match = /^\/wave-auth\/(settings|signup|token|user|logout)$/.exec(url.pathname);
    if (!match) return answer(404);
    const op = match[1];
    if (request.method === 'OPTIONS') {
      const method = request.headers.get('access-control-request-method') || '';
      const requested = (request.headers.get('access-control-request-headers') || '').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
      if (!origin || !methods[op].includes(method) || requested.some(h=>!allowedHeaders.has(h))) return answer(403);
      headers.set('Access-Control-Allow-Methods',methods[op].join(', '));
      headers.set('Access-Control-Allow-Headers',[...allowedHeaders].join(', '));
      headers.set('Access-Control-Max-Age','600');
      return answer(204);
    }
    if (!methods[op].includes(request.method)) return answer(405);
    const params = [...url.searchParams];
    if (params.length > 1) return answer(400);
    if (params.length) {
      const [key,value] = params[0];
      const valid = ((op === 'signup' || op === 'user') && key === 'redirect_to' && redirectTargets.has(value)) ||
        (op === 'token' && key === 'grant_type' && ['password','refresh_token'].includes(value)) ||
        (op === 'logout' && key === 'scope' && ['global','local','others'].includes(value));
      if (!valid) return answer(400);
    }
    if (Number(request.headers.get('content-length') || 0) > maxBytes) return answer(413);
    const forwardHeaders = new Headers();
    for (const h of allowedHeaders) { const v = request.headers.get(h); if (v !== null) forwardHeaders.set(h,v); }
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),timeout);
    try {
      const body = ['POST','PUT'].includes(request.method) ? await request.arrayBuffer() : undefined;
      if (body && body.byteLength > maxBytes) return answer(413);
      const target = new URL(op,upstream); target.search = url.search;
      const response = await fetchImpl(target, {method:request.method,headers:forwardHeaders,body,redirect:'error',cache:'no-store',signal:controller.signal});
      const bytes = await response.arrayBuffer();
      const ct = response.headers.get('content-type'); if (ct) headers.set('Content-Type',ct);
      return answer(response.status, [204,205,304].includes(response.status) ? null : bytes);
    } catch { return answer(502, 'Auth service unavailable'); }
    finally { clearTimeout(timer); }
  };
}
export default createHandler();
