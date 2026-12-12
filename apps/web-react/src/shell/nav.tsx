/**
 * The app shell around every signed-in screen, in React: the sidebar, the floating dock and the command palette
 * (Ctrl+/). Replaces apps/web/assets/js/nav.js with the same markup and classes (shell.css), so the look is unchanged.
 * A screen's index.html loads this module before its own main.tsx.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { api, lang, session } from '../lib/legacy';
import { toast } from '../components/Toaster';
import { startTableTools } from '../runtime/table-tools';
import { SCREENS, GROUPS, ACTIONS, ROLE_NAMES, ICONS, DOCK_SHORT, dockFor, type ScreenRow } from './nav-data';

const isEn = lang() === 'en';
const tr = (ar: string, en: string) => (isEn ? en : ar);

// Labels from the translation files win once they are loaded (i18n.ready).
let i18nLoaded = false;
const i18nListeners = new Set<() => void>();
void window.i18n?.ready?.then(() => { i18nLoaded = true; i18nListeners.forEach((fn) => fn()); }).catch(() => {});
const useI18nLoaded = () => useSyncExternalStore((fn) => { i18nListeners.add(fn); return () => { i18nListeners.delete(fn); }; }, () => i18nLoaded);
const t = (key: string, fallback: string) => {
  const value = window.i18n?.t(key);
  return !value || value === key ? fallback : value;
};
const labelOf = (row: ScreenRow) => t(`nav.${row[0]}`, tr(row[1], row[2]));

const norm = (x: unknown) => String(x || '').toLowerCase().replace(/[ً-ٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
const PERSON = 'M4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z';
const RECEIPT = 'M6 2h12v20l-3-2-3 2-3-2-3 2zM9 7h6M9 11h6M9 15h4';

function Icon({ name, size }: { name: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ICONS[name] || ICONS.dashboard }} />
  );
}
const PathIcon = ({ d }: { d: string }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const MenuIcon = () => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>;

type Result = { group: 'actions' | 'sections' | 'patients' | 'invoices'; label: string; sub?: string; icon?: string; svg?: string; href: string };
type Patient = { id: number; fullName: string; mrn?: string; phone?: string };
type Invoice = { invoiceNumber: string; patientName?: string; patientId: number; total?: number | string | null };

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('').toUpperCase();
}

// Sound settings (sound.js) change from this popover and from other tabs; repaint on each change.
let soundVersion = 0;
const soundListeners = new Set<() => void>();
window.sound?.onChange(() => { soundVersion += 1; soundListeners.forEach((fn) => fn()); });
const useSoundVersion = () => useSyncExternalStore((fn) => { soundListeners.add(fn); return () => { soundListeners.delete(fn); }; }, () => soundVersion);

/** The sidebar's sound button (inside .sidebar-tools) and its settings popover (in the footer, after the tools). */
function useSoundControl() {
  useSoundVersion();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const enabledRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    enabledRef.current?.focus();
    const away = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!popRef.current?.contains(target) && !btnRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const sound = window.sound;
  if (!sound) return { button: null, pop: null };
  const label = tr('الأصوات', 'Sounds');
  const button = (
      <button ref={btnRef} className={`btn btn-sm${sound.enabled ? '' : ' is-muted'}`} type="button" id="sidebarSound" aria-haspopup="dialog"
        aria-expanded={open} aria-controls="soundPop" title={label} aria-label={label} onClick={() => setOpen((o) => !o)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11 5 6 9H3v6h3l5 4z" />{sound.enabled ? <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /> : <path d="m22 9-6 6M16 9l6 6" />}
        </svg>
      </button>
  );
  const pop = (
      <div ref={popRef} className="sound-pop" id="soundPop" role="dialog" aria-labelledby="soundPopTitle" hidden={!open}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btnRef.current?.focus(); } }}>
        <strong className="sound-pop-title" id="soundPopTitle">{tr('أصوات الواجهة', 'Interface sounds')}</strong>
        <label className="sound-pop-row"><span>{tr('تشغيل الأصوات', 'Play sounds')}</span>
          <input ref={enabledRef} type="checkbox" role="switch" data-sound="enabled" checked={sound.enabled}
            onChange={(e) => { sound.enabled = e.target.checked; if (sound.enabled) sound.play('success'); }} /></label>
        <label className="sound-pop-row sound-pop-volume"><span>{tr('مستوى الصوت', 'Volume')}</span>
          <input type="range" min="0" max="100" step="10" data-sound="volume" disabled={!sound.enabled} defaultValue={String(Math.round(sound.volume * 100))}
            key={`v${soundVersion}`} onChange={(e) => { sound.volume = Number(e.target.value) / 100; sound.play('info', { force: true }); }} /></label>
        <label className="sound-pop-row"><span>{tr('صوت عند الضغط', 'Sound on click')}</span>
          <input type="checkbox" role="switch" data-sound="clicks" checked={sound.clicks} disabled={!sound.enabled}
            onChange={(e) => { sound.clicks = e.target.checked; }} /></label>
        <button className="btn btn-sm sound-pop-test" type="button" data-sound="test" onClick={() => sound.play('success', { force: true })}>{tr('تجربة الصوت', 'Test sound')}</button>
      </div>
  );
  return { button, pop };
}

// px per screen button and for the fixed parts (search, separators, menu, padding); phones show icons only
const DOCK_SLOT = { desktop: 72, phone: 54 };
const DOCK_FIXED = { desktop: 190, phone: 130 };

/** How many dock buttons fit in the window: at most 5 on phones, the rest stay in the full menu. */
function useDockFit(total: number) {
  const ref = useRef<HTMLDivElement>(null);
  const measure = () => {
    const width = ref.current?.clientWidth || window.innerWidth;
    const size = width <= 760 ? 'phone' : 'desktop';
    const cap = size === 'phone' ? 5 : total;
    return Math.max(1, Math.min(cap, total, Math.floor((width - DOCK_FIXED[size] - 24) / DOCK_SLOT[size])));
  };
  const [count, setCount] = useState(() => Math.min(total, 4));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setCount(measure());
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [total]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ref, count };
}

function Shell({ screens, current, aside }: { screens: ScreenRow[]; current: string; aside: HTMLElement }) {
  useI18nLoaded(); // re-render the labels once the translations arrive
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'light');
  const soundUi = useSoundControl();
  const byPath = useMemo(() => new Map(screens.map((row) => [row[0], row])), [screens]);

  useEffect(() => {
    aside.classList.toggle('open', open);
    document.body.classList.toggle('sidebar-open', open);
  }, [open, aside]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      // Ctrl+/ always; Ctrl+K too unless the screen has its own search box.
      if ((e.ctrlKey || e.metaKey) && (k === '/' || (k === 'k' && !document.querySelector('.search-box input')))) {
        e.preventDefault();
        setOpen(false);
        setPalette((p) => !p);
      } else if (e.key === 'Escape') {
        setOpen(false);
        setPalette(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const user = session().user;
  const name = user?.fullName || user?.username || '';
  const roles = (user?.roles || []).map((role) => ROLE_NAMES[role]?.[isEn ? 1 : 0] || role);
  const placed = new Set<string>();
  const link = (row: ScreenRow) => (
    <a key={row[0]} className="sidebar-link" href={`../${row[0]}/`} data-path={row[0]} title={tr(row[1], row[2])}
      aria-current={row[0] === current ? 'page' : undefined} onClick={() => { saveScroll(); setOpen(false); }}>
      <Icon name={row[0]} /><span className="label">{labelOf(row)}</span>
    </a>
  );

  const navRef = useRef<HTMLDivElement>(null);
  const saveScroll = () => {
    try { sessionStorage.setItem('sidebarScroll', String(navRef.current?.scrollTop ?? 0)); } catch { /* storage blocked */ }
  };
  useEffect(() => {
    const box = navRef.current;
    if (!box) return;
    let saved: string | null = null;
    try { saved = sessionStorage.getItem('sidebarScroll'); } catch { /* storage blocked */ }
    if (saved !== null) box.scrollTop = Number(saved) || 0;
    else box.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    window.addEventListener('pagehide', saveScroll);
    return () => window.removeEventListener('pagehide', saveScroll);
  }, []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch { /* storage blocked */ }
    setTheme(next);
  };
  const switchLang = () => { localStorage.setItem('lang', isEn ? 'ar' : 'en'); location.reload(); };

  const dockAll = useMemo(() => dockFor(session().user?.roles || [], screens), [screens]);
  const { ref: dockRef, count: dockCount } = useDockFit(dockAll.length);
  const dockRows = dockAll.slice(0, dockCount);

  const sidebar = (
    <>
      <div className="sidebar-brand">
        <span className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
        </span>
        <div>
          <strong data-sidebar="brand">{t('app.name', tr('المستشفى التخصصي', 'Specialized Hospital'))}</strong>
          <small data-sidebar="tagline">{t('app.tagline', tr('نظام إدارة المستشفيات', 'Hospital Management'))}</small>
        </div>
      </div>
      <a className="sidebar-profile" href="../account/" title={tr('حسابي: كلمة المرور والأجهزة المتصلة', 'My account: password and signed-in devices')}
        aria-current={current === 'account' ? 'page' : undefined}>
        <span className="sidebar-avatar" aria-hidden="true">{initials(name || '?')}</span>
        <div className="sidebar-profile-meta">
          <strong>{name || tr('مستخدم', 'User')}</strong>
          <span>{roles.slice(0, 2).join(' • ') || tr('مستخدم النظام', 'System user')}</span>
        </div>
      </a>
      <div className="sidebar-nav" ref={navRef} onScroll={saveScroll}>
        <nav className="app-nav" aria-label={t('nav.sections', tr('الأقسام', 'Sections'))}>
          {GROUPS.map(([gAr, gEn, paths]) => {
            const rows = paths.map((p) => byPath.get(p)).filter((r): r is ScreenRow => !!r);
            if (!rows.length) return null;
            rows.forEach((r) => placed.add(r[0]));
            return [<span key={`g-${gEn}`} className="sidebar-label nav-group">{tr(gAr, gEn)}</span>, ...rows.map(link)];
          })}
          {screens.filter((row) => !placed.has(row[0]) && row[0] !== 'account').map(link)}
        </nav>
      </div>
      <div className="sidebar-footer">
        <div className="sidebar-tools">
          <button className="btn btn-sm" type="button" lang={isEn ? 'ar' : 'en'} onClick={switchLang}>{isEn ? 'العربية' : 'English'}</button>
          <button className="btn btn-sm" type="button" aria-label={tr('الوضع الداكن', 'Dark mode')} onClick={toggleTheme}>
            {theme === 'dark'
              ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
              : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" /></svg>}
          </button>
          {soundUi.button}
        </div>
        {soundUi.pop}
        <div className="sidebar-credit" translate="no" dir="ltr">Created by TR</div>
        <button className="sidebar-logout" type="button" onClick={() => session().logout()}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" />
          </svg>
          <span data-sidebar="logout">{t('nav.logout', tr('خروج', 'Sign out'))}</span>
        </button>
      </div>
    </>
  );

  return (
    <>
      {createPortal(sidebar, aside)}
      <div className="sidebar-backdrop" onClick={() => setOpen(false)} />
      <button type="button" className="sidebar-toggle sidebar-toggle-floating" aria-label={tr('القائمة', 'Menu')} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <MenuIcon />
      </button>
      <div className="dock" ref={dockRef}>
        <nav className="dock-inner" aria-label={tr('تنقل سريع', 'Quick navigation')}>
          <button type="button" className="dock-btn dock-search" aria-label={tr('بحث وأوامر', 'Search and commands')} onClick={() => { setOpen(false); setPalette(true); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <span className="lbl">{tr('بحث وأوامر', 'Search')}</span><kbd>Ctrl /</kbd>
          </button>
          <span className="dock-sep" />
          {dockRows.map((row) => (
            <a key={row[0]} className="dock-btn" href={`../${row[0]}/`} aria-label={labelOf(row)} aria-current={row[0] === current ? 'page' : undefined}>
              <Icon name={row[0]} /><span className="dock-label" aria-hidden="true">{DOCK_SHORT[row[0]] ? tr(...DOCK_SHORT[row[0]]) : labelOf(row)}</span>
            </a>
          ))}
          <span className="dock-sep" />
          <button type="button" className="dock-btn" aria-label={tr('كل الأقسام', 'All sections')} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <MenuIcon /><span className="dock-label" aria-hidden="true">{tr('الكل', 'All')}</span>
          </button>
        </nav>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} screens={screens} byPath={byPath} />
    </>
  );
}

function CommandPalette({ open, onClose, screens, byPath }: { open: boolean; onClose(): void; screens: ScreenRow[]; byPath: Map<string, ScreenRow> }) {
  const [query, setQuery] = useState('');
  const [remote, setRemote] = useState<{ q: string; items: Result[] }>({ q: '', items: [] });
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Opening starts a fresh search.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) { setQuery(''); setActive(0); setRemote({ q: '', items: [] }); }
  }
  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);

  const raw = query.trim();
  const local = useMemo(() => {
    const q = norm(raw);
    const match = (...texts: unknown[]) => !q || texts.some((x) => norm(x).includes(q));
    const actions: Result[] = ACTIONS.filter((a) => byPath.has(a[0]) && match(a[1], a[2]))
      .map((a) => ({ group: 'actions', label: tr(a[1], a[2]), icon: a[0], href: `../${a[0]}/` }));
    const sections: Result[] = screens.filter((row) => match(labelOf(row), row[1], row[2], row[0]))
      .map((row) => ({ group: 'sections', label: labelOf(row), icon: row[0], href: `../${row[0]}/` }));
    return [...actions.slice(0, q ? 4 : 3), ...sections];
  }, [raw, screens, byPath]);

  // Patients and invoices come from the API as the person types.
  useEffect(() => {
    if (!open || raw.length < 2) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const out: Result[] = [];
      const jobs: Promise<unknown>[] = [];
      if (byPath.has('patient-file') || byPath.has('reception')) {
        jobs.push(api<Patient[]>(`/patients?q=${encodeURIComponent(raw)}&limit=6`).then((list) => list.forEach((p) => out.push({
          group: 'patients', label: p.fullName, sub: [p.mrn, p.phone].filter(Boolean).join(' · '), svg: PERSON,
          href: byPath.has('patient-file') ? `../patient-file/?id=${p.id}` : `../reception/?patientId=${p.id}`
        }))).catch(() => {}));
      }
      if (/\d/.test(raw) && byPath.has('cashier')) {
        jobs.push(api<Invoice[]>(`/invoices?number=${encodeURIComponent(raw)}&limit=5`).then((list) => list.forEach((inv) => out.push({
          group: 'invoices', label: inv.invoiceNumber,
          sub: [inv.patientName, inv.total != null ? `${Number(inv.total).toLocaleString()} ${tr('ج.م', 'EGP')}` : null].filter(Boolean).join(' · '), svg: RECEIPT,
          href: byPath.has('patient-file') ? `../patient-file/?id=${inv.patientId}` : '../cashier/'
        }))).catch(() => {}));
      }
      await Promise.all(jobs);
      if (stale) return;
      // People first: typing a name means "find this person".
      out.sort((a, b) => (a.group === b.group ? 0 : a.group === 'patients' ? -1 : 1));
      setRemote({ q: raw, items: out });
      setActive(0);
    }, 200);
    return () => { stale = true; clearTimeout(timer); };
  }, [open, raw, byPath]);

  const results = remote.q === raw && raw.length >= 2 ? [...remote.items, ...local] : local;
  const go = (item?: Result) => { if (item) location.href = item.href; };

  useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active, results.length]);

  const groupNames = { actions: tr('إجراءات سريعة', 'Quick actions'), sections: tr('الأقسام', 'Sections'), patients: tr('المرضى', 'Patients'), invoices: tr('الفواتير', 'Invoices') };
  let group = '';
  return (
    <div className={`cmdk-overlay${open ? ' open' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label={tr('بحث وأوامر', 'Search and commands')}>
        <input ref={inputRef} className="cmdk-input" type="text" autoComplete="off" value={query}
          placeholder={tr('ابحث عن مريض أو فاتورة أو قسم أو إجراء…', 'Find a patient, invoice, section or action…')}
          onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            else if (e.key === 'Enter') { e.preventDefault(); go(results[active]); }
            else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          }} />
        <div className="cmdk-list" role="listbox" ref={listRef}>
          {!results.length && <div className="cmdk-empty">{tr('لا توجد نتائج', 'No results')}</div>}
          {results.map((item, i) => {
            const heading = item.group !== group ? (group = item.group, <div key={`g-${item.group}`} className="cmdk-group">{groupNames[item.group]}</div>) : null;
            return [heading, (
              <button key={`${item.group}-${item.href}-${i}`} type="button" className="cmdk-item" role="option" aria-selected={i === active}
                onClick={() => go(item)} onMouseMove={() => { if (active !== i) setActive(i); }}>
                {item.svg ? <PathIcon d={item.svg} /> : <Icon name={item.icon || ''} size={18} />}
                <span className="cmdk-label">{item.label}</span>
                {item.sub && <small className="cmdk-sub">{item.sub}</small>}
              </button>
            )];
          })}
        </div>
        <div className="cmdk-foot">{tr('↑↓ للتنقل · Enter للفتح · Esc للإغلاق', '↑↓ move · Enter open · Esc close')}</div>
      </div>
    </div>
  );
}

/** Tables outside React get a scrolling box (React owns its own DOM and wraps its tables itself). */
function wrapLegacyTables() {
  const wrap = (table: HTMLTableElement) => {
    if (table.closest('.table-wrap, .scroll-wrap, [data-react-root]')) return;
    const parent = table.parentElement;
    if (parent && /(auto|scroll)/.test(getComputedStyle(parent).overflowY + getComputedStyle(parent).overflowX)) return;
    const box = document.createElement('div');
    box.className = 'scroll-wrap';
    table.replaceWith(box);
    box.append(table);
  };
  const scan = (root: Node) => {
    if (!(root instanceof Element)) return;
    if (root instanceof HTMLTableElement) wrap(root);
    root.querySelectorAll('table').forEach(wrap);
  };
  scan(document.body);
  new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach(scan))).observe(document.body, { childList: true, subtree: true });
}

/**
 * Screens of departments the hospital has not contracted for (set by the system owner). Read once per
 * page; if the request fails the last known list is used, and the server refuses those APIs anyway.
 */
async function disabledScreens(): Promise<Set<string>> {
  const key = 'disabledScreens';
  try {
    const r = await api<{ disabledScreens: string[] }>('/modules');
    sessionStorage.setItem(key, JSON.stringify(r.disabledScreens || []));
    return new Set(r.disabledScreens || []);
  } catch {
    try { return new Set(JSON.parse(sessionStorage.getItem(key) || '[]') as string[]); } catch { return new Set(); }
  }
}

async function start() {
  document.documentElement.dataset.theme = localStorage.getItem('theme') || 'light';
  const s = session();
  if (!s.token) { s.logout(); return; }
  // Search and column filters on every table.
  startTableTools();

  const roles = s.user?.roles || [];
  const isAdmin = roles.includes('super_admin');
  const off = await disabledScreens();
  const screens = SCREENS.filter(([path, , , allowed]) => !off.has(path) && (allowed === '*' || isAdmin || allowed.some((r) => roles.includes(r))));
  const current = location.pathname.split('/').filter((p) => p && p !== 'index.html').pop() || '';
  if (current && (off.has(current) || (!isAdmin && !screens.some((row) => row[0] === current)))) {
    const fallback = screens[0]?.[0];
    if (fallback && fallback !== current) { location.replace(`../${fallback}/`); return; }
  }

  // Ctrl+K focuses the screen's own search box when it has one.
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      const input = document.querySelector<HTMLInputElement>('.search-box input');
      if (input) { e.preventDefault(); input.focus(); input.select(); }
    }
  });
  wrapLegacyTables();

  const layout = document.querySelector('.app-layout');
  if (!layout) return;
  const aside = Object.assign(document.createElement('aside'), { className: 'app-sidebar' });
  layout.prepend(aside);
  const host = document.createElement('div');
  host.style.display = 'contents';
  document.body.append(host);
  createRoot(host).render(<Shell screens={screens} current={current} aside={aside} />);
}

start().catch((err) => toast.error(err instanceof Error ? err.message : String(err)));
