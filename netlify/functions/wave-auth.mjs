// Fail closed in previews, branch deploys and unconfigured environments.
// This wrapper must never be enabled without explicit release approval.
import proxy, {config} from '../../prototypes/auth/wave-auth.mjs';
export {config};
export function createGuardedHandler(env, handler = proxy) {
  return async request => {
    if (env.CONTEXT !== 'production' || env.FAM_AUTH_PROXY_ENABLED !== 'true') {
      return new Response('Unavailable', {status: 404, headers: {'cache-control':'no-store'}});
    }
    return handler(request);
  };
}
export default request => createGuardedHandler(process.env)(request);
