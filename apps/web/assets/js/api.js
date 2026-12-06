const session = {
  get token() { return sessionStorage.getItem('token'); },
  get user() { return JSON.parse(sessionStorage.getItem('user') || 'null'); },
  save({ token, user }) {
    sessionStorage.setItem('token', token);
    sessionStorage.setItem('user', JSON.stringify(user));
  },
  logout() {
    sessionStorage.clear();
    location.href = '../login/';
  }
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// html`<td>${name}</td>` escapes every value; wrap markup that is already safe in raw()
const raw = (markup) => ({ markup });
const html = (strings, ...values) => strings.reduce((out, part, i) => {
  const value = values[i - 1];
  return out + (value && typeof value === 'object' && 'markup' in value ? value.markup : escapeHtml(value)) + part;
});

const translate = (key, fallback) => (typeof i18n === 'undefined' ? fallback : i18n.t(key));

function errorMessage(error) {
  // Server messages are Arabic; other languages are resolved from the error code
  if (typeof i18n === 'undefined' || i18n.lang === 'ar') return error?.message || translate('error.generic', 'تعذر تنفيذ الطلب');
  const key = `error.${error?.code}`;
  const text = i18n.t(i18n.has(key) ? key : 'error.generic');
  const fields = error?.details?.fields;
  return fields ? `${text}: ${fields.join(', ')}` : text;
}

async function api(path, body, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.ifMatch != null) headers['If-Match'] = String(options.ifMatch);
  const method = options.method || (body !== undefined && body !== null ? 'POST' : 'GET');
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    throw new Error(translate('error.network', 'تعذر الاتصال بالخادم'));
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) session.logout();
  if (!res.ok) {
    const err = new Error(errorMessage(data.error));
    err.status = res.status;
    err.details = data.error?.details;
    throw err;
  }
  return data;
}

function initTheme(button) {
  const apply = (theme) => {
    document.documentElement.dataset.theme = theme;
    if (button) {
      button.textContent = theme === 'dark'
        ? translate('theme.light', 'الوضع الفاتح')
        : translate('theme.dark', 'الوضع الداكن');
    }
  };
  apply(localStorage.getItem('theme') || 'light');
  if (button) {
    button.addEventListener('click', () => {
      const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem('theme', theme);
      apply(theme);
    });
  }
}
