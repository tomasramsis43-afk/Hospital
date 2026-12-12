/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/api.js.
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
const session = {
  get token() { return sessionStorage.getItem('token'); },
  get user() { return JSON.parse(sessionStorage.getItem('user') || 'null'); },
  save({ token, user }: any) {
    sessionStorage.setItem('token', token);
    sessionStorage.setItem('user', JSON.stringify(user));
  },
  logout(opts: { local?: boolean } = {}) {
    const token = sessionStorage.getItem('token');
    // Ends the session on the server too, so it leaves the administrator's list of open sessions.
    if (token && !opts.local) {
      fetch('/api/auth/logout', { method: 'POST', keepalive: true, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    }
    sessionStorage.clear();
    location.href = '../login/';
  }
};

const escapeHtml = (value: any) => String(value ?? '').replace(/[&<>"']/g, (c: string) => (
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]));
// html`<td>${name}</td>` escapes every value; wrap markup that is already safe in raw()
const raw = (markup: any) => ({ markup });
const html = (strings: any, ...values: any[]) => strings.reduce((out: any, part: any, i: any) => {
  const value = values[i - 1];
  return out + (value && typeof value === 'object' && 'markup' in value ? value.markup : escapeHtml(value)) + part;
});

const translate = (key: any, fallback: any) => (typeof global.i18n === 'undefined' ? fallback : global.i18n.t(key));

function errorMessage(error: any) {
  // Server messages are Arabic; other languages are resolved from the error code
  if (typeof global.i18n === 'undefined' || global.i18n.lang === 'ar') return error?.message || translate('error.generic', 'تعذر تنفيذ الطلب');
  // A server message with an English translation (tr/server.json) says more than the generic text for its code.
  const tx = error?.message && typeof global.i18n.tx === 'function' ? global.i18n.tx(error.message) : null;
  if (tx && tx !== error.message && !/[\u0600-\u06FF]/.test(tx)) return tx;
  const key = `error.${error?.code}`;
  const text = global.i18n.t(global.i18n.has(key) ? key : 'error.generic');
  const fields = error?.details?.fields;
  return fields ? `${text}: ${fields.join(', ')}` : text;
}

async function api(path: any, body: any, options: any = {}) {
  const headers = { ...(options.headers || {}) };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.ifMatch != null) headers['If-Match'] = String(options.ifMatch);
  const method = options.method || (body !== undefined && body !== null ? 'POST' : 'GET');
  if (method !== 'GET' && global.sound) global.sound.noteWrite();
  let res: any;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined
    });
  } catch {
    const err: any = new Error(translate('error.network', 'تعذر الاتصال بالخادم'));
    err.offline = true;
    if (global.offline) global.offline.markUnreachable();
    throw err;
  }
  if (global.offline) global.offline.markReachable();
  // Mark again on the answer: the live signal for this change follows it, and must not ring as someone else's.
  if (method !== 'GET' && global.sound) global.sound.noteWrite();
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) session.logout({ local: true });
  // After an administrator's reset, nothing else opens until the user picks a new password.
  if (res.status === 403 && data.error?.code === 'PASSWORD_CHANGE_REQUIRED' && !location.pathname.includes('/account/')) {
    location.href = '../account/';
  }
  // A privileged account without two-factor can only reach the account screen, where it can switch it on.
  if (res.status === 403 && data.error?.code === 'MFA_REQUIRED' && !location.pathname.includes('/account/')) {
    location.href = '../account/';
  }
  if (!res.ok) {
    const err: any = new Error(errorMessage(data.error));
    err.status = res.status;
    err.code = data.error?.code;
    err.details = data.error?.details;
    throw err;
  }
  return data;
}

function initTheme(button: any) {
  const apply = (theme: any) => {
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

// Accessibility: tie every <label> to its field so screen readers announce it and a click on the label focuses the field.
// Runs on load and whenever a screen builds new form markup.
(() => {
  let counter: any = 0;
  const CONTROL = 'input:not([type=hidden]),select,textarea';
  function bindLabels(root: any) {
    (root || document).querySelectorAll('label:not([for])').forEach((label: any) => {
      if (label.querySelector(CONTROL)) return; // wrapped control is already associated
      let control: any = null;
      const next = label.nextElementSibling;
      if (next) control = next.matches(CONTROL) ? next : (next.matches('div,span') && next.querySelectorAll(CONTROL).length === 1 ? next.querySelector(CONTROL) : null);
      if (!control) {
        const parent = label.parentElement;
        const inside = parent ? parent.querySelectorAll(CONTROL) : [];
        if (inside.length === 1 && parent.querySelectorAll('label').length === 1) control = inside[0];
      }
      if (!control) return;
      if (!control.id) control.id = `fld-${++counter}`;
      label.setAttribute('for', control.id);
    });
  }
  let timer: any = null;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => bindLabels(document), 50); };
  const start = () => {
    bindLabels(document);
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

// The screens and the remaining helpers read these from global.
global.session = session;
global.api = api;
global.errorMessage = errorMessage;
global.initTheme = initTheme;

export { session, api, escapeHtml, raw, html, translate, errorMessage, initTheme };
