/**
 * Shared UI helpers — empty states, confirm, simple table, form errors
 */
(function () {
  function emptyState(container, opts = {}) {
    if (!container) return;
    const title = opts.title || (typeof translate === 'function' ? translate('empty.title', 'لا توجد بيانات') : 'لا توجد بيانات');
    const hint = opts.hint || '';
    const action = opts.actionHtml || '';
    const esc = (typeof escapeHtml === 'function') ? escapeHtml : (v) => String(v ?? '');
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon" aria-hidden="true">${opts.icon || '📋'}</div>
        <h3 class="empty-title">${esc(title)}</h3>
        ${hint ? `<p class="empty-hint">${esc(hint)}</p>` : ''}
        ${action}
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

  window.ui = {
    emptyState,
    confirmDialog,
    renderTable,
    setFieldError,
    clearFormErrors
  };
})();
