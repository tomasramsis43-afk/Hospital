(() => {
  if (!session.token) return session.logout();
  const navSrc = document.currentScript && document.currentScript.src;
  if (navSrc) document.head.append(Object.assign(document.createElement('script'), { src: new URL('table-tools.js', navSrc).href }));

  const lang = typeof i18n !== 'undefined' ? i18n.lang : 'ar';
  const tr = (ar, en) => (lang === 'en' ? en : ar);
  const t = (key, fallback) => {
    const value = translate(key, fallback);
    return value === key ? fallback : value;
  };

  const userRoles = session.user?.roles || [];
  const isAdmin = userRoles.includes('super_admin');
  const hasRole = (...roles) => isAdmin || roles.some((r) => userRoles.includes(r));

  // path, ar, en, allowed roles (empty = admin only via isAdmin checks above)
  const allScreens = [
    ['home', 'مساحة عملي', 'My workspace', '*'],
    ['reception', 'الاستقبال', 'Reception', ['reception', 'reception_supervisor', 'general_manager']],
    ['patient-file', 'ملف المريض', 'Patient file', ['reception', 'reception_supervisor', 'doctor', 'nurse', 'medical_director', 'general_manager']],
    ['clinic-schedules', 'جداول العيادات', 'Clinic schedules', ['reception_supervisor', 'medical_director', 'general_manager']],
    ['dashboard', 'لوحة القيادة', 'Dashboard', ['general_manager', 'medical_director', 'financial_director', 'accountant', 'it_admin']],
    ['cashier', 'الخزينة', 'Cashier', ['cashier', 'cashier_supervisor', 'financial_director', 'accountant']],
    ['waiting-receipt', 'إيصال الانتظار', 'Waiting receipt', ['cashier', 'cashier_supervisor', 'reception', 'reception_supervisor']],
    ['queue-display', 'شاشة الانتظار', 'Waiting room display', ['reception', 'reception_supervisor', 'nurse', 'general_manager']],
    ['doctor', 'العيادات', 'Clinics', ['doctor', 'medical_director', 'nurse']],
    ['lab', 'المعمل', 'Laboratory', ['lab_tech', 'medical_director', 'doctor']],
    ['radiology', 'الأشعة', 'Radiology', ['radiology_tech', 'medical_director', 'doctor']],
    ['er', 'الطوارئ', 'Emergency', ['doctor', 'nurse', 'reception', 'reception_supervisor', 'medical_director', 'er_physician']],
    ['ward', 'الداخلي', 'Inpatient', ['nurse', 'doctor', 'medical_director', 'ward_clerk']],
    ['or', 'العمليات', 'Operating Rooms', ['doctor', 'medical_director', 'nurse', 'or_nurse']],
    ['inventory', 'المخازن', 'Inventory', ['pharmacist', 'storekeeper', 'general_manager']],
    ['suppliers', 'الموردون والمشتريات', 'Suppliers & Procurement', ['pharmacist', 'storekeeper', 'accountant', 'financial_director', 'general_manager']],
    ['supplier-reports', 'تقارير الموردين', 'Supplier reports', ['storekeeper', 'accountant', 'financial_director', 'general_manager']],
    ['pharmacy', 'الصيدلية', 'Pharmacy', ['pharmacist', 'storekeeper']],
    ['equipment', 'صيانة الأجهزة', 'Equipment', ['biomedical', 'it_admin', 'general_manager']],
    ['contracts', 'التعاقدات', 'Contracts', ['financial_director', 'accountant', 'contracts_officer', 'general_manager']],
    ['blood-bank', 'بنك الدم', 'Blood Bank', ['lab_tech', 'blood_bank', 'medical_director', 'nurse']],
    ['quality', 'الجودة', 'Quality', ['quality', 'medical_director', 'general_manager']],
    ['hr', 'الموارد البشرية', 'HR', ['general_manager', 'it_admin']],
    ['organization', 'الهيكل والتكليفات', 'Organization & assignments', ['general_manager', 'it_admin', 'medical_director', 'reception_supervisor']],
    ['approvals', 'الاعتمادات', 'Approvals', ['general_manager', 'medical_director', 'financial_director', 'accountant', 'internal_auditor']],
    ['accounting', 'المحاسبة', 'Accounting', ['accountant', 'financial_director', 'general_manager']],
    ['doctor-statement', 'كشف حساب الطبيب', 'Doctor statement', ['accountant', 'financial_director']],
    ['cash-statement', 'كشف حساب الخزنة', 'Cash statement', ['cashier', 'cashier_supervisor', 'accountant', 'financial_director', 'general_manager']],
    ['management', 'لوحة الإدارة', 'Management', ['general_manager', 'medical_director', 'financial_director', 'accountant']],
    ['reports', 'التقارير', 'Reports', ['general_manager', 'medical_director', 'financial_director', 'accountant', 'quality']],
    ['services', 'إدارة الخدمات والأسعار', 'Services & pricing', ['financial_director', 'general_manager']],
    ['settings', 'الإعدادات والموظفين', 'Settings & HR', ['general_manager', 'it_admin']]
  ];

  const screens = allScreens.filter((row) => {
    const allowed = row[3] || [];
    return allowed === '*' || hasRole(...allowed);
  });

  const currentPath = location.pathname.split('/').filter((p) => p && p !== 'index.html').pop() || '';
  const allowedPaths = new Set(screens.map((s) => s[0]));
  if (currentPath && !allowedPaths.has(currentPath) && !isAdmin) {
    const fallback = screens[0]?.[0];
    if (fallback && fallback !== currentPath) {
      location.replace(`../${fallback}/`);
      return;
    }
  }

  const icons = {
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
    'clinic-schedules': '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 15l2 2 4-4"/>',
    reception: '<path d="M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    'patient-file': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8M8 9h2"/>',
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
    cashier: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20"/><path d="M6 15h4"/>',
    'queue-display': '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    'waiting-receipt': '<path d="M6 3h12a1 1 0 0 1 1 1v17l-3-2-2 2-2-2-2 2-3-2V4a1 1 0 0 1 1-1z"/><path d="M9 8h6M9 12h6"/>',
    doctor: '<path d="M4 3v5a4 4 0 0 0 8 0V3"/><path d="M8 12v3a5 5 0 0 0 10 0v-2"/><circle cx="19" cy="10" r="2"/>',
    lab: '<path d="M9 3h6"/><path d="M10 3v6l-5.5 9a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 9V3"/><path d="M7.5 15h9"/>',
    radiology: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18"/><circle cx="12" cy="12" r="4"/>',
    er: '<path d="M3 12h4l2-5 3 10 2-5h5"/>',
    ward: '<path d="M3 18v-8a2 2 0 0 1 2-2h8a3 3 0 0 1 3 3v7"/><path d="M3 18h18"/><path d="M7 11V8"/><circle cx="7" cy="6" r="1.5"/>',
    or: '<path d="M4 20l6-6"/><path d="M14 4l6 6"/><path d="M14 10l-6 6"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="7" r="2"/>',
    inventory: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/>',
    suppliers: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="10" r="2.5"/><path d="M3 20a6 6 0 0112 0M14 20a5 5 0 017 0"/>',
    'supplier-reports': '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/><path d="M4 7l5-3 6 4 5-5"/>',
    pharmacy: '<path d="M9 3h6v4H9zM10 11h4v10h-4zM7 11h10v2H7z"/>',
    equipment: '<path d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
    contracts: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h8M8 15h5"/>',
    'blood-bank': '<path d="M12 3c-3 4-6 7-6 10a6 6 0 0012 0c0-3-3-6-6-10z"/>',
    quality: '<path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7l8-4z"/><path d="M9 12l2 2 4-4"/>',
    hr: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    organization: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6"/>',
    approvals: '<path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/>',
    'doctor-statement': '<path d="M6 3h9l4 4v14H6z"/><path d="M9 12h6M9 16h6M12 9v0"/>',
    'cash-statement': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6M7 17h8"/><circle cx="17" cy="17" r="2"/>',
    accounting: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h6M7 16h8"/>',
    management: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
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

  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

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
      <span class="sidebar-avatar" aria-hidden="true">${escapeHtml(initials)}</span>
      <div class="sidebar-profile-meta">
        <strong>${escapeHtml(user.fullName || user.username || tr('مستخدم', 'User'))}</strong>
        <span>${escapeHtml(roles.slice(0, 2).join(' • ') || tr('مستخدم النظام', 'System user'))}</span>
      </div>
    </div>

    <div class="sidebar-nav">
      <nav class="app-nav" aria-label="${t('nav.sections', tr('الأقسام', 'Sections'))}"></nav>
    </div>

    <div class="sidebar-footer">
      <div class="sidebar-tools">
        <button class="btn btn-sm" type="button" id="sidebarLang"></button>
        <button class="btn btn-sm" type="button" id="sidebarTheme" aria-label="${tr('الوضع الداكن', 'Dark mode')}"></button>
        <button class="btn btn-sm" type="button" id="sidebarSound" aria-haspopup="dialog" aria-expanded="false" aria-controls="soundPop" title="${tr('الأصوات', 'Sounds')}" aria-label="${tr('الأصوات', 'Sounds')}"></button>
      </div>
      <div class="sound-pop" id="soundPop" role="dialog" aria-labelledby="soundPopTitle" hidden>
        <strong class="sound-pop-title" id="soundPopTitle">${tr('أصوات الواجهة', 'Interface sounds')}</strong>
        <label class="sound-pop-row"><span>${tr('تشغيل الأصوات', 'Play sounds')}</span><input type="checkbox" role="switch" data-sound="enabled"></label>
        <label class="sound-pop-row sound-pop-volume"><span>${tr('مستوى الصوت', 'Volume')}</span><input type="range" min="0" max="100" step="10" data-sound="volume"></label>
        <label class="sound-pop-row"><span>${tr('صوت عند الضغط', 'Sound on click')}</span><input type="checkbox" role="switch" data-sound="clicks"></label>
        <button class="btn btn-sm sound-pop-test" type="button" data-sound="test">${tr('تجربة الصوت', 'Test sound')}</button>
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
  const groups = [
    ['نظرة عامة', 'Overview', ['home', 'dashboard', 'management']],
    ['الاستقبال والمرضى', 'Front desk & patients', ['reception', 'patient-file', 'clinic-schedules', 'waiting-receipt', 'queue-display']],
    ['العيادات والخدمات الطبية', 'Clinical services', ['doctor', 'lab', 'radiology', 'pharmacy', 'blood-bank']],
    ['الطوارئ والتنويم والعمليات', 'Acute care', ['er', 'ward', 'or']],
    ['المالية', 'Finance', ['cashier', 'cash-statement', 'accounting', 'doctor-statement', 'contracts', 'services']],
    ['الإدارة والدعم', 'Operations', ['inventory', 'suppliers', 'supplier-reports', 'equipment', 'quality', 'hr', 'reports', 'settings']]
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

  function initSound(root) {
    const btn = root.querySelector('#sidebarSound');
    const pop = root.querySelector('#soundPop');
    const sound = window.sound;
    if (!sound) { btn.remove(); pop.remove(); return; }
    const ON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>';
    const OFF = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6M16 9l6 6"/></svg>';
    const field = (name) => pop.querySelector(`[data-sound="${name}"]`);
    const paint = () => {
      btn.innerHTML = sound.enabled ? ON : OFF;
      btn.classList.toggle('is-muted', !sound.enabled);
      field('enabled').checked = sound.enabled;
      field('volume').value = String(Math.round(sound.volume * 100));
      field('volume').disabled = !sound.enabled;
      field('clicks').checked = sound.clicks;
      field('clicks').disabled = !sound.enabled;
    };
    const setOpen = (open) => {
      pop.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (open) field('enabled').focus();
    };
    const close = (focusButton) => { if (pop.hidden) return; setOpen(false); if (focusButton) btn.focus(); };
    btn.addEventListener('click', () => setOpen(pop.hidden));
    field('enabled').addEventListener('change', (e) => { sound.enabled = e.target.checked; if (sound.enabled) sound.play('success'); });
    field('volume').addEventListener('change', (e) => { sound.volume = Number(e.target.value) / 100; sound.play('info', { force: true }); });
    field('clicks').addEventListener('change', (e) => { sound.clicks = e.target.checked; });
    field('test').addEventListener('click', () => sound.play('success', { force: true }));
    pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(true); } });
    document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !pop.contains(e.target) && !btn.contains(e.target)) close(false); });
    sound.onChange(paint);
    paint();
  }

  const langBtn = aside.querySelector('#sidebarLang');
  if (typeof i18n !== 'undefined' && i18n.initToggle) i18n.initToggle(langBtn); else langBtn.remove();
  const themeBtn = aside.querySelector('#sidebarTheme');
  const SUN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const MOON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>';
  const paintTheme = () => { themeBtn.innerHTML = document.documentElement.dataset.theme === 'dark' ? SUN : MOON; };
  paintTheme();
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch (e) { /* storage blocked */ }
    paintTheme();
  });
  initSound(aside);
  layout.prepend(aside);

  const navScroller = aside.querySelector('.sidebar-nav');
  const SCROLL_KEY = 'sidebarScroll';
  const saveScroll = () => {
    try { sessionStorage.setItem(SCROLL_KEY, String(navScroller.scrollTop)); } catch (e) { /* storage blocked */ }
  };
  let savedScroll = null;
  try { savedScroll = sessionStorage.getItem(SCROLL_KEY); } catch (e) { /* storage blocked */ }
  if (savedScroll !== null) {
    navScroller.scrollTop = Number(savedScroll) || 0;
  } else {
    aside.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }
  navScroller.addEventListener('scroll', saveScroll, { passive: true });
  aside.addEventListener('click', (event) => { if (event.target.closest('.sidebar-link')) saveScroll(); });
  window.addEventListener('pagehide', saveScroll);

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

  if (!header) {
    toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'sidebar-toggle sidebar-toggle-floating';
    toggle.setAttribute('aria-label', tr('القائمة', 'Menu'));
    toggle.setAttribute('aria-expanded', 'false');
    toggle.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
    toggle.addEventListener('click', () => setSidebar(!aside.classList.contains('open')));
    document.body.append(toggle);
  }

  backdrop.addEventListener('click', () => setSidebar(false));
  aside.querySelectorAll('.sidebar-link').forEach((link) => {
    link.addEventListener('click', () => setSidebar(false));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setSidebar(false);
  });

  // ---- Shell v2: floating dock + command palette (Ctrl+/) ----
  const labelOf = (row) => t(`nav.${row[0]}`, tr(row[1], row[2]));
  const mkIcon = (path, size) => {
    const w = document.createElement('span');
    w.innerHTML = icon(path);
    const svg = w.firstElementChild;
    if (size) { svg.setAttribute('width', size); svg.setAttribute('height', size); }
    return svg;
  };
  const MENU_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  const SEARCH_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';

  const PINNED = ['home', 'reception', 'patient-file', 'doctor', 'lab', 'radiology', 'pharmacy', 'cashier', 'dashboard', 'er', 'ward'];
  const pinned = PINNED.map((p) => byPath.get(p)).filter(Boolean).slice(0, 4);
  if (!pinned.length) screens.slice(0, 4).forEach((row) => pinned.push(row));

  const dock = document.createElement('div');
  dock.className = 'dock';
  const dockInner = document.createElement('nav');
  dockInner.className = 'dock-inner';
  dockInner.setAttribute('aria-label', tr('تنقل سريع', 'Quick navigation'));

  const searchBtn = document.createElement('button');
  searchBtn.type = 'button';
  searchBtn.className = 'dock-btn dock-search';
  searchBtn.innerHTML = SEARCH_SVG;
  const sLbl = document.createElement('span'); sLbl.className = 'lbl'; sLbl.textContent = tr('بحث وأوامر', 'Search');
  const sKbd = document.createElement('kbd'); sKbd.textContent = 'Ctrl /';
  searchBtn.append(sLbl, sKbd);
  searchBtn.setAttribute('aria-label', tr('بحث وأوامر', 'Search and commands'));
  dockInner.append(searchBtn);

  const sep = document.createElement('span'); sep.className = 'dock-sep'; dockInner.append(sep);

  pinned.forEach((row) => {
    const a = document.createElement('a');
    a.className = 'dock-btn';
    a.href = `../${row[0]}/`;
    a.setAttribute('aria-label', labelOf(row));
    if (row[0] === current) a.setAttribute('aria-current', 'page');
    a.append(mkIcon(row[0]));
    const tip = document.createElement('span'); tip.className = 'dock-tip'; tip.textContent = labelOf(row);
    a.append(tip);
    dockInner.append(a);
  });

  const sep2 = document.createElement('span'); sep2.className = 'dock-sep'; dockInner.append(sep2);
  const menuBtn = document.createElement('button');
  menuBtn.type = 'button';
  menuBtn.className = 'dock-btn';
  menuBtn.innerHTML = MENU_SVG;
  menuBtn.setAttribute('aria-label', tr('كل الأقسام', 'All sections'));
  menuBtn.addEventListener('click', () => setSidebar(!aside.classList.contains('open')));
  dockInner.append(menuBtn);
  dock.append(dockInner);
  document.body.append(dock);

  // Command palette
  const overlay = document.createElement('div');
  overlay.className = 'cmdk-overlay';
  const box = document.createElement('div');
  box.className = 'cmdk';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', tr('بحث وأوامر', 'Search and commands'));
  const input = document.createElement('input');
  input.className = 'cmdk-input';
  input.type = 'text';
  input.autocomplete = 'off';
  input.placeholder = tr('ابحث عن مريض أو فاتورة أو قسم أو إجراء…', 'Find a patient, invoice, section or action…');
  const list = document.createElement('div');
  list.className = 'cmdk-list';
  list.setAttribute('role', 'listbox');
  const foot = document.createElement('div');
  foot.className = 'cmdk-foot';
  foot.textContent = tr('↑↓ للتنقل · Enter للفتح · Esc للإغلاق', '↑↓ move · Enter open · Esc close');
  box.append(input, list, foot);
  overlay.append(box);
  document.body.append(overlay);

  // Results: quick actions and sections match locally; patients and invoices come from the API
  // as the person types. Each item is { group, label, sub, icon, href }.
  let results = [];
  let active = 0;
  let seq = 0;
  const norm = (x) => String(x || '').toLowerCase().replace(/[ً-ٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  const ACTIONS = [
    ['reception', 'تسجيل مريض جديد وفتح زيارة', 'Register a patient and open a visit'],
    ['patient-file', 'فتح ملف مريض', 'Open a patient file'],
    ['cashier', 'طلبات الدفع في الخزينة', 'Payment requests at the cashier'],
    ['doctor', 'قائمة مرضى العيادة', 'Clinic patient list'],
    ['lab', 'عينات بانتظار النتيجة', 'Samples awaiting results'],
    ['hr', 'مسير الرواتب والسلف', 'Payroll and advances'],
    ['reports', 'التقارير اليومية', 'Daily reports']
  ].filter((a) => byPath.has(a[0]));
  const G = { actions: tr('إجراءات سريعة', 'Quick actions'), sections: tr('الأقسام', 'Sections'), patients: tr('المرضى', 'Patients'), invoices: tr('الفواتير', 'Invoices') };
  const PERSON = 'M4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z';
  const RECEIPT = 'M6 2h12v20l-3-2-3 2-3-2-3 2zM9 7h6M9 11h6M9 15h4';
  const pathIcon = (d) => { const w = document.createElement('span'); w.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`; return w.firstElementChild; };

  const paintList = () => {
    list.replaceChildren();
    if (!results.length) {
      const e = document.createElement('div'); e.className = 'cmdk-empty'; e.textContent = tr('لا توجد نتائج', 'No results'); list.append(e); return;
    }
    let group = '';
    results.forEach((item, i) => {
      if (item.group !== group) {
        group = item.group;
        const g = document.createElement('div'); g.className = 'cmdk-group'; g.textContent = G[group]; list.append(g);
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cmdk-item';
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(i === active));
      b.append(item.svg ? pathIcon(item.svg) : mkIcon(item.icon));
      const sp = document.createElement('span'); sp.className = 'cmdk-label'; sp.textContent = item.label; b.append(sp);
      if (item.sub) { const sub = document.createElement('small'); sub.className = 'cmdk-sub'; sub.textContent = item.sub; b.append(sub); }
      b.addEventListener('click', () => { location.href = item.href; });
      b.addEventListener('mousemove', () => { if (active !== i) { active = i; paintList(); } });
      list.append(b);
    });
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  };
  const localResults = (q) => {
    const match = (...texts) => !q || texts.some((x) => norm(x).includes(q));
    const actions = ACTIONS.filter((a) => match(a[1], a[2])).map((a) => ({ group: 'actions', label: tr(a[1], a[2]), icon: a[0], href: `../${a[0]}/` }));
    const sections = screens.filter((row) => match(labelOf(row), row[1], row[2], row[0])).map((row) => ({ group: 'sections', label: labelOf(row), icon: row[0], href: `../${row[0]}/` }));
    return [...actions.slice(0, q ? 4 : 3), ...sections];
  };
  const remoteResults = async (raw) => {
    if (typeof api !== 'function' || raw.length < 2) return [];
    const out = [];
    const jobs = [];
    if (byPath.has('patient-file') || byPath.has('reception')) {
      jobs.push(api('/patients?q=' + encodeURIComponent(raw) + '&limit=6').then((list) => list.forEach((p) => out.push({
        group: 'patients', label: p.fullName, sub: [p.mrn, p.phone].filter(Boolean).join(' · '), svg: PERSON,
        href: byPath.has('patient-file') ? `../patient-file/?id=${p.id}` : `../reception/?patientId=${p.id}`
      }))).catch(() => {}));
    }
    if (/\d/.test(raw) && byPath.has('cashier')) {
      jobs.push(api('/invoices?number=' + encodeURIComponent(raw) + '&limit=5').then((list) => list.forEach((inv) => out.push({
        group: 'invoices', label: inv.invoiceNumber, sub: [inv.patientName, inv.total != null ? Number(inv.total).toLocaleString() + ' ' + tr('ج.م', 'EGP') : null].filter(Boolean).join(' · '), svg: RECEIPT,
        href: byPath.has('patient-file') ? `../patient-file/?id=${inv.patientId}` : '../cashier/'
      }))).catch(() => {}));
    }
    await Promise.all(jobs);
    return out.sort((a, b) => (a.group === b.group ? 0 : a.group === 'patients' ? -1 : 1));
  };
  let remoteTimer;
  const filter = () => {
    const raw = input.value.trim();
    const q = norm(raw);
    const mine = ++seq;
    results = localResults(q);
    active = 0;
    paintList();
    clearTimeout(remoteTimer);
    if (raw.length < 2) return;
    remoteTimer = setTimeout(async () => {
      const found = await remoteResults(raw);
      if (mine !== seq || !found.length) return;
      // People and invoices first: typing a name means "find this person".
      results = [...found, ...localResults(q)];
      active = 0;
      paintList();
    }, 200);
  };
  const openPalette = () => { setSidebar(false); overlay.classList.add('open'); input.value = ''; filter(); input.focus(); };
  const closePalette = () => overlay.classList.remove('open');
  searchBtn.addEventListener('click', openPalette);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closePalette(); });
  input.addEventListener('input', filter);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, results.length - 1); paintList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); paintList(); }
    else if (e.key === 'Enter') { e.preventDefault(); const item = results[active]; if (item) location.href = item.href; }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  });
  document.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    // Ctrl+/ always; Ctrl+K too unless the screen has its own search box.
    if ((e.ctrlKey || e.metaKey) && (k === '/' || (k === 'k' && !document.querySelector('.search-box input')))) {
      e.preventDefault(); overlay.classList.contains('open') ? closePalette() : openPalette();
    }
    else if (e.key === 'Escape' && overlay.classList.contains('open')) closePalette();
  });

  const refreshLabels = () => {
    aside.querySelector('[data-sidebar="brand"]').textContent = t('app.name', tr('المستشفى التخصصي', 'Specialized Hospital'));
    aside.querySelector('[data-sidebar="tagline"]').textContent = t('app.tagline', tr('نظام إدارة المستشفيات', 'Hospital Management'));
    aside.querySelector('[data-sidebar="logout"]').textContent = t('nav.logout', tr('خروج', 'Sign out'));
    nav.querySelectorAll('.sidebar-link').forEach((link) => {
      link.querySelector('.label').textContent = t(`nav.${link.dataset.path}`, link.dataset.fallback);
    });
  };

  if (typeof i18n !== 'undefined' && i18n.ready) i18n.ready.then(refreshLabels).catch(() => {});

  document.documentElement.dataset.theme = localStorage.getItem('theme') || 'light';
})();

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    const input = document.querySelector('.search-box input');
    if (input) { e.preventDefault(); input.focus(); input.select(); }
  }
});

(() => {
  const wrap = (table) => {
    // React owns its DOM: moving a table it rendered breaks its next update (removeChild on a moved node).
    if (table.closest('.table-wrap, .scroll-wrap, [data-react-root]')) return;
    const parent = table.parentElement;
    if (parent && /(auto|scroll)/.test(getComputedStyle(parent).overflowY + getComputedStyle(parent).overflowX)) return;
    const box = document.createElement('div');
    box.className = 'scroll-wrap';
    table.replaceWith(box);
    box.append(table);
  };
  const scan = (root) => (root.matches?.('table') ? [root] : []).concat([...(root.querySelectorAll?.('table') || [])]).forEach(wrap);
  const start = () => {
    scan(document);
    new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && scan(n))))
      .observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
