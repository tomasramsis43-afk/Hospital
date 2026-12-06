/**
 * Shared loading helpers
 * Usage:
 *   const stop = buttonLoading(btn);
 *   try { await api(...); } finally { stop(); }
 *
 *   pageLoading(true);
 *   pageLoading(false);
 *
 *   form.addEventListener('submit', withLoading(btn, async () => { ... }, { successMessage: 'تم' }));
 */
(function () {
  function buttonLoading(button, loadingText) {
    if (!button) return () => {};
    const original = button.innerHTML;
    const wasDisabled = button.disabled;
    button.disabled = true;
    button.classList.add('is-loading');
    button.setAttribute('aria-busy', 'true');
    if (loadingText) {
      button.innerHTML = `<span class="spinner" aria-hidden="true"></span> ${loadingText}`;
    } else {
      button.innerHTML = `<span class="spinner" aria-hidden="true"></span> ${original}`;
    }
    return function stop() {
      button.disabled = wasDisabled;
      button.classList.remove('is-loading');
      button.removeAttribute('aria-busy');
      button.innerHTML = original;
    };
  }

  function pageLoading(show) {
    let overlay = document.getElementById('page-loading');
    if (show) {
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'page-loading';
        overlay.className = 'page-loading';
        overlay.innerHTML = '<div class="page-loading-inner"><span class="spinner spinner-lg"></span></div>';
        document.body.appendChild(overlay);
      }
      overlay.hidden = false;
    } else if (overlay) {
      overlay.hidden = true;
    }
  }

  function withLoading(button, fn, opts = {}) {
    return async function handler(event) {
      if (event && event.preventDefault) event.preventDefault();
      const stop = buttonLoading(button, opts.loadingText);
      try {
        await fn(event);
        if (opts.successMessage && typeof toast !== 'undefined') toast.success(opts.successMessage);
      } catch (err) {
        const msg = err?.message || (typeof translate === 'function' ? translate('error.generic', 'تعذر تنفيذ الطلب') : 'تعذر تنفيذ الطلب');
        if (opts.onError) opts.onError(err);
        else if (typeof toast !== 'undefined') toast.error(msg);
        else alert(msg);
        throw err;
      } finally {
        stop();
      }
    };
  }

  window.buttonLoading = buttonLoading;
  window.pageLoading = pageLoading;
  window.withLoading = withLoading;
})();
