(() => {
  if (!session.token) return session.logout();
  const lang = typeof i18n !== 'undefined' ? i18n.lang : 'ar';
  const tr = (ar, en) => (lang === 'en' ? en : ar);
  const t = (key, fallback) => {
    const value = typeof translate === 'function' ? translate(key, fallback) : fallback;
    return value === key ? fallback : value;
  };
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const userRoles = session.user?.roles || [];
  const isAdmin = userRoles.includes('super_admin');
  const hasRole = (...roles) => isAdmin || roles.some((r) => userRoles.includes(r));

  const allScreens = [
    ['reception', 'الاستقبال', 'Reception', ['reception', 'reception_supervisor', 'general_manager']],
    ['patient-file', 'ملف المريض', 'Patient file', ['reception', 'reception_supervisor', 'doctor', 'nurse', 'medical_director', 'general_manager']],
    ['clinic-schedules', 'جداول العيادات', 'Clinic schedules', ['reception_supervisor', 'medical_director', 'general_manager']],
    ['dashboard', 'لوحة القيادة', 'Dashboard', ['general_manager', 'medical_director', 'financial_director', 'accountant', 'it_admin']],
    ['cashier', 'الخزينة', 'Cashier', ['cashier', 'cashier_supervisor', 'financial_director', 'accountant']],
    ['waiting-receipt', 'إيصال الانتظار', 'Waiting receipt', ['cashier', 'cashier_supervisor', 'reception', 'reception_supervisor']],
    ['doctor', 'العيادات', 'Clinics', ['doctor', 'medical_director', 'nurse']],
    ['lab', 'المعمل', 'Laboratory', ['lab_tech', 'medical_director', 'doctor']],
    ['radiology', 'الأشعة', 'Radiology', ['radiology_tech', 'medical_director', 'doctor']],
    ['er', 'الطوارئ', 'Emergency', ['doctor', 'nurse', 'reception', 'reception_supervisor', 'medical_director', 'er_physician']],
    ['ward', 'الداخلي', 'Inpatient', ['nurse', 'doctor', 'medical_director', 'ward_clerk']],
    ['or', 'العمليات', 'Operating Rooms', ['doctor', 'medical_director', 'nurse', 'or_nurse']],
    ['inventory', 'المخازن', 'Inventory', ['pharmacist', 'store_keeper', 'inventory_manager', 'general_manager']],
    ['pharmacy', 'الصيدلية', 'Pharmacy', ['pharmacist', 'pharmacy_manager']],
    ['equipment', 'صيانة الأجهزة', 'Equipment', ['biomedical', 'it_admin', 'general_manager']],
    ['contracts', 'التعاقدات', 'Contracts', ['financial_director', 'accountant', 'contracts_officer', 'general_manager']],
    ['blood-bank', 'بنك الدم', 'Blood Bank', ['lab_tech', 'blood_bank', 'medical_director', 'nurse']],
    ['quality', 'الجودة', 'Quality', ['quality_officer', 'medical_director', 'general_manager']],
    ['hr', 'الموارد البشرية', 'HR', ['general_manager', 'it_admin']],
    ['organization', 'الهيكل والتكليفات', 'Organization & assignments', ['general_manager', 'it_admin', 'medical_director', 'reception_supervisor']],
    ['approvals', 'الاعتمادات', 'Approvals', ['general_manager', 'medical_director', 'financial_director', 'accountant', 'internal_auditor']],
    ['accounting', 'المحاسبة', 'Accounting', ['accountant', 'financial_director', 'general_manager']],
    ['doctor-statement', 'كشف حساب الطبيب', 'Doctor statement', ['accountant', 'financial_director']],
    ['cash-statement', 'كشف حساب الخزنة', 'Cash statement', ['cashier', 'cashier_supervisor', 'accountant', 'financial_director', 'general_manager']],
    ['reports', 'التقارير', 'Reports', ['general_manager', 'medical_director', 'financial_director', 'accountant', 'quality_officer']],
    ['services', 'إدارة الخدمات والأسعار', 'Services & pricing', ['financial_director', 'general_manager']],
    ['settings', 'الإعدادات والموظفين', 'Settings & HR', ['general_manager', 'it_admin']]
  ];

  const screens = allScreens.filter((row) => hasRole(...(row[3] || [])));
  const currentPath = location.pathname.split('/').filter((p) => p && p !== 'index.html').pop() || '';
  const allowedPaths = new Set(screens.map((s) => s[0]));
  if (currentPath && !allowedPaths.has(currentPath) && !isAdmin) {
    const fallback = screens[0]?.[0];
    if (fallback && fallback !== currentPath) { location.replace(`../${fallback}/`); return; }
  }

  const icons = {
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
    cashier: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20"/><path d="M6 15h4"/>',
    'cash-statement': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6M7 17h8"/><circle cx="17" cy="17" r="2"/>',
    accounting: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h6M7 16h8"/>',
    reception: '<path d="M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>'
  };
  const icon = (name) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.dashboard}</svg>`;

  const roleNames = {
    super_admin: tr('مدير النظام', 'System Admin'), general_manager: tr('المدير العام', 'General Manager'),
    medical_director: tr('المدير الطبي', 'Medical Director'), financial_director: tr('المدير المالي', 'Financial Director'),
    accountant: tr('محاسب', 'Accountant'), cashier: tr('خزينة', 'Cashier'), cashier_supervisor: tr('مشرف خزينة', 'Cashier Supervisor'),
    reception: tr('استقبال', 'Reception'), doctor: tr('طبيب', 'Doctor'), it_admin: tr('مسؤول تقنية المعلومات', 'IT Admin')
  };

  const current = currentPath;
  const layout = document.querySelector('.app-layout');
  const main = document.querySelector('.main-content');
  if (!layout || !main) return;

  const user = session.user || {};
  const roles = (user.roles || []).map((role) => roleNames[role] || role).filter(Boolean);
  const initials = String(user.fullName || user.username || '?').trim().split(/\s+/).slice(0, 2).map((p) => p.charAt(0)).join('').toUpperCase();

  const aside = document.createElement('aside');
  aside.className = 'app-sidebar';
  aside.innerHTML = `
    <div class="sidebar-brand">
      <span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span>
      <div>
        <strong data-sidebar="brand">${t('app.name', 'المستشفى التخصصي')}</strong>
        <small data-sidebar="tagline">${t('app.tagline', tr('نظام إدارة المستشفيات', 'Hospital Management'))}</small>
      </div>
    </div>
    <div class="sidebar-profile">
      <span class="sidebar-avatar" aria-hidden="true">${escapeHtml(initials)}</span>
      <div class="sidebar-profile-meta">
        <strong>${escapeHtml(user.fullName || user.username || tr('مستخدم', 'User'))}</strong>
        <span>${escapeHtml(roles.slice(0, 2).join(' • ') || tr('مستخدم النظام', 'System user'))}</span>
      </div>
    </div>
    <div class="sidebar-nav"><nav class="app-nav" aria-label="${t('nav.sections', tr('الأقسام', 'Sections'))}"></nav></div>
    <div class="sidebar-footer">
      <div class="sidebar-tools">
        <button class="btn btn-sm" type="button" id="sidebarLang"></button>
        <button class="btn btn-sm" type="button" id="sidebarTheme" aria-label="${tr('الوضع الداكن', 'Dark mode')}"></button>
      </div>
      <button class="sidebar-logout" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>
        <span data-sidebar="logout">${t('nav.logout', tr('خروج', 'Sign out'))}</span>
      </button>
    </div>`;

  const nav = aside.querySelector('.app-nav');
  const groups = [
    ['نظرة عامة', 'Overview', ['dashboard']],
    ['الاستقبال والمرضى', 'Front desk & patients', ['reception', 'patient-file', 'clinic-schedules', 'waiting-receipt']],
    ['العيادات والخدمات الطبية', 'Clinical services', ['doctor', 'lab', 'radiology', 'pharmacy', 'blood-bank']],
    ['الطوارئ والتنويم والعمليات', 'Acute care', ['er', 'ward', 'or']],
    ['المالية', 'Finance', ['cashier', 'cash-statement', 'accounting', 'doctor-statement', 'contracts', 'services']],
    ['الإدارة والدعم', 'Operations', ['inventory', 'equipment', 'quality', 'hr', 'reports', 'settings']]
  ];
  const byPath = new Map(screens.map((row) => [row[0], row]));
  const placed = new Set();
  const renderLink = ([path, ar, en]) => {
    const link = document.createElement('a');
    link.className = 'sidebar-link';
    link.href = `../${path}/`;
    link.dataset.path = path;
    link.dataset.fallback = tr(ar, en);
    link.innerHTML = `${icon(path)}<span class="label">${t(`nav.${path}`, tr(ar, en))}</span>`;
    link.title = tr(ar, en);
    if (path === current) link.setAttribute('aria-current', 'page');
    nav.append(link);
  };
  for (const [gAr, gEn, paths] of groups) {
    const rows = paths.map((p) => byPath.get(p)).filter(Boolean);
    if (!rows.length) continue;
    const label = document.createElement('span');
    label.className = 'sidebar-label nav-group';
    label.textContent = tr(gAr, gEn);
    nav.append(label);
    rows.forEach((row) => { placed.add(row[0]); renderLink(row); });
  }
  screens.filter((row) => !placed.has(row[0])).forEach(renderLink);

  aside.querySelector('.sidebar-logout').addEventListener('click', () => session.logout());

  const langBtn = aside.querySelector('#sidebarLang');
  if (typeof i18n !== 'undefined' && i18n.initToggle) i18n.initToggle(langBtn); else langBtn.remove();
  const themeBtn = aside.querySelector('#sidebarTheme');
  const SUN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const MOON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>';
  const paintTheme = () => { themeBtn.innerHTML = document.documentElement.dataset.theme === 'dark' ? SUN : MOON; };
  paintTheme();
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch (e) {}
    paintTheme();
  });
  layout.prepend(aside);

  const navScroller = aside.querySelector('.sidebar-nav');
  const SCROLL_KEY = 'sidebarScroll';
  const saveScroll = () => { try { sessionStorage.setItem(SCROLL_KEY, String(navScroller.scrollTop)); } catch (e) {} };
  try {
    const saved = sessionStorage.getItem(SCROLL_KEY);
    if (saved !== null) navScroller.scrollTop = Number(saved) || 0;
    else aside.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  } catch (e) {}
  navScroller.addEventListener('scroll', saveScroll, { passive: true });

  const backdrop = document.createElement('div');
  backdrop.className = 'sidebar-backdrop';
  document.body.append(backdrop);
  let toggle = null;
  const setSidebar = (open) => {
    aside.classList.toggle('open', open);
    document.body.classList.toggle('sidebar-open', open);
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
  };
  toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'sidebar-toggle sidebar-toggle-floating';
  toggle.setAttribute('aria-label', tr('القائمة', 'Menu'));
  toggle.setAttribute('aria-expanded', 'false');
  toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  toggle.addEventListener('click', () => setSidebar(!aside.classList.contains('open')));
  document.body.append(toggle);
  backdrop.addEventListener('click', () => setSidebar(false));
  aside.querySelectorAll('.sidebar-link').forEach((link) => link.addEventListener('click', () => setSidebar(false)));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setSidebar(false); });

  try { document.documentElement.dataset.theme = localStorage.getItem('theme') || 'light'; } catch (e) {}
})();
