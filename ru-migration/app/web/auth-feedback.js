// Never display provider-supplied error text or retain it in the address bar.
export function showAuthFeedback({ document = globalThis.document, location = globalThis.location,
  history = globalThis.history } = {}) {
  if (!document || !location || !history) return false;
  const url = new URL(location.href);
  if (!url.searchParams.has('auth_error')) return false;
  const status = document.getElementById('ruAuthStatus');
  if (!status) return false;
  status.textContent = 'Не удалось войти через Яндекс ID. Попробуйте ещё раз. Если ошибка повторится, вернитесь позже.';
  url.searchParams.delete('auth_error');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  return true;
}

if (globalThis.document) showAuthFeedback();
