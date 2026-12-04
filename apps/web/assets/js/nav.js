(() => {
  if (!session.token) return session.logout();

  const lang = typeof i18n !== 'undefined' ? i18n.lang : 'ar';
  const tr = (ar, en) => (lang === 'en' ? en : ar);
  const t = (key, fallback) => {
    const value = translate(key, fallback);
    return value === key ? fallback : value;
  };

  const screens = [
    ['reception', 'الاستقبال', 'Reception', true],
    ['patient-file', 'ملف المريض', 'Patient file', true],
    ['dashboard', 'لوحة القيادة', 'Dashboard'],
    ['cashier', 'الخزينة', 'Cashier', true],
    ['waiting-receipt', 'إيصال الانتظار', 'Waiting receipt', true],
    ['doctor', 'العيادات', 'Clinics', true],
    ['lab', 'المعمل', 'Laboratory', true],
    ['radiology', 'الأشعة', 'Radiology', true],
    ['er', 'الطوارئ', 'Emergency', true],
    ['ward', 'الداخلي', 'Inpatient', true],
    ['or', 'العمليات', 'Operating Rooms', true],
    ['inventory', 'المخازن', 'Inventory', true],
    ['pharmacy', 'الصيدلية', 'Pharmacy', true],
    ['equipment', 'صيانة الأجهزة', 'Equipment', true],
    ['contracts', 'التعاقدات', 'Contracts', true],
    ['blood-bank', 'بنك الدم', 'Blood Bank', true],
    ['quality', 'الجودة', 'Quality', true],
    ['accounting', 'المحاسبة', 'Accounting', true],
    ['reports', 'التقارير', 'Reports', true]
  ];

  const canManagePrices = (session.user?.roles || []).some((role) =>
    ['super_admin', 'general_manager', 'financial_director'].includes(role)
  );
  if (canManagePrices) {
    screens.splice(screens.length - 1, 0, ['services', 'إدارة الخدمات والأسعار', 'Services & pricing', true]);
  }
  const canManageUsers = (session.user?.roles || []).some((role) =>
    ['super_admin', 'general_manager', 'it_admin'].includes(role)
  );
  if (canManageUsers) {
    screens.splice(screens.length - 1, 0, ['settings', 'الإعدادات والموظفين', 'Settings & HR', true]);
  }

  const icons = {
    reception: '<path d="M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    'patient-file': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8M8 9h2"/>',
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
    cashier: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20"/><path d="M6 15h4"/>',
    'waiting-receipt': '<path d="M6 3h12a1 1 0 0 1 1 1v17l-3-2-2 2-2-2-2 2-3-2V4a1 1 0 0 1 1-1z"/><path d="M9 8h6M9 12h6"/>',
    doctor: '<path d="M4 3v5a4 4 0 0 0 8 0V3"/><path d="M8 12v3a5 5 0 0 0 10 0v-2"/><circle cx="19" cy="10" r="2"/>',
    lab: '<path d="M9 3h6"/><path d="M10 3v6l-5.5 9a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 9V3"/><path d="M7.5 15h9"/>',
    radiology: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18"/><circle cx="12" cy="12" r="4"/>',
    er: '<path d="M3 12h4l2-5 3 10 2-5h5"/>',
    ward: '<path d="M3 18v-8a2 2 0 0 1 2-2h8a3 3 0 0 1 3 3v7"/><path d="M3 18h18"/><path d="M7 11V8"/><circle cx="7" cy="6" r="1.5"/>',
    or: '<path d="M4 20l6-6"/><path d="M14 4l6 6"/><path d="M14 10l-6 6"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="7" r="2"/>',
    inventory: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/>',
    pharmacy: '<path d="M9 3h6v4H9zM10 11h4v10h-4zM7 11h10v2H7z"/>',
    equipment: '<path d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
    contracts: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h8M8 15h5"/>',
    'blood-bank': '<path d="M12 3c-3 4-6 7-6 10a6 6 0 0012 0c0-3-3-6-6-10z"/>',
    quality: '<path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7l8-4z"/><path d="M9 12l2 2 4-4"/>',
    accounting: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h6M7 16h8"/>',
    reports: '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>',
    services: '<path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="4"/><path d="M19.1 4.9l-2.8 2.8M7.7 16.3l-2.8 2.8M19.1 19.1l-2.8-2.8M7.7 7.7L4.9 4.9"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>'
  };

  const icon = (name) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.dashboard}</svg>`;

  const roleNames = {
    super_admin: tr('مدير النظام', 'System Admin'),
    general_manager: tr('المدير العام', 'General Manager'),
    medical_director: tr('المدير الطبي', 'Medical Director'),
    financial_director: tr('المدير المالي', 'Financial Director'),
    accountant: tr('محاسب', 'Accountant'),
    cashier: tr('خزينة', 'Cashier'),
    cashier_supervisor: tr('مشرف خزينة', 'Cashier Supervisor'),
    reception: tr('استقبال', 'Reception'),
    reception_supervisor: tr('مشرف استقبال', 'Reception Supervisor'),
    doctor: tr('طبيب', 'Doctor'),
    nurse: tr('تمريض', 'Nurse'),
    lab_tech: tr('فني معمل', 'Lab Technician'),
    radiology_tech: tr('فني أشعة', 'Radiology Technician'),
    pharmacist: tr('صيدلي', 'Pharmacist'),
    storekeeper: tr('أمين مخزن', 'Storekeeper'),
    quality: tr('الجودة', 'Quality'),
    data_protection_officer: tr('حماية البيانات', 'Data Protection'),
    internal_auditor: tr('مراجع داخلي', 'Internal Auditor'),
    it_admin: tr('مسؤول تقنية المعلومات', 'IT Admin')
  };

  const current = location.pathname.split('/').filter((p) => p && p !== 'index.html').pop();
  const layout = document.querySelector('.app-layout');
  const main = document.querySelector('.main-content');
  if (!layout || !main) return;

  const user = session.user || {};
  const roles = (user.roles || []).map((role) => roleNames[role] || role).filter(Boolean);
  const initials = String(user.fullName || user.username || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0))
    .join('')
    .toUpperCase();

  const aside = document.createElement('aside');
  aside.className = 'app-sidebar';
  aside.innerHTML = `
    <div class="sidebar-brand">
      <span class="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
          <path d="M12 5v14M5 12h14"/>
        </svg>
      </span>
      <div>
        <strong data-sidebar="brand">${t('app.name', 'المستشفى التخصصي')}</strong>
        <small data-sidebar="tagline">${t('app.tagline', tr('نظام إدارة المستشفيات', 'Hospital Management'))}</small>
      </div>
    </div>

    <div class="sidebar-profile">
      <span class="sidebar-avatar" aria-hidden="true">${initials}</span>
      <div class="sidebar-profile-meta">
        <strong>${user.fullName || user.username || tr('مستخدم', 'User')}</strong>
        <span>${roles.slice(0, 2).join(' • ') || tr('مستخدم النظام', 'System user')}</span>
      </div>
    </div>

    <div class="sidebar-nav">
      <span class="sidebar-label" data-sidebar="sections">${t('nav.sections', tr('الأقسام', 'Sections'))}</span>
      <nav class="app-nav" aria-label="${t('nav.sections', tr('الأقسام', 'Sections'))}"></nav>
    </div>

    <div class="sidebar-footer">
      <div class="sidebar-tip">
        <small data-sidebar="summary">${t('sidebar.summary', tr('ملخص اليوم', 'Today at a glance'))}</small>
        <strong data-sidebar="ready">${t('sidebar.ready', tr('كل الأقسام تحت السيطرة', 'All departments under control'))}</strong>
        <div class="sidebar-spark" aria-hidden="true">
          <i style="height:35%"></i><i style="height:62%"></i><i style="height:48%"></i>
          <i style="height:80%"></i><i style="height:58%"></i><i style="height:92%"></i><i style="height:66%"></i>
        </div>
      </div>
      <button class="sidebar-logout" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/>
        </svg>
        <span data-sidebar="logout">${t('nav.logout', tr('خروج', 'Sign out'))}</span>
      </button>
    </div>
  `;

  const nav = aside.querySelector('.app-nav');
  for (const [path, ar, en, real] of screens) {
    const link = document.createElement('a');
    link.className = 'sidebar-link';
    link.href = `../${path}/`;
    link.dataset.path = path;
    link.dataset.fallback = tr(ar, en);
    link.innerHTML = `${icon(path)}<span class="label">${t(`nav.${path}`, tr(ar, en))}</span>`;
    link.title = tr(ar, en);
    if (path === current) link.setAttribute('aria-current', 'page');
    if (!real) link.dataset.demo = 'true';
    nav.append(link);
  }

  aside.querySelector('.sidebar-logout').addEventListener('click', () => session.logout());
  layout.prepend(aside);

  const header = main.querySelector('.top-header');
  const backdrop = document.createElement('div');
  backdrop.className = 'sidebar-backdrop';
  document.body.append(backdrop);

  let toggle = null;
  const setSidebar = (open) => {
    aside.classList.toggle('open', open);
    document.body.classList.toggle('sidebar-open', open);
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
  };

  if (header) {
    toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'sidebar-toggle';
    toggle.setAttribute('aria-label', tr('القائمة', 'Menu'));
    toggle.setAttribute('aria-expanded', 'false');
    toggle.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
    toggle.addEventListener('click', () => setSidebar(!aside.classList.contains('open')));
    header.prepend(toggle);
  }

  backdrop.addEventListener('click', () => setSidebar(false));
  aside.querySelectorAll('.sidebar-link').forEach((link) => {
    link.addEventListener('click', () => setSidebar(false));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setSidebar(false);
  });

  if (!screens.find(([path]) => path === current)?.[3]) {
    const notice = document.createElement('p');
    notice.className = 'demo-notice';
    notice.textContent = tr(
      'شاشة تجريبية: البيانات المعروضة غير حقيقية ولا يُحفظ أي إدخال.',
      'Demo screen: the data shown is not real and no input is saved.'
    );
    if (header) header.after(notice);
    else main.prepend(notice);
  }

  const refreshLabels = () => {
    aside.querySelector('[data-sidebar="brand"]').textContent = t('app.name', tr('المستشفى التخصصي', 'Specialized Hospital'));
    aside.querySelector('[data-sidebar="tagline"]').textContent = t('app.tagline', tr('نظام إدارة المستشفيات', 'Hospital Management'));
    aside.querySelector('[data-sidebar="sections"]').textContent = t('nav.sections', tr('الأقسام', 'Sections'));
    aside.querySelector('[data-sidebar="summary"]').textContent = t('sidebar.summary', tr('ملخص اليوم', 'Today at a glance'));
    aside.querySelector('[data-sidebar="ready"]').textContent = t('sidebar.ready', tr('كل الأقسام تحت السيطرة', 'All departments under control'));
    aside.querySelector('[data-sidebar="logout"]').textContent = t('nav.logout', tr('خروج', 'Sign out'));
    nav.querySelectorAll('.sidebar-link').forEach((link) => {
      link.querySelector('.label').textContent = t(`nav.${link.dataset.path}`, link.dataset.fallback);
    });
  };

  if (typeof i18n !== 'undefined' && i18n.ready) i18n.ready.then(refreshLabels).catch(() => {});

  document.documentElement.dataset.theme = localStorage.getItem('theme') || 'light';
})();
