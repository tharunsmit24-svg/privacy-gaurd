let csrfToken = null;

export function setCsrfToken(token) {
  csrfToken = token || null;
}

export function getCsrfToken() {
  return csrfToken;
}

export async function api(path, options = {}) {
  const { method = 'GET', body, headers = {}, silent401 = false } = options;
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      'x-privacyguard': '1',
      ...(csrfToken ? { 'x-privacyguard-token': csrfToken } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const error = new Error(
      data?.error?.message || `The request failed (HTTP ${response.status}). Check the API and try again.`,
    );
    error.status = response.status;
    error.code = data?.error?.code || 'REQUEST_FAILED';
    error.details = data?.error || null;
    if (
      response.status === 401 &&
      !silent401 &&
      !path.startsWith('/auth/') &&
      typeof window !== 'undefined'
    ) {
      window.dispatchEvent(new Event('pg:unauthorized'));
    }
    throw error;
  }

  if (response.status === 204) return null;
  return data;
}

export async function downloadJson(path, filename) {
  const data = await api(path);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function notifyChange() {
  window.dispatchEvent(new Event('pg:changed'));
}
