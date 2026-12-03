(() => {
  if (!session.token) return session.logout();

  const text = (key, fallback) => translate(`nav.${key}`, fallback);
  const screens = [
    ['reception', 'الاستقبال', true],
    ['dashboard', 'لوحة القيادة'],
    ['cashier', 'الخزينة', true],
    ['waiting-receipt', 'إيصال الانتظار', true],
    ['doctor', 'العيادات', true],
    ['lab', 'المعمل', true],
    ['radiology', 'الأشعة', true],
    ['er', 'الطوارئ', true],
    ['ward', 'الداخلي', true],
    ['or', 'العمليات', true],
    ['inventory', 'المخازن'],
    ['reports', 'التقارير', true]
  ];
  const canManagePrices = (session.user?.roles || []).some((r) => ['super_admin','general_manager','financial_director'].includes(r));
  if (canManagePrices) screens.splice(screens.length - 1, 0, ['services','إدارة الخدمات والأسعار',true]);
  const current = location.pathname.split('/').filter((p) => p && p !== 'index.html').pop();
  const nav = document.createElement('nav');
  nav.className = 'app-nav';
  nav.setAttribute('aria-label', text('sections', 'الأقسام'));

  for (const [path, label] of screens) {
    const link = document.createElement('a');
    link.href = `../${path}/`;
    link.textContent = text(path, label);
    if (path === current) link.setAttribute('aria-current', 'page');
    nav.append(link);
  }

  const logout = document.createElement('button');
  logout.type = 'button';
  logout.textContent = text('logout', 'خروج');
  logout.addEventListener('click', () => session.logout());
  nav.append(logout);
  document.querySelector('.main-content').prepend(nav);

  if (!screens.find(([path]) => path === current)?.[2]) {
    const notice = document.createElement('p');
    notice.className = 'demo-notice';
    notice.textContent = 'شاشة تجريبية: البيانات المعروضة غير حقيقية ولا يُحفظ أي إدخال.';
    nav.after(notice);
  }

  document.documentElement.dataset.theme = localStorage.getItem('theme') || 'light';
})();
