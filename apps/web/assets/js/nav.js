(() => {
  if (!session.token) return session.logout();

  const text = (key, fallback) => translate(`nav.${key}`, fallback);
  const hasPermissions = Array.isArray(session.user?.permissions) && session.user.permissions.length > 0;
  const screens = [
    { path: 'reception', label: 'الاستقبال', permission: 'patient:create', real: true },
    { path: 'dashboard', label: 'لوحة القيادة', permission: 'report:financial' },
    { path: 'treasury', label: 'الخزينة', permission: 'invoice:pay', real: true },
    { path: 'doctor', label: 'العيادات', permission: 'emr:read' },
    { path: 'lab', label: 'المعمل', permission: 'lab:result' },
    { path: 'er', label: 'الطوارئ', permission: 'visit:create' },
    { path: 'ward', label: 'الداخلي', permission: 'emr:read' },
    { path: 'or', label: 'العمليات', permission: 'emr:write' },
    { path: 'inventory', label: 'المخازن', permission: 'settings:prices' }
  ].filter((screen) => !hasPermissions || !screen.permission || can(screen.permission));

  const current = location.pathname.split('/').filter((p) => p && p !== 'index.html').pop();
  const nav = document.createElement('nav');
  nav.className = 'app-nav';
  nav.setAttribute('aria-label', text('sections', 'الأقسام'));

  for (const screen of screens) {
    const link = document.createElement('a');
    link.href = `../${screen.path}/`;
    link.textContent = text(screen.path, screen.label);
    if (screen.path === current) link.setAttribute('aria-current', 'page');
    nav.append(link);
  }

  const logout = document.createElement('button');
  logout.type = 'button';
  logout.textContent = text('logout', 'خروج');
  logout.addEventListener('click', () => session.logout());
  nav.append(logout);
  document.querySelector('.main-content').prepend(nav);

  if (!screens.find((screen) => screen.path === current)?.real) {
    const notice = document.createElement('p');
    notice.className = 'demo-notice';
    notice.textContent = 'شاشة تجريبية: البيانات المعروضة غير حقيقية ولا يُحفظ أي إدخال.';
    nav.after(notice);
  }

  document.documentElement.dataset.theme = localStorage.getItem('theme') || 'light';
})();
