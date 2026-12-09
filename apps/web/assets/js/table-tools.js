/**
 * Search on every table and every long dropdown, on every screen: one box over each table that filters its rows,
 * a column filter row under the headings, and a search box before a select with many options.
 * Matching ignores diacritics, hamza forms, teh marbuta, alef maqsura and Arabic-Indic digits.
 * Tables and selects added later (rendered by screen code) are picked up automatically.
 */
(() => {
  const ar = typeof i18n !== 'undefined' ? i18n.lang !== 'en' : true;
  const label = ar
    ? { search: 'بحث في الجدول', cols: 'فلتر الأعمدة', none: 'لا نتائج', col: 'فلتر', select: 'بحث في القائمة' }
    : { search: 'Search table', cols: 'Column filters', none: 'No results', col: 'Filter', select: 'Search list' };

  const norm = (value) => String(value ?? '').toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06F0)
    .replace(/\s+/g, ' ').trim();

  const style = document.createElement('style');
  style.textContent = `
    .tt-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 6px 0; }
    .tt-bar input[type=search] { flex: 1 1 220px; max-width: 360px; }
    .tt-count { color: var(--color-text-muted, #636366); font-size: .8rem; }
    tr.tt-filters th { padding: 2px 4px; background: transparent; position: static; }
    tr.tt-filters input { width: 100%; min-width: 64px; font-size: .8rem; padding: 4px 6px; box-sizing: border-box; }
    .tt-select { display: block; width: 100%; margin-bottom: 4px; box-sizing: border-box; }
    @media print { .tt-bar, tr.tt-filters, .tt-select { display: none !important; } }`;
  document.head.append(style);

  const enhanceTable = (table) => {
    if (table.dataset.tt || table.hasAttribute('data-no-search') || table.closest('[data-no-search]')) return;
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
    let filters = null;
    if (head && head.cells.length > 1 && ![...head.cells].some((c) => c.colSpan > 1)) {
      const toggle = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: label.cols });
      filters = document.createElement('tr');
      filters.className = 'tt-filters';
      filters.hidden = true;
      for (let i = 0; i < head.cells.length; i += 1) {
        const th = document.createElement('th');
        const input = Object.assign(document.createElement('input'), { type: 'search', placeholder: label.col, autocomplete: 'off' });
        input.setAttribute('aria-label', `${label.col} ${head.cells[i].textContent.trim()}`);
        input.addEventListener('input', apply);
        th.append(input);
        filters.append(th);
      }
      toggle.addEventListener('click', () => { filters.hidden = !filters.hidden; if (!filters.hidden) filters.querySelector('input').focus(); });
      bar.append(toggle);
      table.tHead.append(filters);
    }
    bar.append(count);
    const anchor = table.closest('.wrap, .scroll-wrap, .scroll-box, .table-wrap') || table;
    anchor.before(bar);

    let busy = false;
    function apply() {
      busy = true;
      const q = norm(search.value);
      const cols = filters ? [...filters.querySelectorAll('input')].map((i) => norm(i.value)) : [];
      let shown = 0;
      let total = 0;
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

  const enhanceSelect = (select) => {
    if (select.dataset.tt || select.multiple || select.size > 1 || select.hasAttribute('data-no-search')) return;
    if (select.options.length < 8) return;
    select.dataset.tt = '1';
    const box = Object.assign(document.createElement('input'), { type: 'search', className: 'tt-select noprint', placeholder: label.select, autocomplete: 'off' });
    box.setAttribute('aria-label', label.select);
    select.before(box);
    box.addEventListener('input', () => {
      const q = norm(box.value);
      let first = null;
      for (const o of select.options) {
        const hit = !q || o.value === '' || norm(o.textContent).includes(q);
        o.hidden = !hit;
        o.disabled = !hit;
        if (hit && q && !first && o.value !== '') first = o;
      }
      if (first && select.selectedOptions[0]?.disabled) { select.value = first.value; select.dispatchEvent(new Event('change', { bubbles: true })); }
    });
  };

  const scan = (root) => {
    if (root.matches?.('table')) enhanceTable(root);
    if (root.matches?.('select')) enhanceSelect(root);
    root.querySelectorAll?.('table').forEach(enhanceTable);
    root.querySelectorAll?.('select').forEach(enhanceSelect);
  };
  const start = () => {
    scan(document);
    new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && scan(n))))
      .observe(document.body, { childList: true, subtree: true });
    // Selects are usually filled after they exist, so look again once the screen has loaded its data
    setTimeout(() => scan(document), 1500);
    setTimeout(() => scan(document), 4000);
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
