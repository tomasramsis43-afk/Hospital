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

async function api(path, body) {
  const headers = {};
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (body) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api${path}`, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  } catch (e) {
    throw new Error('تعذر الاتصال بالخادم');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) session.logout();
  if (!res.ok) {
    const err = new Error(data.error?.message || 'تعذر تنفيذ الطلب');
    err.status = res.status;
    err.details = data.error?.details;
    throw err;
  }
  return data;
}

function initTheme(button) {
  const apply = (theme) => {
    document.documentElement.dataset.theme = theme;
    button.textContent = theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن';
  };
  apply(localStorage.getItem('theme') || 'light');
  button.addEventListener('click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', theme);
    apply(theme);
  });
}
