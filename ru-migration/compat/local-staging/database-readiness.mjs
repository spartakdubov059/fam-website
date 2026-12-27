// HTTP availability alone does not establish that the disposable DB works.
export function createLocalDatabaseReadiness(probe, timeoutMs = 3000) {
  if (typeof probe !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1) throw Error('invalid_probe');
  let pending;
  return async function ready() {
    if (!pending) {
      const current = (async () => {
        let timer;
        const controller = new AbortController();
        try {
          const result = await Promise.race([
            Promise.resolve().then(() => probe(controller.signal)),
            new Promise((_, reject) => { timer = setTimeout(() => {
              controller.abort(Error('database_timeout'));
              reject(Error('database_timeout'));
            }, timeoutMs); }),
          ]);
          return result === true;
        } catch { return false; }
        finally { clearTimeout(timer); }
      })();
      pending = current;
      void current.then(() => { if (pending === current) pending = undefined; });
    }
    return pending;
  };
}
