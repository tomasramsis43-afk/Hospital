/**
 * Search on every table and every long dropdown, on every screen: one box over each table that filters its rows,
 * a column filter row under the headings, and a long select turns into a searchable combobox.
 * Matching ignores diacritics, hamza forms, teh marbuta, alef maqsura and Arabic-Indic digits.
 * Tables and selects added later (rendered by screen code) are picked up automatically.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/table-tools.js.
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
const ar = typeof global.i18n !== 'undefined' ? global.i18n.lang !== 'en' : true;
const label: any = ar
  ? { search: 'بحث في الجدول', cols: 'فلتر الأعمدة', none: 'لا نتائج', col: 'فلتر', select: 'بحث في القائمة', pdf: 'طباعة PDF', excel: 'ملف Excel', menu: 'تصدير', failed: 'تعذر التصدير' }
  : { search: 'Search table', cols: 'Column filters', none: 'No results', col: 'Filter', select: 'Search list', pdf: 'Print PDF', excel: 'Excel file', menu: 'Export', failed: 'Export failed' };

const norm = (value: any) => String(value ?? '').toLowerCase()
  .replace(/[ً-ٰٟـ]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[٠-٩]/g, (d: string) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d: string) => String(d.charCodeAt(0) - 0x06F0))
  .replace(/\s+/g, ' ').trim();

const style = document.createElement('style');
style.textContent = `
    .tt-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 10px; }
    .tt-bar input[type=search] { flex: 1 1 220px; max-width: 360px; }
    .tt-count { color: var(--color-text-muted, #636366); font-size: .8rem; }
    .tt-bar.tt-export-only { justify-content: flex-end; margin: 0 0 8px; }
    .tt-export { display: inline-flex; gap: 6px; margin-inline-start: auto; }
    .tt-export .btn { display: inline-flex; align-items: center; gap: 6px; }
    .tt-export svg { flex: none; }
    tr.tt-filters th { padding: 2px 4px; background: transparent; position: static; }
    tr.tt-filters input { width: 100%; min-width: 64px; font-size: .8rem; padding: 4px 6px; box-sizing: border-box; }
    .cbx { position: relative; display: inline-block; vertical-align: middle; min-inline-size: 180px; }
    .cbx.cbx-block { display: block; inline-size: 100%; min-inline-size: 0; }
    .cbx[hidden] { display: none; }
    .cbx > input { inline-size: 100%; box-sizing: border-box; padding-inline-end: 32px; cursor: pointer; text-overflow: ellipsis; }
    .cbx > input:focus { cursor: text; }
    .cbx-icon { position: absolute; inset-inline-end: 10px; inset-block-start: 50%; transform: translateY(-50%); display: flex; color: var(--color-text-secondary); pointer-events: none; }
    .cbx-list { position: absolute; z-index: 60; inset-inline: 0; inset-block-start: calc(100% + 4px); min-inline-size: 220px;
      max-block-size: 300px; overflow: auto; overscroll-behavior: contain; padding: 4px; box-sizing: border-box;
      background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 10px;
      box-shadow: 0 12px 32px rgba(10, 30, 60, .18); }
    .cbx-list[hidden] { display: none; }
    /* Opened in the top layer (popover) so a dialog or a scrolling panel never clips it */
    .cbx-list.cbx-top { position: fixed; inset: auto; margin: 0; inline-size: auto; min-inline-size: 0; color: inherit; }
    .cbx-option { padding: 7px 10px; border-radius: 6px; cursor: pointer; font-size: 14px; line-height: 1.45; color: var(--color-text-primary); }
    .cbx-option.is-current { font-weight: 600; }
    .cbx-option[aria-selected="true"] { background: var(--color-accent); color: var(--color-on-accent, #fff); }
    .cbx-option[aria-disabled="true"] { color: var(--color-text-muted); cursor: not-allowed; }
    .cbx-group { padding: 8px 10px 4px; font-size: 12px; font-weight: 600; color: var(--color-text-muted); }
    .cbx-empty { padding: 8px 10px; color: var(--color-text-muted); font-size: 14px; }
    .cbx-native { position: absolute !important; inline-size: 1px !important; block-size: 1px !important; padding: 0 !important; margin: -1px !important;
      overflow: hidden !important; clip: rect(0 0 0 0) !important; border: 0 !important; opacity: 0; pointer-events: none; }
    @media print { .tt-bar, tr.tt-filters, .cbx-list, .cbx-icon { display: none !important; } }`;
document.head.append(style);

// PDF and Excel buttons for every table: what is printed is what the search left visible.
const ICON: any = {
  pdf: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/></svg>',
  excel: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13l4 5M12 13l-4 5"/></svg>'
};
const exportButtons = (table: any) => {
  const box = document.createElement('div');
  box.className = 'tt-export noprint';
  const run = (kind: any) => () => {
    const X = global.HospitalExport;
    if (!X) return;
    try {
      const data = X.fromTable(table);
      const title = X.titleFor(table);
      const q = table._ttSearch?.value.trim();
      X[kind]({ title, ...data, meta: q ? [[label.search, q]] : [] });
    } catch (err: any) {
      (global.toast?.error || console.error)(`${label.failed}: ${err.message || err}`);
    }
  };
  // One "Export" button with a small menu (PDF / Excel) instead of two buttons on every table.
  const toggle = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm xm-toggle' });
  toggle.innerHTML = `${ICON.pdf}<span>${label.menu}</span><svg class="xm-caret" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.setAttribute('aria-expanded', 'false');
  const menu = Object.assign(document.createElement('div'), { className: 'xm-menu', hidden: true });
  menu.setAttribute('role', 'menu');
  const items: HTMLButtonElement[] = [];
  const close = (focus = false) => {
    menu.hidden = true; toggle.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', away, true);
    if (focus) toggle.focus();
  };
  const away = (e: Event) => { if (!box.contains(e.target as Node)) close(); };
  for (const kind of ['pdf', 'excel']) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'xm-item' });
    b.setAttribute('role', 'menuitem');
    b.innerHTML = `${ICON[kind]}<span>${label[kind]}</span>`;
    b.addEventListener('click', () => { close(true); run(kind)(); });
    items.push(b);
    menu.append(b);
  }
  toggle.addEventListener('click', () => {
    if (!menu.hidden) { close(); return; }
    menu.hidden = false; toggle.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', away, true);
    items[0].focus();
  });
  box.addEventListener('keydown', (e: KeyboardEvent) => {
    if (menu.hidden) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Tab') close();
  });
  box.append(toggle, menu);
  return box;
};
const canExport = (table: any) => global.HospitalExport && !table.hasAttribute('data-no-export') && !table.closest('[data-no-export], dialog, .cbx-list')
  && !table.parentElement?.closest('table');

const enhanceTable = (table: any) => {
  if (table.dataset.tt) return;
  if (table.hasAttribute('data-no-search') || table.closest('[data-no-search]')) {
    // No search here (the screen has its own filters), but the list still prints and exports.
    if (!canExport(table)) return;
    table.dataset.tt = 'x';
    const bar = document.createElement('div');
    bar.className = 'tt-bar tt-export-only noprint';
    bar.append(exportButtons(table));
    table._ttBar = bar;
    (table.closest('.wrap, .scroll-wrap, .scroll-box, .table-wrap, .x-scroll, .scroll') || table).before(bar);
    return;
  }
  const body = table.tBodies[0];
  const head = table.tHead?.rows.length === 1 ? table.tHead.rows[0] : null;
  if (!body) return;
  table.dataset.tt = '1';

  const bar = document.createElement('div');
  bar.className = 'tt-bar noprint';
  const search = Object.assign(document.createElement('input'), { type: 'search', placeholder: label.search, autocomplete: 'off' });
  search.setAttribute('aria-label', label.search);
  const count = Object.assign(document.createElement('span'), { className: 'tt-count' });
  bar.append(search);
  let filters: any = null;
  if (head && head.cells.length > 1 && ![...head.cells].some((c) => c.colSpan > 1)) {
    const toggle = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: label.cols });
    filters = document.createElement('tr');
    filters.className = 'tt-filters';
    filters.hidden = true;
    for (let i: any = 0; i < head.cells.length; i += 1) {
      const th = document.createElement('th');
      const input = Object.assign(document.createElement('input'), { type: 'search', placeholder: label.col, autocomplete: 'off' });
      input.setAttribute('aria-label', `${label.col} ${head.cells[i].textContent.trim()}`);
      input.addEventListener('input', apply);
      th.append(input);
      filters.append(th);
    }
    toggle.setAttribute('aria-pressed', 'false');
    toggle.classList.add('btn-sm');
    toggle.addEventListener('click', () => {
      filters.hidden = !filters.hidden;
      toggle.setAttribute('aria-pressed', String(!filters.hidden));
      if (!filters.hidden) filters.querySelector('input').focus();
    });
    bar.append(toggle);
    table.tHead.append(filters);
  }
  bar.append(count);
  if (canExport(table)) bar.append(exportButtons(table));
  table._ttBar = bar;
  table._ttSearch = search;
  const anchor = table.closest('.wrap, .scroll-wrap, .scroll-box, .table-wrap') || table;
  anchor.before(bar);

  let busy: any = false;
  function apply() {
    busy = true;
    const q = norm(search.value);
    const cols = filters ? [...filters.querySelectorAll('input')].map((i) => norm(i.value)) : [];
    let shown: any = 0;
    let total: any = 0;
    for (const row of body.rows) {
      if (row.dataset.ttEmpty) { row.remove(); continue; }
      total += 1;
      const cells = [...row.cells];
      const ok = (!q || norm(row.textContent).includes(q))
        && cols.every((c, i) => !c || norm(cells[i]?.textContent).includes(c));
      row.hidden = !ok;
      if (ok) shown += 1;
    }
    const filtering = q || cols.some(Boolean);
    count.textContent = filtering && total ? `${shown} / ${total}` : '';
    if (filtering && total && !shown) {
      const empty = body.insertRow();
      empty.dataset.ttEmpty = '1';
      empty.insertCell().colSpan = Math.max(1, head?.cells.length || 1);
      empty.cells[0].textContent = label.none;
      empty.cells[0].className = 'muted';
    }
    queueMicrotask(() => { busy = false; });
  }
  search.addEventListener('input', apply);
  new MutationObserver(() => { if (!busy && (search.value || filters?.querySelector('input:not(:placeholder-shown)'))) apply(); })
    .observe(body, { childList: true });
};

// A long dropdown becomes one searchable combobox. The native select stays in the form (visually hidden) as the
// source of truth, so screen code that reads or sets select.value, refills its options or listens for change keeps working.
let cbxSeq: any = 0;
const chevron = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
// Lists people pick by name (doctors, services, specialties, patients) are searchable at any length:
// a short list grows, and typing a name is faster than scanning it. Others only from 8 options.
const PEOPLE_LIST = /doctor|provider|physician|service|svc|specialt|spec(?!t)|patient|clinic|surgeon|anesth/i;
const alwaysSearch = (select: any) => select.hasAttribute('data-search') || PEOPLE_LIST.test(`${select.id} ${select.name}`);
const enhanceSelect = (select: any) => {
  if (select.dataset.tt || select.multiple || select.size > 1 || select.hasAttribute('data-no-search') || select.closest('[data-no-search]')) return;
  if (select.options.length < (alwaysSearch(select) ? 2 : 8)) return;
  select.dataset.tt = '1';
  const n = ++cbxSeq;
  const wrap = document.createElement('div');
  wrap.className = 'cbx' + (select.closest('.field') ? ' cbx-block' : '');
  if (!select.closest('.field') && select.offsetWidth) wrap.style.minInlineSize = select.offsetWidth + 'px';
  const input = Object.assign(document.createElement('input'), { type: 'text', autocomplete: 'off', spellcheck: false });
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  const list = document.createElement('div');
  list.className = 'cbx-list';
  list.id = `cbx-list-${n}`;
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  const topLayer = typeof (list as any).showPopover === 'function';
  if (topLayer) { list.setAttribute('popover', 'manual'); list.classList.add('cbx-top'); }
  input.setAttribute('aria-controls', list.id);
  const icon = document.createElement('span');
  icon.className = 'cbx-icon';
  icon.innerHTML = chevron;
  wrap.append(input, icon, list);
  select.before(wrap);
  select._cbxWrap = wrap;
  select.classList.add('cbx-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  if (select.id) {
    input.id = `${select.id}__cbx`;
    document.querySelectorAll<any>(`label[for="${CSS.escape(select.id)}"]`).forEach((l) => { l.htmlFor = input.id; });
  }
  input.style.fontWeight = getComputedStyle(select).fontWeight;
  const aria = select.getAttribute('aria-label');
  if (aria) input.setAttribute('aria-label', aria);

  let items: any = [];
  let active = -1;
  let typed: any = false;
  const selectable = () => [...select.options].filter((o) => !o.hidden);
  const sync = () => {
    const o = select.selectedOptions[0];
    input.value = o ? o.textContent.trim() : '';
    input.disabled = select.disabled;
    wrap.hidden = select.hidden || select.style.display === 'none';
    typed = false;
  };
  const setActive = (i: any) => {
    items.forEach((el: any, k: any) => el.setAttribute('aria-selected', String(k === i)));
    active = i;
    if (i >= 0 && items[i]) { input.setAttribute('aria-activedescendant', items[i].id); items[i].scrollIntoView({ block: 'nearest' }); }
    else input.removeAttribute('aria-activedescendant');
  };
  const render = () => {
    const q = typed ? norm(input.value) : '';
    list.replaceChildren();
    items = [];
    let group: any = null;
    for (const o of selectable()) {
      // data-keywords: words an option is found by besides its text (a doctor's specialties)
      if (q && (o.value === '' || !norm(`${o.textContent} ${o.dataset.keywords || ''}`).includes(q))) continue;
      const g = o.parentElement.tagName === 'OPTGROUP' ? o.parentElement : null;
      if (g && g !== group) list.append(Object.assign(document.createElement('div'), { className: 'cbx-group', textContent: g.label }));
      group = g;
      const el = document.createElement('div');
      el.className = 'cbx-option';
      el.id = `cbx-${n}-${items.length}`;
      el.setAttribute('role', 'option');
      el.textContent = o.textContent.trim();
      if (o.disabled) el.setAttribute('aria-disabled', 'true');
      if (o.selected && o.value !== '') el.classList.add('is-current');
      (el as any)._option = o;
      el.addEventListener('mousedown', (e) => { e.preventDefault(); if (!o.disabled) choose(o); });
      list.append(el);
      items.push(el);
    }
    if (!items.length) list.append(Object.assign(document.createElement('div'), { className: 'cbx-empty', textContent: label.none }));
    const cur = items.findIndex((el: any) => el.classList.contains('is-current'));
    setActive(q ? items.findIndex((el: any) => !el._option.disabled) : cur);
  };
  // Place the open list under the field (above it when there is no room), at least as wide as the field
  const place = () => {
    if (!topLayer || list.hidden) return;
    const r = input.getBoundingClientRect();
    const width = Math.min(Math.max(r.width, 260), window.innerWidth - 16);
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 200 && above > below;
    const room = Math.max(120, Math.min(360, up ? above : below));
    const rtl = getComputedStyle(input).direction === 'rtl';
    const left = Math.min(Math.max(8, rtl ? r.right - width : r.left), window.innerWidth - width - 8);
    Object.assign(list.style, { width: `${width}px`, maxHeight: `${room}px`, left: `${left}px`,
      top: up ? 'auto' : `${r.bottom + 4}px`, bottom: up ? `${window.innerHeight - r.top + 4}px` : 'auto' });
  };
  const follow = () => place();
  const open = () => {
    if (input.disabled) return;
    render();
    const wasHidden = list.hidden;
    list.hidden = false;
    if (topLayer && wasHidden) {
      try { (list as any).showPopover(); } catch { /* already open */ }
      window.addEventListener('scroll', follow, true);
      window.addEventListener('resize', follow);
    }
    place();
    input.setAttribute('aria-expanded', 'true');
  };
  const close = () => {
    if (topLayer && !list.hidden) {
      try { (list as any).hidePopover(); } catch { /* not open */ }
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    }
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const choose = (o: any) => {
    const changed = select.value !== o.value;
    setValue.call(select, o.value);
    close();
    sync();
    if (changed) {
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };
  const move = (step: any) => {
    if (list.hidden) { open(); return; }
    let i = active;
    for (let k: any = 0; k < items.length; k++) {
      i = (i + step + items.length) % items.length;
      if (!items[i]._option.disabled) break;
    }
    setActive(i);
  };

  input.addEventListener('focus', () => input.select());
  input.addEventListener('click', () => (list.hidden ? open() : close()));
  input.addEventListener('input', () => { typed = true; open(); });
  input.addEventListener('blur', () => { close(); sync(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter' && !list.hidden) {
      e.preventDefault();
      if (items[active] && !items[active]._option.disabled) choose(items[active]._option); else close();
    }
    else if (e.key === 'Escape' && !list.hidden) { e.preventDefault(); e.stopPropagation(); close(); sync(); }
    else if (e.key === 'Tab' && !list.hidden && typed && items[active]) choose(items[active]._option);
  });

  // Keep the control in step with the select whatever the screen does to it.
  const proto = HTMLSelectElement.prototype;
  const valueDesc: any = Object.getOwnPropertyDescriptor(proto, 'value');
  const indexDesc: any = Object.getOwnPropertyDescriptor(proto, 'selectedIndex');
  const setValue = valueDesc.set;
  Object.defineProperty(select, 'value', { configurable: true, get() { return valueDesc.get.call(this); }, set(v) { valueDesc.set.call(this, v); sync(); } });
  Object.defineProperty(select, 'selectedIndex', { configurable: true, get() { return indexDesc.get.call(this); }, set(v) { indexDesc.set.call(this, v); sync(); } });
  select.focus = () => input.focus();
  select.addEventListener('change', sync);
  select.addEventListener('invalid', () => input.focus());
  select.form?.addEventListener('reset', () => setTimeout(sync));
  new MutationObserver(() => { sync(); if (!list.hidden) render(); })
    .observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'style', 'selected'] });
  sync();
};

const scan = (root: any) => {
  if (root.matches?.('table')) enhanceTable(root);
  if (root.matches?.('select')) enhanceSelect(root);
  // Options filled in after the list exists: look at their list again
  if (root.matches?.('option, optgroup')) { const sel = root.closest('select'); if (sel) enhanceSelect(sel); }
  root.querySelectorAll?.('table').forEach(enhanceTable);
  root.querySelectorAll?.('select').forEach(enhanceSelect);
};
const start = () => {
  scan(document);
  // A screen that replaces a select (React re-mounts it on a new key) leaves its combobox behind: drop it with the select.
  const dropOrphans = (n: any) => {
    if (n.nodeType !== 1) return;
    [...(n.matches('select') ? [n] : []), ...n.querySelectorAll('select')].forEach((s) => {
      if (s._cbxWrap && !s.isConnected) { s._cbxWrap.remove(); s._cbxWrap = null; }
    });
    // A table the screen dropped takes its search/export bar with it.
    [...(n.matches('table') ? [n] : []), ...n.querySelectorAll('table')].forEach((t) => {
      if (t._ttBar && !t.isConnected) { t._ttBar.remove(); t._ttBar = null; }
    });
  };
  new MutationObserver((muts) => muts.forEach((m) => {
    m.removedNodes.forEach(dropOrphans);
    m.addedNodes.forEach((n) => n.nodeType === 1 && scan(n));
  }))
    .observe(document.body, { childList: true, subtree: true });
  // Selects are usually filled after they exist, so look again once the screen has loaded its data
  setTimeout(() => scan(document), 1500);
  setTimeout(() => scan(document), 4000);
};
// Started by the sidebar (nav.tsx) once the user is signed in.
export function startTableTools() {
  if (global.__tableTools) return;
  global.__tableTools = true;
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
}
