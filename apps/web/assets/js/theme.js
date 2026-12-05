/**
 * Theme toggle helper — shared across screens.
 * Reads/writes theme to localStorage and applies data-theme to <html>.
 */
(function () {
  function apply(theme) {
    document.documentElement.dataset.theme = theme;
  }

  function initTheme(button) {
    const saved = localStorage.getItem('theme') || 'light';
    apply(saved);
    if (button) {
      button.textContent = saved === 'dark' ? '☀️' : '🌙';
      button.addEventListener('click', () => {
        const current = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        localStorage.setItem('theme', current);
        apply(current);
        button.textContent = current === 'dark' ? '☀️' : '🌙';
      });
    }
  }

  // Expose globally for screens that call initTheme directly
  window.initTheme = initTheme;
  window.applyTheme = apply;
})();