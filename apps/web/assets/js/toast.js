/**
 * Shared Toast notifications
 * Usage:
 *   toast.success('تم الحفظ');
 *   toast.error(err.message);
 *   toast.info('جاري المعالجة...');
 *   toast.success('تم', { silent: true });   // no sound (sound.js)
 */
(function () {
  const ICONS = {
    success: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg>',
    error: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>',
    info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
    warning: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><path d="M12 9v4M12 17h.01"/></svg>'
  };

  function ensureContainer() {
    let el = document.getElementById('toast-root');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast-root';
      el.className = 'toast-root';
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    return el;
  }

  function show(type, message, opts = {}) {
    const root = ensureContainer();
    const duration = opts.duration ?? (type === 'error' ? 5500 : 3200);
    const item = document.createElement('div');
    item.className = `toast toast-${type}`;
    item.setAttribute('role', type === 'error' ? 'alert' : 'status');
    item.innerHTML = `
      <span class="toast-icon" aria-hidden="true">${ICONS[type] || ICONS.info}</span>
      <span class="toast-msg"></span>
      <button type="button" class="toast-close" aria-label="إغلاق">×</button>
    `;
    item.querySelector('.toast-msg').textContent = String(message || '');
    const close = () => {
      item.classList.add('toast-out');
      setTimeout(() => item.remove(), 220);
    };
    item.querySelector('.toast-close').addEventListener('click', close);
    root.appendChild(item);
    requestAnimationFrame(() => item.classList.add('toast-in'));
    if (!opts.silent) window.sound?.play(type);
    if (duration > 0) setTimeout(close, duration);
    return { close };
  }

  window.toast = {
    success: (msg, opts) => show('success', msg, opts),
    error: (msg, opts) => show('error', msg, opts),
    info: (msg, opts) => show('info', msg, opts),
    warning: (msg, opts) => show('warning', msg, opts)
  };
})();
