/**
 * Shared UI helpers — empty states, confirm, simple table, form errors
 */
(function () {
  function emptyState(container, opts = {}) {
    if (!container) return;
    const title = opts.title || (typeof translate === 'function' ? translate('empty.title', 'لا توجد بيانات') : 'لا توجد بيانات');
    const hint = opts.hint || '';
    const esc = (typeof escapeHtml === 'function') ? escapeHtml : (v) => String(v ?? '');
    container.innerHTML = `
      <div class="empty-state">
        <svg class="empty-icon" viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>
        <h3 class="empty-title">${esc(title)}</h3>
        ${hint ? `<p class="empty-hint">${esc(hint)}</p>` : ''}
      </div>
    `;
  }

  async function confirmDialog(message) {
    return window.confirm(message);
  }

  /**
   * columns: [{ key, label, render?(row) }]
   * render may return a string or { markup: safeHtml } (same as html`` / raw())
   */
  function renderTable(container, columns, rows, opts = {}) {
    if (!container) return;
    if (!rows || !rows.length) {
      emptyState(container, { title: opts.emptyTitle, hint: opts.emptyHint });
      return;
    }
    const esc = (typeof escapeHtml === 'function') ? escapeHtml : (v) => String(v ?? '');
    const thead = columns.map((c) => `<th scope="col">${esc(c.label)}</th>`).join('');
    const tbody = rows.map((row) => {
      const cells = columns.map((c) => {
        const val = c.render ? c.render(row) : (row[c.key] ?? '—');
        const content = (val && typeof val === 'object' && val.markup != null)
          ? val.markup
          : esc(val);
        return `<td>${content}</td>`;
      }).join('');
      return `<tr>${cells}</tr>`;
    }).join('');
    container.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${thead}</tr></thead>
          <tbody>${tbody}</tbody>
        </table>
      </div>
    `;
  }

  function setFieldError(input, message) {
    if (!input) return;
    const field = input.closest('.field') || input.parentElement;
    input.classList.toggle('is-invalid', !!message);
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    let err = field && field.querySelector('.field-error');
    if (message) {
      if (!err && field) {
        err = document.createElement('p');
        err.className = 'field-error';
        err.setAttribute('role', 'alert');
        field.appendChild(err);
      }
      if (err) err.textContent = message;
    } else if (err) {
      err.remove();
    }
  }

  function clearFormErrors(form) {
    if (!form) return;
    form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
    form.querySelectorAll('.field-error').forEach((el) => el.remove());
  }

  /**
   * Marks the inputs the API rejected. The server sends the names of the invalid fields in
   * err.details.fields (same names as the request body), so a form whose inputs carry those
   * `name`s needs no mapping. Returns true when at least one input was marked.
   *   try { await api('/patients', data); } catch (err) { ui.applyApiErrors(form, err); throw err; }
   */
  function applyApiErrors(form, err, opts = {}) {
    if (!form || !form.elements) return false;
    const fields = err && err.details && Array.isArray(err.details.fields) ? err.details.fields : [];
    let first = null;
    for (const name of fields) {
      const found = form.elements[name];
      const input = found && found.tagName ? found : (found && found[0]) || null;
      if (!input) continue;
      const message = (opts.messages && opts.messages[name]) || opts.defaultMessage || 'قيمة غير صحيحة';
      setFieldError(input, message);
      input.addEventListener('input', () => setFieldError(input, ''), { once: true });
      if (!first) first = input;
    }
    if (first && typeof first.focus === 'function') first.focus();
    return Boolean(first);
  }

  /**
   * Keyboard access for a list-and-details work list. Call after every render of `box`.
   * Rows are its `.ld-row` children; the open one carries `.active`. Arrow keys, Home and End
   * move between rows, Enter or Space opens the focused row (its own click handler runs).
   * opts.from: a search input; ArrowDown in it moves into the list.
   */
  function listNav(box, opts = {}) {
    if (!box) return;
    const rows = [...box.querySelectorAll('.ld-row')];
    box.setAttribute('role', 'listbox');
    const current = rows.find((r) => r.classList.contains('active')) || rows[0];
    for (const row of rows) {
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', row.classList.contains('active') ? 'true' : 'false');
      row.tabIndex = row === current ? 0 : -1;
    }
    if (box.dataset.listNav) return;
    box.dataset.listNav = '1';
    if (opts.from) {
      opts.from.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowDown') return;
        const target = box.querySelector('.ld-row[tabindex="0"]');
        if (target) { e.preventDefault(); target.focus(); }
      });
    }
    box.addEventListener('click', (e) => {
      const row = e.target.closest('.ld-row');
      if (!row || !box.contains(row)) return;
      for (const r of box.querySelectorAll('.ld-row')) {
        const on = r === row;
        r.classList.toggle('active', on);
        r.setAttribute('aria-selected', on ? 'true' : 'false');
        r.tabIndex = on ? 0 : -1;
      }
    });
    box.addEventListener('keydown', (e) => {
      const row = e.target.closest('.ld-row');
      if (!row || !box.contains(row)) return;
      const all = [...box.querySelectorAll('.ld-row')];
      const i = all.indexOf(row);
      let next = null;
      if (e.key === 'ArrowDown') next = all[i + 1];
      else if (e.key === 'ArrowUp') next = all[i - 1];
      else if (e.key === 'Home') next = all[0];
      else if (e.key === 'End') next = all[all.length - 1];
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); return; }
      else return;
      e.preventDefault();
      if (!next) return;
      row.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    });
  }

  window.ui = {
    emptyState,
    confirmDialog,
    renderTable,
    setFieldError,
    clearFormErrors,
    applyApiErrors,
    listNav
  };
})();
