/**
 * Theme toggle helper — shared across screens.
 * Reads/writes theme to localStorage and applies data-theme to <html>.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/theme.js.
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
const SUN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>';
function apply(theme: any) {
  document.documentElement.dataset.theme = theme;
}

function initTheme(button: any) {
  const saved = localStorage.getItem('theme') || 'light';
  apply(saved);
  if (button) {
    button.innerHTML = saved === 'dark' ? SUN : MOON;
    button.addEventListener('click', () => {
      const current = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem('theme', current);
      apply(current);
      button.innerHTML = current === 'dark' ? SUN : MOON;
    });
  }
}

// Expose globally for screens that call initTheme directly
global.initTheme = initTheme;
global.applyTheme = apply;
export {};
