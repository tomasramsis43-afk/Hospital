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
  const method = options.method || (body === undefined ? 'GET' : 'POST');
  const headers = { ...(options.headers || {}) };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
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

function newIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function formatMoney(value) {
  const number = Number(value || 0);
  const text = number.toLocaleString(i18n?.lang === 'ar' ? 'ar-EG' : 'en-EG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return `${text} ${i18n?.lang === 'ar' ? 'ج.م' : 'EGP'}`;
}

function can(permission) {
  const permissions = session.user?.permissions || [];
  return permissions.includes('*') || permissions.includes(permission);
}

function initTheme(button) {
  const apply = (theme) => {
    document.documentElement.dataset.theme = theme;
    button.textContent = theme === 'dark'
      ? translate('theme.light', 'الوضع الفاتح')
      : translate('theme.dark', 'الوضع الداكن');
  };
  apply(localStorage.getItem('theme') || 'light');
  button.addEventListener('click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', theme);
    apply(theme);
  });
}
